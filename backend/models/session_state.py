"""Session save / restore models.

Matches prospective/io/session.py (SessionData dataclass).
Allows the user to save progress and resume from any step.
"""
from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from .clips import PlacedClipsState
from .dicom import SeriesInfo
from .puerto import PortState
from .trajectory import TrajectoryResult
from .treatment import TreatmentDecisionRequest, TreatmentDecisionResult


#: Índice del último paso del flujo (el Informe). Va a la par de
#: `frontend/src/pipeline/steps.ts`.
LAST_STEP = 7

class SessionSaveRequest(BaseModel):
    """Request to persist the current session state."""

    session_id: str
    label: str = Field("", description="Optional user label for this saved session")
    patient_id: int | None = Field(
        None, description="Associate this session with a patient record"
    )
    study_id: int | None = Field(
        None, description="Clinical case this session belongs to"
    )
    imaging_study_id: int | None = Field(
        None, description="Imaging study (acquisition) this session analysed"
    )
    # «Reanudar» da a la sesión viva un id nuevo; guardar por ese id añadía una
    # fila más en «Sesiones guardadas» cada vez (seis casi iguales en la ficha
    # del paciente de prueba). Por defecto se guarda sobre la sesión de la que
    # salió; `False` la guarda como una sesión nueva, como antes.
    overwrite_origin: bool = Field(
        True,
        description=(
            "If this live session was resumed from a saved one and has no record of "
            "its own yet, update that saved record (it takes this session's id) "
            "instead of adding a new one. False saves it as a new session."
        ),
    )
    urgencia: bool = Field(
        False,
        description=(
            "La sesión viene de la vía rápida de urgencia. Marca la fila y nunca "
            "la quita: omitirla en un guardado posterior no la desmarca."
        ),
    )
    urgencia_abierta_en: datetime | None = Field(
        None,
        description=(
            "Cuándo se abrió la urgencia (la hora del navegador al empezar). El primer "
            "guardado la escribe en el estado de la sesión y nunca se pisa: la etiqueta, "
            "la cabecera, la lista y el informe corto dicen todos la misma hora."
        ),
    )
    # Ocho pasos desde que «Fabricación» entró antes del informe (índices 0–7).
    # El tope seguía en 6: guardar el progreso estando en el Informe se
    # rechazaba, y el botón del propio informe guardaba un 6, que ya es
    # Fabricación, así que «Reanudar» dejaba un paso antes de donde se guardó.
    current_step: int = Field(
        0, ge=0, le=LAST_STEP,
        description="Current workflow step index (0-based: 0=Carga … 6=Fabricación, 7=Informe)"
    )


class SessionSaveResult(BaseModel):
    """Confirmation of a successful session save."""

    file_path: str = Field(..., description="Server-side path of the saved .prospective file")
    download_url: str = Field(..., description="URL to download the session file")
    saved_at: datetime


class ViewerWindow(BaseModel):
    """Ventana y nivel de los cortes, tal como los dejó el profesional."""

    wc: float = Field(..., description="Centro de la ventana (nivel)")
    ww: float = Field(..., gt=0, description="Anchura de la ventana")


class ReportUrls(BaseModel):
    """Los documentos ya generados que siguen en disco."""

    pdf_url: str | None = Field(None, description="Informe PDF, si existe el fichero")
    dicom_sr_url: str | None = Field(None, description="DICOM SR, si existe el fichero")
    pdf_current: bool = Field(
        False,
        description=(
            "El PDF se generó con el plan que la sesión tiene ahora. False si el "
            "plan cambió después o no se sabe con cuál se generó: hay que regenerarlo."
        ),
    )
    sr_current: bool = Field(False, description="Lo mismo para el DICOM SR")


class SessionRestoreResult(BaseModel):
    """Result of loading a saved session."""

    session_id: str = Field(..., description="New session_id for this restored session")
    current_step: int = Field(..., description="Step the session was saved at")
    label: str
    has_segmentation: bool
    has_detection: bool
    has_morphometry: bool
    has_plan: bool
    restored_at: datetime
    # Rehydration payload — lets the frontend repopulate the store without re-upload.
    mesh_url: str = Field("", description="URL of the restored vessel mesh (empty if none)")
    n_vertices: int = Field(0, description="Vertex count of the restored mesh")
    n_faces: int = Field(0, description="Face count of the restored mesh")
    modality: str = Field("", description="DICOM modality of the restored volume")
    patient_id: int | None = Field(None, description="Patient this session belongs to")
    study_id: int | None = Field(None, description="Clinical case this session belongs to")
    study_label: str = Field("", description="Human label of that case, for the breadcrumb")
    imaging_study_id: int | None = Field(
        None, description="Imaging study this session was analysing"
    )
    series: SeriesInfo | None = Field(
        None,
        description=(
            "Series of the restored volume. Without it the upload step shows an "
            "empty drop zone even though the viewer is already rendering the MPR."
        ),
    )
    # Cómo se hizo la malla restaurada. Las sesiones guardadas antes de que
    # existieran no las tienen: 0 / "" y el frontend cae a lo de antes.
    downsample_factor: int = Field(
        0, description="Submuestreo con el que se segmentó la malla (1 = nativa; 0 = desconocido)"
    )
    method: str = Field("", description="Método de segmentación ('tubular' o 'threshold'; '' = desconocido)")
    fallback_note: str = Field(
        "", description="Por qué el servidor bajó a media resolución, si lo hizo"
    )
    # Sin él, el MIP de la sesión reanudada caía al 60 % del rango en vez de
    # anclarse a la banda de la segmentación (UNI-88).
    threshold_lower: float | None = Field(
        None, description="Umbral inferior con el que se hizo la malla (HU); null = desconocido"
    )
    centerline_mesh_url: str = Field(
        "",
        description=(
            "URL of the restored centreline (empty if the session had none). "
            "Without it the centreline-guided stent stays unavailable even "
            "though its geometry came back with the snapshot."
        ),
    )
    centerline_arc_mm: float = Field(
        0.0, description="Total arc length of the restored centreline (mm)"
    )
    # ── Lo hecho a mano después de detectar (familia S) ──────────────────── #
    # Reanudar volvía sin nada de esto aunque estuviera en el estado: la
    # decisión (y con ella «Planificar dispositivos» apagado), el corredor, la
    # lista editable de clips, la ventana y los enlaces del informe. Null =
    # no se hizo (o se borró) en la sesión guardada.
    treatment: TreatmentDecisionResult | None = Field(
        None, description="La recomendación guardada, igual que la devolvió el motor"
    )
    treatment_inputs: TreatmentDecisionRequest | None = Field(
        None, description="Las entradas clínicas con que se pidió (con el session_id nuevo)"
    )
    trajectory: TrajectoryResult | None = Field(
        None, description="La trayectoria guardada con su ángulo, profundidad y corredor"
    )
    port: PortState | None = Field(
        None, description="El puerto tubular guardado (plan, revisión y medida); null = no hay"
    )
    placed_clips: PlacedClipsState | None = Field(
        None, description="La lista editable de clips colocados y su verificación"
    )
    window: ViewerWindow | None = Field(
        None, description="Ventana y nivel de los cortes; null = la del DICOM"
    )
    report_urls: ReportUrls | None = Field(
        None, description="Enlaces al PDF y al SR ya generados, si siguen en disco"
    )
    urgencia: bool = Field(False, description="La sesión guardada es una urgencia (vía rápida)")
    created_at: datetime | None = Field(
        None,
        description=(
            "Cuándo se guardó por primera vez la sesión (en una urgencia, cuándo se "
            "abrió: se guarda nada más subir el estudio). Sin zona, en UTC. null "
            "si la sesión no tiene fila guardada."
        ),
    )
    abierta_en: datetime | None = Field(
        None,
        description=(
            "Cuándo se abrió la urgencia (`urgencia.abierta_en`); en una anterior a "
            "guardarla, `created_at`. Sin zona, en UTC. null si no es una urgencia con fila."
        ),
    )
    ref: str = Field(
        "",
        description=(
            "La referencia de la sesión (`urgencia.ref`, la apunta el primer guardado de "
            "una urgencia y no cambia al reabrir); sin ella, los 8 primeros caracteres del "
            "id de su fila guardada (o de la sesión, si no tiene). La del informe corto."
        ),
    )
    site: str | None = Field(
        None,
        description=(
            "La localización elegida (`clinical.site`), también «Desconocida / No "
            "especificada»; null si no se eligió ninguna. Se devuelve tal cual porque la "
            "morfometría la da como null cuando es desconocida."
        ),
    )
    lesion_confirmed: bool = Field(
        False,
        description=(
            "Hay una confirmación de lesión vigente para esta sesión (por su "
            "estudio o por su linaje de sesiones)"
        ),
    )


class SessionListItem(BaseModel):
    """One entry in the user's saved session list."""

    id: int
    session_id: str
    label: str
    current_step: int
    patient_name: str = ""
    created_at: datetime
    updated_at: datetime
    file_size_kb: float
    size_bytes: int = 0
    urgencia: bool = False


class UrgenciaItem(BaseModel):
    """Una urgencia sin paciente de quien la abrió (o de todos, para un administrador)."""

    session_id: str
    created_at: datetime
    abierta_en: datetime = Field(..., description="Cuándo se abrió la urgencia; sin ella, created_at")
    estado: Literal["sin_segmentar", "sin_confirmar", "lista"] = Field(
        ..., description="Qué falta: segmentar, confirmar la lesión, o nada (hay recomendación)")
    calidad: str | None = Field(None, description="Nivel del semáforo de calidad del estudio; null si no consta")
    max_diameter_mm: float | None = None
    recomendacion: str | None = Field(None, description="Etiqueta de la vía recomendada, sin cifras")
    ref: str = Field("", description="La referencia del informe corto (`urgencia.ref`); sin ella, el id de la fila")


class SavedSessionDeleted(BaseModel):
    """Lo que cierra el borrado de una guardada."""

    vivas_cerradas: list[str] = Field(
        default_factory=list,
        description="Ids de las sesiones abiertas que se cerraron con ella (urgencia propia sin paciente)",
    )


class SavedSessionRenameIn(BaseModel):
    """Nuevo nombre de una sesión guardada."""

    label: str

    @field_validator("label")
    @classmethod
    def _nombre(cls, v: str) -> str:
        v = (v or "").strip()
        if not v:
            raise ValueError("El nombre de la sesión no puede estar vacío.")
        if len(v) > 256:
            raise ValueError("El nombre de la sesión admite como máximo 256 caracteres.")
        return v
