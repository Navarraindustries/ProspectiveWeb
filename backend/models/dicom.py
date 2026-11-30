"""DICOM upload and series metadata models."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class SpacingXYZ(BaseModel):
    x: float = Field(..., description="In-plane pixel spacing X (mm)")
    y: float = Field(..., description="In-plane pixel spacing Y (mm)")
    z: float = Field(..., description="Slice thickness / spacing Z (mm)")


class MotivoCalidad(BaseModel):
    nivel: Literal["bueno", "aceptable", "limitado", "no_apto"]
    codigo: str = Field(..., description="grosor, pixel, voxel, campo, cobertura, filtro, derivada, …")
    texto: str


class CalidadEstudio(BaseModel):
    """Qué tanto se puede confiar en lo medido sobre la serie (solo cabeceras)."""

    nivel: Literal["bueno", "aceptable", "limitado", "no_apto"]
    resumen: str = Field("", description="«Cortes de 0,63 mm; píxel de 0,45 mm; cubre 140 mm.»")
    equipo: str = Field("", description="Manufacturer y ManufacturerModelName, tal cual")
    grosor_corte_mm: float | None = Field(None, description="Resolución efectiva a lo largo de los cortes (TC y RM)")
    cobertura_mm: float | None = Field(None, description="Extensión de la pila de cortes")
    motivos: list[MotivoCalidad] = Field(default_factory=list)
    recomendacion: str | None = Field(None, description="Qué pedir al centro para un estudio mejor")


class SeriesInfo(BaseModel):
    """Metadata returned after uploading and reading a DICOM series."""

    session_id: str = Field(..., description="Unique session identifier (UUID)")
    series_id: str = Field(..., description="DICOM Series Instance UID")
    description: str = Field(..., description="Series description from DICOM header")
    modality: str = Field(..., description="DICOM Modality tag (CT, XA, MR, …)")
    slices: int = Field(..., description="Number of slices in the volume")
    spacing: SpacingXYZ = Field(..., description="Voxel spacing in mm (x, y, z)")
    window_center: float = Field(..., description="DICOM WindowCenter (HU)")
    window_width: float = Field(..., description="DICOM WindowWidth (HU)")
    is_projection: bool = Field(
        False,
        description=(
            "True when the series appears to be a 2D projection "
            "(< 10 slices or spacing_z > 4 × spacing_xy). "
            "3D segmentation will not be meaningful."
        ),
    )
    projection_warning: str | None = Field(
        None,
        description="Human-readable warning message when is_projection is True",
    )
    geometry_warning: str | None = Field(
        None,
        description=(
            "Missing slices, repeated positions, irregular spacing or gantry tilt "
            "found in the slice positions: measurements along z may come out scaled."
        ),
    )
    calidad: CalidadEstudio | None = Field(
        None,
        description="Semáforo de calidad del estudio: grosor de corte, píxel, cobertura, tipo de imagen",
    )
    size_mb: float = Field(..., description="Estimated volume size in RAM (MB)")
    acquisition_date: str = Field(
        "",
        description=(
            "Acquisition date as YYYY-MM-DD (AcquisitionDate, else SeriesDate, "
            "ContentDate, StudyDate); empty when the header has none"
        ),
    )
    acquisition_time: str = Field(
        "",
        description="Acquisition time as HH:MM (AcquisitionTime, else SeriesTime, ContentTime); empty when absent",
    )
    session_ttl_hours: float = Field(
        24.0,
        description=(
            "Hours after creation at which an unsaved live session is purged "
            "(SESSION_TTL_HOURS on the server)"
        ),
    )


class UploadResult(BaseModel):
    """Returned immediately after the DICOM upload is accepted."""

    session_id: str = Field(..., description="Session ID to use in all subsequent calls")
    series: list[SeriesInfo] = Field(
        ..., description="One entry per DICOM series found in the uploaded files"
    )
    total_files: int = Field(..., description="Number of DICOM files received")
