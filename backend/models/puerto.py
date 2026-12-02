"""Puerto tubular: lo que entra y sale por la API. Milímetros en el marco de la aplicación."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel

from .detection import Position3D


class PortPlanRequest(BaseModel):
    a: Position3D                       # entrada
    b: Position3D                       # centro de la boca
    dock_distance_mm: float | None = None
    dock_source: Literal["manual", "hueso"] = "manual"
    inner_diameter_mm: float = 13.5
    wall_mm: float = 1.0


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
