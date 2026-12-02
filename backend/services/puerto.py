"""Puerto tubular: un cilindro recto con tres puntos sobre un mismo eje.

- A: la entrada, donde el cilindro toca el cráneo.
- B: el centro de la boca, el punto al que apunta el cilindro.
- C: el acople, sobre el eje y hacia fuera de A (opcional), a una distancia
  A→C dada. Si hay acople, el cilindro empieza en C; si no, en A.

El eje va de A a B. Todo en milímetros, en el marco de la aplicación (x
columna, y fila, z corte; índice × espaciado, origen 0). Este módulo solo hace
las cuentas: no depende del resto del backend.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

Punto = tuple[float, float, float]

# Rangos admitidos (mm).
DIAMETRO_INTERIOR_MM = (5.0, 30.0)
PARED_MM = (0.3, 3.0)
DISTANCIA_ACOPLE_MM = (0.0, 80.0)
PROFUNDIDAD_MINIMA_MM = 1.0


@dataclass(frozen=True)
class PlanPuerto:
    a: Punto                                   # entrada
    b: Punto                                   # centro de la boca
    distancia_acople_mm: float | None = None   # A→C sobre el eje, hacia fuera
    origen_acople: str = "manual"              # "manual" | "hueso"
    diametro_interior_mm: float = 13.5
    pared_mm: float = 1.0


@dataclass(frozen=True)
class MedidasPuerto:
    profundidad_mm: float                 # |B − A|
    acople_a_boca_mm: float | None        # profundidad + distancia; None sin acople
    diametro_exterior_mm: float           # interior + 2 × pared
    eje: Punto                            # unitario, de A a B
    c: Punto | None                       # A − eje × distancia
    inicio: Punto                         # C si hay acople, A si no


class PlanInvalido(ValueError):
    """El plan no se puede medir: puntos casi coincidentes o valores fuera de rango."""


def _comprobar_rango(nombre: str, valor: float, rango: tuple[float, float]) -> None:
    minimo, maximo = rango
    if not (minimo <= valor <= maximo):
        raise PlanInvalido(
            f"{nombre} debe estar entre {minimo:g} y {maximo:g} mm (recibido {valor:g})."
        )


def medir(plan: PlanPuerto) -> MedidasPuerto:
    _comprobar_rango("El diámetro interior", plan.diametro_interior_mm, DIAMETRO_INTERIOR_MM)
    _comprobar_rango("La pared", plan.pared_mm, PARED_MM)
    if plan.distancia_acople_mm is not None:
        _comprobar_rango("La distancia al acople", plan.distancia_acople_mm, DISTANCIA_ACOPLE_MM)

    vector = tuple(float(b) - float(a) for a, b in zip(plan.a, plan.b))
    profundidad = math.sqrt(sum(v * v for v in vector))
    if profundidad < PROFUNDIDAD_MINIMA_MM:
        raise PlanInvalido(
            f"La entrada y la boca están a {profundidad:.2f} mm: hace falta al menos "
            f"{PROFUNDIDAD_MINIMA_MM:g} mm para fijar el eje."
        )
    eje: Punto = tuple(v / profundidad for v in vector)  # type: ignore[assignment]

    distancia = plan.distancia_acople_mm
    if distancia is None:
        c = None
        inicio: Punto = tuple(float(v) for v in plan.a)  # type: ignore[assignment]
        acople_a_boca = None
    else:
        c = tuple(float(a) - e * distancia for a, e in zip(plan.a, eje))  # type: ignore[assignment]
        inicio = c
        acople_a_boca = profundidad + distancia

    return MedidasPuerto(
        profundidad_mm=profundidad,
        acople_a_boca_mm=acople_a_boca,
        diametro_exterior_mm=plan.diametro_interior_mm + 2 * plan.pared_mm,
        eje=eje,
        c=c,
        inicio=inicio,
    )
