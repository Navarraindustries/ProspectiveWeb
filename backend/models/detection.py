"""Aneurysm detection and morphometry models.

All linear dimensions → millimetres (mm).
Ratios and indices    → dimensionless.

Clinical reference ranges (Dhar 2008, Raghavan 2005, Greving 2014):
  dome_mm:            3–30 mm    (most 5–15 mm)
  neck_mm:            2–10 mm    (typical 3–6 mm)
  (cuts: services/index_thresholds.py, the same in badge, risk label and decision)
  ar:                 1.0–4.0    (≥ 1.2 moderate, ≥ 1.6 elevated rupture risk)
  bf:                 0.5–3.0    (> 1.5 → relatively NARROW neck; ≤ 1.5 → relatively wide)
  dnr:                0.5–3.0    (≥ 1.6 moderate, ≥ 2.0 high)
  ui:                 0.0–0.5    (≥ 0.10 moderate, ≥ 0.25 irregular dome)
  ei:                 0.0–0.6    (≥ 0.35 cuenta como moderado; corte de la app)
  nsi:                0.0–0.5    (Raghavan 2005; 0 = semiesfera)
  sr:                 0.5–5.0    (> 3.0 → elevated risk)
  compactness:        0.0–1.0    (1 = perfect sphere)
"""
from __future__ import annotations

from typing import Literal

import math

from pydantic import BaseModel, Field, model_validator

from .treatment import AneurysmLocation


class Position3D(BaseModel):
    # Finitas: un NaN o un infinito pasaban a VTK y salían medidas sin sentido.
    x: float = Field(..., allow_inf_nan=False, description="X coordinate in mm (patient space)")
    y: float = Field(..., allow_inf_nan=False, description="Y coordinate in mm (patient space)")
    z: float = Field(..., allow_inf_nan=False, description="Z coordinate in mm (patient space)")


class Veto(BaseModel):
    """Por qué un sitio propuesto se apartó de la lista (`candidate_vetoes`).

    Se devuelve el motivo en vez de borrar el sitio: el veto es geométrico y
    puede equivocarse, así que el clínico tiene que poder ver lo descartado.
    """

    reason: Literal["borde", "isla", "bifurcacion", "forma"] = Field(
        ..., description="Clave estable del motivo"
    )
    label: str = Field(..., description="Motivo legible («Recorte de la malla», …)")
    detail: str = Field(..., description="Una frase con la cifra que lo decidió")


class AneurysmCandidate(BaseModel):
    """One aneurysm candidate returned by the detection step."""

    id: str = Field(..., description="Candidate identifier (e.g. 'cand-001')")
    center_mm: Position3D = Field(..., description="Centre of mass in patient space (mm)")
    max_diameter_mm: float = Field(..., description="Bounding-box max diameter (mm)")
    confidence: float = Field(..., ge=0.0, le=1.0, description="Detection confidence score")
    dome_mesh_url: str = Field(
        ..., description="URL of the isolated dome mesh (.vtp) for 3D display"
    )
    selected: bool = Field(
        False, description="True when this candidate is the user-selected one"
    )
    patch_kind: Literal["region", "locator", "manual"] = Field(
        "region",
        description=(
            "Qué es la malla de `dome_mesh_url`. «region»: la región que el "
            "canal de curvatura detectó — el azul ES lo marcado. «locator»: "
            "una bola alrededor del punto que propusieron los canales "
            "geométricos, así que enseña DÓNDE mirar y no qué parte es la "
            "lesión; incluye pared de vaso alrededor. En ninguno de los dos "
            "casos afecta a la morfometría, que se mide sobre el saco aislado "
            "desde el volumen a partir del plano de cuello marcado. «manual»: "
            "un punto que el profesional marcó y confirmó como la lesión sin "
            "que coincidiera con ningún candidato; no tiene malla "
            "(`dome_mesh_url` vacío) y se mide marcando cuello y ápice."
        ),
    )
    channels: list[str] = Field(
        default_factory=list,
        description=(
            "Qué criterios encontraron este sitio: «curvatura» (la superficie "
            "se abomba), «calibre» (es más gruesa que el resto del árbol) y "
            "«cociente» (es más gruesa que el vaso de al lado). Que coincidan "
            "varios es información para el clínico; el ORDEN no está validado "
            "contra casos anotados y no debe leerse como un veredicto."
        ),
    )
    rank: int = Field(
        ...,
        description=(
            "Posición 1-based dentro de su lista: los aceptados 1..n en el "
            "orden del consenso, los descartados 1..m en el suyo. 0 en un "
            "candidato marcado a mano: el detector no le dio puesto."
        ),
    )
    veto: Veto | None = Field(
        None,
        description="None si el sitio se acepta; el motivo si se descartó.",
    )
    hu_mean: float | None = Field(
        None,
        description=(
            "HU medio en una bola de 2 mm (o 1,5 espaciados) alrededor del "
            "sitio, en el volumen con el que se segmentó. Solo en TC: en 3DRA "
            "los valores no son HU y queda None."
        ),
    )
    hu_max: float | None = Field(None, description="HU máximo en esa misma bola.")
    tissue: Literal["hueso", "contraste", "otro"] | None = Field(
        None,
        description=(
            "Qué hay alrededor, con los cortes del banco de Zenodo "
            "(`services/hu_floor.tissue_label`): «hueso» si la bola toca "
            "≥ 700 HU —hueso o el CALCIO de una pared, así que una lesión real "
            "calcificada también sale así—, «contraste» si es vaso con "
            "contraste, «otro» si no es ninguno (partes blandas, trombo). Es "
            "una descripción para el clínico, no un filtro. None sin medir."
        ),
    )


class DetectionDiagnostics(BaseModel):
    """Why the detector kept or rejected what it did.

    The detector always computed this breakdown but never returned it, so an
    empty result was indistinguishable from a crash. It is what tells a
    clinician whether to crop the region of interest, widen the mesh or accept
    that this study has no dome to find.
    """

    regions_analyzed: int = Field(
        0, description="High-curvature regions examined before the shape gates"
    )
    rejected_too_few_points: int = 0
    rejected_size: int = Field(
        0, description="Equivalent radius outside the accepted range"
    )
    rejected_mean_curvature: int = 0
    rejected_positive_gauss: int = 0
    rejected_compactness: int = 0
    rejected_sphericity: int = 0
    merged: int = Field(0, description="Regions merged into a neighbouring candidate")
    removed_components: int = Field(
        0, description="Disconnected mesh fragments dropped before analysis"
    )
    min_radius_mm: float = Field(0.0, description="Lower bound of the size gate")
    max_radius_mm: float = Field(0.0, description="Upper bound of the size gate")
    n_rejected: int = Field(
        0, description="Sitios del consenso apartados por un veto (ver `rejected`)"
    )
    rejected_by_reason: dict[str, int] = Field(
        default_factory=dict,
        description="Cuántos descartados por cada motivo (`Veto.reason`)",
    )


class AneurysmDetectionResult(BaseModel):
    """Result of the aneurysm detection step."""

    found: bool = Field(..., description="True when at least one candidate was found")
    candidates: list[AneurysmCandidate] = Field(
        default_factory=list,
        description="All detected aneurysm candidates, ordered by confidence (descending)",
    )
    diagnostics: DetectionDiagnostics = Field(
        default_factory=DetectionDiagnostics,
        description="Region counts per rejection reason — explains an empty result",
    )
    rejected: list[AneurysmCandidate] = Field(
        default_factory=list,
        description=(
            "Sitios que el consenso propuso y un veto apartó, cada uno con su "
            "`veto`. Sus ids siguen a los de `candidates` (cand-00N "
            "consecutivos) y su malla existe: GET /morphometry los mide igual."
        ),
    )
    morphometry_invalidated: bool = Field(
        False,
        description=(
            "True si esta detección borró la morfometría porque el candidato "
            "medido ya no está en la lista o se movió más de 2 mm."
        ),
    )


class MargenMedida(BaseModel):
    """El ± de cada medida por la resolución de la malla (services/margen_medida.py).

    Cota de primer orden del error de discretización, no un intervalo de
    confianza: no cuenta el umbral de la segmentación ni dónde se marcó el
    cuello. Un campo en None es una medida sin margen (anulada o sin cuello).
    """

    lineal_mm: float = Field(
        ..., gt=0.0,
        description=(
            "± de toda longitud (Ø máximo, Ø del cuerpo, cuello, altura y ancho del "
            "domo, Ø de la esfera equivalente): el lado mayor del vóxel de la malla."
        ),
    )
    volumen_mm3: float | None = Field(None, ge=0.0, description="± del volumen: S·δ/2.")
    area_mm2: float | None = Field(None, ge=0.0, description="± del área: 2·S·δ/D_eq.")
    dnr: float | None = Field(None, ge=0.0, description="± del DNR, sumando los errores relativos.")
    ar: float | None = Field(None, ge=0.0, description="± del AR, sumando los errores relativos.")
    bf: float | None = Field(None, ge=0.0, description="± del BF (el mismo cociente que el DNR).")


class MorphometryResult(BaseModel):
    """Full quantitative morphometry of the selected aneurysm.

    Matches MorphometricResult from prospective/processing/morphometrics.py.
    All linear values in mm; ratios are dimensionless.
    """

    # ── Volumetric ────────────────────────────────────────────────────────── #
    volume_mm3: float = Field(..., description="Enclosed volume (mm³)")
    surface_area_mm2: float = Field(..., description="Total surface area (mm²)")
    eq_sphere_diam_mm: float = Field(
        ..., description="Diameter of the volume-equivalent sphere (mm)"
    )

    # ── Size and bounding-box dimensions ──────────────────────────────────── #
    max_diameter_mm: float = Field(
        ..., description=(
            "Tamaño: la mayor distancia entre dos puntos del saco (mm). No depende "
            "de la orientación del estudio (P17; antes era el lado mayor de la caja "
            "alineada a los ejes)."
        ),
    )
    dome_width_mm: float = Field(
        0.0, ge=0.0,
        description=(
            "Ancho máximo del domo (mm): el mayor diámetro hidráulico 4·área/perímetro "
            "de los cortes paralelos al cuello, como el Dmax de CMHA. Es el numerador "
            "del DNR y del BF. 0 sin cuello válido."
        ),
    )
    bbox_w_mm: float = Field(..., description="Intermediate bounding-box dimension (mm)")
    bbox_h_mm: float = Field(..., description="Shortest bounding-box dimension (mm)")

    # ── Neck / dome (via plane slicing along principal axis) ─────────────── #
    neck_mm: float = Field(..., description="Neck diameter — minimum cross-section (mm)")
    dome_height_mm: float = Field(
        ..., description="Distance from neck plane to dome apex (mm)"
    )

    # ── Primary clinical ratios ───────────────────────────────────────────── #
    dnr: float = Field(
        ..., description="Dome-to-Neck Ratio = dome_width / neck_mm (Brinjikji 2009; moderate ≥ 1.6, high ≥ 2.0)"
    )
    ar: float = Field(
        ..., description="Aspect Ratio = dome_height / neck_mm  (moderate ≥ 1.2, high ≥ 1.6)"
    )
    bf: float = Field(
        ..., description="Bottleneck Factor = dome_width / neck_mm (Hoh 2007; > 1.5 → relatively narrow neck)"
    )
    compactness: float = Field(
        ..., ge=0.0, le=1.0,
        description="Wadell sphericity — 1 = perfect sphere, 0 = highly irregular"
    )

    # ── Shape-complexity indices (Ankyras-style) ──────────────────────────── #
    ui: float = Field(
        0.0, ge=0.0, le=1.0,
        description="Undulation Index = 1 − V_sac / V_convex_hull  (moderate ≥ 0.10, irregular ≥ 0.25)"
    )
    ei: float = Field(
        0.0, ge=0.0, le=1.0,
        description=(
            "Ellipticity Index (Raghavan 2005) = 1 − (18π)^⅓·V_ch^⅔/S_ch sobre la "
            "envolvente convexa, sin el disco del cuello (≥ 0.35 cuenta como moderado; "
            "corte de la app)"
        ),
    )
    nsi: float = Field(
        0.0, ge=0.0, le=1.0,
        description=(
            "Non-Sphericity Index (Raghavan 2005) = 1 − (18π)^⅓·V^⅔/S, con S el área "
            "del saco sin el disco del cuello (0 = semiesfera)"
        ),
    )
    sr: float = Field(
        0.0, ge=0.0,
        description=(
            "Size Ratio = max_diameter / parent_artery_diameter. "
            "0 when parent artery not available (> 3.0 → elevated risk)"
        ),
    )
    parent_artery_mm: float | None = Field(
        None, ge=0.0,
        description=(
            "Parent-artery diameter estimated at the neck from the vessel tree "
            "(`morpho.parent_artery_mm`, services/parent_artery.py) — the same "
            "figure the straight-stent planner sizes against. None when it could "
            "not be measured. The device panel seeds the stent's nominal "
            "diameter from it (F1-205)."
        ),
    )

    # ── Risk label ────────────────────────────────────────────────────────── #
    rupture_risk_label: Literal["Alto", "Moderado", "Bajo"] = Field(
        ...,
        description=(
            "Heuristic rupture-risk label derived from AR, DNR, UI, SR. "
            "NOT a clinical diagnosis — for planning reference only."
        ),
    )

    # ── Validity ──────────────────────────────────────────────────────────── #
    reliable: bool = Field(
        True,
        description=(
            "True when the analysis ran on a closed, physically plausible sac. "
            "False when the mesh was an open surface patch (detector cap): "
            "volume, neck and all derived ratios are then nulled — place a neck "
            "plane (POST .../neck-plane) to obtain a valid closed-sac measurement."
        ),
    )
    neck_source: Literal["auto", "manual", "rim"] = Field(
        "auto",
        description=(
            "'auto' = neck from automatic plane-slicing on the candidate; "
            "'manual' = plane from one neck point plus the dome apex; "
            "'rim' = plane fitted to points marked around the neck rim."
        ),
    )
    body_max_diameter_mm: float | None = Field(
        None,
        description=(
            "Ø máximo del CUERPO del saco, sin lo más fino de 1 mm (ramas o "
            "ruido pegados al aislarlo), con la misma definición que el Ø "
            "máximo. Solo con saco aislado. Ver services/sac_body.py."
        ),
    )
    margen: MargenMedida | None = Field(
        None,
        description=(
            "El ± de cada medida por la resolución de la malla, el mismo que la "
            "nota del informe. None si no se conoce el vóxel con que se midió."
        ),
    )
    sac_mesh_url: str = Field(
        "",
        description=(
            "El saco CERRADO que se aisló al marcar el plano de cuello, para "
            "poder pintarlo. Es la única malla de este paso que delimita el "
            "cuerpo del aneurisma: la del candidato en Detección solo señala "
            "dónde mirar. Vacío mientras no se haya marcado el cuello. "
            "Se intentó delimitarlo automáticamente desde los tres criterios "
            "de detección y no se puede: el calibre se derrama por el tronco "
            "(31 mm para una lesión de 5), el cociente no tiene corte natural, "
            "y la curvatura gaussiana no frena en un vaso porque un cilindro "
            "la tiene CERO — validado con sacos sintéticos de 4, 6 y 8 mm, que "
            "devolvían los tres la misma región de 27,5 mm. Lo que delimita el "
            "saco es el cuello, y eso lo marca el clínico."
        ),
    )
    site: AneurysmLocation | None = Field(
        None,
        description=(
            "Localización del aneurisma elegida en Morfometría (`clinical.site`, "
            "PUT /morphometry/{session_id}/site). La heredan PHASES, ELAPSS, "
            "UIATS, la decisión y el informe; viaja aquí para que «Reanudar» la "
            "recupere con la medida. None si no se eligió o es «Desconocida»."
        ),
    )
    candidate_id: str | None = Field(
        None,
        description=(
            "Candidato de la detección que se midió (`cand-00N`). Solo lo "
            "rellena GET /morphometry; así «Reanudar» vuelve a seleccionar el "
            "mismo sitio. None en la ruta del plano de cuello."
        ),
    )
    neck_tilt_deg: float = Field(
        0.0,
        description=(
            "Angle between the neck plane and the neck→dome axis, in degrees. "
            "Only meaningful with neck_source='rim'. Near 0° the single-point "
            "method would have produced the same plane; large values are the "
            "oblique necks it gets wrong."
        ),
    )
    volume_valid: bool = Field(
        True,
        description=(
            "False when the sac mesh was open or its volume implausible, in which "
            "case volume, equivalent sphere, compactness, UI, EI and NSI were "
            "nulled. Independent of `neck_valid`: an open cap can still give a "
            "perfectly good neck, and the UI must not hide one because the other "
            "failed."
        ),
    )
    neck_valid: bool = Field(
        ...,
        description=(
            "False when automatic neck detection failed (neck_mm < 1 mm or "
            "PCA axis mismatch on complex DSA meshes). "
            "DNR, AR, BF and rupture_risk_label are unreliable when False."
        ),
    )
    warning: str | None = Field(
        None,
        description=(
            "Human-readable warning shown in the UI when neck_valid is False "
            "or when indices fall outside clinically plausible ranges."
        ),
    )

    # ── Geometry helpers for 3D display ──────────────────────────────────── #
    centroid: Position3D | None = Field(
        None, description="Centre of mass of the aneurysm mesh in patient space (mm)"
    )
    principal_axis: list[float] | None = Field(
        None, description="Principal PCA axis as [x, y, z] unit vector"
    )
    rim_points: list[Position3D] = Field(
        default_factory=list,
        description=(
            "The points the user marked around the neck rim, echoed back so a "
            "resumed session can restore the marks. Empty on the automatic path."
        ),
    )
    dome_seed: Position3D | None = Field(
        None,
        description=(
            "El ápice del domo que marcó el usuario, devuelto para que una "
            "sesión reanudada lo recupere. Volvían los puntos del borde pero no "
            "este, y sin él no se puede volver a medir: había que marcarlo otra "
            "vez. Null en el camino automático."
        ),
    )
    plane_origin: Position3D | None = Field(
        None,
        description=(
            "Origin of the neck plane ACTUALLY used to isolate the sac, when one "
            "was placed by hand. Null for the automatic path."
        ),
    )
    plane_normal: Position3D | None = Field(
        None,
        description=(
            "Unit normal of that same plane, pointing at the dome. Sent because "
            "the 3D annotation used to rebuild a neck ring from the PCA axis "
            "instead, so on an oblique neck — the case the rim fit exists for — "
            "the ring drawn was NOT the plane that measured the neck, and the "
            "user had no way to see where their plane had landed."
        ),
    )
    neck_shift_mm: float = Field(
        0.0,
        description=(
            "How far (mm, along the normal) the marked neck plane was moved to "
            "isolate a valid sac: 0, ±1 or ±2. `plane_origin` is already the "
            "moved one; a non-zero value tells the user their click landed off "
            "the neck. Always 0 on the automatic path."
        ),
    )
    neck_origin: Position3D | None = Field(
        None,
        description=(
            "Centre of the aneurysm neck in patient space (mm). This is the point "
            "a clip or stent must be placed on — do not re-derive it from the "
            "centroid and the dome height, which lands off the neck."
        ),
    )
    parent_direction: Position3D | None = Field(
        None,
        description=(
            "Unit direction of the parent artery in the neck plane (patient space). "
            "A clip's blades go parallel to it. Null when the vessel under the neck "
            "has no clear axis in that plane."
        ),
    )


class NeckPlaneRequest(BaseModel):
    """User-defined neck plane for semi-automatic closed-sac morphometry.

    The user places a point on the neck and a normal pointing toward the dome.
    The backend clips the vessel tree at this plane, keeps the dome-side
    connected component, caps the opening into a closed watertight sac, and
    measures the neck directly from the plane∩tree contour.
    """

    origin: Position3D = Field(..., description="A point on the neck plane (mm, patient space)")
    candidate_id: str | None = Field(
        None,
        pattern=r"^cand-(\d{3})$",
        description=(
            "Candidato al que corresponde esta medida (`cand-00N`). Se guarda "
            "como el elegido para que «Reanudar» la repita sobre él. Hace falta "
            "con un candidato marcado a mano: la morfometría automática no lo "
            "mide (no tiene malla), así que nada más lo deja elegido (F1-146)."
        ),
    )
    normal: list[float] = Field(
        ...,
        min_length=3,
        max_length=3,
        description="Plane normal [x, y, z] pointing toward the dome (need not be unit length)",
    )
    dome_seed: Position3D | None = Field(
        None,
        description=(
            "Optional point inside the dome to disambiguate the sac side. "
            "Defaults to origin + 3·normal."
        ),
    )
    rim_points: list[Position3D] = Field(
        default_factory=list,
        description=(
            "Optional points around the neck rim. With three or more, the plane "
            "is fitted to them instead of assuming it is perpendicular to the "
            "neck→dome axis — real necks are often oblique to that axis, and a "
            "tilted cutting plane crosses the neck diagonally and overestimates "
            "its diameter. `origin` and `normal` are then ignored."
        ),
    )

    @model_validator(mode="after")
    def _normal_util(self) -> "NeckPlaneRequest":
        # Una normal nula o no finita no define plano; antes se aceptaba. Con
        # tres puntos del borde la normal no se usa.
        if not all(math.isfinite(v) for v in self.normal):
            raise ValueError("La normal del plano tiene valores no numéricos.")
        if len(self.rim_points) < 3 and math.hypot(*self.normal) < 1e-9:
            raise ValueError("La normal del plano es nula: marca hacia dónde está la cúpula.")
        return self
