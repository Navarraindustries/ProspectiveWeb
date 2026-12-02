"""SQLAlchemy ORM models — Session D.

Tables
------
users            — clinician accounts (username / hashed_password / role)
patients         — pseudonymised patient records
studies          — DICOM study linked to a patient
planning_sessions — one saved planning workflow per study/session
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    Boolean, Column, DateTime, Float, ForeignKey,
    Integer, String, Text, UniqueConstraint, false, func,
)
from sqlalchemy.orm import relationship

from services.database import Base


# ── User ───────────────────────────────────────────────────────────────────── #

class User(Base):
    __tablename__ = "users"

    # Account status (mirrors desktop User.STATUS_*)
    STATUS_PENDING  = "pending"
    STATUS_ACTIVE   = "active"
    STATUS_REJECTED = "rejected"

    id              = Column(Integer, primary_key=True, index=True)
    username        = Column(String(64), unique=True, nullable=False, index=True)
    hashed_password = Column(String(256), nullable=False)
    full_name       = Column(String(128), nullable=False, default="")
    role            = Column(String(32), nullable=False, default="medico")
    # Allowed: admin | medico | residente | viewer
    institution     = Column(String(128), nullable=False, default="")
    is_active       = Column(Boolean, nullable=False, default=True)
    status          = Column(String(16), nullable=False, default=STATUS_ACTIVE)
    # La cuenta se creó con una contraseña conocida (admin/admin123): hasta que
    # la cambie no puede hacer nada más. Ver auth_service.require_user.
    must_change_password = Column(Boolean, nullable=False, default=False)
    # Versión de los tokens: cada token lleva la de su momento y deja de valer
    # cuando sube (cerrar sesión, cambiar o restablecer la contraseña,
    # desactivar la cuenta). Antes uno robado valía hasta caducar, 24 h.
    token_version   = Column(Integer, nullable=False, default=0)
    created_at      = Column(DateTime, nullable=False, default=func.now())
    # Cuándo se rechazó la solicitud (F2-51): la pestaña «Rechazadas» la muestra.
    # Nulo si nunca se rechazó; una desactivación manual no lo rellena.
    rejected_at     = Column(DateTime, nullable=True)

    # Professional profile (filled during self-registration, reviewed by admin)
    national_id     = Column(String(64),  nullable=False, default="")
    professional_id = Column(String(64),  nullable=False, default="")
    specialty       = Column(String(100), nullable=False, default="")
    university      = Column(String(200), nullable=False, default="")
    hospital        = Column(String(200), nullable=False, default="")
    position        = Column(String(100), nullable=False, default="")
    orcid           = Column(String(64),  nullable=False, default="")
    photo_path      = Column(String(300), nullable=False, default="")  # stored profile photo
    cv_path         = Column(String(300), nullable=False, default="")  # stored CV document
    avatar_config      = Column(Text, nullable=True)  # JSON del avatar elegido
    avatar_mode        = Column(String(8), nullable=False, default="avatar")  # "avatar" | "photo"
    profile_photo_path = Column(String(300), nullable=False, default="")  # foto de perfil subida
    onboarding_state   = Column(Text, nullable=True)  # JSON {"estado": ...}

    patients = relationship("Patient", back_populates="creator", foreign_keys="Patient.created_by")

    def __repr__(self) -> str:
        return f"<User id={self.id} username={self.username!r} role={self.role!r} status={self.status!r}>"


# ── Patient ────────────────────────────────────────────────────────────────── #

class Patient(Base):
    __tablename__ = "patients"

    id          = Column(Integer, primary_key=True, index=True)
    surname     = Column(String(128), nullable=False)
    given_name  = Column(String(128), nullable=False, default="")
    hospital_id = Column(String(64),  nullable=False, default="", index=True)
    dob         = Column(String(10),  nullable=False, default="")   # YYYY-MM-DD
    sex         = Column(String(4),   nullable=False, default="")   # M / F / O
    institution = Column(String(128), nullable=False, default="")

    # Clinical history fields (mirroring models/patient.py PatientCreate)
    ocupacion                    = Column(Text, nullable=False, default="")
    antecedentes_patologicos     = Column(Text, nullable=False, default="")
    antecedentes_toxicologicos   = Column(Text, nullable=False, default="")
    antecedentes_quirurgicos     = Column(Text, nullable=False, default="")
    antecedentes_alergicos       = Column(Text, nullable=False, default="")
    antecedentes_farmacologicos  = Column(Text, nullable=False, default="")
    notes                        = Column(Text, nullable=False, default="")

    created_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime, nullable=False, default=func.now())

    creator  = relationship("User", back_populates="patients", foreign_keys=[created_by])
    studies  = relationship("Study", back_populates="patient", cascade="all, delete-orphan")
    sessions = relationship("PlanningSession", back_populates="patient")
    shares   = relationship("PatientShare", back_populates="patient",
                            cascade="all, delete-orphan", passive_deletes=True)

    @property
    def full_name(self) -> str:
        if self.given_name:
            return f"{self.surname}, {self.given_name}"
        return self.surname

    @property
    def study_count(self) -> int:
        return len(self.studies)

    def __repr__(self) -> str:
        return f"<Patient id={self.id} surname={self.surname!r}>"


# ── Compartir un paciente ──────────────────────────────────────────────────── #

class PatientShare(Base):
    """Una cuenta con la que se ha compartido un paciente (F2-75).

    Antes un no administrador solo veía lo que él creó: si el caso lo abría
    radiología o un residente, el cirujano no lo encontraba. Quien creó al
    paciente (o un administrador) elige con quién lo comparte; el compartido lo
    ve entero (ficha, casos, estudios, sesiones, pedidos) pero no puede volver
    a compartirlo. La regla vive en `services/access.py`.
    """
    __tablename__ = "patient_shares"
    __table_args__ = (UniqueConstraint("patient_id", "user_id", name="uq_patient_shares_patient_user"),)

    id         = Column(Integer, primary_key=True)
    patient_id = Column(Integer, ForeignKey("patients.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id    = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    # Quién lo compartió. Nulo si esa cuenta se borra: el permiso sigue siendo
    # del paciente, no de quien lo dio (y sin SET NULL borrar la cuenta fallaba
    # con las claves foráneas activas).
    shared_by  = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at = Column(DateTime, nullable=False, default=func.now())

    patient = relationship("Patient", back_populates="shares")
    user    = relationship("User", foreign_keys=[user_id])

    def __repr__(self) -> str:
        return f"<PatientShare patient={self.patient_id} user={self.user_id}>"


# ── Study = CASO CLÍNICO ───────────────────────────────────────────────────── #
# Naming note: the table is historically called `studies`, but conceptually this
# row is a CLINICAL CASE (one episode: diagnosis, aneurysm type, planned
# treatment). The images of that episode live in `imaging_studies` — a case can
# hold several (CT + angiography + follow-up), mirroring how a hospital works and
# how DICOM is organised (Patient → Study → Series). `Case` is exported as an
# alias so new code can use the clinical name without a table rename.

class Study(Base):
    __tablename__ = "studies"

    id          = Column(Integer, primary_key=True, index=True)
    patient_id  = Column(Integer, ForeignKey("patients.id"), nullable=False, index=True)
    dicom_path  = Column(Text, nullable=False, default="")
    modality    = Column(String(16), nullable=False, default="")
    description = Column(Text, nullable=False, default="")
    acquired_at = Column(String(10), nullable=False, default="")  # fecha del caso YYYY-MM-DD
    created_at  = Column(DateTime, nullable=False, default=func.now())

    # ── Clinical case data (desktop "Nuevo Caso" — sections 3-5) ──────────── #
    sintomas_positivos    = Column(Text,         nullable=False, default="")
    dx_principal          = Column(String(500),  nullable=False, default="")
    dx_secundario         = Column(String(500),  nullable=False, default="")
    tipo_aneurisma        = Column(String(200),  nullable=False, default="")
    tratamiento_propuesto = Column(Text,         nullable=False, default="")  # comma-joined
    region_anatomica      = Column(String(300),  nullable=False, default="")
    lateralidad           = Column(String(100),  nullable=False, default="")
    angiographer          = Column(String(300),  nullable=False, default="")  # "marca | TIPO"
    # Which diagnostic-image modalities the case has (DICOM uploaded in the pipeline)
    mod_tac      = Column(Boolean, nullable=False, default=False)
    mod_angio    = Column(Boolean, nullable=False, default=False)
    mod_rm       = Column(Boolean, nullable=False, default=False)
    mod_pangio   = Column(Boolean, nullable=False, default=False)

    # ── Durable archive (LEGACY) ──────────────────────────────────────────── #
    # Kept so old rows keep working; new uploads are archived per ImagingStudy.
    storage_prefix = Column(String(300), nullable=False, default="")
    thumb_key      = Column(String(300), nullable=False, default="")
    n_files        = Column(Integer, nullable=False, default=0)
    n_slices       = Column(Integer, nullable=False, default=0)
    size_mb        = Column(Float,   nullable=False, default=0.0)

    patient  = relationship("Patient", back_populates="studies")
    sessions = relationship("PlanningSession", back_populates="study")
    imaging  = relationship(
        "ImagingStudy", back_populates="case",
        cascade="all, delete-orphan", order_by="ImagingStudy.created_at",
    )

    @property
    def session_count(self) -> int:
        return len(self.sessions)

    def __repr__(self) -> str:
        return f"<Case id={self.id} dx={self.dx_principal!r}>"


#: Clinical name for the row above — prefer `Case` in new code.
Case = Study


# ── ImagingStudy = ESTUDIO DE IMAGEN ───────────────────────────────────────── #

class ImagingStudy(Base):
    """One imaging acquisition of a clinical case (a CT, an angiography…).

    Holds the durable DICOM archive and its preview. A case can have several,
    which is what lets a single episode carry CT + angiography + a follow-up
    without inventing duplicate cases.
    """
    __tablename__ = "imaging_studies"

    id          = Column(Integer, primary_key=True, index=True)
    case_id     = Column(Integer, ForeignKey("studies.id"), nullable=False, index=True)
    patient_id  = Column(Integer, ForeignKey("patients.id"), nullable=False, index=True)
    description = Column(Text,        nullable=False, default="")
    modality    = Column(String(16),  nullable=False, default="")
    acquired_at = Column(String(10),  nullable=False, default="")   # YYYY-MM-DD
    created_at  = Column(DateTime,    nullable=False, default=func.now())

    # Durable archive — see services/storage.py. NEVER under data/ (public).
    storage_prefix = Column(String(300), nullable=False, default="")
    thumb_key      = Column(String(300), nullable=False, default="")
    n_files        = Column(Integer, nullable=False, default=0)
    n_slices       = Column(Integer, nullable=False, default=0)
    size_mb        = Column(Float,   nullable=False, default=0.0)

    case     = relationship("Study", back_populates="imaging")
    patient  = relationship("Patient")
    sessions = relationship("PlanningSession", back_populates="imaging_study")

    @property
    def archived(self) -> bool:
        return bool(self.storage_prefix)

    def __repr__(self) -> str:
        return f"<ImagingStudy id={self.id} case={self.case_id} {self.modality!r}>"


# ── PlanningSession ────────────────────────────────────────────────────────── #

class PlanningSession(Base):
    """One saved planning workflow snapshot.

    Linked to the UUID temp-directory via `session_id`.
    Morphometry fields are snapshotted at save-time for longitudinal queries
    without needing the temp directory to still exist.
    """
    __tablename__ = "planning_sessions"

    id           = Column(Integer, primary_key=True, index=True)
    session_id   = Column(String(64), unique=True, nullable=False, index=True)
    # study_id = the CLINICAL CASE; imaging_study_id = the images actually
    # analysed. Both nullable so a session can exist before being linked.
    study_id     = Column(Integer, ForeignKey("studies.id"),  nullable=True, index=True)
    imaging_study_id = Column(Integer, ForeignKey("imaging_studies.id"), nullable=True, index=True)
    patient_id   = Column(Integer, ForeignKey("patients.id"), nullable=True, index=True)
    label        = Column(String(256), nullable=False, default="")
    # True cuando alguien puso el nombre a mano (renombrar): «Guardar progreso»
    # ya no lo pisa con la etiqueta automática «<nombre> · <paso>».
    label_custom = Column(Boolean, nullable=False, default=False, server_default=false())
    # La sesión se abrió por la vía rápida de urgencia. La pone el guardado y
    # nunca se quita: «Reanudar» sabe dónde abrirla y se listan las urgencias.
    urgencia     = Column(Boolean, nullable=False, default=False, server_default=false())
    current_step = Column(Integer, nullable=False, default=0)

    # Morphometry snapshot for longitudinal comparison
    max_diameter_mm     = Column(Float, nullable=True)
    neck_mm             = Column(Float, nullable=True)
    dome_height_mm      = Column(Float, nullable=True)
    volume_mm3          = Column(Float, nullable=True)
    ar                  = Column(Float, nullable=True)   # Aspect Ratio
    dnr                 = Column(Float, nullable=True)   # Dome-to-Neck Ratio
    bf                  = Column(Float, nullable=True)   # Bottleneck Factor
    ui                  = Column(Float, nullable=True)   # Undulation Index
    rupture_risk_label  = Column(String(16), nullable=True)

    # Segmentation metadata
    seg_n_vertices  = Column(Integer, nullable=True)
    seg_n_faces     = Column(Integer, nullable=True)
    dicom_modality  = Column(String(16), nullable=True)

    file_size_kb = Column(Float, nullable=False, default=0.0)
    # Bytes de la carpeta guardada, cacheados al guardar (F2-73). Nulo en las
    # filas anteriores: se calcula al listarlas y se guarda entonces.
    size_bytes = Column(Integer, nullable=True)

    created_at = Column(DateTime, nullable=False, default=func.now())
    updated_at = Column(DateTime, nullable=False, default=func.now(), onupdate=func.now())

    patient = relationship("Patient", back_populates="sessions")
    study   = relationship("Study",   back_populates="sessions")
    imaging_study = relationship("ImagingStudy", back_populates="sessions")

    def __repr__(self) -> str:
        return f"<PlanningSession id={self.id} session_id={self.session_id!r}>"


# ── CaseCapture ────────────────────────────────────────────────────────────── #

class CaseCapture(Base):
    """Una imagen del visor guardada por el profesional, adjunta al estudio.

    Cuelga del ESTUDIO DE IMAGEN y no del caso: una captura nace de la malla
    de una adquisición concreta, así que un caso con TAC y angiografía de
    control sabe de cuál salió cada imagen. El caso y el paciente se guardan
    al lado para poder listar por cualquiera de los tres sin recorrer la
    cadena entera.

    El PNG no está aquí: vive en el archivo durable (`services.storage`), que
    es donde ya está el DICOM, y se sirve solo por endpoint autenticado. Nunca
    bajo `data/`, que es StaticFiles.

    `state_json` es lo que hace útil la captura dentro de seis semanas: el
    paso, la cámara, el candidato, el umbral y las medidas que había en
    pantalla. Sin eso queda una imagen bonita que nadie puede situar.
    """
    __tablename__ = "case_captures"

    id       = Column(Integer, primary_key=True, index=True)
    imaging_study_id = Column(Integer, ForeignKey("imaging_studies.id"), nullable=False, index=True)
    case_id  = Column(Integer, ForeignKey("studies.id"),  nullable=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"), nullable=True, index=True)
    # La sesión viva en la que se tomó. Informativa: se purga a las 24 h, así
    # que no se puede depender de ella para nada, ni es clave foránea.
    session_id = Column(String(64), nullable=False, default="")

    step        = Column(String(32),  nullable=False, default="")
    label       = Column(String(256), nullable=False, default="")
    storage_key = Column(String(300), nullable=False)
    width       = Column(Integer, nullable=False, default=0)
    height      = Column(Integer, nullable=False, default=0)
    size_bytes  = Column(Integer, nullable=False, default=0)
    state_json  = Column(Text,    nullable=False, default="{}")
    # Una grabación del visor es una captura más, con otro tipo: misma
    # adquisición, mismo archivo privado, misma galería. Las filas anteriores
    # son todas PNG.
    media_type  = Column(String(32), nullable=False, default="image/png")
    duration_s  = Column(Float,      nullable=False, default=0.0)

    created_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime, nullable=False, default=func.now())

    imaging_study = relationship("ImagingStudy")
    case          = relationship("Study")
    patient       = relationship("Patient")
    author        = relationship("User")

    def __repr__(self) -> str:
        return f"<CaseCapture id={self.id} imaging_study={self.imaging_study_id} {self.label!r}>"


# ── LesionConfirmation ─────────────────────────────────────────────────────── #

class LesionConfirmation(Base):
    """Dónde está la lesión según el profesional: la verdad con que medir el detector.

    El detector se ha ajustado con dos casos con diagnóstico. Cada fila es uno
    más: el candidato que el profesional confirma, un punto que marca a mano
    cuando el detector no la encontró, o la constancia de que el estudio no
    tiene aneurisma.

    Cuelga del ESTUDIO DE IMAGEN, no de la sesión: la sesión se purga a las 24 h
    y el estudio archivado conserva el DICOM, que es lo que permite volver a
    pasar un detector nuevo sobre el mismo caso. Para eso van también los
    parámetros con que se hizo la malla (`seg_params_json`) y la lista de
    candidatos tal como salió (`candidates_json`).

    Sin texto libre: nada que el profesional escriba entra aquí. La posición va
    en mm del mismo marco que la malla y el volumen.
    """
    __tablename__ = "lesion_confirmations"

    id               = Column(Integer, primary_key=True, index=True)
    imaging_study_id = Column(Integer, ForeignKey("imaging_studies.id"), nullable=True, index=True)
    case_id          = Column(Integer, ForeignKey("studies.id"),  nullable=True, index=True)
    patient_id       = Column(Integer, ForeignKey("patients.id"), nullable=True, index=True)
    session_id       = Column(String(64), nullable=False, default="", index=True)

    # "candidate" | "marked" | "no_lesion"
    source = Column(String(16), nullable=False)
    x_mm   = Column(Float, nullable=True)
    y_mm   = Column(Float, nullable=True)
    z_mm   = Column(Float, nullable=True)
    # Puesto (1 = primero) del candidato que ES la lesión; None si ninguno lo era.
    candidate_rank = Column(Integer, nullable=True)
    n_candidates   = Column(Integer, nullable=False, default=0)
    channels       = Column(String(64), nullable=False, default="")
    modality       = Column(String(16), nullable=False, default="")
    seg_params_json  = Column(Text, nullable=False, default="{}")
    candidates_json  = Column(Text, nullable=False, default="[]")

    # Una confirmación nueva del mismo estudio sustituye a la anterior, que se
    # queda (retirada) para que el historial no se reescriba.
    retracted  = Column(Boolean, nullable=False, default=False)
    created_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime, nullable=False, default=func.now())

    def __repr__(self) -> str:
        return f"<LesionConfirmation id={self.id} {self.source} rank={self.candidate_rank}>"
