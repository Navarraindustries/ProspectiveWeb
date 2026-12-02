"""Session save / restore router — real SQLite persistence (Session D)."""
from __future__ import annotations

import asyncio
import json
import re
import logging
import math
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import update
from sqlalchemy.orm import Session

from models import (
    SessionSaveRequest, SessionSaveResult, SessionRestoreResult, SessionListItem,
    CalidadEstudio, SeriesInfo, SpacingXYZ, ReportUrls, SavedSessionDeleted, SavedSessionRenameIn, UrgenciaItem,
)
from services.database import get_db
from services.isolated import CalculoCaido, run_isolated
from services.access import ORIGIN_KEY, can_open_unassigned, can_share_patient, own_patient_ids, require_patient, session_row
from services.audit import (ACT_SAVED_SESSION_DELETED, ACT_SAVED_SESSION_RENAMED,
                            ACT_SESSION_SAVED,
                            audit_append, audit_patient)
from services.auth_service import get_current_user
from services.db_models import ImagingStudy, LesionConfirmation, PlanningSession, Patient, Study, User
from services.sessions import (
    session_exists, session_subdir, read_state, write_state, create_session,
    snapshot_session, rehydrate_session, has_saved_session, mesh_url as mesh_url_for,
    set_session_owner, session_owner, delete_session,
    delete_saved_session, session_lineage, LINEAGE_KEY, record_repoint, session_ttl_hours,
    saved_session_size, size_of_row, live_sessions_from, purge_saved_session,
    live_session_expires_at, session_dir, saved_session_dir, _read_state_map,
)
from services.errores import mensaje_error
from services.informe_corto import REF_KEY, referencia

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/sessions", tags=["sessions"])


# ── Helpers ────────────────────────────────────────────────────────────────── #

def _session_dir_size_kb(session_id: str) -> float:
    """Return total size of the session directory in KB (best-effort)."""
    try:
        base = session_subdir(session_id, "").parent
        total = sum(f.stat().st_size for f in base.rglob("*") if f.is_file())
        return round(total / 1024, 1)
    except Exception:
        return 0.0


def _read_float(session_id: str, key: str) -> float | None:
    raw = read_state(session_id, key, "")
    if not raw:
        return None
    try:
        return float(raw)
    except ValueError:
        return None


def _read_morpho(session_id: str) -> dict:
    """Read morphometry values from session state for snapshotting."""
    return {
        "max_diameter_mm":    _read_float(session_id, "morpho.max_diameter_mm"),
        "neck_mm":            _read_float(session_id, "morpho.neck_mm"),
        "dome_height_mm":     _read_float(session_id, "morpho.dome_height_mm"),
        "volume_mm3":         _read_float(session_id, "morpho.volume_mm3"),
        "ar":                 _read_float(session_id, "morpho.ar"),
        "dnr":                _read_float(session_id, "morpho.dnr"),
        "bf":                 _read_float(session_id, "morpho.bf"),
        "ui":                 _read_float(session_id, "morpho.ui"),
        "rupture_risk_label": read_state(session_id, "morpho.rupture_risk", "") or None,
        "seg_n_vertices":     None,
        "seg_n_faces":        None,
        "dicom_modality":     read_state(session_id, "dicom.modality", "") or None,
    }


#: Antes de la Tarea 17 la carga guardaba como descripción «Serie <UID>» cuando
#: la serie no traía SeriesDescription. Las sesiones guardadas entonces (las del
#: Caso 3 en disco) devolvían ese UID al reanudar.
_UID_COMO_DESCRIPCION = re.compile(r"^Serie \d+(\.\d+)+$")


def _restored_description(raw: str | None) -> str:
    """La descripción de la serie como la mostraría hoy la carga.

    Una descripción con forma de UID es la antigua de relleno: se muestra
    «Sin descripción», el mismo texto que da la carga de una serie sin ella.
    """
    desc = (raw or "").strip()
    if _UID_COMO_DESCRIPCION.match(desc):
        return "Sin descripción"
    return desc or "Serie restaurada"


def _restored_series(session_id: str) -> "SeriesInfo | None":
    """Rebuild the series card from the rehydrated volume cache.

    Restoring copies `_volume.npy` + its meta, so everything the upload step
    displays is already on disk — it just was never sent back, which made a
    resumed session look like nothing had been loaded.
    """
    from services.mpr import _cache_paths

    _npy, meta_path = _cache_paths(session_id)
    if not meta_path.exists():
        return None
    try:
        meta = json.loads(meta_path.read_text())
        sz, sy, sx = meta["spacing"]
        z, y, x = meta["shape"]
        return SeriesInfo(
            size_mb=round(z * y * x * 4 / (1024 * 1024), 1),   # float32 volume
            session_id=session_id,
            series_id=read_state(session_id, "dicom.series_id", "") or "",
            description=_restored_description(read_state(session_id, "dicom.description", "")),
            modality=meta.get("modality") or read_state(session_id, "dicom.modality", "") or "",
            slices=int(meta["shape"][0]),
            spacing=SpacingXYZ(x=float(sx), y=float(sy), z=float(sz)),
            window_center=float(meta.get("wc", 0.0)),
            window_width=float(meta.get("ww", 0.0)),
            is_projection=read_state(session_id, "dicom.is_projection", "0") == "1",
            acquisition_date=read_state(session_id, "dicom.acquisition_date", "") or "",
            acquisition_time=read_state(session_id, "dicom.acquisition_time", "") or "",
            calidad=_restored_calidad(session_id),
            session_ttl_hours=session_ttl_hours(),
        )
    except (KeyError, ValueError, TypeError):
        logger.warning("No se pudo reconstruir la serie de la sesión %s", session_id)
        return None


def _restored_calidad(session_id: str) -> "CalidadEstudio | None":
    """La calidad que se calculó al cargar; las sesiones de antes no la tienen."""
    raw = read_state(session_id, "dicom.calidad", "") or ""
    if not raw:
        return None
    try:
        return CalidadEstudio.model_validate_json(raw)
    except ValueError:
        return None


def _case_label(case) -> str:
    """Short label for a clinical case — diagnosis first, as the UI shows it."""
    if case is None:
        return ""
    return (case.dx_principal or case.description or f"Caso {case.id}").strip()


def _restore_state(session_id: str, ps: PlanningSession) -> None:
    """Write DB-stored morphometry back into the (new) session state."""
    fields = {
        "morpho.max_diameter_mm": ps.max_diameter_mm,
        "morpho.neck_mm":         ps.neck_mm,
        "morpho.dome_height_mm":  ps.dome_height_mm,
        "morpho.volume_mm3":      ps.volume_mm3,
        "morpho.ar":              ps.ar,
        "morpho.dnr":             ps.dnr,
        "morpho.bf":              ps.bf,
        "morpho.ui":              ps.ui,
        "morpho.rupture_risk":    ps.rupture_risk_label,
        "dicom.modality":         ps.dicom_modality,
    }
    for key, val in fields.items():
        if val is not None:
            write_state(session_id, key, str(val))


# ── POST /sessions/save ────────────────────────────────────────────────────── #

def _exigir_mismo_paciente(db: Session, user: User | None, req: SessionSaveRequest,
                           fila: PlanningSession | None) -> None:
    """Lo que se guarda cuelga de UN paciente, que este usuario ve.

    Se comprobaba solo el paciente que llegaba en la petición: con el caso o el
    estudio de otro se escribía un plan en el estudio ajeno y se leía la
    identidad de su caso; y cambiando el paciente se pasaba la fila a otro sin
    el permiso que pide «Cambiar de paciente o caso».
    """
    actual = fila.patient_id if fila is not None else None
    if req.patient_id is not None and actual is not None and req.patient_id != actual:
        raise HTTPException(
            status_code=409,
            detail="Esta sesión es de otro paciente. Para pasarla a este, usa «Cambiar de paciente o caso».",
        )
    paciente = req.patient_id if req.patient_id is not None else actual
    for modelo, valor, que in ((Study, req.study_id, "El caso"), (ImagingStudy, req.imaging_study_id, "El estudio")):
        if valor is None:
            continue
        obj = db.get(modelo, int(valor))
        if obj is None:
            raise HTTPException(status_code=404, detail=f"{que} {valor} no existe.")
        require_patient(db, user, obj.patient_id)
        if paciente is not None and obj.patient_id != paciente:
            raise HTTPException(status_code=409, detail=f"{que} {valor} es de otro paciente.")


#: Clave del estado donde el primer guardado apunta cuándo se abrió la urgencia.
ABIERTA_EN_KEY = "urgencia.abierta_en"


def _abierta_en(raw: str | None, respaldo: datetime) -> datetime:
    """La hora de apertura guardada; las urgencias de antes de guardarla (o con
    un valor ilegible) usan la del primer guardado."""
    try:
        return datetime.fromisoformat(raw) if raw else respaldo
    except ValueError:
        return respaldo


@router.post(
    "/save",
    response_model=SessionSaveResult,
    summary="Save current session state to database",
    description=(
        "Persists the session's morphometry snapshot and metadata to the database. "
        "Subsequent calls update the same record (upsert on session_id). "
        "A session resumed from a saved one updates that saved record "
        "(it takes the new session_id) unless `overwrite_origin` is false. "
        "Optionally links the session to a patient and/or study record."
    ),
)
def save_session(
    req:          SessionSaveRequest,
    db:           Annotated[Session,    Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> SessionSaveResult:
    if not session_exists(req.session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{req.session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    require_patient(db, current_user, req.patient_id)

    # Reanudar da a la sesión viva un id nuevo, y guardar por ese id dejaba una
    # fila más en «Sesiones guardadas» en cada reanudar-y-guardar (seis casi
    # iguales en la ficha del paciente de prueba). Quien pulsa «Guardar
    # progreso» espera actualizar la sesión que abrió: si la viva todavía no
    # tiene fila propia y salió de una guardada, se guarda sobre esa.
    ps = db.query(PlanningSession).filter_by(session_id=req.session_id).first()
    origen_id = ""
    origen_ps: PlanningSession | None = None
    if ps is None and req.overwrite_origin:
        # session_row sigue el rastro si una hermana (otra pestaña reanudada de
        # la misma guardada) ya guardó y la fila tomó su id.
        origen_ps = session_row(db, req.session_id)
        if origen_ps is not None and origen_ps.session_id != req.session_id:
            origen_id = origen_ps.session_id
        else:
            origen_ps = None
    if origen_ps is not None:
        # Se va a escribir sobre esa fila: tiene que ser de un paciente que
        # esta persona ve, no basta con conocer el id de la sesión viva.
        require_patient(db, current_user, origen_ps.patient_id)
        # El snapshot de origen se borra al final; su linaje (de dónde venía)
        # se apunta aquí para que viaje en el snapshot nuevo y los pedidos de
        # clip colgados de sesiones anteriores se sigan encontrando.
        write_state(req.session_id, LINEAGE_KEY, ",".join(sorted(session_lineage(origen_id))))

    _exigir_mismo_paciente(db, current_user, req, ps or origen_ps)

    morpho      = _read_morpho(req.session_id)
    # La hora de apertura de una urgencia se escribe una vez, en el primer
    # guardado, y viaja en el snapshot: nunca se pisa.
    if req.urgencia and req.urgencia_abierta_en is not None and not read_state(
            req.session_id, ABIERTA_EN_KEY, ""):
        abierta = req.urgencia_abierta_en
        if abierta.tzinfo is not None:
            abierta = abierta.astimezone(timezone.utc).replace(tzinfo=None)
        write_state(req.session_id, ABIERTA_EN_KEY, abierta.isoformat())
    # Y su referencia (la del informe corto, la cabecera y la lista), igual: una
    # vez y en el snapshot. «Abrir» da a la sesión viva un id nuevo y guardar
    # sobre el origen pasa la fila a ese id; la referencia no se mueve. Sin ella
    # (una urgencia de antes), la del id de su fila, el que ya se imprimía.
    # Cuenta también un guardado sin la marca («Guardar progreso» del flujo
    # completo) de una fila que ya es urgencia.
    fila = ps or origen_ps
    if ((req.urgencia or (fila is not None and fila.urgencia))
            and not read_state(req.session_id, REF_KEY, "")):
        write_state(req.session_id, REF_KEY,
                    referencia(None, fila.session_id if fila is not None else req.session_id))
    # Snapshot the whole session dir (volume + meshes + state) into the durable
    # store so it survives the TTL purge and can be rehydrated on resume.
    try:
        file_size = snapshot_session(req.session_id)
    except Exception as exc:  # noqa: BLE001
        logger.exception("Session snapshot failed")
        raise HTTPException(status_code=500, detail=mensaje_error(f"No se pudo guardar la sesión", exc))
    now         = datetime.now(timezone.utc)

    # Upsert: update existing record, take over the origin's, or create a new one
    if ps is None and origen_ps is not None:
        ps = origen_ps
        ps.session_id = req.session_id
        # Sin estudio adjunto, la lesión confirmada se busca por el id de la
        # sesión (seguimiento, verdad de referencia): acompaña a la fila.
        (db.query(LesionConfirmation)
           .filter(LesionConfirmation.session_id == origen_id)
           .update({"session_id": req.session_id}, synchronize_session=False))
    elif ps is None:
        ps = PlanningSession(session_id=req.session_id, created_at=now)
        db.add(ps)

    # El nombre puesto a mano es trabajo del usuario: la etiqueta automática
    # («<nombre> · <paso>») solo rellena cuando nadie eligió una.
    ps.label                = ps.label if ps.label_custom else (req.label or ps.label)
    ps.current_step         = req.current_step
    ps.study_id             = req.study_id   if req.study_id   is not None else ps.study_id
    ps.patient_id           = req.patient_id if req.patient_id is not None else ps.patient_id
    ps.imaging_study_id     = (req.imaging_study_id if req.imaging_study_id is not None
                               else ps.imaging_study_id)
    ps.max_diameter_mm      = morpho["max_diameter_mm"]
    ps.neck_mm              = morpho["neck_mm"]
    ps.dome_height_mm       = morpho["dome_height_mm"]
    ps.volume_mm3           = morpho["volume_mm3"]
    ps.ar                   = morpho["ar"]
    ps.dnr                  = morpho["dnr"]
    ps.bf                   = morpho["bf"]
    ps.ui                   = morpho["ui"]
    ps.rupture_risk_label   = morpho["rupture_risk_label"]
    ps.dicom_modality       = morpho["dicom_modality"]
    ps.file_size_kb         = file_size
    ps.size_bytes           = saved_session_size(req.session_id)
    # La marca de urgencia solo se pone: guardar otra vez sin ella no la quita.
    if req.urgencia:
        ps.urgencia         = True
    ps.updated_at           = now

    db.commit()
    db.refresh(ps)

    if origen_ps is not None:
        # Solo cuando el snapshot nuevo y la fila ya están: si algo fallaba
        # antes, la sesión de origen seguía entera y se podía reanudar.
        record_repoint(origen_id, req.session_id)
        delete_saved_session(origen_id)
        logger.info("Session %s saved over its origin %s", req.session_id, origen_id)

    logger.info(
        "Session saved — id=%s  label=%r  step=%d  patient_id=%s",
        req.session_id, ps.label, ps.current_step, ps.patient_id,
    )
    # Sin paciente no hay hash (la cadena guarda «» para «sin paciente»).
    audit_append(ACT_SESSION_SAVED,
                 {"session_id": req.session_id, "label": ps.label, "current_step": ps.current_step},
                 username=current_user.username if current_user else "",
                 **(audit_patient(db.get(Patient, ps.patient_id)) if ps.patient_id else {}))

    download_url = f"/data/sessions/{req.session_id}"
    return SessionSaveResult(
        file_path=str(session_subdir(req.session_id, "").parent),
        download_url=download_url,
        saved_at=now,
    )


# ── GET /sessions ──────────────────────────────────────────────────────────── #

@router.get(
    "",
    response_model=list[SessionListItem],
    summary="List all saved sessions",
    description="Returns all planning sessions from the database, newest first.",
)
async def list_sessions(
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> list[SessionListItem]:
    query = db.query(PlanningSession)
    # Quien no es administrador ve las sesiones de SUS pacientes. Las que no
    # están ligadas a ninguno no tienen dueño conocido y solo las lista el
    # administrador (siguen abriéndose por su identificador).
    visibles = own_patient_ids(db, current_user)
    if visibles is not None:
        query = query.filter(PlanningSession.patient_id.in_(visibles))
    records = query.order_by(PlanningSession.updated_at.desc()).all()

    items: list[SessionListItem] = []
    for ps in records:
        patient_name = ""
        if ps.patient is not None:
            patient_name = ps.patient.full_name

        items.append(
            SessionListItem(
                id=ps.id,
                session_id=ps.session_id,
                label=ps.label or ps.session_id[:12],
                current_step=ps.current_step,
                patient_name=patient_name,
                created_at=ps.created_at,
                updated_at=ps.updated_at,
                file_size_kb=ps.file_size_kb,
                size_bytes=size_of_row(db, ps),
                urgencia=ps.urgencia,
            )
        )
    return items


# ── GET /sessions/urgencias ────────────────────────────────────────────────── #

def _estado_de(session_id: str) -> tuple[Path, dict[str, str]]:
    """Carpeta y estado de la sesión: la viva si sigue ahí; si caducó, la guardada."""
    for base in (session_dir(session_id), saved_session_dir(session_id)):
        if (base / "state.txt").exists() or (base / "meshes").exists():
            return base, _read_state_map(base / "state.txt")
    return session_dir(session_id), {}


@router.get(
    "/urgencias",
    response_model=list[UrgenciaItem],
    summary="Urgencias sin asignar",
    description=(
        "Las sesiones abiertas por la vía rápida de urgencia que aún no tienen "
        "paciente, de quien las abrió (un administrador ve todas), la más "
        "reciente primero. Declarada antes de las rutas `/{session_id}`."
    ),
)
async def list_urgencias(
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> list[UrgenciaItem]:
    from routers.treatment import stored_decision

    filas = (
        db.query(PlanningSession)
        .filter(PlanningSession.urgencia.is_(True), PlanningSession.patient_id.is_(None))
        .order_by(PlanningSession.created_at.desc(), PlanningSession.id.desc())
        .all()
    )
    items: list[UrgenciaItem] = []
    for ps in filas:
        if not can_open_unassigned(current_user, ps.session_id):
            continue
        base, estado = _estado_de(ps.session_id)
        # El mismo lector que reanudar, sobre el mapa de estado y sin escribir.
        decision = stored_decision(ps.session_id, estado=estado)
        # La etiqueta sin cifras, la misma que la pantalla única y el informe corto.
        recomendacion = (decision.etiqueta or None) if decision else None
        # Las etapas de la pantalla de urgencia: con la lesión confirmada abre
        # en el resumen (que calcula la recomendación al entrar).
        if _lesion_confirmed(db, ps.session_id, ps.imaging_study_id):
            situacion = "lista"
        elif (base / "meshes" / "vessel_tree.vtp").exists():
            situacion = "sin_confirmar"
        else:
            situacion = "sin_segmentar"
        calidad = None
        try:
            calidad = CalidadEstudio.model_validate_json(estado.get("dicom.calidad") or "").nivel
        except ValueError:
            pass
        items.append(UrgenciaItem(
            session_id=ps.session_id, created_at=ps.created_at,
            abierta_en=_abierta_en(estado.get(ABIERTA_EN_KEY), ps.created_at), estado=situacion,
            ref=referencia(estado.get(REF_KEY), ps.session_id),
            calidad=calidad, max_diameter_mm=ps.max_diameter_mm, recomendacion=recomendacion,
        ))
    return items


# ── PATCH / DELETE /sessions/saved/{session_id} ────────────────────────────── #

def _saved_row_or_404(db: Session, current_user: User | None, session_id: str) -> PlanningSession:
    """La fila de una sesión guardada que se va a renombrar o borrar.

    Spec §6.2: cambiar los guardados es de quien creó al paciente o de un
    administrador. Quien lo tiene compartido los ve y los reanuda (la lista y
    `restore` siguen con `require_patient`), pero no les cambia el nombre ni
    los borra: son la historia del caso de otro profesional."""
    ps = db.query(PlanningSession).filter_by(session_id=session_id).first()
    if ps is None or not has_saved_session(session_id):
        raise HTTPException(status_code=404, detail="Sesión guardada no encontrada.")
    # `require_patient` deja pasar a cualquiera con patient_id nulo. Sin paciente
    # manda quien la abrió (una urgencia la descarta quien la abrió) o un
    # administrador; sin dueño conocido, solo el administrador (como `restore`).
    if ps.patient_id is None:
        if not can_open_unassigned(current_user, session_id):
            raise HTTPException(status_code=403, detail="No autorizado sobre esta sesión.")
    else:
        # Primero el acceso, con su 403 de siempre para quien no es nadie del
        # paciente; después el derecho a cambiar, con su propio motivo.
        require_patient(db, current_user, ps.patient_id)
        if current_user is not None and not can_share_patient(db, current_user, ps.patient_id):
            raise HTTPException(
                status_code=403,
                detail="Solo quien creó al paciente o un administrador puede cambiar sus guardados.",
            )
    return ps


def _audit_patient_of(ps: PlanningSession) -> dict:
    return audit_patient(ps.patient) if ps.patient is not None else {}


@router.patch(
    "/saved/{session_id}",
    response_model=SessionListItem,
    summary="Rename a saved session",
)
async def rename_saved_session(
    session_id:   str,
    req:          SavedSessionRenameIn,
    db:           Annotated[Session,    Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> SessionListItem:
    ps = _saved_row_or_404(db, current_user, session_id)
    antes = ps.label or ""
    # Renombrar no es actividad clínica: updated_at (orden de la lista y
    # «Última sesión») se conserva; onupdate lo movería salvo que vaya explícito.
    db.execute(update(PlanningSession).where(PlanningSession.id == ps.id)
               .values(label=req.label, label_custom=True,
                       updated_at=PlanningSession.updated_at))
    db.commit()
    db.refresh(ps)
    audit_append(ACT_SAVED_SESSION_RENAMED,
                 {"session_id": session_id, "label_from": antes, "label_to": ps.label},
                 username=current_user.username if current_user else "", **_audit_patient_of(ps))
    return SessionListItem(
        id=ps.id, session_id=ps.session_id, label=ps.label or ps.session_id[:12],
        current_step=ps.current_step,
        patient_name=ps.patient.full_name if ps.patient is not None else "",
        created_at=ps.created_at, updated_at=ps.updated_at,
        file_size_kb=ps.file_size_kb, size_bytes=size_of_row(db, ps),
        urgencia=ps.urgencia,
    )


def _detail_origen_vivo(vivas: list[str]) -> str:
    """El 409 de borrar el origen de una sesión abierta, con cuándo se desbloquea.

    La aplicación no tiene forma de cerrar una sesión abierta (caducan solas por
    TTL), así que decir «ciérrala» era una instrucción imposible: se dice cuándo
    caduca la que más tarde lo haga, que es cuando el borrado vuelve a ser posible."""
    fin = max(live_session_expires_at(v) for v in vivas)
    horas = max(0, math.ceil((fin - time.time()) / 3600))
    cuando = datetime.fromtimestamp(fin).strftime("%H:%M del %d/%m")
    plazo = "en menos de 1 h" if horas <= 1 else f"en unas {horas} h"
    return (f"Esta sesión guardada es el origen de una sesión abierta que caduca sola "
            f"a las {cuando} ({plazo}): hasta entonces no se puede borrar.")


#: Clave del estado de una sesión viva reanudada: el usuario que la abrió.
ABRIDA_POR_KEY = "origin.restored_by"


def _quien_la_tiene_abierta(session_id: str) -> int | None:
    """El usuario que reanudó la copia viva; las anteriores a registrarlo caen al dueño."""
    raw = (read_state(session_id, ABRIDA_POR_KEY, "") or "").strip()
    return int(raw) if raw.isdigit() else session_owner(session_id)


#: Descartar una urgencia cuya sesión abierta es de otra persona.
DETALLE_USADA_POR_OTRA = ("La está usando otra persona: no se puede descartar hasta que la "
                          "cierre o caduque.")


@router.delete(
    "/saved/{session_id}",
    response_model=SavedSessionDeleted,
    summary="Delete a saved session",
    description=(
        "Removes the saved snapshot, its repoint marker and its database row. "
        "Una urgencia sin paciente cuyas sesiones abiertas son todas de quien la "
        "descarta las cierra también: `vivas_cerradas` dice cuáles."
    ),
)
async def delete_saved(
    session_id:   str,
    db:           Annotated[Session,    Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> SavedSessionDeleted:
    ps = _saved_row_or_404(db, current_user, session_id)
    # Una sesión abierta reanudada de esta guardada sigue apoyándose en ella
    # (su fila, su paciente, su linaje): borrarla la dejaría huérfana.
    vivas = live_sessions_from(session_id)
    if vivas and ps.patient_id is None:
        # Descartar una urgencia sin paciente con la pantalla abierta: las vivas
        # que salieron de ella, si son todas de quien descarta, se borran con
        # ella; si alguna es de otra persona, no se le quita.
        propias = current_user is not None and all(_quien_la_tiene_abierta(v) == current_user.id for v in vivas)
        if not propias:
            raise HTTPException(status_code=409, detail=DETALLE_USADA_POR_OTRA)
        for v in vivas:
            delete_session(v)
    elif vivas:
        raise HTTPException(status_code=409, detail=_detail_origen_vivo(vivas))
    cerradas = list(vivas)
    etiqueta = ps.label or ""
    paciente = _audit_patient_of(ps)
    db.delete(ps)
    db.commit()
    purge_saved_session(session_id)
    audit_append(ACT_SAVED_SESSION_DELETED,
                 {"session_id": session_id, "label": etiqueta, "vivas_cerradas": cerradas},
                 username=current_user.username if current_user else "", **paciente)
    return SavedSessionDeleted(vivas_cerradas=cerradas)


# ── POST /sessions/{session_id}/restore ───────────────────────────────────── #

#: Lo que ve la persona si la copia de la sesión muere o no acaba.
RESTORE_FAILED_DETAIL = (
    "No se pudo restaurar la sesión: el proceso que la copiaba se cayó. "
    "La sesión guardada sigue en disco; pulsa «Reintentar»."
)
#: Copiar una sesión es copiar ficheros: segundos. Por debajo del límite del
#: cliente (frontend/src/api/client.ts), para que llegue esta explicación y
#: no un corte sin más.
RESTORE_TIMEOUT_S = 90.0


@router.post(
    "/{session_id}/restore",
    response_model=SessionRestoreResult,
    summary="Restore a saved session",
    description=(
        "Creates a fresh temporary session and re-populates its state from the "
        "database record identified by `session_id`. "
        "Returns the new session_id to use for subsequent API calls."
    ),
)
async def restore_session(
    session_id: str,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> SessionRestoreResult:
    ps = db.query(PlanningSession).filter_by(session_id=session_id).first()
    if ps is None:
        raise HTTPException(
            status_code=404,
            detail="Esa sesión guardada no existe: puede que se haya borrado.",
        )
    if ps.patient_id is None:
        # Sin paciente no hay ficha que mande: la abre quien la abrió, o un administrador.
        if not can_open_unassigned(current_user, session_id):
            raise HTTPException(status_code=403, detail="No autorizado sobre esta sesión.")
    else:
        require_patient(db, current_user, ps.patient_id)
    if not has_saved_session(session_id):
        raise HTTPException(
            status_code=409,
            detail=(
                "La sesión existe en la base de datos pero sus archivos ya no están "
                "disponibles (guardada antes de habilitar el guardado duradero, o "
                "purgada). Vuelve a generar y guardar el estudio."
            ),
        )

    # Rehydrate: copy the durable snapshot into a brand-new live session dir.
    # La copia corre en un proceso hijo: la auditoría vio caer el worker de
    # uvicorn al restaurar, sin traza de Python, y con él todo el servidor. En
    # un hijo solo falla esta petición y la guardada sigue intacta en disco.
    try:
        new_sid = await asyncio.to_thread(
            run_isolated, rehydrate_session, session_id, timeout_s=RESTORE_TIMEOUT_S)
    except CalculoCaido as exc:
        logger.error("Restaurar %s: el proceso hijo cayó: %s", session_id, exc)
        raise HTTPException(status_code=500, detail=RESTORE_FAILED_DETAIL) from exc
    except Exception as exc:  # noqa: BLE001
        logger.exception("Session rehydration failed")
        raise HTTPException(status_code=500, detail=mensaje_error(f"No se pudo restaurar la sesión", exc))

    # La sesión viva recuerda de cuál salió: así sigue siendo del mismo
    # paciente antes de volver a guardarse (services/access.session_row).
    write_state(new_sid, ORIGIN_KEY, session_id)
    # Y es de quien la reanuda (la copia trae el dueño del guardado). Sin
    # paciente, el dueño es lo único que dice de quién es: si la abre un
    # administrador, se conserva el de quien la abrió (el administrador entra
    # igual por serlo); si no, al guardar sobre el origen la urgencia pasaría a
    # ser del administrador y desaparecería de la lista de quien la abrió.
    conserva_dueno = ps.patient_id is None and session_owner(session_id) is not None
    if current_user is not None and not conserva_dueno:
        set_session_owner(new_sid, current_user.id)
    # Quién tiene abierta esta copia viva, que no es lo mismo que su dueño: el
    # dueño conserva al abridor original (arriba). «Descartar» compara con esto.
    if current_user is not None:
        write_state(new_sid, ABRIDA_POR_KEY, str(current_user.id))

    logger.info(
        "Session restored — original=%s  new=%s  step=%d  has_seg=%s",
        session_id, new_sid, ps.current_step,
        (session_subdir(new_sid, "meshes") / "vessel_tree.vtp").exists(),
    )
    from services.audit import ACT_SESSION_RESTORED
    audit_append(ACT_SESSION_RESTORED, {"session_id": session_id, "new_session_id": new_sid},
                 username=current_user.username if current_user else "",
                 **(audit_patient(db.get(Patient, ps.patient_id)) if ps.patient_id else {}))

    return _armar_resultado(new_sid, ps, db, current_step=ps.current_step, label=ps.label or "",
                            has_morpho=ps.max_diameter_mm is not None)


def _armar_resultado(sid: str, ps: "PlanningSession | None", db: Session, *,
                     current_step: int, label: str, has_morpho: bool) -> SessionRestoreResult:
    """Lo que el frontend necesita para rellenar el store desde una sesión viva:
    la recién restaurada («Reanudar») o la que ya estaba abierta y se reabre
    tras recargar la página (FE-9). `ps` es su fila guardada, si la tiene."""
    meshes = session_subdir(sid, "meshes")
    vessel = meshes / "vessel_tree.vtp"
    has_seg = vessel.exists()
    has_det = (meshes / "aneurysm_cand_001.vtp").exists()

    def _int_state(key: str) -> int:
        raw = read_state(sid, key, "")
        try:
            return int(float(raw)) if raw else 0
        except ValueError:
            return 0

    def _float_state(key: str) -> float | None:
        """None si no está o no es un número finito (sesiones de antes)."""
        raw = read_state(sid, key, "")
        try:
            v = float(raw) if raw else None
        except ValueError:
            return None
        return v if v is not None and math.isfinite(v) else None

    stamp = int(datetime.now().timestamp() * 1000)
    mesh_url = f"{mesh_url_for(sid, 'vessel_tree.vtp')}?v={stamp}" if has_seg else ""
    # The centreline files travel in the snapshot, but the frontend store starts
    # empty — without this the «Stent CL» tab keeps asking to extract a
    # centreline that is already on disk. Arc length is recomputed from the
    # points so sessions saved before this existed restore correctly too.
    cl_url, cl_arc = _restored_centerline(sid, stamp)
    return SessionRestoreResult(
        session_id=sid,
        current_step=current_step,
        label=label,
        has_segmentation=has_seg,
        has_detection=has_det,
        has_morphometry=has_morpho,
        has_plan=current_step >= 4,
        restored_at=datetime.now(timezone.utc),
        mesh_url=mesh_url,
        n_vertices=_int_state("seg.n_vertices"),
        n_faces=_int_state("seg.n_faces"),
        downsample_factor=_int_state("seg.downsample_factor"),
        method=read_state(sid, "seg.method", "") or "",
        fallback_note=read_state(sid, "seg.fallback_note", "") or "",
        threshold_lower=_float_state("seg.threshold_lower") if has_seg else None,
        modality=read_state(sid, "dicom.modality", "") or "",
        patient_id=ps.patient_id if ps else None,
        study_id=ps.study_id if ps else None,
        # Carry the case and the acquisition through the resume, otherwise the
        # rehydrated session forgets what it was planning and the next "Guardar
        # progreso" would have to ask for the case again.
        study_label=_case_label(ps.study) if ps else "",
        imaging_study_id=ps.imaging_study_id if ps else None,
        series=_restored_series(sid),
        centerline_mesh_url=cl_url,
        centerline_arc_mm=cl_arc,
        urgencia=bool(ps.urgencia) if ps else False,
        created_at=ps.created_at if ps else None,
        abierta_en=(_abierta_en(read_state(sid, ABIERTA_EN_KEY, ""), ps.created_at)
                    if ps and ps.urgencia else None),
        site=read_state(sid, "clinical.site", "") or None,
        ref=referencia(read_state(sid, REF_KEY, ""), ps.session_id if ps else sid),
        **_restored_work(sid, ps, db),
    )


#: Pasos del pipeline (frontend/src/pipeline/steps.ts): 0 … 7.
_ULTIMO_PASO = 7


@router.post(
    "/{session_id}/reopen",
    response_model=SessionRestoreResult,
    summary="Reopen a live session after reloading the page",
    description=(
        "FE-9: the browser lost its store (a reload), but the live session is "
        "still on the server. Returns the same payload as `restore` for THAT "
        "session, without copying anything. `step` is the step the browser was "
        "on (it is not stored server-side for a session never saved). 404 when "
        "the session was purged."
    ),
)
async def reopen_session(
    session_id: str,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
    step: int | None = None,
) -> SessionRestoreResult:
    if not session_exists(session_id):
        raise HTTPException(
            status_code=404,
            detail="La sesión en curso ya no está en el servidor: caduca tras un tiempo sin uso. "
                   "Si la guardaste, reanúdala desde la ficha del paciente.",
        )
    ps = session_row(db, session_id)
    if ps is not None:
        require_patient(db, current_user, ps.patient_id)
    paso = step if step is not None else (ps.current_step if ps else 0)
    paso = max(0, min(_ULTIMO_PASO, int(paso)))
    tiene_medida = bool(read_state(session_id, "morpho.max_diameter_mm", ""))
    return _armar_resultado(session_id, ps, db, current_step=paso,
                            label=(ps.label or "") if ps else "", has_morpho=tiene_medida)

def _restored_work(session_id: str, ps: "PlanningSession | None", db: Session) -> dict:
    """Lo hecho después de detectar, leído del estado copiado (familia S).

    Todo esto ya viajaba en la instantánea —el estado se copia entero— pero no
    se devolvía: la sesión volvía sin decisión, sin corredor, con los clips
    como mallas sueltas, con la ventana del DICOM y sin los enlaces del PDF y
    del SR. Cada parte se lee por su lado: una ilegible vuelve como null y no
    tumba la restauración entera.
    """
    from routers.devices import stored_placed_clips
    from routers.mpr import stored_window
    from routers.puerto import stored_port
    from routers.report import stored_trajectory
    from routers.treatment import stored_decision, stored_inputs

    out: dict = {}
    for key, read in (
        ("treatment", stored_decision),
        ("treatment_inputs", stored_inputs),
        ("trajectory", stored_trajectory),
        ("port", stored_port),
        ("placed_clips", stored_placed_clips),
        ("window", stored_window),
        ("report_urls", _restored_report_urls),
    ):
        try:
            out[key] = read(session_id)
        except Exception as exc:  # noqa: BLE001 — una parte no tumba las demás
            logger.warning("No se pudo restaurar %s de %s: %s", key, session_id, exc)
            out[key] = None
    out["lesion_confirmed"] = _lesion_confirmed(db, session_id, ps.imaging_study_id if ps else None)
    return out


def _restored_report_urls(session_id: str) -> ReportUrls | None:
    """Enlaces al PDF y al SR que siguen en disco.

    El fichero conserva el nombre de la sesión que lo generó (`<sid>_report.pdf`)
    y la reanudada tiene otro id, así que se busca por el sufijo; si hay
    varios, el más reciente.
    """
    from routers.report import PDF_SIGNATURE_KEY, SR_SIGNATURE_KEY, _versioned, plan_signature

    reports = session_subdir(session_id, "reports")
    firma = plan_signature(session_id)

    def _al_dia(key: str) -> bool:
        guardada = read_state(session_id, key, "")
        return bool(guardada) and guardada == firma

    def _newest(pattern: str) -> str | None:
        files = sorted(reports.glob(pattern), key=lambda f: f.stat().st_mtime)
        if not files:
            return None
        return _versioned(f"/data/sessions/{session_id}/reports/{files[-1].name}")

    pdf, sr = _newest("*_report.pdf"), _newest("*_sr.dcm")
    if pdf is None and sr is None:
        return None
    return ReportUrls(
        pdf_url=pdf, dicom_sr_url=sr,
        pdf_current=pdf is not None and _al_dia(PDF_SIGNATURE_KEY),
        sr_current=sr is not None and _al_dia(SR_SIGNATURE_KEY),
    )


def _lesion_confirmed(db: Session, session_id: str, imaging_study_id: int | None) -> bool:
    """¿Hay una confirmación de lesión vigente, por el estudio o por el linaje?"""
    q = db.query(LesionConfirmation).filter(LesionConfirmation.retracted.is_(False))
    if imaging_study_id:
        q = q.filter(LesionConfirmation.imaging_study_id == imaging_study_id)
    else:
        q = q.filter(LesionConfirmation.session_id.in_(sorted(session_lineage(session_id))))
    return q.first() is not None


def _restored_centerline(session_id: str, stamp: int) -> tuple[str, float]:
    """(url, arc_length_mm) of a restored centreline, or ("", 0.0) if there is none."""
    meshes = session_subdir(session_id, "meshes")
    if not (meshes / "centerline.vtp").exists():
        return "", 0.0

    arc = 0.0
    points_path = meshes / "centerline_points.npz"
    if points_path.exists():
        try:
            import numpy as np
            pts = np.load(points_path)["points"].astype(float)
            if pts.shape[0] > 1:
                arc = float(np.linalg.norm(np.diff(pts, axis=0), axis=1).sum())
        except Exception as exc:  # noqa: BLE001 — a bad npz must not break the restore
            logger.warning("Could not read centreline points for %s: %s", session_id, exc)

    return f"{mesh_url_for(session_id, 'centerline.vtp')}?v={stamp}", round(arc, 1)
