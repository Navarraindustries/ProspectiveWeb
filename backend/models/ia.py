"""La IA en la detección (nnU-Net sobre angio-TC): lo que sale por la API.

Va aparte del detector geométrico (`models/detection.py`): ni su lista ni su
orden cambian. Es investigación, y en pantalla va rotulada como tal.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from .detection import Position3D


class IaAvance(BaseModel):
    """Por dónde va el cálculo de fondo (unos 40 min por estudio en CPU)."""

    hecho: int = Field(..., ge=0, description="Bloques del volumen ya leídos")
    total: int = Field(..., ge=1, description="Bloques en total")
    quedan_s: float | None = Field(
        None, description="Segundos que quedan, al ritmo de los bloques ya leídos; None si aún no se sabe")


class IaCandidato(BaseModel):
    """Un sitio que la IA marca como posible aneurisma."""

    id: str = Field(..., description="Identificador («ia-001»), en orden de confianza")
    center_mm: Position3D = Field(
        ..., description="Centro en el marco de la sesión (mm), el mismo de las mallas y los candidatos geométricos")
    volumen_mm3: float = Field(..., description="Volumen de lo que marcó la IA (mm³); no es la medida del saco")
    confianza: float = Field(..., ge=0.0, le=1.0, description="Probabilidad máxima que le dio el modelo")
    mesh_url: str = Field(
        "", description="Malla (.vtp) de la pared del vaso alrededor del centro; vacía si no hay vaso a esa distancia")
    en_vaso: bool = Field(
        False, description="Hay pared del vaso de la sesión alrededor del centro. Sin malla segmentada es siempre False")
    coincide_con: str | None = Field(
        None, description="El candidato geométrico aceptado más cercano, a 5 mm como mucho, uno a uno («cand-001»)")
    distancia_mm: float | None = Field(None, description="Distancia a ese candidato (mm)")


class IaDeteccion(BaseModel):
    """Situación de la IA en una sesión."""

    estado: Literal["no_disponible", "no_aplica", "sin_calcular", "en_curso", "listo", "error"] = Field(
        ...,
        description=(
            "«no_disponible»: el servidor no tiene la IA configurada, o no puede calcular este estudio y no hay "
            "resultado guardado. «no_aplica»: no es TC. «sin_calcular»: se puede pedir con POST. «en_curso»: "
            "calculando (ver `avance`). «listo»: hay resultado, aunque sea sin candidatos. «error»: el último "
            "cálculo falló, o el resultado no se pudo situar en la imagen (ver `motivo`)."
        ),
    )
    motivo: str | None = Field(None, description="Una frase para la pantalla: por qué está así o qué falta")
    avance: IaAvance | None = Field(None, description="Solo «en_curso», desde que empieza el primer bloque")
    candidatos: list[IaCandidato] = Field(default_factory=list, description="Solo «listo»: de más a menos confianza")
    calculado_el: str | None = Field(None, description="Cuándo se calculó (ISO 8601, hora local)")
    segundos: float | None = Field(None, description="Cuánto tardó el cálculo")
    modelo: str | None = Field(None, description="Qué modelo lo calculó")
