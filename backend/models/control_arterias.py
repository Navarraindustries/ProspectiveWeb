"""Orden de control de las arterias que llegan al aneurisma."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from models.detection import Position3D

Papel = Literal["entrada", "rama"]


class ArteriaMarcada(BaseModel):
    id: str = Field(..., min_length=1, max_length=40, description="Stable id chosen by the client")
    papel: Papel = Field(..., description="'entrada' (feeds the aneurysm) or 'rama' (leaves it; blood may come back through it)")
    clic: Position3D = Field(..., description="Point marked on the artery, away from the neck (mm)")
    nombre: str = Field("", max_length=40, description="Name given by the user (e.g. «M1»)")
    cierre_mm: float | None = Field(None, ge=0, description="Where the temporary clip goes, in mm along the artery; null = proposed")


class ControlArteriasRequest(BaseModel):
    arterias: list[ArteriaMarcada] = Field(..., max_length=8, description="In closing order")


class ArteriaOut(BaseModel):
    id: str
    papel: Papel
    nombre: str = ""
    clic: Position3D
    puntos: list[list[float]] = Field(..., description="Axis, from the neck (or the junction) outwards (mm)")
    radios: list[float] = Field(..., description="Radius at each point (mm)")
    largo_mm: float
    cierre_mm: float = Field(..., description="Temporary clip position, mm from the first point")
    diametro_mm: float = Field(..., description="Diameter where the clip goes")
    une_a: str | None = Field(None, description="Id of the artery it joins; null = the neck")
    une_mm: float = Field(0.0, description="Where it joins it, mm from that artery's first point")
    avisos: list[str] = Field(default_factory=list)


class ControlArteriasResult(BaseModel):
    cuello: Position3D
    cuello_medido: bool = Field(..., description="False = no measured neck yet; the candidate's centre was used")
    arterias: list[ArteriaOut]
