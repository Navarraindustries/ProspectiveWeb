"""Treatment-strategy decision engine — CLIP vs ENDOVASCULAR.

Adapted from prospective/processing/treatment_decision.py — pure Python, zero Qt dependencies.
All logic is identical to the desktop version (same factor weights, thresholds and references).

What is published and what is not
---------------------------------
Two different things get called "evidence-based" here, and separating them is the
point of the `source` carried by every factor.

The **thresholds** mostly are published: a 4 mm neck and a dome-to-neck ratio of
2.0 are the standard definition of a wide neck, and the direction each factor
pushes reflects positions any review would recognise.

The **weights** are not. No published model assigns 25 points to a wide neck and
20 to an MCA location; those numbers were chosen by hand and no source in this
repository attributes them. They are stated as heuristic in each factor's
`source` rather than left to look derived.

Worth knowing about the shape of this engine: the two validated models that do
choose between clipping and coiling — the Japan Stroke Data Bank score
(Neurol Med Chir 2020) and SHARP — are built on age, WFNS grade, Fisher grade,
prior stroke, size and location. Six of the eight factors below are
morphological instead, and four of those come from rupture-risk literature.

References
----------
- Hoh et al., AHA/ASA 2023 guideline on aneurysmal SAH — Class I LOE A for
  coiling in ruptured anterior-circulation aneurysms equally suitable for both
- Molyneux et al., ISAT 18-year follow-up (Lancet 2015)
- Spetzler et al., BRAT 10-year saccular analysis (J Neurosurg 2019)
- Brinjikji et al., AJNR 2009 — wide-neck definition
- Dhar et al. 2008, Raghavan et al. 2005 — shape indices, RUPTURE RISK
- Etminan et al., ESO 2022 — unruptured aneurysm management
- Greving et al., Lancet Neurol 2014 — PHASES
"""
from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field
from typing import Any

from services import index_thresholds as T
from services.numero import cifra, cifra_corta
from services.phases import phases_label

logger = logging.getLogger(__name__)

# ── Location constants ─────────────────────────────────────────────────────── #

LOCATION_UNKNOWN   = "Desconocida / No especificada"
LOCATION_MCA       = "ACM — Arteria Cerebral Media"
LOCATION_ACA_ACOA  = "ACA / ACoA — Arteria Comunicante Anterior"
LOCATION_ICA_PROX  = "ACI proximal (segm. cavernoso / clinoideo)"
LOCATION_ICA_DIST  = "ACI distal (PCOM / oftálmica)"
LOCATION_PCOM      = "ACoP — Arteria Comunicante Posterior"
LOCATION_BASILAR_TIP   = "Punta basilar"
LOCATION_BASILAR_TRUNK = "Tronco basilar"
LOCATION_AICA          = "AICA"
#: F1-174: la entrada única juntaba punta, tronco y AICA, y la tarjeta de
#: perforantes era siempre la de la punta. Se separa en tres, pero el valor
#: antiguo se sigue aceptando: hay sesiones guardadas que lo llevan (Case 3, de
#: tronco). No se traduce a «punta» en silencio; la interfaz pide precisarlo.
LOCATION_BASILAR_LEGACY = "Basilar (punta, tronco o AICA)"
#: Las cuatro: puntúan igual (circulación posterior, alta complejidad quirúrgica).
BASILAR_LOCATIONS = (LOCATION_BASILAR_TIP, LOCATION_BASILAR_TRUNK, LOCATION_AICA,
                     LOCATION_BASILAR_LEGACY)
LOCATION_PICA      = "PICA / Vertebral"
LOCATION_OTHER     = "Otra localización"
#: Las de la circulación anterior. Lo que la guía dice de ella solo se cita
#: cuando la localización elegida es una de estas.
ANTERIOR_LOCATIONS = (LOCATION_MCA, LOCATION_ACA_ACOA, LOCATION_ICA_PROX,
                      LOCATION_ICA_DIST, LOCATION_PCOM)

LOCATIONS: list[str] = [
    LOCATION_UNKNOWN, LOCATION_MCA, LOCATION_ACA_ACOA, LOCATION_ICA_PROX,
    LOCATION_ICA_DIST, LOCATION_PCOM, LOCATION_BASILAR_TIP, LOCATION_BASILAR_TRUNK,
    LOCATION_AICA, LOCATION_PICA, LOCATION_OTHER,
    # Al final y fuera del menú: solo para que validen las sesiones antiguas.
    LOCATION_BASILAR_LEGACY,
]


#: Lo máximo que puede aportar cada grupo. Sirve para una sola cosa: saber qué
#: parte del caso se ha podido evaluar, y por tanto cuánto vale el veredicto.
#:
#: Qué NO está aquí, y por qué:
#: - Los índices de forma (AR, BF, UI): no votan, así que su ausencia no resta
#:   certeza a la decisión. Sí importan para el perfil endovascular.
#: - El DNR: ya no es un grupo propio. Es la otra mitad de la definición de
#:   cuello ancho y se evalúa junto al cuello, en un solo factor.
#: - WFNS y Fisher: se los lleva el JSDB, que los tiene ajustados sobre 3 547
#:   pacientes. Dejarlos aquí sería contar las mismas variables dos veces.
_MAX_WEIGHT: dict[str, int] = {
    "neck": 25, "size": 20, "location": 25, "ruptured": 30, "age": 12,
}

#: Cómo se llama cada dato cuando falta. El grupo del cuello se da por visto
#: con cualquiera de sus dos medidas, así que si falta es que faltan las dos:
#: se nombran una a una, no como «cuello o relación domo-cuello».
_INPUT_LABEL: dict[str, tuple[str, ...]] = {
    "neck": ("cuello", "relación domo-cuello"),
    "size": ("diámetro máximo",), "location": ("localización",),
    "age": ("edad del paciente",),
}


#: La vía recomendada con palabras, sin cifras: la que sale en informes cortos y
#: en cualquier sitio donde la clave interna no debe verse.
ETIQUETA_RECOMENDACION = {
    "clip": "Clipaje quirúrgico",
    "endo": "Tratamiento endovascular",
    "mdt": "Discusión multidisciplinaria",
    "surveillance": "Vigilancia activa",
}


#: Lo que no puede salir en la pantalla de urgencia ni en el informe corto:
#: cifras de riesgo ni puntuaciones del motor.
PROHIBIDO = ("%", "PHASES", "puntos")
DETALLE_EN_COMPLETO = "Detalle de los motivos en el informe completo."


def permitido(texto: str) -> bool:
    return not any(p in texto for p in PROHIBIDO)


def _sin_etiqueta_repetida(nombre: str, detalle: str) -> str:
    """El detalle sin su arranque cuando ese arranque repite la etiqueta.

    Muchos detalles empiezan nombrando el factor («Grande (12–25 mm): ligera
    preferencia…», «Roto: coiling…»). En la tabla del informe completo va en
    otra columna y se lee bien; en un motivo, pegado al nombre, salía
    «Aneurisma grande (…): Grande (…): ligera preferencia…». Se quita solo si
    la primera palabra del arranque ya está en el nombre: «Fuera de la
    definición de cuello ancho: retención…» no repite nada y se deja entero."""
    cabeza, sep, resto = detalle.partition(": ")
    if not sep or not resto.strip():
        return detalle
    primera = re.split(r"\W+", cabeza.strip(), maxsplit=1)[0].casefold()
    if primera and re.search(rf"\b{re.escape(primera)}\b", nombre.casefold()):
        return resto.strip()
    return detalle


def motivos_de(dec) -> list[str]:
    """Los motivos de la recomendación, sin cifras de riesgo: UNA regla para la
    pantalla de urgencia y el informe corto.

    Son los factores que empujan hacia lo recomendado (todos los que votan si
    es una discusión o una vigilancia), con su razón de una línea solo si no
    trae cifras. Las salidas tempranas del motor no puntúan factores: ahí el
    motivo es `confidence_reason` y las notas que pasen el filtro. Si algo se
    omite, una última línea remite al informe completo. `dec` es cualquier
    objeto con `recommendation_key`, `factors`, `notes` y `confidence_reason`."""
    empuja = {"clip": "clip", "endo": "endo"}.get(dec.recommendation_key)
    out: list[str] = []
    omitido = False
    for f in dec.factors:
        if not f.votes or f.direction == "neutral":
            continue
        if empuja and f.direction != empuja:
            continue
        if not permitido(f.name):
            omitido = True
            continue
        if f.detail and not permitido(f.detail):
            omitido = True
            out.append(f.name)
        else:
            out.append(f"{f.name}: {_sin_etiqueta_repetida(f.name, f.detail)}".strip(": "))
    if not out:
        candidatos = [dec.confidence_reason, *dec.notes]
        for t in candidatos:
            t = (t or "").strip()
            if not t:
                continue
            if permitido(t):
                out.append(t[0].upper() + t[1:])
            else:
                omitido = True
    out = out[:6]
    if omitido:
        out.append(DETALLE_EN_COMPLETO)
    return out


def _coverage(known: set[str], applicable: set[str]) -> float:
    """Qué fracción del peso evaluable se ha podido mirar, entre 0 y 1.

    No es lo mismo que «cuántos factores han sumado». Un diámetro de 8 mm cae en
    la franja neutra y no aporta puntos, pero es un dato conocido: el motor lo ha
    mirado y ha decidido que no inclina. Falta de dato y factor neutro son cosas
    distintas y sólo la primera resta certeza.
    """
    total = sum(_MAX_WEIGHT[k] for k in applicable) or 1
    return sum(_MAX_WEIGHT[k] for k in (known & applicable)) / total


# ── Internal dataclasses ───────────────────────────────────────────────────── #

@dataclass
class _Factor:
    name:      str
    detail:    str
    direction: str  # "clip" | "endo" | "neutral"
    points:    int
    #: Where the threshold comes from, and where the weight comes from. They are
    #: rarely the same place, and a factor that does not say so reads as if the
    #: number had been derived from something.
    source:    str = ""
    #: False para lo que se enseña y no suma. Mismo patrón que la fuerza de
    #: cierre y la apertura en el selector de clips: borrar una medida porque no
    #: puede votar la esconde; dejarla con su motivo la deja discutible.
    votes:     bool = True


#: Provenance per factor. Written out rather than inferred so that adding a
#: factor without a source is a visible omission.
#: F1-227: los textos llegan al PDF y dicen la regla VIGENTE. La historia
#: (AR/BF/UI votaban; DNR y cuello sumaban 40 puntos entre los dos; WFNS y
#: Fisher puntuaban aquí además de en el JSDB) se queda en este comentario.
_SOURCE: dict[str, str] = {
    "neck": (
        "Umbral: cuello ancho = cuello ≥ 4 mm O DNR < 2 — las dos mitades de UNA "
        "definición publicada (Brinjikji, AJNR 2009), por eso puntúan juntas y "
        "una sola vez. Peso: heurístico."
    ),
    "ar": (
        "Índice de riesgo de rotura: describe la vía endovascular, no vota. "
        "Sin validación para elegir modalidad; un AR ≥ 1,6 se asocia a "
        "RECANALIZACIÓN tras coiling (OR 4,15) y figura en el perfil endovascular."
    ),
    "dnr": (
        "El DNR es la otra mitad de la definición de cuello ancho: se evalúa "
        "con el cuello, en un solo criterio (domo ÷ cuello mide lo mismo que el "
        "cuello y no se cuenta dos veces)."
    ),
    "size": (
        "Umbrales de tamaño de uso corriente; el corte de gigante es "
        "convencional. Peso: heurístico."
    ),
    "bf": (
        "Índice de riesgo de rotura: describe la vía endovascular, no vota. "
        "Sin validación para elegir modalidad; lo que sí predice figura en el "
        "perfil endovascular."
    ),
    "ui": (
        "Índice de riesgo de rotura: describe la vía endovascular, no vota. "
        "Sin validación para elegir modalidad ni para el resultado del coiling."
    ),
    "location": (
        "Dirección recogida en guía para circulación posterior (AHA/ASA 2023). "
        "En ACM el clipaje ocluye mejor sin diferencia funcional. "
        "Peso: heurístico."
    ),
    "ruptured": (
        "AHA/ASA 2023: coiling preferente en circulación anterior rota "
        "abordable por ambas vías — Clase I, nivel A. Peso: heurístico (30), "
        "por encima de cualquier otro factor suelto."
    ),
    "age": (
        "Umbrales 72 y 80: los del Japan Stroke Data Bank. Solo puntúa en "
        "aneurismas NO rotos — en los rotos lo hace el propio JSDB, con su "
        "modelo ajustado. Peso: heurístico y contenido; no hay diferencia de "
        "resultado demostrada en ≥60."
    ),
    "wfns": (
        "WFNS/Fisher los evalúa el modelo del Japan Stroke Data Bank (JSDB), ajustado "
        "en tres niveles (II-III / IV / V) sobre 3 547 pacientes; no puntúan "
        "aparte."
    ),
    "fisher": (
        "WFNS/Fisher los evalúa el modelo del Japan Stroke Data Bank (JSDB); no puntúa "
        "aparte para no contar la misma variable dos veces."
    ),
    "small": (
        "Umbral heurístico, no de guía: ESO 2022 plantea comparar el riesgo de "
        "rotura contra el del procedimiento, no cortar por diámetro."
    ),
}


# ── Textos de decisiones guardadas antes de F1-227 / F1-225 ───────────────── #
# Una decisión guarda el nombre y la procedencia de cada factor tal como eran
# al decidir (`treatment.factors_json`, `treatment.result_json`). Las sesiones
# decididas antes de reescribirlos —las de Case 3 entre ellas— seguían
# imprimiendo «Ya no vota…» y «Aspect Ratio bajo…» hasta volver a decidir.
# Volver a decidir al abrir cambiaría en silencio una decisión que el equipo
# pudo haber revisado; aquí solo se traduce el TEXTO al leer. Las claves son los
# textos exactos de 8d4c7e8 (y anteriores, que eran iguales): un texto que no
# está en el mapa pasa sin tocar.
_LEGACY_SOURCE_TEXTS: dict[str, str] = {
    # ar
    (
        'Ya no vota: índice de RIESGO DE ROTURA, sin validación para elegir '
        'modalidad. Un AR ≥ 1.6 se asocia a RECANALIZACIÓN tras coiling (OR '
        '4.15) — va al perfil endovascular.'
    ): _SOURCE['ar'],
    # dnr
    (
        'Ya no es un factor propio: el DNR es domo ÷ cuello, así que puntuaba '
        'la misma medida que el factor del cuello y entre los dos se llevaban '
        '40 puntos. Ahora se evalúan como un solo criterio de cuello ancho.'
    ): _SOURCE['dnr'],
    # bf
    (
        'Ya no vota: índice de RIESGO DE ROTURA, sin validación para elegir '
        'modalidad. Lo que sí predice va al perfil endovascular.'
    ): _SOURCE['bf'],
    # ui
    (
        'Ya no vota: índice de RIESGO DE ROTURA, sin validación para elegir '
        'modalidad ni para el resultado del coiling.'
    ): _SOURCE['ui'],
    # ar, el texto vigente hasta la coma decimal (las decisiones guardadas lo
    # llevan con punto)
    (
        'Índice de riesgo de rotura: describe la vía endovascular, no vota. '
        'Sin validación para elegir modalidad; un AR ≥ 1.6 se asocia a '
        'RECANALIZACIÓN tras coiling (OR 4.15) y figura en el perfil endovascular.'
    ): _SOURCE['ar'],
    # wfns
    (
        'Ya no puntúa aquí: se lo lleva el JSDB, que lo tiene ajustado en tres '
        'niveles (II-III / IV / V) sobre 3 547 pacientes en vez de en dos a '
        'mano.'
    ): _SOURCE['wfns'],
    # fisher
    (
        'Ya no puntúa aquí: se lo lleva el JSDB. Sumarlo en los dos sitios '
        'sería contar la misma variable dos veces.'
    ): _SOURCE['fisher'],
}

_LEGACY_AR_NAME = re.compile(r"^Aspect Ratio (alto|moderado|bajo)(?= |$)")
_AR_NAME_ES = {"alto": "alta", "moderado": "moderada", "bajo": "baja"}


def modern_factor_name(name: str) -> str:
    """«Aspect Ratio bajo (AR = …)» → «Relación de aspecto (AR) baja (AR = …)»."""
    return _LEGACY_AR_NAME.sub(
        lambda m: f"Relación de aspecto (AR) {_AR_NAME_ES[m.group(1)]}", name or "")


def modern_factor_source(source: str) -> str:
    """La procedencia vigente para un texto de procedencia antiguo exacto."""
    return _LEGACY_SOURCE_TEXTS.get(source, source)


def modernize_factor(f: dict) -> dict:
    """Un factor guardado (dict) con los textos vigentes; el resto, igual."""
    out = dict(f)
    if "name" in out:
        out["name"] = modern_factor_name(str(out["name"]))
    if "source" in out:
        out["source"] = modern_factor_source(str(out["source"]))
    return out



@dataclass
class _Decision:
    clip_raw:          int
    endo_raw:          int
    balance:           int
    clip_pct:          int
    endo_pct:          int
    recommendation:    str
    recommendation_key: str
    confidence:        str
    factors: list[_Factor] = field(default_factory=list)
    notes:   list[str]     = field(default_factory=list)
    #: Qué parte del caso se ha podido evaluar, y qué datos faltaban.
    coverage_pct:   int       = 100
    missing_inputs: list[str] = field(default_factory=list)
    #: F1-177: por qué la confianza es baja; «» si no lo es.
    confidence_reason: str = ""


# F1-17: el aviso del saco que llega al límite del recorte se quedaba en
# Morfometría, y aquí se citaba un PHASES calculado con ese mismo Ø —que mide
# arteria además de aneurisma— como si fuera firme.
_PARENT_IN_SAC_NOTE = (
    " Ese PHASES es provisional: el saco aislado llega hasta el límite del "
    "recorte y el plano de cuello dejó entrar vaso padre, así que el Ø máximo "
    "con que se calculó mide arteria además de aneurisma. Vuelve a marcar el "
    "cuello en Morfometría antes de apoyarte en la cifra."
)


def _small_aneurysm(diameter_mm: float, phases: dict[str, Any] | None,
                    ruptured: bool, parent_in_sac: bool = False) -> dict[str, Any]:
    """«Tratar o vigilar» para un aneurisma menor de 3 mm.

    Esto no es la pregunta que responde el resto del módulo. El resto elige
    ENTRE dos tratamientos; esto decide si hay tratamiento, que es la pregunta
    anterior y se contesta con otros datos.

    Se contestaba con el diámetro y nada más, y con confianza «Alta». Dos
    pacientes con el mismo aneurisma de 2.8 mm —uno finlandés, hipertenso, con
    HSA previa, PHASES 11 y 7,2 % de riesgo a cinco años; otro sin factores, con
    PHASES 0 y 0,4 %— recibían el mismo veredicto y la misma confianza. Un
    riesgo 18 veces mayor no movía nada, porque el PHASES lo calcula el paso de
    morfometría y este cálculo no lo miraba.

    ESO 2022 plantea la decisión como comparar el riesgo de rotura contra el del
    procedimiento. El riesgo del procedimiento no está en esta aplicación, así
    que aquí no se resuelve esa comparación: lo que se hace es dejar de fingir
    que está resuelta cuando las dos cifras no apuntan al mismo sitio.
    """
    notes = [
        # P16: antes decía que el riesgo del procedimiento «generalmente supera»
        # al de rotura, sin fuente y sin que la aplicación estime ninguno de los dos.
        f"Aneurisma muy pequeño (Ø {cifra(diameter_mm)} mm < 3 mm): a este tamaño se "
        f"suele vigilar. La aplicación no estima el riesgo del procedimiento."
    ]
    # Este camino no evalúa ningún factor, así que no hay cobertura que declarar:
    # lo que decide es el tamaño y, ahora, el riesgo de rotura estimado.
    cov = 0

    if ruptured:
        # Un aneurisma roto ya no plantea la pregunta de vigilar, y el PHASES
        # —construido sobre aneurismas incidentales— no dice nada sobre él.
        notes.append(
            "Pero está roto: la vigilancia no es una opción y el tamaño no la "
            "reabre. Tratamiento según la guía de HSA aneurismática, por la vía "
            "que la anatomía permita."
        )
        return _to_dict(_Decision(
            clip_raw=0, endo_raw=0, balance=0, clip_pct=50, endo_pct=50,
            coverage_pct=cov,
            recommendation="DISCUSIÓN MULTIDISCIPLINARIA",
            recommendation_key="mdt", confidence="Baja",
            confidence_reason="el tamaño no basta para elegir vía en un aneurisma roto",
            factors=[], notes=notes,
        ))

    band = (phases or {}).get("risk_band", "")
    risk = (phases or {}).get("risk_5yr_pct")
    score = (phases or {}).get("total_score")
    caveat = _PARENT_IN_SAC_NOTE if parent_in_sac and band else ""

    if not band:
        notes.append(
            "No se ha estimado el riesgo de rotura: esta recomendación descansa "
            "solo en el diámetro. Calcula el PHASES en «Escalas de riesgo», en "
            "este mismo paso, y vuelve a evaluar para que la "
            "comparación entre riesgo de rotura y riesgo del procedimiento —que "
            "es como plantea la decisión la guía ESO 2022— se pueda hacer."
        )
        confidence = "Baja"
        reason = "faltan datos: no se ha estimado el riesgo de rotura"
    elif band == "high":
        # Las dos cifras se contradicen, y decirlo es más útil que elegir una.
        notes.append(
            f"Pero el riesgo de rotura estimado es {phases_label(score, risk)}, "
            f"una estimación ALTA. El tamaño sugiere vigilar y el "
            f"riesgo estimado sugiere lo contrario: la decisión no se sostiene "
            f"en el diámetro y corresponde a sesión multidisciplinar." + caveat
        )
        return _to_dict(_Decision(
            clip_raw=0, endo_raw=0, balance=0, clip_pct=50, endo_pct=50,
            coverage_pct=cov,
            recommendation="DISCUSIÓN MULTIDISCIPLINARIA",
            recommendation_key="mdt", confidence="Baja",
            confidence_reason="el tamaño y el riesgo de rotura empujan en sentidos opuestos",
            factors=[], notes=notes,
        ))
    else:
        notes.append(
            # P16: la franja es de la aplicación (corte en 2 y 7 %), no de PHASES.
            f"El riesgo de rotura lo acompaña: {phases_label(score, risk)}, "
            f"franja {'moderada' if band == 'moderate' else 'baja'} de la aplicación "
            f"(estimación poblacional, no de este paciente). "
            f"Seguimiento con imagen." + caveat
        )
        confidence = "Alta" if band == "low" else "Moderada"
        reason = ""

    return _to_dict(_Decision(
        clip_raw=0, endo_raw=0, balance=0, clip_pct=50, endo_pct=50,
        coverage_pct=cov,
        recommendation="VIGILANCIA ACTIVA", recommendation_key="surveillance",
        confidence=confidence, confidence_reason=reason, factors=[], notes=notes,
    ))


# ── Public engine ──────────────────────────────────────────────────────────── #

def compute_decision(
    neck_mm:           float,
    aspect_ratio:      float,
    dnr:               float,
    max_diameter_mm:   float,
    bottleneck_factor: float,
    undulation_index:  float,
    location:          str  = LOCATION_UNKNOWN,
    ruptured:          bool = False,
    phases:            dict[str, Any] | None = None,
    patient_age:       int | None = None,
    wfns_grade:        int | None = None,
    fisher_grade:      int | None = None,
    prior_stroke:      int | None = None,
    parent_in_sac:     bool = False,
) -> dict[str, Any]:
    """Compute CLIP vs ENDOVASCULAR recommendation.

    All morpho inputs accept 0.0 as "not available" — factors are skipped
    when the input is zero so that partial morpho data still yields a result.

    `phases` is the score the morphometry step already computed, when there is
    one. It does not enter the clip-vs-endo arithmetic — it answers a different
    question — but it decides whether the small-aneurysm shortcut below is
    entitled to say «watch and wait».

    `parent_in_sac` says the isolated sac reached the crop bound in Morfometría:
    the diameter the PHASES was computed with is provisional, and the note that
    cites the score says so.

    Returns a dict matching TreatmentDecisionResult Pydantic model fields.
    """
    clip_pts = 0
    endo_pts = 0
    factors: list[_Factor] = []
    notes:   list[str]     = []

    def _add(name: str, detail: str, direction: str, pts: int, key: str,
             votes: bool = True) -> None:
        nonlocal clip_pts, endo_pts
        factors.append(_Factor(name, detail, direction, pts if votes else 0,
                               _SOURCE[key], votes))
        if not votes:
            return
        if direction == "clip":
            clip_pts += pts
        elif direction == "endo":
            endo_pts += pts

    # ── Special case: very small aneurysm (< 3 mm) ────────────────────── #
    if 0 < max_diameter_mm < 3.0:
        return _small_aneurysm(max_diameter_mm, phases, ruptured, parent_in_sac)

    # ── Factor 1: Cuello ancho, en la definición de Brinjikji ──────────── #
    #
    # Antes eran DOS factores: el cuello (25 puntos) y el DNR (15). Medían la
    # misma cosa. El DNR es domo ÷ cuello, así que un cuello estrecho hacía
    # pequeño el numerador del primero y grande el cociente del segundo: una
    # sola medida se cobraba 40 de los puntos del motor, y eso explicaba por qué
    # la geometría dominaba cualquier dato clínico.
    #
    # Y no eran dos criterios independientes. Brinjikji define cuello ancho como
    # «cuello ≥ 4 mm **O** DNR < 2»: son las dos mitades de UNA definición. Así
    # que ahora se evalúan juntas y puntúan una vez, con el peso de un factor.
    if neck_mm > 0 or dnr > 0:
        medidas = []
        if neck_mm > 0:
            medidas.append(f"cuello {cifra(neck_mm)} mm")
        if dnr > 0:
            medidas.append(f"DNR {cifra(dnr, 2)}")
        med = ", ".join(medidas)

        ancho_franco = (neck_mm > 5.0) or (0 < dnr < 1.5)
        ancho = (neck_mm >= 4.0) or (0 < dnr < 2.0)

        if ancho_franco:
            _add(
                f"Cuello ancho ({med})",
                "Supera con holgura la definición de cuello ancho: retención del "
                "coil difícil; clipaje o diversor de flujo.",
                "clip", 25, "neck",
            )
        elif ancho:
            # Cumple la definición, pero por poco. Antes esta franja empujaba a
            # endovascular (+5 por cuello 4–5 mm, +8 por DNR 1.5–2), que es una
            # dirección rara para algo que acaba de clasificarse como ancho.
            # Neutral dice lo que pasa: el criterio no separa aquí.
            _add(
                f"Cuello ancho limítrofe ({med})",
                "Cumple la definición de cuello ancho por poco. El criterio no "
                "separa las vías en esta franja; decide el resto del caso.",
                "neutral", 0, "neck",
            )
        else:
            _add(
                f"Cuello no ancho ({med})",
                "Fuera de la definición de cuello ancho: retención del coil sin "
                "stent de soporte.",
                "endo", 25, "neck",
            )

    # ── Factor 2: Aspect Ratio (AR = dome_height / neck) ──────────────── #
    # F1-225: el nombre llega a la tabla de factores del PDF; en castellano,
    # como la fila de morfometría («Relación de aspecto (AR)»).
    # Los cortes son los de la insignia y la etiqueta de riesgo (F1-161):
    # aquí eran 1,3 y 2,0, y un AR de 1,25 salía «bajo» en Decisión y «Mod» en
    # Morfometría.
    if aspect_ratio > 0:
        if aspect_ratio >= T.AR_HIGH:
            _add(
                f"Relación de aspecto (AR) alta (AR = {cifra(aspect_ratio, 2)} ≥ {cifra_corta(T.AR_HIGH)})",
                f"AR ≥ {cifra_corta(T.AR_HIGH)}: domo profundo relativo al cuello — retiene bien los "
                f"coils, y se asocia a recanalización después.",
                "endo", 20, "ar", votes=False,
            )
        elif aspect_ratio >= T.AR_MOD:
            _add(
                f"Relación de aspecto (AR) moderada (AR = {cifra(aspect_ratio, 2)}, {cifra_corta(T.AR_MOD)}–{cifra_corta(T.AR_HIGH)})",
                f"AR {cifra_corta(T.AR_MOD)}–{cifra_corta(T.AR_HIGH)}: geometría ligeramente favorable para coiling.",
                "endo", 10, "ar", votes=False,
            )
        else:
            _add(
                f"Relación de aspecto (AR) baja (AR = {cifra(aspect_ratio, 2)} < {cifra_corta(T.AR_MOD)})",
                f"AR < {cifra_corta(T.AR_MOD)}: saco corto y ancho — acceso quirúrgico favorable.",
                "clip", 10, "ar", votes=False,
            )

    # ── Factor 3: el DNR ya está contado en el factor 1 ───────────────── #
    # Se muestra sin votar para que no parezca que la medida se ha perdido: es
    # la misma disciplina que los índices de forma.
    if dnr > 0:
        _add(
            f"Relación domo-cuello (DNR = {cifra(dnr, 2)})",
            "Contabilizada dentro del criterio de cuello ancho, junto al "
            "diámetro del cuello. No vuelve a puntuar aquí.",
            "neutral", 0, "dnr", votes=False,
        )

    # ── Factor 4: Maximum diameter ─────────────────────────────────────── #
    if max_diameter_mm > 0:
        if max_diameter_mm > 25.0:
            _add(
                f"Aneurisma gigante (Ø = {cifra(max_diameter_mm)} mm > 25 mm)",
                "Gigante (>25 mm): se suele valorar flow diverter o bypass; no es una "
                "indicación automática.",
                "endo", 20, "size",
            )
            notes.append(
                "Aneurisma gigante: considerar flow diverter (Pipeline, Surpass) "
                "o bypass quirúrgico con exclusión."
            )
        elif max_diameter_mm >= 12.0:
            _add(
                f"Aneurisma grande (Ø = {cifra(max_diameter_mm)} mm, 12–25 mm)",
                "Grande (12–25 mm): ligera preferencia endovascular; valorar complejidad.",
                "endo", 5, "size",
            )
        elif max_diameter_mm < 5.0:
            _add(
                f"Aneurisma pequeño (Ø = {cifra(max_diameter_mm)} mm < 5 mm)",
                # P16: decía «clipping más fiable para exclusión completa», un
                # resultado que ninguna fuente de este peso mide.
                "Pequeño (<5 mm): saco pequeño para los coils; peso elegido a mano a favor "
                "del clipaje, sin cohorte que mida el resultado.",
                "clip", 8, "size",
            )
        # 5–12 mm: neutral (no factor added)

    # ── Factor 5: Bottleneck Factor (BF = max_dome_diam / neck) ──────── #
    # La misma etiqueta que la insignia de Morfometría y con el sentido bueno
    # (F1-162, F1-179): un BF alto es un domo mucho más ancho que su cuello, o
    # sea un cuello relativamente ESTRECHO. La insignia decía «Cuello ancho» con
    # un BF de 1,65 mientras aquí se leía «cuello moderadamente estrecho».
    if bottleneck_factor > 0:
        etiqueta = T.bf_label(bottleneck_factor)
        if bottleneck_factor > T.BF_WIDE:
            _add(
                f"Bottleneck Factor: {etiqueta} (BF = {cifra(bottleneck_factor, 2)} > {cifra_corta(T.BF_WIDE)})",
                f"BF > {cifra_corta(T.BF_WIDE)}: el domo es bastante más ancho que el cuello — "
                f"cuello relativamente estrecho, que retiene los coils.",
                "endo", 6, "bf", votes=False,
            )
        else:
            _add(
                f"Bottleneck Factor: {etiqueta} (BF = {cifra(bottleneck_factor, 2)} ≤ {cifra_corta(T.BF_WIDE)})",
                f"BF ≤ {cifra_corta(T.BF_WIDE)}: el domo apenas es más ancho que el cuello — "
                f"cuello relativamente ancho; clipping favorable.",
                "clip", 8, "bf", votes=False,
            )

    # ── Factor 6: Undulation Index (UI — dome irregularity) ───────────── #
    # Un solo corte de UI, el de la etiqueta de riesgo (F1-163, F1-180): aquí
    # «muy irregular» empezaba en 0,20 y allí «Alto» en 0,25. Y un UI muy alto
    # sobre un saco que llegó al límite del recorte suele ser vaso padre medido
    # como domo: se dice junto a la cifra (F1-180).
    if undulation_index > 0:
        aviso_padre = (
            " El saco aislado llega al límite del recorte: parte de esta "
            "ondulación puede ser vaso padre, no domo; revisa el saco en el visor."
            if parent_in_sac else ""
        )
        if undulation_index >= T.UI_HIGH:
            _add(
                f"Domo muy irregular (UI = {cifra(undulation_index, 3)} ≥ {cifra(T.UI_HIGH, 2)})",
                f"UI ≥ {cifra(T.UI_HIGH, 2)}: morfología lobulada, que puede complicar el "
                f"relleno con coils (sin validación para el resultado).{aviso_padre}",
                "clip", 10, "ui", votes=False,
            )
        elif undulation_index >= T.UI_MOD:
            _add(
                f"Domo moderadamente irregular (UI = {cifra(undulation_index, 3)}, "
                f"{cifra(T.UI_MOD, 2)}–{cifra(T.UI_HIGH, 2)})",
                f"UI {cifra(T.UI_MOD, 2)}–{cifra(T.UI_HIGH, 2)}: cierta irregularidad; leve preferencia "
                f"por clipping.{aviso_padre}",
                "clip", 5, "ui", votes=False,
            )
        else:
            _add(
                f"Domo regular (UI = {cifra(undulation_index, 3)} < {cifra(T.UI_MOD, 2)})",
                "Domo esférico regular — favorable para empaquetado con coils.",
                "endo", 5, "ui", votes=False,
            )

    # ── Factor 7: Location (clinical input) ───────────────────────────── #
    loc = (location or "").strip()
    if loc == LOCATION_MCA:
        _add(
            "Localización ACM (Arteria Cerebral Media)",
            "ACM: acceso quirúrgico directo — clipping de elección en la mayoría de centros.",
            "clip", 20, "location",
        )
    elif loc == LOCATION_ACA_ACOA:
        _add(
            "Localización ACA / ACoA",
            "ACoA: abordaje quirúrgico bien establecido; ligera preferencia por clipping.",
            "clip", 10, "location",
        )
    elif loc == LOCATION_ICA_PROX:
        _add(
            "Localización ACI proximal (cavernoso / clinoideo)",
            "ACI proximal: acceso endovascular más seguro en la mayoría de casos.",
            "endo", 10, "location",
        )
    elif loc == LOCATION_ICA_DIST:
        _add(
            "Localización ACI distal (PCOM / oftálmica)",
            "ACI distal: factible por ambas vías; leve preferencia endovascular.",
            "endo", 5, "location",
        )
    elif loc == LOCATION_PCOM:
        _add(
            "Localización ACoP (Comunicante Posterior)",
            "PCOM: tratable por ambas vías; el tamaño y morfología determinan la estrategia.",
            "neutral", 0, "location",
        )
    elif loc in BASILAR_LOCATIONS:
        # El voto es el mismo en las cuatro; el texto nombra la que se eligió
        # para que el factor no diga «punta, tronco o AICA» de un tronco.
        sitio = "Basilar" if loc == LOCATION_BASILAR_LEGACY else loc
        _add(
            f"Localización {loc}",
            f"{sitio}: acceso quirúrgico de alta complejidad — endovascular de elección.",
            "endo", 25, "location",
        )
    elif loc == LOCATION_PICA:
        _add(
            "Localización PICA / Vertebral",
            "Circulación posterior: endovascular preferido por acceso quirúrgico difícil.",
            "endo", 20, "location",
        )

    # ── Factor 8: Rupture status ───────────────────────────────────────── #
    if ruptured:
        # La guía lo dice de la circulación anterior, y solo se cita así cuando
        # la localización elegida está en ella. Sin localizar (o en «otra», o
        # en la posterior) el motivo afirmaba dónde estaba el aneurisma sin
        # saberlo. Cambia el texto; el peso es el mismo.
        if loc in ANTERIOR_LOCATIONS:
            detalle_roto = ("Roto: coiling preferente en circulación anterior abordable "
                            "por ambas vías (AHA/ASA 2023, Clase I nivel A).")
        else:
            detalle_roto = ("Roto: coiling preferente si es abordable por ambas vías "
                            "(AHA/ASA 2023).")
        _add("Aneurisma roto (HSA activa)", detalle_roto, "endo", 30, "ruptured")
        notes.append(
            "Aneurisma roto: el coiling es de primera elección si la morfología lo permite "
            "(ISAT 2002). Si no es factible endovascularmente, clipping de urgencia."
        )

    # ── Factor 9: Edad — sólo en aneurismas NO rotos ───────────────────── #
    #
    # Los cortes 72 y 80 salen del Japan Stroke Data Bank. En un aneurisma roto
    # el JSDB entero aplica y trae esa misma variable ajustada, así que aquí
    # deja de votar: sumarla en los dos sitios sería el mismo defecto que el
    # cuello y el DNR. En un incidental el JSDB no aplica —toda su cohorte es
    # hemorragia— y esta aproximación a mano es lo único que hay.
    if not ruptured and patient_age is not None and patient_age > 0:
        if patient_age >= 80:
            _add(f"Edad ≥ 80 años ({patient_age})",
                 "Edad muy avanzada: el modelo japonés penaliza ya ambas vías, y "
                 "más la cirugía.", "endo", 12, "age")
        elif patient_age >= 72:
            _add(f"Edad 72–79 años ({patient_age})",
                 "Desde los 72 el modelo japonés penaliza el clipaje y todavía no "
                 "el coiling.", "endo", 6, "age")

    # ── Factores 10-11: se los lleva el JSDB ───────────────────────────── #
    #
    # WFNS y Fisher sólo existen con hemorragia, que es exactamente cuando el
    # JSDB aplica. Este motor los tenía copiados a mano y peor resueltos —dos
    # niveles de WFNS en vez de tres, pesos elegidos a ojo—, así que dejan de
    # puntuar aquí por completo. No se ocultan: el bloque del JSDB los enseña
    # con su peso ajustado, y el factor lo dice para que no parezca una pérdida.
    if ruptured and (wfns_grade or fisher_grade):
        graduado = ", ".join(
            x for x in (f"WFNS {wfns_grade}" if wfns_grade else "",
                        f"Fisher {fisher_grade}" if fisher_grade else "") if x
        )
        _add(f"Grado clínico ({graduado})",
             "Lo puntúa el modelo del Japan Stroke Data Bank, abajo, con sus "
             "coeficientes ajustados. Aquí no vuelve a sumar.",
             "neutral", 0, "wfns", votes=False)

    # ── Compute percentages ────────────────────────────────────────────── #
    total = clip_pts + endo_pts
    if total == 0:
        clip_pct = endo_pct = 50
    else:
        clip_pct = round(clip_pts / total * 100)
        endo_pct = 100 - clip_pct

    balance = clip_pts - endo_pts

    # ── Qué parte del caso se ha podido mirar ──────────────────────────── #
    #
    # Nada es obligatorio, y dos de estos datos ni siquiera pueden serlo: WFNS
    # gradúa una hemorragia y Fisher la sangre del TC, así que en un aneurisma
    # incidental no existen. Lo que sí hacía falta era dejar de tratar «no lo sé»
    # como si fuera «no inclina».
    #
    # La confianza se sacaba de |saldo|, y el saldo crece sumando factores. Un
    # caso con un único dato —el cuello— salía con «CLIPPING QUIRÚRGICO» y
    # confianza Moderada: un veredicto sobre una sola medida. Medía cuántos
    # factores había, no cuánto se sabía.
    #
    # Lo que se mide aquí es la cobertura DE ESTE MOTOR, no la del caso. WFNS y
    # Fisher ya no están: los evalúa el JSDB, que declara su propia cobertura
    # (`known_pct`). Pedirlos aquí haría que faltar un dato bajase dos barras
    # distintas por el mismo motivo.
    applicable = {"neck", "size", "location", "ruptured"}
    known = {"ruptured"}
    # El cuello y el DNR son un solo grupo: basta cualquiera de los dos para que
    # el criterio de cuello ancho se pueda evaluar.
    if neck_mm > 0 or dnr > 0:
        known.add("neck")
    if max_diameter_mm > 0:
        known.add("size")
    if (location or "").strip() and location != LOCATION_UNKNOWN:
        known.add("location")
    # La edad sólo la puntúa este motor en los no rotos; en los rotos es del JSDB.
    if not ruptured:
        applicable.add("age")
        if patient_age is not None and patient_age > 0:
            known.add("age")

    coverage = _coverage(known, applicable)
    missing = [t for k in sorted(applicable - known) for t in _INPUT_LABEL.get(k, ())]

    # ── Confidence & recommendation ────────────────────────────────────── #
    abs_bal    = abs(balance)
    confidence = "Alta" if abs_bal >= 50 else "Moderada" if abs_bal >= 25 else "Baja"

    # El acuerdo entre factores no puede compensar los que no se han mirado.
    if coverage < 0.5:
        confidence = "Baja"
    elif coverage < 0.8 and confidence == "Alta":
        confidence = "Moderada"

    # F1-177: «Confianza baja» junto a «100 % de los datos» parecía un error.
    # Tiene dos causas y se dice cuál: faltan datos (manda, porque es el tope
    # que se aplica aunque los factores coincidan) o los factores no coinciden.
    confidence_reason = ""
    if confidence == "Baja":
        confidence_reason = (
            f"faltan datos: evaluado el {round(coverage * 100)} % del caso"
            if coverage < 0.5 else "los factores empujan en sentidos opuestos"
        )

    if missing:
        notes.append(
            f"Evaluado el {round(coverage * 100)} % del caso: falta "
            f"{', '.join(missing)}. La recomendación se calcula igualmente con lo "
            f"disponible, pero la confianza está limitada por lo que no se ha "
            f"podido mirar, no sólo por el acuerdo entre lo que sí."
        )

    # ── «¿Por qué vía?» no es «¿hay que tratar?» ───────────────────────── #
    #
    # El atajo de los 3 mm era el ÚNICO sitio donde alguien preguntaba si había
    # que tratar. Con 8 mm el motor saltaba directo a elegir vía, y un veredicto
    # de «TRATAMIENTO ENDOVASCULAR» se lee como que el tratamiento está decidido
    # cuando nadie lo ha decidido.
    #
    # Esto NO cambia el veredicto, y a propósito: ESO 2022 plantea la decisión
    # como comparar el riesgo de rotura contra el del procedimiento, y el riesgo
    # del procedimiento no está en esta aplicación. Inventar aquí un umbral de
    # diámetro para recomendar vigilancia sería exactamente lo que el atajo de
    # los 3 mm ya hacía mal. Lo que sí se puede hacer es no dejar la pregunta
    # sin formular.
    if not ruptured:
        band = (phases or {}).get("risk_band", "")
        risk = (phases or {}).get("risk_5yr_pct")
        score = (phases or {}).get("total_score")
        if not band:
            notes.append(
                "Esta recomendación contesta POR QUÉ VÍA, no SI HAY QUE TRATAR. "
                "Al no estar roto, la segunda pregunta existe y aquí no está "
                "contestada: calcula el PHASES en «Escalas de riesgo», en este "
                "mismo paso, y vuelve a evaluar para tener al menos el riesgo "
                "de rotura con el que compararla."
            )
        else:
            notes.append(
                f"Contesta POR QUÉ VÍA, no SI HAY QUE TRATAR. El riesgo de "
                f"rotura estimado es {phases_label(score, risk)} "
                f"({'alto' if band == 'high' else 'moderado' if band == 'moderate' else 'bajo'}). "
                f"El riesgo del procedimiento no lo calcula esta aplicación, así "
                f"que la comparación que pide la guía ESO 2022 queda para la "
                f"sesión clínica." + (_PARENT_IN_SAC_NOTE if parent_in_sac else "")
            )

    if balance >= 20:
        rec, rec_key = "CLIPPING QUIRÚRGICO", "clip"
    elif balance <= -20:
        rec, rec_key = "TRATAMIENTO ENDOVASCULAR", "endo"
    else:
        rec, rec_key = "DISCUSIÓN MULTIDISCIPLINARIA", "mdt"
        if confidence == "Baja":
            notes.append(
                "Resultado ambiguo: se recomienda presentar el caso en sesión "
                "neuroendovascular multidisciplinaria antes de decidir la estrategia."
            )

    logger.debug(
        "TreatmentDecision: clip=%d endo=%d balance=%d → %s (%s)",
        clip_pts, endo_pts, balance, rec_key, confidence,
    )

    from services.endovascular import endovascular_profile, profile_to_dict

    out = _to_dict(_Decision(
        clip_raw=clip_pts, endo_raw=endo_pts, balance=balance,
        clip_pct=clip_pct, endo_pct=endo_pct,
        recommendation=rec, recommendation_key=rec_key,
        confidence=confidence, confidence_reason=confidence_reason,
        factors=factors, notes=notes,
        coverage_pct=round(coverage * 100), missing_inputs=missing,
    ))
    # Lo que la morfología SÍ describe con respaldo: cómo sería la vía
    # endovascular. Se calcula siempre, también cuando la recomendación es
    # clipaje, porque una sesión multidisciplinar compara las dos opciones y no
    # sólo la ganadora.
    # Las perforantes que cabe esperar aquí. No sale de la imagen —no puede— sino
    # de la anatomía de la localización, que es lo que un cirujano usa cuando el
    # vóxel no resuelve el vaso.
    from services.perforator_anatomy import expected_perforators, territory_to_dict

    territory = expected_perforators(location)
    out["perforators"] = territory_to_dict(territory) if territory else None

    out["endovascular"] = profile_to_dict(endovascular_profile(
        neck_mm=neck_mm, dnr=dnr, aspect_ratio=aspect_ratio,
        max_diameter_mm=max_diameter_mm, undulation_index=undulation_index,
    ))

    # Lo clínico, con un modelo ajustado en vez de a mano. Devuelve None en un
    # aneurisma no roto, que es lo correcto: su cohorte entera es hemorragia.
    from services.jsdb import jsdb_scores, result_to_dict as jsdb_to_dict

    jr = jsdb_scores(
        ruptured=ruptured, age=patient_age, prior_stroke=prior_stroke,
        wfns_grade=wfns_grade, fisher_grade=fisher_grade,
        max_diameter_mm=max_diameter_mm, location=location,
    )
    out["jsdb"] = jsdb_to_dict(jr) if jr else None
    if jr and jr.both_poor:
        out["notes"].append(jr.verdict)
    elif jr and jr.favours != "tie" and rec_key in ("clip", "endo"):
        # El motor decide con geometría y guía; el JSDB con el perfil clínico
        # de este paciente. Que discrepen no es un fallo de ninguno de los dos
        # —miran cosas distintas— pero callarlo sí lo sería: es justo el caso
        # que hay que llevar a sesión, y el que un solo número esconde.
        quiere = "clip" if jr.favours == "clip" else "endo"
        if quiere != rec_key:
            otra = "clipaje" if quiere == "clip" else "tratamiento endovascular"
            out["notes"].append(
                f"DISCREPANCIA: la geometría y la guía inclinan hacia "
                f"{'clipaje' if rec_key == 'clip' else 'tratamiento endovascular'}, "
                f"pero el perfil clínico de este paciente sale menos "
                f"penalizado con {otra} en el modelo del Japan Stroke Data "
                f"Bank. Los dos miran cosas distintas y ninguno ve lo "
                f"del otro: el modelo no tiene una sola variable morfológica y "
                f"el motor no está ajustado sobre desenlaces. Caso de sesión "
                f"multidisciplinar."
            )

    return out


# ── Serialiser ─────────────────────────────────────────────────────────────── #

def _to_dict(d: _Decision) -> dict[str, Any]:
    """Convert _Decision to a dict matching TreatmentDecisionResult fields."""
    factor_dicts = [
        {
            "name":      f.name,
            "detail":    f.detail,
            "direction": f.direction,
            "points":    f.points,
            "source":    f.source,
            "votes":     f.votes,
        }
        for f in d.factors
    ]
    return {
        # ── Estas cuatro claves NO salen del backend ──────────────────────── #
        #
        # El modelo de respuesta (`TreatmentDecisionResult`) ya no las declara,
        # así que Pydantic las descarta, y el router no las guarda en el estado.
        # Siguen aquí porque el motor las usa para decidir y porque las pruebas
        # comprueban invariantes sobre ellas —que el JSDB no mueve el saldo, que
        # un WFNS malo ya no lo mueve, que la edad sí—. Si alguna vez vuelven a
        # una pantalla, que sea una decisión, no un descuido.
        "clip_points":        d.clip_raw,
        "endo_points":        d.endo_raw,
        "clip_pct":           d.clip_pct,
        "endo_pct":           d.endo_pct,
        "balance":            d.balance,
        "recommendation":     d.recommendation,
        "recommendation_key": d.recommendation_key,
        "confidence":         d.confidence,
        "confidence_reason":  d.confidence_reason,
        "factors":            factor_dicts,
        "clip_factors":       [f.name for f in d.factors if f.direction == "clip"],
        "endo_factors":       [f.name for f in d.factors if f.direction == "endo"],
        # Las notas se calculaban y se tiraban: no salían del motor, así que ni
        # la pantalla ni el informe las veían nunca. Es donde vive el
        # razonamiento del caso pequeño —incluida ahora la comparación con el
        # PHASES— y sin ellas el veredicto llega sin el porqué.
        "notes":              list(d.notes),
        "coverage_pct":       d.coverage_pct,
        "missing_inputs":     list(d.missing_inputs),
    }
