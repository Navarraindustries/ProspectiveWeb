"""«Adjuntar a un caso»: ligar a paciente y caso una sesión empezada sin ellos.

Antes había que crear el paciente, luego el caso y luego subir el estudio
dentro, y solo entonces usar el pipeline. Un profesional quiere abrir el DICOM
y mirar, y decidir después si eso merece guardarse. Ahora puede empezar sin
paciente y, cuando quiera, adjuntar la sesión en una sola operación:

1. el paciente: uno que ya existe, o uno nuevo;
2. el caso: uno de ese paciente, o uno nuevo con solo el motivo;
3. el DICOM ya subido se archiva como estudio de imagen del caso (sin volver a
   subirlo), la sesión queda ligada, y lo que ya se hizo se re-engancha: la
   confirmación de lesión pasa a colgar del estudio.

La cabecera DICOM puede PROPONER los datos del paciente (GET .../identity),
pero nunca se escriben solos: el profesional los ve y los confirma. Y se busca
antes si ese nº de historia ya existe, porque el riesgo de este flujo es crear
pacientes duplicados.
"""
from __future__ import annotations

import logging
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from models.patient import PatientSummary
from services.audit import ACT_PATIENT_SHARED, ACT_SESSION_ATTACHED, audit_append, audit_patient
from services.auth_service import get_current_user
from services.database import get_db
from services.db_models import (ImagingStudy, LesionConfirmation, Patient, PatientShare,
                                PlanningSession, Study, User)
from services.access import (can_access_patient, can_share_patient, own_patient_ids, require_patient,
                             session_row)
from services.sessions import read_state, session_exists, session_lineage, session_owner, session_subdir

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/sessions", tags=["sessions"])


# ── Modelos ────────────────────────────────────────────────────────────────── #

class PatientSuggestion(BaseModel):
    surname: str = ""
    given_name: str = ""
    hospital_id: str = ""
    dob: str = Field("", description="YYYY-MM-DD")
    sex: str = ""


class PatientMatch(BaseModel):
    id: int
    full_name: str
    hospital_id: str
    dob: str
    reason: str = Field(..., description="'hospital_id' | 'name'")


class SessionIdentity(BaseModel):
    """Lo que dice la cabecera DICOM y a quién podría corresponder."""

    suggestion: PatientSuggestion
    study_date: str = Field("", description="Fecha del estudio YYYY-MM-DD")
    modality: str = ""
    matches: list[PatientMatch] = Field(default_factory=list)
    attached: bool = Field(False, description="La sesión ya está ligada a un estudio")
    session_patient: Optional[PatientMatch] = Field(
        None, description="El paciente al que ya pertenece la sesión (reason='session'), si lo tiene: "
                          "se propone ese y no las coincidencias de la cabecera (UNI-178)")
    session_case_id: Optional[int] = Field(None, description="El caso al que ya pertenece la sesión")


class NewPatient(BaseModel):
    surname: str
    given_name: str = ""
    hospital_id: str = ""
    dob: str = ""
    sex: str = ""


class NewCase(BaseModel):
    dx_principal: str = Field(..., description="Motivo / diagnóstico principal")
    study_date: str = ""


class AttachRequest(BaseModel):
    patient_id: Optional[int] = None
    new_patient: Optional[NewPatient] = None
    case_id: Optional[int] = None
    new_case: Optional[NewCase] = None


class AttachResult(BaseModel):
    patient: PatientSummary
    case_id: int
    case_label: str
    imaging_study_id: int
    relinked_confirmations: int


# ── Cabecera DICOM ─────────────────────────────────────────────────────────── #

def _dicom_date(v: str) -> str:
    v = (v or "").strip()
    return f"{v[:4]}-{v[4:6]}-{v[6:8]}" if len(v) >= 8 and v[:8].isdigit() else ""


def read_dicom_identity(session_id: str) -> tuple[PatientSuggestion, str, str]:
    """(sugerencia de paciente, fecha del estudio, modalidad) de la cabecera.

    Lee el primer fichero legible: los DICOM de este proyecto no llevan
    extensión, así que no se filtra por nombre."""
    import pydicom
    d = session_subdir(session_id, "dicom")
    for f in sorted(p for p in d.rglob("*") if p.is_file()):
        try:
            ds = pydicom.dcmread(str(f), stop_before_pixels=True, force=True)
        except Exception:  # noqa: BLE001 — no era DICOM
            continue
        if not hasattr(ds, "PatientName") and not hasattr(ds, "Modality"):
            continue
        name = str(getattr(ds, "PatientName", "") or "")
        surname, _, given = name.partition("^")
        sex = str(getattr(ds, "PatientSex", "") or "").upper()[:1]
        return (
            PatientSuggestion(
                surname=surname.strip().title(),
                given_name=given.replace("^", " ").strip().title(),
                hospital_id=str(getattr(ds, "PatientID", "") or "").strip(),
                dob=_dicom_date(str(getattr(ds, "PatientBirthDate", "") or "")),
                sex=sex if sex in ("M", "F", "O") else "",
            ),
            _dicom_date(str(getattr(ds, "StudyDate", "") or "")),
            str(getattr(ds, "Modality", "") or ""),
        )
    return PatientSuggestion(), "", read_state(session_id, "dicom.modality", "") or ""


def _visible(db: Session, user: User | None):
    # La regla de services/access.py (creados + compartidos): adjuntar a un
    # paciente compartido es trabajar en su caso, como abrir su ficha.
    q = db.query(Patient)
    visibles = own_patient_ids(db, user)
    if visibles is not None:
        q = q.filter(Patient.id.in_(visibles))
    return q


def _session_row(db: Session, session_id: str) -> PlanningSession | None:
    # Por el rastro de «Reanudar», como «Guardar progreso»: la sesión viva
    # reanudada tiene otro id, y buscar por el exacto hacía que adjuntarla
    # creara una segunda fila para la misma sesión guardada (y que una
    # reanudada de una ya adjunta se pudiera adjuntar otra vez).
    return session_row(db, session_id)


@router.get(
    "/{session_id}/identity",
    response_model=SessionIdentity,
    summary="Datos del paciente que propone la cabecera DICOM, y posibles coincidencias",
    description=(
        "Solo PROPONE: no escribe nada. Busca pacientes con el mismo nº de "
        "historia y, si no hay, con el mismo apellido, para no crear duplicados."
    ),
)
async def session_identity(
    session_id: str,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> SessionIdentity:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    sug, study_date, modality = read_dicom_identity(session_id)

    matches: list[PatientMatch] = []
    q = _visible(db, current_user)
    if sug.hospital_id:
        for p in q.filter(Patient.hospital_id == sug.hospital_id).limit(5):
            matches.append(PatientMatch(id=p.id, full_name=p.full_name, hospital_id=p.hospital_id or "",
                                        dob=p.dob or "", reason="hospital_id"))
    if not matches and sug.surname:
        for p in q.filter(Patient.surname.ilike(sug.surname)).limit(5):
            matches.append(PatientMatch(id=p.id, full_name=p.full_name, hospital_id=p.hospital_id or "",
                                        dob=p.dob or "", reason="name"))
    ps = _session_row(db, session_id)
    # UNI-178: una sesión guardada en la ficha de un paciente ya es suya. La
    # cabecera podía casar con otro (uno antiguo creado con el mismo DICOM) y el
    # diálogo lo daba por elegido.
    propio, caso_propio = None, None
    if ps is not None and ps.patient_id is not None:
        p = q.filter(Patient.id == ps.patient_id).first()
        if p is not None:
            propio = PatientMatch(id=p.id, full_name=p.full_name, hospital_id=p.hospital_id or "",
                                  dob=p.dob or "", reason="session")
            caso_propio = ps.study_id
            matches = [m for m in matches if m.id != p.id]
    return SessionIdentity(suggestion=sug, study_date=study_date, modality=modality,
                           matches=matches, attached=bool(ps and ps.imaging_study_id),
                           session_patient=propio, session_case_id=caso_propio)


# ── Paciente y caso elegidos ───────────────────────────────────────────────── #

def _exigir_uno_de_cada(req: AttachRequest) -> None:
    if (req.patient_id is None) == (req.new_patient is None):
        raise HTTPException(status_code=422, detail="Elige un paciente o crea uno nuevo (uno de los dos).")
    if (req.case_id is None) == (req.new_case is None):
        raise HTTPException(status_code=422, detail="Elige un caso o crea uno nuevo (uno de los dos).")


def _paciente_y_caso(db: Session, req: AttachRequest, current_user, session_id: str,
                     created: list) -> tuple[Patient, Study]:
    """El paciente y el caso pedidos: existentes (visibles para quien pide) o
    nuevos. Lo que se crea va a `created`, para deshacerlo si algo falla después."""
    # ── Paciente ───────────────────────────────────────────────────────── #
    if req.patient_id is not None:
        patient = _visible(db, current_user).filter(Patient.id == req.patient_id).first()
        if patient is None:
            raise HTTPException(status_code=404, detail=f"Paciente {req.patient_id} no encontrado.")
    else:
        np_ = req.new_patient
        if not (np_.surname.strip() or np_.given_name.strip()):
            raise HTTPException(status_code=422, detail="El nombre del paciente es obligatorio.")
        hc = np_.hospital_id.strip()
        if hc:
            dup = db.query(Patient).filter(Patient.hospital_id == hc).first()
            if dup is not None:
                # El nombre solo a quien ya ve a ese paciente: si no, bastaba
                # probar números de historia para leer pacientes ajenos.
                if can_access_patient(db, current_user, dup.id):
                    detail = (f"Ya existe un paciente con la historia clínica '{hc}' "
                              f"({dup.full_name}). Elígelo en lugar de crear otro.")
                else:
                    detail = ("Ya existe un paciente con ese número de historia que no está "
                              "entre los tuyos: pide a su responsable que lo comparta contigo.")
                raise HTTPException(status_code=409, detail=detail)
        patient = Patient(surname=np_.surname.strip(), given_name=np_.given_name.strip(),
                          hospital_id=hc, dob=np_.dob, sex=np_.sex,
                          created_by=current_user.id if current_user else None)
        db.add(patient)
        db.commit()
        db.refresh(patient)
        created.append(patient)

    # ── Caso ───────────────────────────────────────────────────────────── #
    if req.case_id is not None:
        case = db.query(Study).filter(Study.id == req.case_id,
                                      Study.patient_id == patient.id).first()
        if case is None:
            raise HTTPException(status_code=404, detail="Ese caso no es de este paciente.")
    else:
        nc = req.new_case
        if not nc.dx_principal.strip():
            raise HTTPException(status_code=422, detail="Escribe el motivo del caso.")
        case = Study(patient_id=patient.id, description=nc.dx_principal.strip(),
                     dx_principal=nc.dx_principal.strip(), acquired_at=nc.study_date or "",
                     modality=read_state(session_id, "dicom.modality", "") or "")
        db.add(case)
        db.commit()
        db.refresh(case)
        created.append(case)
    return patient, case


def _deshacer(db: Session, created: list) -> None:
    for row in reversed(created):
        db.delete(row)
    db.commit()


# ── Adjuntar ───────────────────────────────────────────────────────────────── #

@router.post(
    "/{session_id}/attach",
    response_model=AttachResult,
    summary="Adjuntar la sesión a un paciente y un caso, archivando su DICOM",
    description=(
        "Paciente existente (`patient_id`) o nuevo (`new_patient`); caso "
        "existente de ese paciente (`case_id`) o nuevo (`new_case`). Archiva el "
        "DICOM de la sesión como estudio de imagen del caso, liga la sesión y "
        "pasa al estudio las confirmaciones de lesión hechas en ella. Si algo "
        "falla no deja paciente ni caso a medias."
    ),
)
async def attach_session(
    session_id: str,
    req: AttachRequest,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> AttachResult:
    from routers.patients import _patient_to_summary
    from routers.studies import archive_into_case

    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    ps = _session_row(db, session_id)
    if ps is not None and ps.imaging_study_id:
        raise HTTPException(status_code=409, detail="Esta sesión ya está adjunta a un caso.")
    if ps is not None:
        # Se va a escribir sobre esa fila: tiene que ser de un paciente que
        # esta persona ve, como al guardar sobre el origen.
        require_patient(db, current_user, ps.patient_id)
    _exigir_uno_de_cada(req)
    dicom_dir = session_subdir(session_id, "dicom")
    if not any(p.is_file() for p in dicom_dir.rglob("*")):
        raise HTTPException(status_code=422, detail="La sesión no tiene DICOM que archivar.")

    created: list = []          # lo creado aquí, para deshacerlo si algo falla
    try:
        patient, case = _paciente_y_caso(db, req, current_user, session_id, created)

        # ── Archivar y ligar ───────────────────────────────────────────── #
        try:
            img = archive_into_case(db, case, session_id)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
    except BaseException:
        _deshacer(db, created)
        raise

    if ps is None:
        # Sin guardar todavía: la fila mínima que la liga. «Guardar progreso»
        # la completa con la morfometría y la instantánea.
        ps = PlanningSession(session_id=session_id, study_id=case.id, patient_id=patient.id,
                             imaging_study_id=img.id, label=f"{patient.full_name}")
        db.add(ps)
    else:
        # La fila de la sesión guardada de la que salió esta (o la suya propia
        # si ya se guardó): se liga esa, no se añade otra.
        ps.study_id, ps.patient_id, ps.imaging_study_id = case.id, patient.id, img.id
    # Lo que se hizo antes de adjuntar pasa a colgar del estudio, también lo
    # confirmado en la sesión guardada antes de reanudar.
    n = (db.query(LesionConfirmation)
         .filter(LesionConfirmation.session_id.in_(sorted(session_lineage(session_id))),
                 LesionConfirmation.imaging_study_id.is_(None))
         .update({"imaging_study_id": img.id, "case_id": case.id, "patient_id": patient.id},
                 synchronize_session=False))
    # Si la asigna otra persona, quienes abrieron la sesión (ella o las guardadas
    # de las que viene: al reanudar, el dueño de la viva es quien reanuda) siguen
    # viendo al paciente.
    # Solo cuentas que siguen existiendo: el dueño apuntado en la carpeta puede
    # ser una cuenta ya borrada, y compartir con ella rompía la clave foránea (500).
    duenos = {d for i in session_lineage(session_id)
              if (d := session_owner(i)) is not None and db.get(User, d) is not None}
    nuevos = sorted(d for d in duenos
                    if current_user is not None and d != current_user.id
                    and not db.query(PatientShare).filter_by(patient_id=patient.id, user_id=d).first())
    for d in nuevos:
        db.add(PatientShare(patient_id=patient.id, user_id=d, shared_by=current_user.id))
    db.commit()
    db.refresh(patient)
    if nuevos:
        audit_append(ACT_PATIENT_SHARED, {"patient_id": patient.id, "user_ids": nuevos},
                     username=current_user.username, **audit_patient(patient))

    audit_append(ACT_SESSION_ATTACHED, {
        "session_id": session_id, "patient": patient.id, "case": case.id,
        "imaging_study": img.id, "new_patient": req.new_patient is not None,
        "new_case": req.new_case is not None, "relinked_confirmations": n,
    }, username=current_user.username if current_user else "", **audit_patient(patient))
    logger.info("Session %s attached to patient %d case %d study %d", session_id, patient.id, case.id, img.id)
    # Si llegó hasta aquí sin crearlo ni ser administrador, lo ve porque se lo compartieron.
    compartido = (current_user is not None and current_user.role != "admin"
                  and patient.created_by != current_user.id)
    return AttachResult(patient=_patient_to_summary(patient, is_shared_with_me=compartido), case_id=case.id,
                        case_label=case.dx_principal or case.description or "Caso",
                        imaging_study_id=img.id, relinked_confirmations=n)


# ── Mover una sesión ya adjunta ────────────────────────────────────────────── #

@router.post(
    "/{session_id}/move",
    response_model=AttachResult,
    summary="Mover una sesión adjunta a otro paciente o caso, con su estudio de imagen",
    description=(
        "Para corregir un adjuntado al paciente o caso equivocado (UNI-178). Mismo cuerpo que "
        "`attach`. No vuelve a archivar el DICOM: el estudio de imagen que ya se archivó pasa al "
        "caso elegido, y con él las sesiones, confirmaciones de lesión y capturas que cuelgan de "
        "él. 409 si la sesión aún no está adjunta (eso es «adjuntar») o si ya está en ese caso."
    ),
)
async def move_session(
    session_id: str,
    req: AttachRequest,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> AttachResult:
    from routers.patients import _patient_to_summary
    from services.audit import ACT_SESSION_MOVED
    from services.db_models import CaseCapture

    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    ps = _session_row(db, session_id)
    if ps is None or not ps.imaging_study_id:
        raise HTTPException(status_code=409, detail="Esta sesión aún no está adjunta a un caso: usa «Adjuntar a un caso».")
    # Se saca de un paciente: tiene que ser uno que esta persona ve.
    require_patient(db, current_user, ps.patient_id)
    # Y ver no basta. Mover se lleva el estudio, sus sesiones, capturas
    # y confirmaciones a otro paciente, y el creador deja de verlos: es tan
    # definitivo como borrar, que el compartido tampoco puede.
    if ps.patient_id is not None and not can_share_patient(db, current_user, ps.patient_id):
        raise HTTPException(status_code=403, detail="Solo quien creó al paciente, o un administrador, "
                                                    "puede mover sus estudios a otro paciente o caso.")
    _exigir_uno_de_cada(req)
    img = db.get(ImagingStudy, ps.imaging_study_id)
    if img is None:
        raise HTTPException(status_code=409, detail="El estudio de imagen de esta sesión ya no existe.")
    if req.case_id is not None and req.case_id == img.case_id:
        raise HTTPException(status_code=409, detail="La sesión ya está en ese caso.")

    created: list = []
    try:
        patient, case = _paciente_y_caso(db, req, current_user, session_id, created)
    except BaseException:
        _deshacer(db, created)
        raise

    antes = {"from_patient": img.patient_id, "from_case": img.case_id}
    mover = {"case_id": case.id, "patient_id": patient.id}
    img.case_id, img.patient_id = case.id, patient.id
    # Todo lo que cuelga de ese estudio va con él: otras sesiones guardadas del
    # mismo estudio, lo confirmado y las capturas.
    (db.query(PlanningSession).filter(PlanningSession.imaging_study_id == img.id)
       .update({"study_id": case.id, "patient_id": patient.id}, synchronize_session=False))
    n = (db.query(LesionConfirmation).filter(LesionConfirmation.imaging_study_id == img.id)
           .update(mover, synchronize_session=False))
    capturas = (db.query(CaseCapture).filter(CaseCapture.imaging_study_id == img.id)
                  .update(mover, synchronize_session=False))
    sesiones_del_estudio = [s for (s,) in db.query(PlanningSession.session_id)
                            .filter(PlanningSession.imaging_study_id == img.id).all()]
    db.commit()
    db.refresh(patient)

    # Los pedidos de clip firmados desde esas sesiones van con ellas.
    from routers.clips import _case_identity
    from services.clip_orders import mover_pedidos
    nombre, etiqueta = _case_identity(session_id, case.id)
    pedidos = mover_pedidos([session_id, *sesiones_del_estudio], patient.id, nombre, case.id, etiqueta)

    audit_append(ACT_SESSION_MOVED, {
        "session_id": session_id, **antes, "patient": patient.id, "case": case.id,
        "imaging_study": img.id, "new_patient": req.new_patient is not None,
        "new_case": req.new_case is not None, "confirmations": n, "captures": capturas,
        "clip_orders": pedidos,
    }, username=current_user.username if current_user else "", **audit_patient(patient))
    logger.info("Session %s moved from case %s to case %d (study %d)", session_id, antes["from_case"], case.id, img.id)
    compartido = (current_user is not None and current_user.role != "admin"
                  and patient.created_by != current_user.id)
    return AttachResult(patient=_patient_to_summary(patient, is_shared_with_me=compartido), case_id=case.id,
                        case_label=case.dx_principal or case.description or "Caso",
                        imaging_study_id=img.id, relinked_confirmations=n)
