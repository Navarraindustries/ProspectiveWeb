"""Surgical clip planning models.

Matches prospective/models/clip_library.py and prospective/ui/widgets/clip_panel.py.
Step 5 — Planificación › Planificación clips.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from .detection import Position3D


class ClipLibraryItem(BaseModel):
    """A surgical clip model from the device library."""

    id: str
    name: str = Field(..., description="Commercial name (e.g. 'Yasargil FT740T')")
    manufacturer: str
    length_mm: float = Field(..., description="Blade length (mm). Typical: 5–20 mm")
    blade_height_mm: float = Field(
        0.0, description="Blade height along the clip normal (mm), from the data sheet")
    blade_drop_mm: float = Field(
        0.0, description="How far the blade's lower edge lies below the jaw centre, from the real geometry (mm). "
                         "The default placement raises the clip by this much so the edge sits on the neck plane")
    angle_deg: float = Field(
        0.0, description="Clip angle (0 = straight, 90 = right-angle)"
    )
    is_fenestrated: bool = Field(
        False, description="True for fenestrated clips used on vessel bifurcations"
    )
    closing_force_g: float = Field(
        ..., description="Closing force in grams (typical: 80–200 g)"
    )
    compatible_applier: str = Field(
        ..., description="Required applier instrument model"
    )


class ClipPlacement(BaseModel):
    """One clip placed on the aneurysm neck."""

    clip_id: str = Field(..., description="ID of the clip from the library")
    position: Position3D = Field(..., description="Clip jaw centre in patient space (mm)")
    normal: list[float] = Field(
        ..., description="Clip blade normal vector [nx, ny, nz] — perpendicular to blade"
    )
    rotation_deg: float = Field(
        0.0, ge=-180.0, le=180.0,
        description="Rotation around the normal axis (degrees)"
    )


class ClipPlanRequest(BaseModel):
    """Request to add or update a clip in the planning."""

    session_id: str
    placements: list[ClipPlacement] = Field(
        ..., description="All clips to place (replaces the current plan)"
    )
    trajectory_entry: Position3D | None = Field(
        None, description="Surgical approach entry point in patient space (mm)"
    )
    trajectory_target: Position3D | None = Field(
        None, description="Surgical approach target point in patient space (mm)"
    )


class BranchUnderClipOut(BaseModel):
    """A visible branch origin within reach of the placed clip."""

    index: int
    position_mm: Position3D
    calibre_mm: float = Field(..., description="Branch diameter measured on the mesh (mm)")
    distance_to_clip_mm: float = Field(
        ..., description="Distance from the branch origin to the clip surface (mm)"
    )


class ClipPlanResult(BaseModel):
    """Result of a clip placement plan."""

    clips_mesh_url: str = Field(
        ..., description="URL of the combined clips mesh (.vtp) for 3D display"
    )
    trajectory_mesh_url: str | None = Field(
        None, description="URL of the trajectory cylinder mesh (.vtp)"
    )
    neck_coverage_pct: float = Field(
        ..., ge=0.0, le=100.0,
        description="Percentage of the neck cross-section occluded by the clips"
    )
    collision_detected: bool = Field(
        False,
        description=(
            "True when a clip intersects anatomy OUTSIDE the neck region. "
            "Touching the neck is what a clip is for, so it is not reported "
            "here: testing against a mesh that still contains the neck answers "
            "«is the clip where it should be?» and calls «yes» a collision."
        ),
    )
    neck_region_excluded: bool = Field(
        False,
        description=(
            "Whether the neck could be carved out before testing. False without "
            "a measured neck — the figure then includes the neck itself and is "
            "not a judgement about fit."
        ),
    )
    branches_under_clip: list["BranchUnderClipOut"] = Field(
        default_factory=list,
        description=(
            "Visible branch origins the placed clip reaches, nearest first. "
            "Measured against the clip's geometry rather than the neck centre, "
            "because the jaw length is exactly what decides how far the closing "
            "line extends. Not perforators \u2014 see the branch scan's calibre floor."
        ),
    )
    warning: str | None = Field(
        None, description="Warning when collision or poor coverage is detected"
    )


class ClipRecommendation(BaseModel):
    """Clip recommendation from the Clip Recommender assistant."""

    clip_id: str
    clip_name: str
    score: float = Field(..., description="Recommendation score (higher = better fit)")
    reason: str = Field(..., description="One-line clinical rationale for this clip")
    suggested_placement: ClipPlacement | None = Field(
        None, description="Pre-computed suggested placement, if available"
    )


# ── Clip selection (criteria-based recommender) ───────────────────────────── #
# `ClipRecommendation` above is the original one-score-plus-one-sentence answer
# and stays for the existing endpoint. The models below carry the reasoning:
# what was judged, what the measurement was, and what to build when nothing in
# the inventory fits.


class ClipCriterion(BaseModel):
    """One judged aspect of a clip, with the measurement behind the verdict."""

    key: str = Field(..., description="coverage | fenestration | reach | shape | force | geometry")
    label: str = Field(..., description="Human label shown in the criteria matrix")
    verdict: Literal["ok", "warn", "fail"]
    detail: str = Field(..., description="The reason, including the number it came from")


class ClipFitCheck(BaseModel):
    """Result of posing the clip on the patient's measured neck plane."""

    collision: bool = Field(..., description="True when the best pose still touches a neighbouring structure")
    n_contacts: int = Field(0, description="Intersecting triangles in the best pose")
    span_mm: float = Field(0.0, description="Width of the clip across the neck plane (mm)")
    neck_coverage_pct: float = Field(0.0, ge=0.0, le=100.0)
    clean_rolls: int = Field(0, description="Approach angles, of those tried, that clear neighbouring vessels")
    n_rolls: int = Field(0, description="Approach angles tried")
    note: str = ""


class ClipCandidateOut(BaseModel):
    """A clip judged against this case."""

    clip_id: str
    clip_name: str
    manufacturer: str = ""
    shape: str = Field("", description="Recto | Curvo | Angulado 90° | Angulado 45° | Bayoneta | Fenestrado")
    blade_length_mm: float = 0.0
    blade_height_mm: float = Field(0.0, description="Blade height along the clip normal (mm)")
    blade_drop_mm: float = Field(0.0, description="Lower blade edge below the jaw centre, from the real geometry (mm)")
    closing_force_g: float = 0.0
    score: float = Field(0.0, ge=0.0, le=100.0, description="0 when any criterion failed")
    verdict: Literal["ok", "warn", "fail"] = "ok"
    headline: str = Field("", description="The single sentence to show under the clip name")
    coverage_ratio: float = 0.0
    safety_margin_mm: float = 0.0
    availability: Literal["stock", "made_to_order", "template"] = Field(
        "stock",
        description=(
            "'made_to_order' is a real design manufactured for the case — it "
            "competes like stock, but is not on a shelf today."
        ),
    )
    bend_angle_deg: float = Field(
        0.0,
        description=(
            "True bend angle. `shape` is a coarse class, so a family that bends "
            "in 15° steps would otherwise lose the angle that gets machined."
        ),
    )
    closing_force_min_g: float = 0.0
    closing_force_max_g: float = Field(
        0.0, description="Equal to the minimum when the force is a single value"
    )
    force_provisional: bool = Field(
        False, description="True when the force is a design band, not a characterised figure"
    )
    criteria: list[ClipCriterion] = Field(default_factory=list)
    fit: ClipFitCheck | None = Field(
        None, description="Present only for the candidates verified against the mesh"
    )


class ManufactureSpecOut(BaseModel):
    """The clip to have made, when the inventory cannot serve the case."""

    blade_length_mm: float
    blade_width_mm: float
    blade_height_mm: float
    spring_length_mm: float
    shape: str
    angle_deg: float
    closing_force_g: float
    # La cifra de fuerza va siempre con su banda: la misma que enseñan la
    # tarjeta del mapa de calor y el pedido (F1-202, F1-213).
    force_band_g: list[float] = Field(
        default_factory=list,
        description="Banda de diseño de la familia alrededor de `closing_force_g` (el objetivo)")
    force_statement: str = Field(
        "", description="«Fuerza objetivo X g dentro de la banda de diseño…», la frase del dossier")
    fenestration_mm: float = Field(
        0.0, description="Inner window diameter (mm); 0 when a plain clip is specified"
    )
    neck_mm: float
    label: str = Field(..., description="One-line summary of the part to order")
    reasons: list[str] = Field(default_factory=list, description="Why no stock clip served")
    confidence_notes: list[str] = Field(
        default_factory=list, description="Assumptions a machinist still has to confirm"
    )
    stl_url: str | None = Field(
        None,
        description=(
            "Watertight STL built from the NAVARRO™ design, ready for a workshop. "
            "Null when the family cannot build this shape — a catalogue clip is "
            "bought, not made."
        ),
    )
    part_no: str = Field("", description="Traceability number shared by both dossiers")
    source: Literal["navarro", "commercial", "unavailable"] = Field(
        "navarro",
        description=(
            "'navarro' = made from the family; 'commercial' = the family has no "
            "such shape yet, use this catalogue clip; 'unavailable' = neither "
            "serves this neck."
        ),
    )
    piece_label: str = Field("", description="What to order, in one line")
    commercial_name: str = Field("", description="Catalogue clip to use, when source='commercial'")
    fallback_reason: str = Field("", description="Why the family could not build it")
    dossier_internal_url: str | None = Field(
        None, description="PDF for the institution: full traceability and the case it came from"
    )
    dossier_workshop_url: str | None = Field(
        None,
        description=(
            "PDF for a third-party workshop. Carries NO patient data by "
            "construction — dimensions, tolerances, material and the checks to run."
        ),
    )


class ClipCaseOut(BaseModel):
    """The measurements the selection was made from, echoed back for the panel."""

    neck_mm: float = 0.0
    required_jaw_mm: float = Field(
        0.0,
        description=(
            "Mordaza mínima que cierra este cuello. NO es el diámetro: al "
            "cerrarse las hojas el cuello queda aplastado y su línea de cierre "
            "mide más. Con el contorno medido es su perímetro partido por dos; "
            "sin él, el diámetro × 1,5 (Neurology India; el estudio numérico de "
            "2024 mide una deformación de al menos 1,4×)."
        ),
    )
    required_jaw_source: str = Field(
        "none",
        description="perimeter (contorno medido) | factor (regla ×1,5) | floor | none",
    )
    required_jaw_detail: str = Field("", description="De dónde sale el número, en una frase")
    approach_angle_deg: float | None = Field(
        None,
        description=(
            "Ángulo del corredor de abordaje establecido contra el eje "
            "cuello→domo. Null si no hay trayectoria marcada."
        ),
    )
    approach_bend_deg: float | None = Field(
        None,
        description=(
            "La acodadura que ese corredor pide: 90° − el ángulo anterior. Las "
            "hojas tienen que quedar cruzadas sobre el cuello y el mango salir "
            "por el corredor; el ángulo entre esas dos direcciones ES la "
            "acodadura. No es una tabla, es geometría."
        ),
    )
    dome_height_mm: float = 0.0
    max_diameter_mm: float = 0.0
    ar: float = 0.0
    dnr: float = 0.0
    parent_artery_mm: float = 0.0
    neck_source: str = "auto"
    neck_tilt_deg: float = 0.0
    region: str = ""
    laterality: str = ""
    aneurysm_type: str = ""


class CustomJawOut(BaseModel):
    """A made-to-order clip sized exactly to this case."""

    #: The id this piece is placed under. Without it the custom jaw was a
    #: picture: you could dial a length, look at it and download the STL, but
    #: not put it in the plan — so it was never collision-checked, never
    #: reached `placed_navarro_id`, and the order form went back to the length
    #: derived from morphometry instead of the one that had just been chosen.
    clip_id: str = ""
    series: str
    shape: str = Field("straight", description="straight | curved | angled | fenestrated")
    angle_deg: float
    window_mm: float = Field(0.0, description="Inner window diameter, fenestrated only")
    resizable: bool = Field(True, description="False for the curved series: its jaw is an arc")
    jaw_mm: float = Field(..., description="The jaw this neck wants (mm of useful grip)")
    nearest_drawn_mm: float = Field(
        ..., description="Closest jaw length that exists as drawn CAD"
    )
    label: str
    reason: str
    mesh_url: str | None = Field(None, description="Preview mesh (.vtp), once generated")
    stl_url: str | None = Field(None, description="STL to send out, once generated")


class MultiClipConstructOut(BaseModel):
    """Un montaje de varios clips para un cuello que ninguna hoja cierra sola.

    Es técnica descrita —tándem apilado, «picket fence» con las hojas solapadas
    y escalonadas a lo largo del cuello—, no un apaño: en la serie publicada se
    reconstruyen cuellos gigantes con cuatro y siete clips fenestrados. Lo que
    aporta aquí es la parte geométrica; cuál de las técnicas corresponde lo
    decide el cirujano, y eso viaja en `cautions`.
    """

    n_clips: int = Field(..., ge=2)
    jaws_mm: list[float] = Field(..., description="La mordaza de cada clip del montaje")
    required_mm: float = Field(
        ..., description="La línea de cierre que hay que cubrir (cuello aplastado)")
    covered_mm: float = Field(
        ..., description="Lo que cubre el montaje: n·mordaza − (n−1)·solape")
    overlap_mm: float = Field(
        ...,
        description=(
            "Cuánto monta cada hoja sobre la anterior. SUPUESTO de este "
            "software: las series describen el solape sin dar la distancia."
        ),
    )
    shape: str = Field("", description="La forma que pide el caso, para todas las piezas")
    label: str = ""
    cautions: list[str] = Field(default_factory=list)


class ClipSelectionResult(BaseModel):
    """The complete answer for one case.

    `outcome` is never "nothing found": when the inventory cannot serve, the
    answer is a manufacturing specification.
    """

    outcome: Literal["stock", "marginal", "manufacture", "unmeasured"] = Field(
        ...,
        description=(
            "'stock' = at least one clip meets every criterion; "
            "'marginal' = usable clips exist but all carry a caveat, so a custom "
            "alternative is offered too; 'manufacture' = nothing in the inventory "
            "fits; 'unmeasured' = no reliable neck, so no selection is possible"
        ),
    )
    summary: str
    case: ClipCaseOut
    stock_count: int = Field(
        0,
        description=(
            "Clips de INVENTARIO en el catálogo juzgado. Con 0 todo es bajo pedido: "
            "el veredicto es 'manufacture' aunque haya diseños que sirvan, y nada se "
            "llama «del inventario»."
        ),
    )
    recommended: list[ClipCandidateOut] = Field(default_factory=list)
    rejected: list[ClipCandidateOut] = Field(
        default_factory=list,
        description="Near misses, each carrying the one criterion that disqualified it",
    )
    manufacture: ManufactureSpecOut | None = None
    custom_jaw: CustomJawOut | None = Field(
        None,
        description=(
            "Offered when the drawn jaw sizes only bracket what the case needs and "
            "the family is manufactured per case, so an exact jaw is a real option."
        ),
    )
    multiclip: MultiClipConstructOut | None = Field(
        None,
        description=(
            "Varias mordazas que juntas cierran un cuello que ninguna cierra "
            "sola. Se ofrece JUNTO a la especificación de fabricación, no en su "
            "lugar: son las dos salidas del mismo callejón, y elegir entre "
            "mandar fabricar una pieza o poner dos que ya existen es del "
            "cirujano."
        ),
    )
    caveats: list[str] = Field(
        default_factory=list, description="What limits how much weight this selection can bear"
    )


class ClipPathHit(BaseModel):
    """Un tramo del recorrido del ensayo en el que el clip entra en un vaso."""

    from_mm: float = Field(..., description="Desde dónde, en mm desde el inicio del recorrido")
    to_mm: float = Field(..., description="Hasta dónde, en mm desde el inicio del recorrido")


class ClipAnimationResult(BaseModel):
    """Everything a viewer needs to play the clip going on.

    Three meshes rather than one: the body never moves, and each blade turns
    about the hinge. The viewer animates actor transforms, so the geometry is
    fetched once and the motion costs nothing per frame.
    """

    body_url: str = Field(..., description="The part that does not move (spring and grip)")
    blade_a_url: str
    blade_b_url: str

    hinge: Position3D = Field(..., description="Pivot point, in the clip's own frame")
    hinge_axis: list[float] = Field(
        ..., description="Unit axis the blades turn about, in the clip's own frame"
    )
    swing_deg: float = Field(
        ..., description="How far EACH blade turns to reach full open"
    )
    mechanics_assumed: bool = Field(
        True,
        description=(
            "True while the opening is inferred from how commercial clips behave "
            "rather than supplied by the manufacturer. A closed STL records no "
            "mechanism, so the UI must not imply the motion is specified."
        ),
    )

    approach_entry: Position3D = Field(..., description="Where the clip starts its run")
    approach_target: Position3D
    approach_is_default: bool = Field(
        ...,
        description=(
            "True when no corridor was marked and the clip descends along the neck "
            "normal from the side away from the dome — the one direction certain to "
            "be clear of the sac. Mark Entrada/Diana to use the real approach."
        ),
    )

    position: Position3D = Field(..., description="Final pose: where the clip ends up")
    normal: list[float]
    rotation_deg: float
    clip_name: str = ""
    sac_frames: list[str] = Field(
        default_factory=list,
        description=(
            "El saco estrechándose entre las hojas, en fotogramas del 25 % al "
            "100 % del cierre. ILUSTRACIÓN GEOMÉTRICA: los puntos que caen "
            "dentro de la presa se llevan hacia el plano medio de las hojas y "
            "la influencia se apaga con la distancia a la línea de cierre. No "
            "hay pared que ceda, no se conserva el volumen y no interviene "
            "ninguna propiedad del clip ni de su material. Lo único cierto del "
            "dibujo es DÓNDE aplasta y en qué dirección, que salen de la "
            "geometría del clip colocado."
        ),
    )
    sac_frames_note: str = ""

    path: list[Position3D] = Field(
        default_factory=list,
        description=(
            "Por dónde pasa el clip, en orden: con corredor marcado, por su eje, y "
            "los últimos milímetros con las puntas por delante hasta la pose final. "
            "Vacío en un servidor anterior: el visor usa entonces el camino de antes"
        ),
    )
    path_length_mm: float = 0.0
    path_checked: bool = Field(
        False, description="Si el recorrido se probó contra los vasos con la mordaza abierta")
    path_hits: list[ClipPathHit] = Field(
        default_factory=list,
        description="Tramos en los que el clip entra en un vaso fuera del cuello. Vacío si no "
                    "hay o si no se comprobó (`path_checked`)")
    path_note: str = Field("", description="Por qué no se comprobó, en una frase")


class ClipAlignRequest(BaseModel):
    """Pedir el giro que deja el mango del clip mirando a la entrada del corredor."""

    session_id: str
    placement: ClipPlacement = Field(
        ..., description="El clip tal como se manda al plan: la normal ya inclinada y su giro de ahora")
    trajectory_entry: Position3D = Field(
        ..., description="Entrada del corredor de abordaje, en el espacio del paciente (mm)")


class ClipAlignResult(BaseModel):
    """El giro pedido y lo que el giro no puede cerrar.

    Solo cambia el giro alrededor de la normal: las hojas siguen en el plano
    del cuello. No dice si el aplicador cabe por el corredor.
    """

    applicable: bool = Field(
        ..., description="False cuando ningún giro orienta el mango hacia la entrada; `reason` dice por qué")
    rotation_deg: float = Field(
        ..., ge=-180.0, le=180.0,
        description="Giro alrededor de la normal que pone el mango hacia la entrada. "
                    "Si no aplica, el que venía en la petición")
    residual_deg: float | None = Field(
        None,
        description=(
            "Ángulo que queda entre el mango ya girado y la dirección a la entrada: "
            "lo que una acodadura distinta o abrir el campo tendrían que absorber. "
            "Null si no aplica."
        ),
    )
    reason: str = Field("", description="Por qué no aplica, en una frase; vacío si aplica")
    ideal_rotation_deg: float | None = Field(
        None, description="El giro que pone el mango justo hacia la entrada, choque o no. "
                          "Null si ningún giro lo orienta")
    collision_checked: bool = Field(
        False, description="Si se comprobó que el giro no mete el clip en un vaso fuera del "
                           "cuello. False sin malla de vasos o sin cuello medido")
    avoided_collision: bool = Field(
        False, description="True cuando el giro ideal chocaba y `rotation_deg` es el giro "
                           "libre más cercano a él")


class OcclusionOut(BaseModel):
    """Cómo queda el aneurisma con el clip puesto.

    Es la mitad contestable de «simular la deformación». Deformar la pared pide
    su grosor, sus propiedades y la presión intraluminal, y ninguna se mide en
    la imagen —la pared tiene 0,05–0,5 mm y el vóxel 0,32— ni hay con qué
    validar el resultado. Lo que sí es contestable, y es la pregunta clínica, es
    cuánto aneurisma queda.
    """

    outcome: Literal["completa", "resto_de_cuello", "residual", "sin_saco"]
    sac_volume_mm3: float = 0.0
    excluded_mm3: float = Field(0.0, description="Lo que el clip deja fuera de la circulación")
    remnant_mm3: float = Field(0.0, description="El muñón que sigue comunicado con la arteria")
    remnant_fraction_pct: float = 0.0
    remnant_width_mm: float = Field(
        0.0, description="Anchura del muñón en el plano del cuello")
    summary: str = ""
    cautions: list[str] = Field(default_factory=list)
    remnant_mesh_url: str | None = Field(
        None, description="El muñón, para pintarlo. Null si no queda nada medible.")
    clip_name: str = ""
    # La otra mitad del clipaje: lo que NO debe ocluirse (services/luz_tras_clip.py).
    parent_measured: bool = Field(
        False, description="Hay línea central al alcance del clip con la que medir la arteria madre")
    parent_sections: list["ParentLumenSection"] = Field(
        default_factory=list, description="Secciones de la línea al alcance del clip, con su luz libre")
    parent_worst: "ParentLumenSection | None" = Field(
        None, description="La sección de la arteria madre que más luz pierde")
    branch_lumen: list["BranchLumenOut"] = Field(
        default_factory=list, description="Orígenes de rama visibles al alcance del clip, peor primero")
    jaw_aperture_mm: float = Field(
        0.0, description="Apertura supuesta de la mordaza al aplicarla: el cuello + 0,5 mm por lado")
    parent_raise_mm: float | None = Field(
        0.0, description="mm que habría que subir el clip hacia el domo para que la madre no pierda luz; "
                         "0 si ya no la pierde, null si no se libera subiéndolo 5 mm")
    lumen_summary: str = ""


class ParentLumenSection(BaseModel):
    """Una sección de la arteria madre sobre la línea central, con el clip cerrado."""
    arc_mm: float
    area_mm2: float
    free_mm2: float = Field(..., description="Área que queda fuera de la mordaza")
    free_pct: float


class BranchLumenOut(BaseModel):
    """Un origen de rama visible al alcance del clip: qué parte queda fuera de la mordaza."""
    index: int
    position_mm: Position3D
    calibre_mm: float
    distance_mm: float = Field(..., description="Del origen al centro del clip más cercano")
    free_pct: float = Field(..., description="% de una esfera del calibre de la rama que queda fuera de la mordaza")


class ClipFieldClip(BaseModel):
    """La fuerza de un clip frente a la ventana del cuello (cada clip se juzga solo)."""
    name: str
    force_g: float
    verdict: str = Field(..., description="Veredicto de fuerza de este clip (mismo vocabulario que pressure_verdict)")


class ClipFieldSummary(BaseModel):
    """Lo que el campo mide: cobertura, presión estimada y veredicto. Estimación geométrica."""
    covered_pct: float; residual_pct: float; unreached_pct: float
    contact_area_mm2: float; force_g: float; force_is_band_min: bool; force_provisional: bool
    # La cifra de la pieza y su banda, la misma que Fabricación y el pedido.
    force_target_g: float = Field(0.0, description="Fuerza objetivo del clip (0 sin ficha o con varios)")
    force_band_g: list[float] = Field(default_factory=list, description="Banda de diseño de esa fuerza")
    force_statement: str = Field("", description="La frase de la fuerza, la misma del dossier")
    pressure_g_mm2: float; window_g_mm2: list[float]; pressure_verdict: str
    force_window_g: list[float] = Field(
        default_factory=list,
        description="Ventana de fuerza del cuello en gramos: aceptable mín, óptima mín, óptima máx, aceptable máx")
    neck_evaluated: bool = Field(
        True, description="False si ningún vértice del cuello cae en la banda: los porcentajes no significan nada")
    clips: list[ClipFieldClip] = Field(default_factory=list)
    verdict: str = Field(..., description="ok | warn | fail")
    criteria: list[ClipCriterion] = Field(default_factory=list)
    clip_name: str = ""
    note: str = ""


class ClipFieldResult(BaseModel):
    field_mesh_url: str
    scalars: dict[str, str]
    summary: ClipFieldSummary


class PlacedClipState(BaseModel):
    """Un clip de la lista de colocación, tal como la edita el panel.

    Es la fila editable (posición, giro y los dos ángulos de inclinación), no
    la malla cocida: reanudar devolvía solo `clips_placed.vtp`, y sin la lista
    el clip no se podía mover, ni verificar, ni volver a pedir su mapa de calor
    (F1-28). Los nombres en camelCase son los de `PlacedClip` del frontend, que
    se guarda tal cual.
    """

    key: int = Field(..., description="Clave estable del clip dentro de la lista")
    clip_id: str
    name: str = ""
    position: list[float] = Field(..., min_length=3, max_length=3,
                                  description="Centro del clip (mm, mundo)")
    rotation_deg: float = 0.0
    azimuthDeg: float = 0.0
    elevationDeg: float = 0.0
    bladeDropMm: float = Field(
        0.0, description="Cuánto baja el canto inferior de la hoja desde el centro de la mordaza (mm): "
                         "volver al cuello sube eso, para que el canto quede en el plano del cuello")


class PlacedClipsState(BaseModel):
    """La lista de clips colocados y la verificación con la que se colocó."""

    clips: list[PlacedClipState] = Field(default_factory=list)
    plan: ClipPlanResult | None = Field(
        None,
        description=(
            "El resultado de la última colocación de esta lista (cobertura del "
            "cuello, contacto, ramas bajo el clip). Vuelve con la sesión para que "
            "la tarjeta de verificación no exija volver a colocar."
        ),
    )
