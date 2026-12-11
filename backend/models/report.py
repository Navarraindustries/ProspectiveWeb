"""Report generation models.

Matches prospective/io/report_generator.py and prospective/ui/widgets/report_panel.py.
Step 6 — Exportar › Informe PDF + Impresión 3D.
"""
from __future__ import annotations

from datetime import date

from pydantic import BaseModel, Field


class ReportRequest(BaseModel):
    """All data needed to generate the surgical PDF report."""

    session_id: str

    # Patient / surgeon information (filled in the report panel form)
    patient_name: str = Field("", description="Full patient name for the report header")
    patient_dob: str = Field("", description="Date of birth YYYY-MM-DD")
    patient_sex: str = Field("", description="M / F / O")
    hospital_id: str = Field("", description="Hospital / HIS identifier")
    surgeon_name: str = Field("", description="Lead surgeon name")
    institution: str = Field("", description="Hospital or institution name")
    report_date: str = Field("", description="Report date YYYY-MM-DD (defaults to today)")
    clinical_notes: str = Field("", description="Free-text clinical observations")
    include_3d_screenshot: bool = Field(
        True,
        description="Include a screenshot of the current 3D view in the report"
    )

    # Optional: 3D screenshot from the browser VTK viewer (base64-encoded PNG)
    screenshot_png_b64: str | None = Field(
        None,
        description=(
            "Base64-encoded PNG screenshot of the 3D viewer. "
            "When provided it is embedded in the report as the aneurysm image."
        ),
    )

    # Las capturas guardadas que el profesional quiere DENTRO del informe.
    capture_ids: list[int] = Field(
        default_factory=list,
        description=(
            "Ids de las capturas guardadas que se incluyen, EN EL ORDEN en que "
            "se quieren ver. Vacío = ninguna. Las elige el profesional: el "
            "informe no mete todas las del caso ni escoge por su cuenta."
        ),
    )

    # Optional: override morphometry values shown in the report
    force_morphometry_note: str | None = Field(
        None,
        description="If set, shown as a red note under morphometry (e.g. 'Cuello no detectado')"
    )


class ShortReportRequest(BaseModel):
    """POST /api/report/short: el informe de una página de la vía rápida."""

    session_id: str
    hora_abierta: str | None = Field(
        None, max_length=32,
        description=(
            "La hora de apertura de la urgencia tal como la ve la persona (\"30/11 23:48\"): "
            "el navegador la formatea con la misma función que la etiqueta y la lista, porque "
            "el servidor no conoce su zona. Sin ella, la hora local del servidor."
        ),
    )
    hora_generada: str | None = Field(
        None, max_length=32,
        description="La hora de generar el informe, formateada por el navegador como `hora_abierta`.",
    )
    screenshot_png_b64: str | None = Field(
        None,
        description=(
            "Captura PNG del visor en base64, la misma que admite el informe completo. "
            "Si llega y se lee, se pinta como mucho a media página; si no se lee, el "
            "informe sale sin imagen."
        ),
    )


class PatientSheetRequest(BaseModel):
    """POST /api/report/patient-sheet: la hoja de una página para el paciente."""

    session_id: str
    fecha: date | None = Field(
        None,
        description=(
            "El día (AAAA-MM-DD) que lleva la hoja, el del navegador: el servidor no conoce la "
            "zona de quien la imprime. Sin él, el día del servidor."
        ),
    )
    screenshot_png_b64: str | None = Field(
        None,
        description=(
            "Captura PNG del visor en base64, la misma que el informe corto. Si no se lee, la "
            "hoja sale sin foto."
        ),
    )


class ReportResult(BaseModel):
    """URLs and metadata of the generated export files."""

    pdf_url: str | None = Field(
        None, description="Download URL of the generated PDF report"
    )
    dicom_sr_url: str | None = Field(
        None, description="Download URL of the DICOM Structured Report (.dcm)"
    )
    stl_url: str | None = Field(
        None, description="Download URL of the exported STL mesh for 3D printing"
    )
    generated_at: str = Field(..., description="ISO-8601 timestamp of generation")
    page_count: int | None = Field(
        None, description="Number of pages in the generated PDF"
    )


class ExportRequest(BaseModel):
    """Request for mesh export (STL for 3D printing)."""

    session_id: str
    include_vessel_tree: bool = Field(
        True, description="Include the full vascular tree mesh"
    )
    include_aneurysm_dome: bool = Field(
        True, description="Include the isolated aneurysm dome mesh"
    )
    include_skull: bool = Field(
        False, description="Include the skull surface mesh (adds volume)"
    )
    scale_factor: float = Field(
        1.0, gt=0.0,
        description="Uniform scale factor applied before STL export (1.0 = real size)"
    )


class GlbExportResult(BaseModel):
    """La escena en glTF binario: un objeto por malla, con color, en metros."""

    glb_url: str = Field(..., description="URL /data/… del .glb")
    parts: list[str] = Field(..., description="Objetos incluidos, en orden")
    size_kb: float


class DicomSegResult(BaseModel):
    """La segmentación en DICOM SEG, sobre la serie original."""

    seg_url: str = Field(..., description="URL /data/… del .dcm")
    segments: list[str] = Field(..., description="Segmentos incluidos: «Vaso», «Aneurisma»")
    n_frames: int
    voxel_volumes_mm3: dict[str, float] = Field(..., description="Volumen de cada segmento en la rejilla original")
    mesh_volumes_mm3: dict[str, float] = Field(..., description="Volumen de la malla de la que sale")
    warnings: list[str] = Field(default_factory=list)
