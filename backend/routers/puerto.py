"""Puerto tubular: guardar el plan en la sesión y medirlo.

POST   /api/port/{session_id}                  guarda el plan y lo mide
GET    /api/port/{session_id}                  el plan, su resultado y la revisión
DELETE /api/port/{session_id}                  lo quita
POST   /api/port/{session_id}/proponer-acople  distancia A→C donde el eje sale del hueso

Vive en el estado de la sesión con claves `port.*`, que no están en
`_PLAN_PREFIXES` del informe: guardar un puerto no desactualiza ningún PDF.
Las cuentas son las de `services/puerto.py`; aquí solo se juntan con la malla
y el volumen de la sesión. Sin malla o sin volumen se responde con lo que sí se
puede calcular, nunca con un error.
"""
from __future__ import annotations

import logging
from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException

from models.detection import Position3D
from models.puerto import (DockProposalOut, PortPlanRequest, PortResultOut,
                           PortState, PortVesselOut)
from services import puerto as calculo
from services.puerto import PlanInvalido, PlanPuerto
from services.segmentation import read_vtp
from services.sessions import read_state, session_exists, session_subdir, write_states

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/port", tags=["port"])

PLAN_KEY = "port.plan_json"
RESULT_KEY = "port.result_json"
REVISION_KEY = "port.revision"
NOTE_KEY = "port.dock_note"


def _comprobar(session_id: str) -> None:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")


def _pos(p) -> Position3D:
    return Position3D(x=p[0], y=p[1], z=p[2])


def _plan_puerto(req: PortPlanRequest) -> PlanPuerto:
    return PlanPuerto(
        a=(req.a.x, req.a.y, req.a.z), b=(req.b.x, req.b.y, req.b.z),
        distancia_acople_mm=req.dock_distance_mm, origen_acople=req.dock_source,
        diametro_interior_mm=req.inner_diameter_mm, pared_mm=req.wall_mm,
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
    eje = calculo.medir(plan).eje
    modalidad = read_state(session_id, "dicom.modality", "")
    return calculo.proponer_acople(volumen, espaciado, plan.a, eje, modalidad)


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
    crudo = read_state(session_id, PLAN_KEY, "")
    plan = PortPlanRequest.model_validate_json(crudo) if crudo else None
    crudo_res = read_state(session_id, RESULT_KEY, "")
    result = PortResultOut.model_validate_json(crudo_res) if crudo_res else None
    return PortState(
        plan=plan, revision=_revision(session_id) if plan else 0, result=result,
        stale=plan is not None and result is None and _hay_malla(session_id),
        dock_note=read_state(session_id, NOTE_KEY, "") if plan else "",
    )


def stored_port(session_id: str) -> dict | None:
    """El puerto guardado (plan, revisión, resultado) tal como lo da la API, para restaurar."""
    estado = _estado(session_id)
    return estado.model_dump(mode="json") if estado.plan is not None else None


def clear_port_result(session_id: str) -> None:
    """Descarta la medida (la malla cambió); el plan se queda: es del cirujano."""
    write_states(session_id, {RESULT_KEY: ""})


def clear_port(session_id: str) -> None:
    write_states(session_id, {PLAN_KEY: "", RESULT_KEY: "", REVISION_KEY: "0", NOTE_KEY: ""})


@router.post("/{session_id}", response_model=PortState, summary="Guardar el puerto tubular y medirlo")
def set_port(session_id: str, req: PortPlanRequest) -> PortState:
    _comprobar(session_id)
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

    nuevo = req.model_dump_json()
    revision = _revision(session_id)
    if nuevo != read_state(session_id, PLAN_KEY, ""):
        revision += 1
    write_states(session_id, {
        PLAN_KEY: nuevo, RESULT_KEY: resultado.model_dump_json(),
        REVISION_KEY: str(revision), NOTE_KEY: nota,
    })
    return _estado(session_id)


@router.get("/{session_id}", response_model=PortState, summary="El puerto tubular guardado")
def get_port(session_id: str) -> PortState:
    _comprobar(session_id)
    return _estado(session_id)


@router.delete("/{session_id}", response_model=PortState, summary="Quitar el puerto tubular")
def delete_port(session_id: str) -> PortState:
    _comprobar(session_id)
    clear_port(session_id)
    return _estado(session_id)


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
