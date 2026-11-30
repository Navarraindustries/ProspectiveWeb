"""El margen de error de cada medida de la morfometría, para enseñarlo junto a la cifra.

Una cifra sin su margen no dice cuánto fiarse de ella. Con un estudio de 64
filas reconstruido a 1 mm el margen es el doble que con uno de 0,5, y el
informe ya lo decía en una nota (`services/resolucion.py`); la pantalla de
Morfometría, no.

El modelo es el del informe, de primer orden, con δ = el lado mayor del vóxel
de la malla (el del volumen segmentado por el factor de reducción):

- Una longitud (Ø máximo, cuello, altura, ancho del domo, Ø de la esfera
  equivalente) tiene un error del orden de un vóxel: cada pared puede caer
  medio vóxel dentro o fuera. Δ = δ.
- El volumen: la superficie corrida medio vóxel. ΔV ≈ S·δ/2.
- El área: en una esfera A = π·D², así que ΔA ≈ 2·A·δ/D, con D el Ø de la
  esfera equivalente.
- Un cociente a/b (DNR, AR, BF): se suman los errores relativos, el peor
  caso. Δ ≈ (a/b)·(δ/a + δ/b).

Es la cota del error de discretización, no un intervalo de confianza: no
cuenta el umbral de la segmentación ni dónde se marcó el cuello, que pueden
pesar más. Sin vóxel conocido no hay margen (None): no se inventa.
"""
from __future__ import annotations


def margen_morfometria(
    lado_mm: float | None,
    *,
    volume_valid: bool,
    neck_valid: bool,
    surface_area_mm2: float,
    eq_sphere_diam_mm: float,
    dome_width_mm: float,
    neck_mm: float,
    dome_height_mm: float,
    dnr: float,
    ar: float,
) -> dict | None:
    """Los márgenes (±) de la medida, o None sin vóxel.

    Cada grupo sale solo si su medida es válida: con el volumen anulado no
    hay margen de volumen ni de área, y sin cuello no lo hay de los cocientes.
    """
    if lado_mm is None or not lado_mm > 0:
        return None
    d = float(lado_mm)
    out: dict = {"lineal_mm": round(d, 3), "volumen_mm3": None, "area_mm2": None,
                 "dnr": None, "ar": None, "bf": None}
    if volume_valid and surface_area_mm2 > 0:
        out["volumen_mm3"] = round(surface_area_mm2 * d / 2.0, 2)
        if eq_sphere_diam_mm > 0:
            out["area_mm2"] = round(2.0 * surface_area_mm2 * d / eq_sphere_diam_mm, 2)
    if neck_valid and neck_mm > 0:
        if dome_width_mm > 0 and dnr > 0:
            # BF es el mismo cociente que el DNR (services/morphometrics.py).
            out["dnr"] = out["bf"] = round(dnr * (d / dome_width_mm + d / neck_mm), 3)
        if dome_height_mm > 0 and ar > 0:
            out["ar"] = round(ar * (d / dome_height_mm + d / neck_mm), 3)
    return out
