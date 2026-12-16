"""Puerto tubular: lo que entra y sale por la API. Milímetros en el marco de la aplicación."""
from __future__ import annotations

import math
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from .detection import Position3D


class PortPlanRequest(BaseModel):
    a: Position3D                       # entrada
    b: Position3D                       # centro de la boca
    dock_distance_mm: float | None = None
    dock_source: Literal["manual", "hueso"] = "manual"
    inner_diameter_mm: float = 13.5
    wall_mm: float = 1.0
    # El modelo de la pieza que se pinta (None: el cilindro genérico) y su giro
    # alrededor del eje. Solo se guardan: la medida es la del cilindro. Un plan
    # guardado antes de que existieran se lee con estos valores por defecto.
    model_id: str | None = Field(None, max_length=120)
    roll_deg: float = Field(0.0, allow_inf_nan=False)   # grados, en [0, 360)
    # La serie sobre la que se marcaron A y B. Solo se comprueba al guardar (409
    # si ya es otra); el plan se guarda sin ella. None: no se comprueba.
    series_id: str | None = Field(None, max_length=256)

    @field_validator("model_id")
    @classmethod
    def _sin_modelo(cls, v: str | None) -> str | None:
        # Una sola manera de decir «genérico»: dos harían dos planes del mismo.
        return (v or "").strip() or None

    @field_validator("roll_deg")
    @classmethod
    def _una_vuelta(cls, v: float) -> float:
        giro = math.fmod(v, 360.0)
        if giro < 0:
            giro += 360.0
        # −1e-20 + 360 redondea a 360; y «+ 0.0» quita el signo a un −0.0.
        return 0.0 if giro >= 360.0 else giro + 0.0


class PortVesselOut(BaseModel):
    depth_mm: float                     # desde A; negativa entre C y A
    calibre_mm: float | None
    vertices: int


class PortResultOut(BaseModel):
    depth_mm: float
    dock_to_mouth_mm: float | None
    outer_diameter_mm: float
    axis: Position3D
    c: Position3D | None
    vessels_evaluated: bool
    vessels_reason: str
    min_clearance_mm: float | None
    clearance_point: Position3D | None
    clearance_depth_mm: float | None
    clearance_state: str
    mesh_resolution_mm: float | None
    crossed: list[PortVesselOut]
    voxel_mm: list[float] | None        # (x, y, z) del volumen, si lo hay
    computed_at: str


class PortState(BaseModel):
    plan: PortPlanRequest | None
    revision: int
    result: PortResultOut | None
    stale: bool                         # hay plan, no hay resultado y sí malla
    dock_note: str                      # por qué no hay acople propuesto, si se pidió


class DockProposalOut(BaseModel):
    distance_mm: float | None
    reason: str


class PortModelOut(BaseModel):
    """Un modelo del puerto de la carpeta de modelos (`services/puerto_modelos.py`)."""
    id: str                             # estable mientras el fichero conserve su nombre
    name: str                           # «13 × 8 × 30 mm», o el nombre del fichero
    lumen_mm: list[float] | None        # [mayor, menor], del nombre del fichero
    tube_length_mm: float | None        # del nombre del fichero
    tip_outer_mm: list[float] | None    # [mayor, menor] de la sección exterior de la punta, medida
    total_length_mm: float | None       # de la punta al tope del cabezal, medido
    measured_tube_length_mm: float | None   # de la punta a donde empieza el cabezal, medido
    triangles: int
    valid: bool                         # cumple la convención del fichero: su malla se sirve
    reason: str                         # por qué no, si no la cumple
    mesh_url: str | None                # la malla en el marco canónico (VTP); None si no es válido


class PortTailorRequest(BaseModel):
    """Para ajustar el puerto al tumor: la entrada y, si se marcó, el objetivo."""
    a: Position3D
    b: Position3D | None = None


class PortTailorOut(BaseModel):
    """La boca sobre el tumor, la sección y el giro (services/puerto_a_medida.py)."""
    b: Position3D
    depth_mm: float
    tumor_width_mm: list[float]          # [mayor, menor] del tumor visto desde el tubo
    model_id: str | None
    section_mm: list[float] | None       # luz [mayor, menor] de la sección elegida
    roll_deg: float
    covers: bool                         # la luz abarca el ancho del tumor
    warnings: list[str]
