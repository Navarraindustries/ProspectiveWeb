"""El tumor marcado (DICOM SEG) sobre la serie cargada: routers/tumor.py."""
from __future__ import annotations

from pydantic import BaseModel, Field

from models.detection import Position3D


class TumorOut(BaseModel):
    tumor_mesh_url: str
    enhancing_mesh_url: str | None = Field(
        None, description="Part that enhances on contrast T1 (what blue light tends to light up); null if none")
    volume_cc: float
    enhancing_cc: float
    center: Position3D = Field(..., description="Tumour centre in the mesh frame (mm from voxel 0)")
    same_series: bool = Field(..., description="The SEG names the loaded series among its references")
    brain_mesh_url: str | None = Field(None, description="Brain surface from its own DICOM SEG, if loaded")
    source_name: str = ""
    warnings: list[str] = Field(default_factory=list)
