"""Puerto tubular: guardar el plan en la sesión y medirlo.

POST   /api/port/{session_id}                  guarda el plan y lo mide
GET    /api/port/{session_id}                  el plan, su resultado y la revisión
DELETE /api/port/{session_id}                  lo quita
POST   /api/port/{session_id}/proponer-acople  distancia A→C donde el eje sale del hueso
GET    /api/port/{session_id}/ficha            ficha dimensional en PDF (reports/puerto_ficha.pdf)

Generar la ficha y quitar el plan dejan bloque en la auditoría; guardar no.

El plan lleva también el modelo de la pieza y su giro (`model_id`, `roll_deg`):
se guardan y se devuelven, y no entran en la medida, que es la del cilindro. El
catálogo de modelos y sus mallas están en `routers/puerto_modelos.py`.

Vive en el estado de la sesión con claves `port.*`, que no están en
`_PLAN_PREFIXES` del informe: guardar un puerto no desactualiza ningún PDF.
Las cuentas son las de `services/puerto.py`; aquí solo se juntan con la malla
y el volumen de la sesión. Sin malla o sin volumen se responde con lo que sí se
puede calcular, nunca con un error.
"""
from __future__ import annotations

import itertools
import logging
import threading
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from models.detection import Position3D
from models.puerto import (
    DockProposalOut,
    PortPlanRequest,
    PortResultOut,
    PortState,
    PortTailorOut,
    PortTailorRequest,
    PortVesselOut,
)
from services import puerto as calculo
from services import puerto_modelos
from services.access import session_patient_id
from services.audit import (
    ACT_PORT_PLAN_DELETED,
    ACT_PORT_SHEET_GENERATED,
    audit_append,
    audit_patient,
)
from services.auth_service import get_current_user
from services.database import get_db
from services.db_models import Patient, User
from services.errores import mensaje_error
from services.puerto import PlanInvalido, PlanPuerto, ResultadoVasos, VasoAtravesado
from services.puerto_ficha import datos_de_ficha, render_ficha
from fastapi.responses import Response
from services.segmentation import read_vtp
from services.sessions import (
    cerrojo_de_sesion,
    read_state,
    session_dir,
    session_exists,
    session_subdir,
    write_states,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/port", tags=["port"])

PLAN_KEY = "port.plan_json"
RESULT_KEY = "port.result_json"
REVISION_KEY = "port.revision"
NOTE_KEY = "port.dock_note"

# Abortar el `fetch` en el navegador no para el hilo que ya está midiendo: dos
# guardados del mismo puerto pueden coincidir aquí, y sin orden ganaba el que
# acababa último (el plan viejo, si su malla tardaba más). Cada guardado toma
# un turno al entrar y mide bajo el cerrojo del puerto de su sesión; uno que
# entró antes que el último escrito ya no escribe.
#
# Cambiar de serie o de malla también invalida, y lo hace desde otra ruta que no
# puede esperar a ese cerrojo: preprocesar llega aquí con el del volumen cogido,
# y el guardado pide el del volumen con el del puerto cogido. Por eso toman
# turno, igual que un guardado, y solo cogen el cerrojo corto `_HOJA`, bajo el
# que se lee y se escribe el estado y nunca se pide otro cerrojo. El guardado
# vuelve a mirar los turnos al escribir, ya con la malla medida:
#   - si entró antes de que se quitara el plan (otra serie, «Quitar»), no escribe;
#   - si entró antes de que la malla cambiara, guarda el plan —es del cirujano—
#     sin la medida, que pudo hacerse sobre la malla de antes.
_RECURSO = "port"
_HOJA = "port.estado"
_TURNOS = itertools.count(1)
_ESCRITO: dict[str, int] = {}
_MEDIDA_DESCARTADA: dict[str, int] = {}
_TURNOS_GUARDA = threading.Lock()


def _turno() -> int:
    with _TURNOS_GUARDA:
        return next(_TURNOS)


def _superado(session_id: str, turno: int) -> bool:
    """¿Ya escribió un guardado o un borrado que entró después que este?"""
    return turno < _ESCRITO.get(session_id, 0)


def _apuntar(session_id: str, turno: int) -> None:
    _ESCRITO[session_id] = max(turno, _ESCRITO.get(session_id, 0))


def _comprobar(session_id: str) -> None:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")


def _pos(p) -> Position3D:
    return Position3D(x=p[0], y=p[1], z=p[2])


def _diametro_del_modelo(req: PortPlanRequest) -> float | None:
    """El ancho mayor de la punta del modelo elegido, o None para medir con el cilindro.

    None también si el modelo ya no está en la carpeta, no cumple la convención
    o no se pudo medir su punta: entonces se mide con el diámetro tecleado,
    como sin modelo.
    """
    if not req.model_id:
        return None
    from services import puerto_modelos
    modelo = puerto_modelos.buscar(req.model_id)
    if modelo is None or not modelo.valido or not modelo.punta_exterior_mm:
        return None
    return float(modelo.punta_exterior_mm[0])


def _plan_puerto(req: PortPlanRequest) -> PlanPuerto:
    return PlanPuerto(
        a=(req.a.x, req.a.y, req.a.z), b=(req.b.x, req.b.y, req.b.z),
        distancia_acople_mm=req.dock_distance_mm, origen_acople=req.dock_source,
        diametro_interior_mm=req.inner_diameter_mm, pared_mm=req.wall_mm,
        diametro_exterior_modelo_mm=_diametro_del_modelo(req),
    )


def _volumen(session_id: str):
    """(volumen (z, y, x), espaciado (x, y, z) en mm), o (None, None) si no hay.

    El meta del servicio de volumen trae el espaciado como (z, y, x), igual que
    la forma; las cuentas del puerto lo piden en el orden de las coordenadas.
    """
    try:
        from services.mpr import _get_volume, ensure_volume_cached
        meta = ensure_volume_cached(session_id)
        volumen = _get_volume(session_id)
        sz, sy, sx = (float(s) for s in meta["spacing"])
        return volumen, (sx, sy, sz)
    except Exception as exc:  # noqa: BLE001 — sin volumen se calcula lo demás
        logger.info("Volume not available for the port: %s", exc)
        return None, None


def _malla(session_id: str):
    vtp = session_subdir(session_id, "meshes") / "vessel_tree.vtp"
    if not vtp.exists():
        return None
    try:
        return read_vtp(vtp)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Port assessment skipped, mesh unreadable: %s", exc)
        return None


def _hay_malla(session_id: str) -> bool:
    return (session_subdir(session_id, "meshes") / "vessel_tree.vtp").exists()


def _proponer(session_id: str, plan: PlanPuerto, volumen, espaciado):
    medidas = calculo.medir(plan)
    modalidad = read_state(session_id, "dicom.modality", "")
    return calculo.proponer_acople(volumen, espaciado, plan.a, medidas.eje, modalidad,
                                   profundidad_mm=medidas.profundidad_mm)


def _resultado(session_id: str, plan: PlanPuerto, espaciado) -> PortResultOut:
    medidas = calculo.medir(plan)
    vasos = calculo.evaluar_vasos(_malla(session_id), plan)
    return PortResultOut(
        depth_mm=medidas.profundidad_mm,
        dock_to_mouth_mm=medidas.acople_a_boca_mm,
        outer_diameter_mm=medidas.diametro_exterior_mm,
        axis=_pos(medidas.eje),
        c=_pos(medidas.c) if medidas.c is not None else None,
        vessels_evaluated=vasos.evaluado,
        vessels_reason=vasos.motivo,
        min_clearance_mm=vasos.separacion_min_mm,
        clearance_point=_pos(vasos.punto) if vasos.punto is not None else None,
        clearance_depth_mm=vasos.profundidad_mm,
        clearance_state=vasos.estado,
        mesh_resolution_mm=vasos.resolucion_malla_mm,
        crossed=[PortVesselOut(depth_mm=v.profundidad_mm, calibre_mm=v.calibre_mm,
                               vertices=v.vertices) for v in vasos.atravesados],
        voxel_mm=list(espaciado) if espaciado is not None else None,
        computed_at=datetime.now(UTC).isoformat(),
    )


def _revision(session_id: str) -> int:
    try:
        return int(read_state(session_id, REVISION_KEY, "0") or 0)
    except ValueError:
        return 0


def _estado(session_id: str) -> PortState:
    # Cuatro lecturas del mismo fichero: bajo el cerrojo con el que se escribe,
    # para no juntar el plan de un guardado con el resultado de otro.
    with cerrojo_de_sesion(session_id, _HOJA):
        crudo = read_state(session_id, PLAN_KEY, "")
        crudo_res = read_state(session_id, RESULT_KEY, "")
        revision = _revision(session_id)
        nota = read_state(session_id, NOTE_KEY, "")
    plan = PortPlanRequest.model_validate_json(crudo) if crudo else None
    result = PortResultOut.model_validate_json(crudo_res) if crudo_res else None
    return PortState(
        plan=plan, revision=revision if plan else 0, result=result,
        stale=plan is not None and result is None and _hay_malla(session_id),
        dock_note=nota if plan else "",
    )


def stored_port(session_id: str) -> dict | None:
    """El puerto guardado (plan, revisión, resultado) tal como lo da la API, para restaurar."""
    estado = _estado(session_id)
    return estado.model_dump(mode="json") if estado.plan is not None else None


def clear_port_result(session_id: str) -> None:
    """Descarta la medida (la malla cambió); el plan se queda: es del cirujano.

    Se llama con la malla nueva ya escrita: un guardado que entre después la
    lee; uno que entró antes no se sabe cuál leyó, y su medida no se guarda.
    """
    turno = _turno()
    with cerrojo_de_sesion(session_id, _HOJA):
        # La marca antes de escribir: si el fichero no se deja escribir, el
        # guardado en vuelo tampoco debe dejar su medida.
        _MEDIDA_DESCARTADA[session_id] = max(turno, _MEDIDA_DESCARTADA.get(session_id, 0))
        write_states(session_id, {RESULT_KEY: ""})


def _quitar(session_id: str, turno: int, *, respetar_posteriores: bool = False) -> tuple[bool, int]:
    """Quita el plan y su medida. Devuelve si quitó un plan y la revisión que tenía.

    Con `respetar_posteriores` (el «Quitar» del panel) no borra lo que escribió
    un guardado que entró después: ese plan es más nuevo que la orden de quitar.
    Cambiar de serie quita siempre, porque los puntos son de otro volumen.
    """
    with cerrojo_de_sesion(session_id, _HOJA):
        if respetar_posteriores and _superado(session_id, turno):
            return False, _revision(session_id)
        habia_plan = read_state(session_id, PLAN_KEY, "") != ""
        revision = _revision(session_id)
        # La revisión NO se reinicia: va en el código de la ficha, y tras quitar un
        # plan y guardar otro no puede repetirse «r1» para un plan distinto. Sin plan
        # el GET sigue diciendo 0 (ver `_estado`); el siguiente guardado continúa la cuenta.
        _apuntar(session_id, turno)   # antes de escribir, como en `clear_port_result`
        write_states(session_id, {PLAN_KEY: "", RESULT_KEY: "", NOTE_KEY: ""})
    return habia_plan, revision


def clear_port(session_id: str) -> None:
    """Quita el plan (la serie cambió: A y B eran puntos de otro volumen)."""
    _quitar(session_id, _turno())


SERIE_KEY = "dicom.series_id"
MENSAJE_OTRA_SERIE = ("El puerto se marcó sobre otra serie: la sesión ya está en otra. "
                      "Marca A y B de nuevo sobre la serie abierta.")


def _otra_serie(session_id: str, serie: str | None) -> bool:
    """¿La petición trae una serie y no es la de la sesión? Sin serie no se comprueba."""
    return serie is not None and (read_state(session_id, SERIE_KEY, "") or "") != serie


def _se_mide_lo_mismo(guardado: PortPlanRequest, req: PortPlanRequest) -> bool:
    """¿Los dos planes dan la misma medida? Es decir: mismos A, B, acople y diámetros.

    El giro no entra, y el modelo solo por el ancho de su punta, que es con lo
    que se mide: pasar a un modelo de otra punta vuelve a medir. Con el acople
    sobre el hueso la distancia la pone el servidor en cada guardado, y la que
    trae la petición no cuenta (el navegador la manda vacía).
    """
    if guardado.dock_source != req.dock_source:
        return False
    campos = ["a", "b", "inner_diameter_mm", "wall_mm"]
    if req.dock_source == "manual":
        campos.append("dock_distance_mm")
    return (all(getattr(guardado, c) == getattr(req, c) for c in campos)
            and _diametro_del_modelo(guardado) == _diametro_del_modelo(req))


def _guardar_sin_medir(session_id: str, req: PortPlanRequest, turno: int) -> PortState | None:
    """Si del plan guardado solo cambian el modelo o el giro, los guarda y deja la medida.

    Medir otra vez tardaría lo que tarde la malla para dar el mismo número, y
    mientras tanto el panel enseñaría la medida como pendiente por girar la
    pieza. Devuelve None cuando hay que medir: no hay plan o no hay medida,
    cambió algo que sí se mide, o no cambió nada (guardar el mismo plan otra
    vez es la manera de pedir la medida de nuevo).

    Todo bajo `_HOJA`, de una vez: la medida que se deja es la que hay en ese
    momento. Si la malla cambia después, `clear_port_result` la quita como a
    cualquier otra; si cambió antes, ya no hay medida que dejar y se mide.
    """
    with cerrojo_de_sesion(session_id, _HOJA):
        if _superado(session_id, turno):
            return _estado(session_id)
        crudo = read_state(session_id, PLAN_KEY, "")
        if not crudo or not read_state(session_id, RESULT_KEY, ""):
            return None
        # Entró antes de que la malla cambiara: su medida no se guarda (ver arriba),
        # tampoco la que encuentre escrita.
        if turno <= _MEDIDA_DESCARTADA.get(session_id, 0):
            return None
        guardado = PortPlanRequest.model_validate_json(crudo)
        if not _se_mide_lo_mismo(guardado, req):
            return None
        if (guardado.model_id, guardado.roll_deg) == (req.model_id, req.roll_deg):
            return None
        # Sobre el plan guardado, no sobre la petición: con el acople del hueso
        # la distancia buena es la que el servidor propuso al medir.
        nuevo = guardado.model_copy(update={"model_id": req.model_id, "roll_deg": req.roll_deg})
        # La ficha nombra el modelo y el giro: es otra revisión.
        write_states(session_id, {PLAN_KEY: nuevo.model_dump_json(),
                                  REVISION_KEY: str(_revision(session_id) + 1)})
        _apuntar(session_id, turno)
        return _estado(session_id)


def _guardar(session_id: str, req: PortPlanRequest, turno: int) -> PortState:
    """Mide y guarda el plan; plan, resultado y revisión salen del mismo guardado.

    Un guardado de A y B marcados sobre otra serie es un 409, al entrar y al
    escribir. Los turnos ya paran al que entró antes del cambio de serie, pero
    no al que el navegador mandó antes y llegó después: ese entra con turno
    nuevo y escribía los puntos del volumen anterior sobre el nuevo.
    """
    serie = req.series_id
    req = req.model_copy(update={"series_id": None})
    with cerrojo_de_sesion(session_id, _RECURSO):
        if _superado(session_id, turno):
            return _estado(session_id)
        if _otra_serie(session_id, serie):
            raise HTTPException(status_code=409, detail=MENSAJE_OTRA_SERIE)
        sin_medir = _guardar_sin_medir(session_id, req, turno)
        if sin_medir is not None:
            return sin_medir
        volumen, espaciado = _volumen(session_id)
        nota = ""
        try:
            if req.dock_source == "hueso":
                # La propuesta se rehace en cada guardado: si A, B o el volumen
                # cambiaron, el acople cambia con ellos.
                propuesta = _proponer(session_id, _plan_puerto(req), volumen, espaciado)
                req = req.model_copy(update={"dock_distance_mm": propuesta.distancia_mm})
                nota = propuesta.motivo
            resultado = _resultado(session_id, _plan_puerto(req), espaciado)
        except PlanInvalido as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

        with cerrojo_de_sesion(session_id, _HOJA):
            # Medir tarda; mientras, pudo cambiar la serie o la malla (ver arriba).
            if _superado(session_id, turno):
                return _estado(session_id)
            # La serie se escribe antes de quitar el plan (`routers/upload.py`):
            # entre las dos cosas el turno aún no lo para, la serie sí.
            if _otra_serie(session_id, serie):
                raise HTTPException(status_code=409, detail=MENSAJE_OTRA_SERIE)
            medida_vigente = turno > _MEDIDA_DESCARTADA.get(session_id, 0)
            nuevo = req.model_dump_json()
            revision = _revision(session_id)
            # Se comparan los planes, no su texto: uno guardado antes de que
            # hubiera modelo y giro no los lleva escritos y es el mismo plan.
            anterior = read_state(session_id, PLAN_KEY, "")
            if not anterior or PortPlanRequest.model_validate_json(anterior) != req:
                revision += 1
            write_states(session_id, {
                PLAN_KEY: nuevo,
                RESULT_KEY: resultado.model_dump_json() if medida_vigente else "",
                REVISION_KEY: str(revision), NOTE_KEY: nota,
            })
            _apuntar(session_id, turno)
            return _estado(session_id)


@router.post("/{session_id}", response_model=PortState, summary="Guardar el puerto tubular y medirlo")
def set_port(session_id: str, req: PortPlanRequest) -> PortState:
    turno = _turno()
    _comprobar(session_id)
    return _guardar(session_id, req, turno)


@router.get("/{session_id}", response_model=PortState, summary="El puerto tubular guardado")
def get_port(session_id: str) -> PortState:
    _comprobar(session_id)
    return _estado(session_id)


def _auditar(db: Session, user: User | None, session_id: str, accion: str, detalle: dict) -> None:
    pid = session_patient_id(db, session_id)
    paciente = db.get(Patient, pid) if pid is not None else None
    audit_append(accion, {"session_id": session_id, **detalle},
                 username=getattr(user, "username", "") or "", **audit_patient(paciente))


@router.delete("/{session_id}", response_model=PortState, summary="Quitar el puerto tubular")
def delete_port(
    session_id: str,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> PortState:
    turno = _turno()
    _comprobar(session_id)
    habia_plan, revision = _quitar(session_id, turno, respetar_posteriores=True)
    if habia_plan:
        _auditar(db, current_user, session_id, ACT_PORT_PLAN_DELETED, {"revision": revision})
    return _estado(session_id)


def _geometria_de_serie(session_id: str):
    """Afín malla→LPS de la serie, o None si no se puede obtener (sin DICOM, sin espaciado)."""
    try:
        from services.followup import mesh_to_patient
        sz = float(read_state(session_id, "dicom.spacing_z", "") or 0)
        if sz <= 0:
            return None
        return mesh_to_patient(session_dir(session_id) / "dicom",
                               read_state(session_id, "dicom.series_id", ""), sz)
    except Exception as exc:  # noqa: BLE001 — la ficha sale igual, sin LPS
        logger.info("Port sheet without series geometry: %s", exc)
        return None


def _vasos_guardados(resultado: PortResultOut | None) -> ResultadoVasos:
    if resultado is None:
        return ResultadoVasos(evaluado=False, motivo="la medida se descartó al cambiar la malla")
    xyz = lambda p: (p.x, p.y, p.z) if p is not None else None
    return ResultadoVasos(
        evaluado=resultado.vessels_evaluated, motivo=resultado.vessels_reason,
        separacion_min_mm=resultado.min_clearance_mm, punto=xyz(resultado.clearance_point),
        profundidad_mm=resultado.clearance_depth_mm, estado=resultado.clearance_state,
        resolucion_malla_mm=resultado.mesh_resolution_mm,
        atravesados=tuple(VasoAtravesado(v.depth_mm, v.calibre_mm, v.vertices)
                          for v in resultado.crossed))


def _modelo_de_la_ficha(plan: PortPlanRequest) -> str | None:
    """El nombre del modelo del plan, si sigue en el catálogo y su malla se sirve.

    Si ya no está, o no cumple la convención, el navegador pinta el genérico:
    la ficha no nombra una pieza que no se ha visto.
    """
    if not plan.model_id:
        return None
    try:
        modelo = puerto_modelos.buscar(plan.model_id)
    except Exception as exc:  # noqa: BLE001 — la ficha sale igual, sin la línea del modelo
        logger.warning("Port sheet without model name: %s", exc)
        return None
    return modelo.nombre if modelo is not None and modelo.valido else None


@router.get("/{session_id}/ficha", summary="Ficha dimensional del puerto tubular en PDF")
def get_ficha(
    session_id: str,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> FileResponse:
    _comprobar(session_id)
    estado = _estado(session_id)
    if estado.plan is None:
        raise HTTPException(status_code=404, detail="No hay un puerto tubular guardado en esta sesión: colócalo antes de generar la ficha.")
    plan = _plan_puerto(estado.plan)
    try:
        medidas = calculo.medir(plan)
    except PlanInvalido as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    espaciado = tuple(estado.result.voxel_mm) if estado.result and estado.result.voxel_mm else None
    if espaciado is None:
        try:
            espaciado = tuple(float(read_state(session_id, f"dicom.spacing_{k}", "") or 0) for k in "xyz")
        except ValueError:
            espaciado = None
        if espaciado is not None and not all(espaciado):
            espaciado = None
    datos = datos_de_ficha(
        session_id, estado.revision, plan, medidas, _vasos_guardados(estado.result),
        serie_uid=read_state(session_id, "dicom.series_id", ""),
        modalidad=read_state(session_id, "dicom.modality", ""),
        espaciado=espaciado, a_paciente=_geometria_de_serie(session_id),
        modelo=_modelo_de_la_ficha(estado.plan), giro_deg=estado.plan.roll_deg)
    try:
        salida = render_ficha(datos, session_subdir(session_id, "reports") / "puerto_ficha.pdf")
    except Exception as exc:
        logger.exception("Port sheet generation failed")
        raise HTTPException(status_code=500, detail=mensaje_error("No se pudo generar la ficha del puerto tubular", exc))
    _auditar(db, current_user, session_id, ACT_PORT_SHEET_GENERATED,
             {"code": datos["codigo"], "revision": estado.revision})
    return FileResponse(salida, media_type="application/pdf", filename=f"{datos['codigo']}.pdf")


@router.post("/{session_id}/proponer-acople", response_model=DockProposalOut,
             summary="Distancia A→C donde el eje sale del hueso")
def proponer_acople(session_id: str, req: PortPlanRequest) -> DockProposalOut:
    _comprobar(session_id)
    volumen, espaciado = _volumen(session_id)
    try:
        propuesta = _proponer(session_id, _plan_puerto(req), volumen, espaciado)
    except PlanInvalido as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return DockProposalOut(distance_mm=propuesta.distancia_mm, reason=propuesta.motivo)



# --- El puerto a medida de un glioma (services/puerto_a_medida.py) -----------

@router.post("/{session_id}/a-medida", response_model=PortTailorOut,
             summary="Ajustar el puerto al tumor: boca sobre él, sección y giro")
def ajustar_al_tumor(session_id: str, req: PortTailorRequest) -> PortTailorOut:
    """La boca apoyada en la superficie del tumor sobre el eje, la sección más pequeña
    que abarque su ancho visto desde el tubo y el giro del óvalo. No guarda: el panel
    aplica la propuesta y la guarda como cualquier cambio."""
    import json

    from services import puerto_a_medida as medida

    _comprobar(session_id)
    meshes = session_subdir(session_id, "meshes")
    malla, ficha = meshes / "tumor.vtp", meshes / "tumor.json"
    if not malla.exists() or not ficha.exists():
        raise HTTPException(status_code=409, detail="Carga antes el tumor marcado (DICOM SEG).")
    centro = json.loads(ficha.read_text(encoding="utf-8"))["centro"]
    b = (req.b.x, req.b.y, req.b.z) if req.b is not None else None
    try:
        p = medida.proponer((req.a.x, req.a.y, req.a.z), b, read_vtp(malla), centro, puerto_modelos.listar())
    except medida.SinTumor as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return PortTailorOut(
        b=Position3D(x=p.b[0], y=p.b[1], z=p.b[2]), depth_mm=p.profundidad_mm,
        tumor_width_mm=list(p.ancho_tumor_mm), model_id=p.model_id,
        section_mm=list(p.seccion_mm) if p.seccion_mm else None, roll_deg=p.giro_deg,
        covers=p.abarca, warnings=p.avisos,
    )


def _pieza(session_id: str) -> tuple[bytes, bytes, str]:
    _comprobar(session_id)
    estado = _estado(session_id)
    if estado.plan is None or not estado.plan.model_id:
        raise HTTPException(status_code=409, detail="Elige antes un modelo del puerto y marca A y B.")
    try:
        profundidad = calculo.medir(_plan_puerto(estado.plan)).profundidad_mm
        stl, vtp = puerto_modelos.pieza_estirada(estado.plan.model_id, profundidad)
    except (PlanInvalido, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except puerto_modelos.ModeloNoEncontrado as exc:
        raise HTTPException(status_code=409, detail="El modelo elegido ya no está en el servidor.") from exc
    return stl, vtp, f"puerto_a_medida_{profundidad:.1f}mm"


@router.get("/{session_id}/pieza.stl", summary="La pieza a medida (tubo estirado), STL para el taller")
def pieza_stl(session_id: str) -> Response:
    stl, _vtp, nombre = _pieza(session_id)
    return Response(stl, media_type="model/stl",
                    headers={"Content-Disposition": f'attachment; filename="{nombre}.stl"'})


@router.get("/{session_id}/pieza.vtp", summary="La pieza a medida en el marco del visor (VTP)")
def pieza_vtp(session_id: str) -> Response:
    _stl, vtp, _nombre = _pieza(session_id)
    return Response(vtp, media_type="application/octet-stream")
