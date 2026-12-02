"""Endovascular coil library.

Copied from prospective/models/coil_library.py — pure Python, zero Qt / VTK dependencies.

Treatment strategy
------------------
1. Framing coil   — large, stiff, shapes to dome wall (select Ø ≥ dome Ø)
2. Filling coils  — standard helical coils fill the interior volume
3. Finishing coils — ultra-soft, pack residual voids

Packing density
---------------
La densidad de empaquetamiento —volumen de hilo / volumen del saco— es la única
cifra de esta familia que se MIDE: el volumen de hilo sale del catálogo y el del
saco, de la morfometría. Los umbrales viven en `PACKING_*`, abajo, con su fuente.

Lo que este módulo NO hace es predecir el grado de oclusión angiográfica. La
escala de Raymond-Roy tiene tres clases ordinales que se valoran sobre la
angiografía posterior al procedimiento; convertir un empaquetamiento en un
«porcentaje de oclusión» exigiría una curva que no existe publicada.

Catálogo
--------
Cada entrada está contrastada con la tabla de tallas de su fabricante
(diciembre de 2026): el tamaño existe y el diámetro primario es el publicado.
Las fuentes van junto a cada marca, en `COIL_CATALOGUE`. Diámetro de lazo en
mm, longitud en cm y diámetro primario en pulgadas, que es como lo dan las
fichas.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass
from enum import Enum

from services.endovascular import WIDE_DNR, WIDE_NECK_MM
from services.numero import cifra


# ── Enums ──────────────────────────────────────────────────────────────────── #

class CoilType(Enum):
    FRAMING    = "Enmarcado"      # first coil — large, stiff frame
    FILLING    = "Relleno"        # standard helical filling
    FINISHING  = "Acabado"        # ultra-soft, final packing
    COMPLEX_3D = "Complejo 3D"    # random 3-D shape for irregular sacs


# ── Data model ─────────────────────────────────────────────────────────────── #

@dataclass(frozen=True)
class CoilSpec:
    """Geometric and clinical specification of one coil model."""
    name:              str
    coil_type:         CoilType
    diameter_mm:       float       # nominal loop diameter (match dome diameter)
    length_cm:         float       # implant length
    shape_3d:          str
    primary_od_in:     float       # diámetro exterior del arrollamiento primario (in)
    manufacturer:      str

    @property
    def display_label(self) -> str:
        return f"{self.name}  (Ø{self.diameter_mm:.0f} mm × {self.length_cm:.0f} cm)"

    @property
    def wire_volume_mm3(self) -> float:
        """Volumen del coil: el cilindro del diámetro primario por la longitud.

        Es la cuenta de Sadato et al. (PLoS ONE 2016) y de AngioCalc, y la que
        cuadra con las tablas de volumen de Medtronic. El diámetro es el
        EXTERIOR del arrollamiento primario (0,010" en un coil «10»), no el del
        hilo de platino con que se enrolla (0,00125"–0,003"). Este campo se
        llamaba «grosor del hilo» y llevaba 254 o 127 µm para todas las
        marcas: el volumen salía hasta 4 veces menor.
        """
        r_mm = self.primary_od_in * 25.4 / 2.0
        return math.pi * r_mm * r_mm * self.length_cm * 10.0


# ── Catalogue ──────────────────────────────────────────────────────────────── #

_F, _R, _A, _C = CoilType.FRAMING, CoilType.FILLING, CoilType.FINISHING, CoilType.COMPLEX_3D
_3D, _HEL = "Complejo 3D", "Helicoidal"

COIL_CATALOGUE: list[CoilSpec] = [

    # ══════════════════════════════════════════════════════════════════════
    # Stryker — Target, familia «10»: 0,010" de diámetro primario en todas
    # las líneas. Nano y Ultra son más blandos, no más finos.
    # Tallas: guía «Target Detachable Coils» AP004356 v3.0 (dic-2023).
    # Diámetro: fila «Primary coil OD» de la tabla de especificaciones.
    # Ultra llega a 5 mm (4,5 en helicoidal) y Nano a 3,5 (3 en helicoidal).
    # ══════════════════════════════════════════════════════════════════════

    CoilSpec("Target 360 Standard 4mm×8cm",   _F,  4,  8, _3D,  0.010, "Stryker"),
    CoilSpec("Target 360 Standard 5mm×15cm",  _F,  5, 15, _3D,  0.010, "Stryker"),
    CoilSpec("Target 360 Standard 6mm×15cm",  _F,  6, 15, _3D,  0.010, "Stryker"),
    CoilSpec("Target 360 Standard 8mm×20cm",  _F,  8, 20, _3D,  0.010, "Stryker"),
    CoilSpec("Target 360 Standard 10mm×30cm", _F, 10, 30, _3D,  0.010, "Stryker"),
    CoilSpec("Target 360 Standard 12mm×30cm", _F, 12, 30, _3D,  0.010, "Stryker"),

    CoilSpec("Target Helical Ultra 3mm×6cm",  _R,  3,  6, _HEL, 0.010, "Stryker"),
    CoilSpec("Target Helical Ultra 4mm×8cm",  _R,  4,  8, _HEL, 0.010, "Stryker"),
    CoilSpec("Target 360 Ultra 5mm×10cm",     _R,  5, 10, _3D,  0.010, "Stryker"),
    CoilSpec("Target 360 Soft 6mm×15cm",      _R,  6, 15, _3D,  0.010, "Stryker"),
    CoilSpec("Target 360 Soft 7mm×20cm",      _R,  7, 20, _3D,  0.010, "Stryker"),

    CoilSpec("Target Helical Nano 2mm×4cm",   _A,  2,  4, _HEL, 0.010, "Stryker"),
    CoilSpec("Target Helical Nano 3mm×6cm",   _A,  3,  6, _HEL, 0.010, "Stryker"),

    # ══════════════════════════════════════════════════════════════════════
    # Penumbra — Coil 400: 0,020" de diámetro primario, cuatro veces el
    # volumen por centímetro de un coil «10». «Curve» es su forma helicoidal
    # y solo llega a 4 mm.
    # Tallas: folleto PC400 7283 Rev. H (jul-2019).
    # Ruby no está: su indicación es solo vascular periférica (FDA K173614).
    # ══════════════════════════════════════════════════════════════════════

    CoilSpec("Coil 400 Curve Extra Soft 3mm×6cm", _R, 3,  6, _HEL, 0.020, "Penumbra"),
    CoilSpec("Coil 400 Curve Extra Soft 4mm×8cm", _R, 4,  8, _HEL, 0.020, "Penumbra"),
    CoilSpec("Coil 400 Complex Soft 5mm×9cm",     _R, 5,  9, _3D,  0.020, "Penumbra"),
    CoilSpec("Coil 400 Complex Soft 6mm×15cm",    _R, 6, 15, _3D,  0.020, "Penumbra"),

    # ══════════════════════════════════════════════════════════════════════
    # MicroVention — MicroPlex, platino.
    # Tallas: registros UDI de la FDA y carta de referencia MM667(i) (2018).
    # Diámetro: tabla de diámetros exteriores de AngioCalc.
    # El fabricante describe el Helical 10 como coil de relleno; aquí hace de
    # acabado por ser el más pequeño y blando de la línea.
    # HydroCoil no está: el hidrogel se expande dentro del saco (0,022" a
    # 0,034" según el sistema), su cuenta usa el diámetro expandido y puede
    # pasar del tope del platino. Tampoco figura en los catálogos de 2018-2019.
    # ══════════════════════════════════════════════════════════════════════

    CoilSpec("MicroPlex Complex 18 4mm×10cm", _F, 4, 10, _3D, 0.0135, "MicroVention"),
    CoilSpec("MicroPlex Complex 18 6mm×15cm", _F, 6, 15, _3D, 0.0140, "MicroVention"),
    CoilSpec("MicroPlex Complex 18 8mm×20cm", _F, 8, 20, _3D, 0.0140, "MicroVention"),

    CoilSpec("MicroPlex Helical Soft 10 2mm×3cm", _A, 2, 3, _HEL, 0.0095, "MicroVention"),
    CoilSpec("MicroPlex Helical Soft 10 3mm×6cm", _A, 3, 6, _HEL, 0.0095, "MicroVention"),
    CoilSpec("MicroPlex Helical Soft 10 4mm×8cm", _A, 4, 8, _HEL, 0.0095, "MicroVention"),

    # ══════════════════════════════════════════════════════════════════════
    # Medtronic — Axium y Axium Prime. El diámetro primario cambia con el
    # tamaño: 0,0125" de 4 a 6 mm y 0,0135" de 7 a 10 mm en Axium; 0,0115"
    # en Prime Soft.
    # Tallas y diámetro: tablas de pedido de Medtronic, columna «Primary coil
    # outer diameter (in)». En Prime Soft de 6 mm, el 6×15 solo existe en 3D.
    # ══════════════════════════════════════════════════════════════════════

    CoilSpec("Axium 3D 4mm×10cm",              _C, 4, 10, _3D,  0.0125, "Medtronic"),
    CoilSpec("Axium 3D 6mm×15cm",              _C, 6, 15, _3D,  0.0125, "Medtronic"),
    CoilSpec("Axium 3D 8mm×20cm",              _C, 8, 20, _3D,  0.0135, "Medtronic"),
    CoilSpec("Axium Prime Soft Helix 4mm×8cm", _R, 4,  8, _HEL, 0.0115, "Medtronic"),
    CoilSpec("Axium Prime Soft 3D 6mm×15cm",   _R, 6, 15, _3D,  0.0115, "Medtronic"),
]


# ── Empaquetamiento: umbrales y su fuente ──────────────────────────────────── #
# Estas dos cifras estaban repetidas a mano en tres sitios con valores distintos
# (20 % en la descripción del endpoint, 25 % en este módulo, y un aviso que
# mezclaba ambas). No es que una estuviera mal: son dos umbrales diferentes y
# nadie lo había dicho. Aquí se nombran y se separan.

#: Por debajo de esto se avisa: es donde la literatura sitúa la compactación.
PACKING_MIN: float = 0.20

#: A lo que se apunta al planificar el número de coils. Se apunta por encima del
#: mínimo porque el empaquetamiento real cae respecto al calculado.
PACKING_AIM: float = 0.25

#: Tope físico del platino empaquetado; por encima, el cálculo se satura.
PACKING_MAX: float = 0.55

SRC_PACKING = (
    "Sluzewski et al., AJNR 2004 — relación entre volumen del aneurisma, "
    "empaquetamiento y compactación de los coils"
)
SRC_RAYMOND = (
    "Raymond-Roy — clasificación de la oclusión en tres clases, valorada sobre "
    "la angiografía posterior al procedimiento"
)


@dataclass(frozen=True)
class PackingAssessment:
    """Qué se puede decir del empaquetamiento medido, y con qué respaldo."""

    packing: float
    meets_minimum: bool
    durability: str
    warning: str | None
    sources: list[str]


def packing_assessment(
    packing: float,
    n_coils: int,
    volume_known: bool = True,
) -> PackingAssessment:
    """Lee la densidad de empaquetamiento sin convertirla en un pronóstico.

    Antes esto devolvía un «porcentaje de oclusión estimado» sacado de una
    exponencial ajustada a ojo (`1 - exp(-packing/0.10)`), sin fuente, y se
    pintaba en la interfaz con un decimal, que es justo lo que le da aspecto de
    medición. Lo que sí se puede afirmar es lo de abajo.

    `volume_known=False` cuando no se ha corrido la morfometría. El divisor de
    la densidad es el volumen del saco, así que sin él no hay densidad que dar.
    El respaldo que había —0.08 por coil, hasta 0.45— era un número inventado
    ocupando el sitio de uno medido, que es el mismo defecto que el porcentaje
    de oclusión.
    """
    if n_coils > 0 and not volume_known:
        return PackingAssessment(
            packing=0.0,
            meets_minimum=False,
            durability=(
                f"{n_coils} coil(s) colocado(s), pero la densidad de "
                f"empaquetamiento no se puede calcular todavía: hace falta el "
                f"volumen del saco, que sale de Morfometría. El volumen de hilo "
                f"lo da el catálogo; el divisor, no."
            ),
            warning=(
                "Sin volumen del saco no hay densidad de empaquetamiento. "
                "Ejecuta la morfometría."
            ),
            sources=[],
        )

    if n_coils <= 0:
        return PackingAssessment(
            packing=0.0,
            meets_minimum=False,
            durability=(
                "Sin coils colocados todavía. La densidad de empaquetamiento se "
                "calcula con el volumen de hilo del catálogo y el volumen del "
                "saco medido en Morfometría."
            ),
            warning=None,
            sources=[],
        )

    meets = packing >= PACKING_MIN
    if meets:
        durability = (
            f"Empaquetamiento {packing * 100:.0f} %, por encima del "
            f"{PACKING_MIN * 100:.0f} % por debajo del cual se describe "
            f"compactación de los coils. No es un pronóstico de oclusión: el "
            f"grado se valora sobre la angiografía posterior."
        )
        warning = None
    else:
        durability = (
            f"Empaquetamiento {packing * 100:.0f} %, por debajo del "
            f"{PACKING_MIN * 100:.0f} % asociado a compactación. Es la magnitud "
            f"que se relaciona con la recanalización, no una medida de oclusión."
        )
        warning = (
            f"Densidad de empaquetamiento {packing * 100:.0f} % por debajo del "
            f"{PACKING_MIN * 100:.0f} %: al planificar se apunta al "
            f"{PACKING_AIM * 100:.0f} %."
        )

    return PackingAssessment(
        packing=packing,
        meets_minimum=meets,
        durability=durability,
        warning=warning,
        sources=[SRC_PACKING, SRC_RAYMOND],
    )


# ── Sizing helpers ─────────────────────────────────────────────────────────── #

def coils_for_aneurysm(
    dome_diameter_mm: float,
    coil_type:        CoilType | None = None,
) -> list[CoilSpec]:
    """Return coils appropriate for a given dome diameter.

    Framing: coil Ø ≈ dome Ø × 1.0–1.3
    Filling/Finishing: coil Ø ≤ dome Ø × 1.0
    """
    result = []
    for c in COIL_CATALOGUE:
        if coil_type is not None and c.coil_type != coil_type:
            continue
        if c.coil_type == CoilType.FRAMING:
            if dome_diameter_mm * 0.9 <= c.diameter_mm <= dome_diameter_mm * 1.3:
                result.append(c)
        else:
            if c.diameter_mm <= dome_diameter_mm * 1.0:
                result.append(c)
    return result


def estimate_coil_count(
    aneurysm_volume_mm3: float,
    coil_spec:           CoilSpec,
    target_packing_pct:  float = PACKING_AIM * 100.0,
) -> int:
    """Estimate how many coils are needed to reach target packing density.

    Returns minimum 1.
    """
    if coil_spec.wire_volume_mm3 <= 0:
        return 1
    target_volume = aneurysm_volume_mm3 * target_packing_pct / 100.0
    n = math.ceil(target_volume / coil_spec.wire_volume_mm3)
    return max(1, n)


# ── El montaje sugerido ────────────────────────────────────────────────────── #
# `coils_for_aneurysm` y `estimate_coil_count` llevaban desde la migración
# importados en el router y sin usar: nadie filtraba el catálogo por el domo
# medido. La consecuencia era que el desplegable ofrecía los 40 modelos y se
# podía elegir un enmarcado de 12 mm para un saco de 3 mm sin que nada chistara.
# Y la interfaz mandaba N coils IDÉNTICOS, cuando la secuencia real es
# enmarcado -> relleno -> acabado, con modelos distintos y tamaños decrecientes.


@dataclass(frozen=True)
class CoilStep:
    """Un escalón del montaje: qué modelo, cuántos y por qué."""

    spec:     CoilSpec
    count:    int
    role:     str       # framing | filling | finishing
    rationale: str


@dataclass(frozen=True)
class CoilConstruct:
    """Montaje sugerido para un saco medido."""

    steps:            list[CoilStep]
    dome_mm:          float
    volume_mm3:       float
    projected_packing: float
    feasible:         bool
    note:             str
    neck_mm:          float = 0.0
    wide_neck:        bool = False


def _closest(specs: list[CoilSpec], target_mm: float) -> CoilSpec | None:
    """El modelo cuyo diámetro más se acerca a *target_mm*."""
    if not specs:
        return None
    return min(specs, key=lambda c: abs(c.diameter_mm - target_mm))


#: F1-203: el aviso que acompaña al montaje cuando el cuello es ancho. Los
#: coils solos no se quedan en un saco de cuello ancho, y la tarjeta los
#: proponía sin decirlo: el cuello ni siquiera aparecía.
WIDE_NECK_NOTE = "cuello ancho: probable adyuvante"


def is_wide_neck(neck_mm: float, dnr: float) -> bool:
    """Cuello ancho con la MISMA regla que el perfil endovascular.

    Se importa de allí en vez de copiar los umbrales: dos definiciones de
    «cuello ancho» en dos tarjetas del mismo paso acabarían discrepando. Un
    cuello sin medir (0) no es ni ancho ni estrecho.
    """
    return (neck_mm >= WIDE_NECK_MM) or (0 < dnr < WIDE_DNR)


def suggest_construct(
    dome_mm: float,
    volume_mm3: float,
    neck_mm: float = 0.0,
    dnr: float = 0.0,
) -> CoilConstruct:
    """Propone enmarcado, relleno y acabado para el saco medido.

    No es una prescripción: es el catálogo filtrado por las reglas de
    dimensionado que ya estaban escritas en este módulo, más el número de coils
    que hace falta para acercarse a `PACKING_AIM`. Quien decide es el operador.

    Con el domo o el volumen a cero devuelve un montaje vacío y `feasible` en
    falso, en vez de inventarse un saco de referencia.
    """
    if dome_mm <= 0 or volume_mm3 <= 0:
        return CoilConstruct(
            steps=[], dome_mm=dome_mm, volume_mm3=volume_mm3,
            projected_packing=0.0, feasible=False,
            note=(
                "Hace falta la morfometría: el diámetro del domo elige el coil "
                "de enmarcado y el volumen del saco fija cuántos de relleno."
            ),
        )

    steps: list[CoilStep] = []
    objetivo_mm3 = volume_mm3 * PACKING_AIM
    acumulado = 0.0

    # ── Enmarcado: uno solo, Ø ≈ domo, que es quien da la forma ───────── #
    framing = _closest(coils_for_aneurysm(dome_mm, CoilType.FRAMING), dome_mm * 1.1)
    if framing is not None:
        steps.append(CoilStep(
            spec=framing, count=1, role="framing",
            rationale=(
                f"Enmarcado Ø{framing.diameter_mm:.0f} mm para un domo de "
                f"{cifra(dome_mm)} mm: es el que se amolda a la pared y define la "
                f"jaula. Va uno."
            ),
        ))
        acumulado += framing.wire_volume_mm3

    # ── Relleno: los que hagan falta hasta acercarse al objetivo ──────── #
    filling = _closest(coils_for_aneurysm(dome_mm, CoilType.FILLING), dome_mm * 0.75)
    if filling is not None and acumulado < objetivo_mm3:
        n = estimate_coil_count(
            max(objetivo_mm3 - acumulado, 0.0) / (PACKING_AIM or 1.0),
            filling,
        )
        n = max(1, min(n, 12))          # más de 12 en un solo escalón no es un plan
        steps.append(CoilStep(
            spec=filling, count=n, role="filling",
            rationale=(
                f"Relleno Ø{filling.diameter_mm:.0f} mm × {n} para llegar al "
                f"{PACKING_AIM * 100:.0f} % de empaquetamiento desde el "
                f"enmarcado."
            ),
        ))
        acumulado += filling.wire_volume_mm3 * n

    # ── Acabado: uno blando para los huecos del cuello ────────────────── #
    finishing = _closest(coils_for_aneurysm(dome_mm, CoilType.FINISHING), dome_mm * 0.4)
    if finishing is not None:
        steps.append(CoilStep(
            spec=finishing, count=1, role="finishing",
            rationale=(
                f"Acabado Ø{finishing.diameter_mm:.0f} mm, ultrablando, para los "
                f"huecos que quedan junto al cuello."
            ),
        ))
        acumulado += finishing.wire_volume_mm3

    packing = min(acumulado / volume_mm3, PACKING_MAX) if volume_mm3 > 0 else 0.0

    if not steps:
        note = (
            f"El catálogo no tiene modelos para un domo de {cifra(dome_mm)} mm. "
            f"Revisa la medida o usa el catálogo completo."
        )
    elif packing < PACKING_MIN:
        note = (
            f"El montaje proyecta {packing * 100:.0f} % de empaquetamiento, por "
            f"debajo del {PACKING_MIN * 100:.0f} %. Harán falta más coils de "
            f"relleno de los que cabe proponer desde la geometría."
        )
    else:
        note = (
            f"Proyección {packing * 100:.0f} % con el catálogo cargado. Es una "
            f"cuenta de volúmenes de hilo, no una predicción de cómo se van a "
            f"acomodar dentro del saco."
        )

    wide = is_wide_neck(neck_mm, dnr)
    if wide:
        # Primero el cuello: es lo que decide si los coils se quedan dentro.
        note = (
            f"Cuello {cifra(neck_mm)} mm, domo/cuello {cifra(dnr, 2)}: {WIDE_NECK_NOTE} "
            f"(balón o stent). {note}"
        )

    return CoilConstruct(
        steps=steps, dome_mm=dome_mm, volume_mm3=volume_mm3,
        projected_packing=round(packing, 3),
        feasible=bool(steps), note=note,
        neck_mm=neck_mm, wide_neck=wide,
    )


# ── El montaje editado (decisión nº 24) ────────────────────────────────────── #
# Había dos vías de coils en la misma pestaña: el montaje sugerido y un
# formulario aparte con un modelo, un número y «Calcular empaque». Queda una:
# el montaje, editable coil a coil. Para que la tarjeta pueda enseñar el
# empaquetamiento de lo EDITADO antes de colocarlo, la cuenta es la misma que
# usa `suggest_construct` y `plan_coils`, expuesta aquí.


def project_packing(
    rows: list[tuple[CoilSpec, int]],
    volume_mm3: float,
) -> tuple[float, int]:
    """Empaquetamiento de una lista (modelo, número) en un saco de *volume_mm3*.

    Devuelve (empaquetamiento, número de coils). Sin volumen no hay divisor, y
    el empaquetamiento es 0, no un número de relleno: ver `packing_assessment`.
    """
    n = sum(max(0, c) for _, c in rows)
    if volume_mm3 <= 0:
        return 0.0, n
    hilo = sum(spec.wire_volume_mm3 * max(0, c) for spec, c in rows)
    return round(min(hilo / volume_mm3, PACKING_MAX), 3), n


# ── API type mapping ───────────────────────────────────────────────────────── #

# Map internal CoilType → API coil_type string (CoilLibraryItem.coil_type)
_API_TYPE: dict[CoilType, str] = {
    CoilType.FRAMING:    "framing",
    CoilType.FILLING:    "filling",
    CoilType.FINISHING:  "finishing",
    CoilType.COMPLEX_3D: "framing",    # complex 3-D is a framing variant
}


def _slug(name: str) -> str:
    """Convert coil name to a URL-safe identifier."""
    s = name.lower()
    s = re.sub(r"[°×/\"']", "-", s)
    s = re.sub(r"\s+", "-", s.strip())
    s = re.sub(r"-+", "-", s)
    return s.strip("-")


def spec_to_api(c: CoilSpec) -> dict:
    """Serialise CoilSpec to a CoilLibraryItem-compatible dict."""
    return {
        "id":           _slug(c.name),
        "name":         c.name,
        "manufacturer": c.manufacturer,
        "diameter_mm":  c.diameter_mm,
        "length_cm":    c.length_cm,
        "coil_type":    _API_TYPE[c.coil_type],
        # Todos son desprendibles, cada marca a su manera: electrolítico en
        # Target, mecánico en Coil 400 y Axium, térmico en MicroPlex.
        "is_detachable": True,
    }


def catalogue_to_api(catalogue: list[CoilSpec] | None = None) -> list[dict]:
    """Return the full coil library as a list of CoilLibraryItem dicts."""
    return [spec_to_api(c) for c in (catalogue or COIL_CATALOGUE)]
