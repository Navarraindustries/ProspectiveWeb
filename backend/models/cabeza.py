"""Piel y hueso de la TC para el visor 3D: lo que sale por la API."""
from __future__ import annotations

from pydantic import BaseModel


class HeadSurfacesOut(BaseModel):
    available: bool                     # hay al menos una de las dos mallas
    reason: str                         # por qué no hay, o cuál falta; vacío si están las dos
    skin_url: str | None                # malla de la piel (mm del volumen), si salió
    bone_url: str | None                # malla del hueso, si salió
