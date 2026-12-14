"""PDF surgical plan report generator — Session E.

Adapted from prospective/io/report_generator.py — no Qt dependencies.
Added: build_report_data_from_session() to pull data from session state + DB.
"""
from __future__ import annotations

import base64
import io
import json
import logging
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from xml.sax.saxutils import escape as escape_xml

from services import index_thresholds as IT
from services.neck_provenance import neck_is_marked, neck_provenance_label
from services.numero import cifra, cifra_corta, coordenadas
from services.phases import phases_label

logger = logging.getLogger(__name__)

_MESES = ("enero", "febrero", "marzo", "abril", "mayo", "junio", "julio",
          "agosto", "septiembre", "octubre", "noviembre", "diciembre")


def _fecha_larga(d: datetime) -> str:
    """«05 de octubre de 2026 a las 09:07». `strftime("%B")` da el mes en el
    idioma del sistema, y en un servidor en inglés el informe decía «October»."""
    return f"{d.day:02d} de {_MESES[d.month - 1]} de {d.year} a las {d:%H:%M}"


def _hora_local(d: datetime) -> datetime:
    """La base guarda las fechas en UTC sin zona. En el informe van en la hora
    del servidor, que es la que lleva la cabecera: una captura hecha a la 01:04
    salía fechada a las 06:04."""
    from datetime import timezone
    return d.replace(tzinfo=timezone.utc).astimezone().replace(tzinfo=None)


_TIPO_COIL = {"framing": "Enmarcado", "filling": "Relleno", "finishing": "Acabado"}

#: El veredicto del mapa de calor del clip, como lo dice su tarjeta.
_VEREDICTO_CALOR = {"ok": "correcto", "warn": "con avisos", "fail": "no cubre lo necesario"}

#: F1-176: la decisión del equipo tal como se lee en el informe.
_DECISION_EQUIPO = {"clipaje": "Clipaje", "endovascular": "Endovascular",
                    "vigilar": "Vigilar", "otra": "Otra"}
#: F1-188: la estrategia de dispositivo marcada, con el nombre de su pestaña.
_ESTRATEGIA = {"clips": "Clips", "coils": "Coils", "stent": "Stent recto",
               "stent_cl": "Stent sobre la línea central", "web": "WEB"}


def stent_geometry_label(kind: str, follows_centerline: bool) -> str:
    """F1-206: la geometría del stent con UNA expresión en pantalla, PDF y SR.

    Se decía de tres maneras («Sigue el vaso», «Guiado por línea central»,
    «Recto / catálogo») y el SR llamaba «Recto» a un stent de la pestaña recta
    que, con línea central extraída, la sigue (`routers/plan.py`). Lo que
    cuenta es la forma de la malla, no la pestaña desde la que se colocó.
    """
    return ("Sigue la línea central"
            if kind == "centerline" or follows_centerline else "Tubo recto")


def _minuscula(texto: str) -> str:
    """La primera letra en minúscula, para una frase que sigue a dos puntos."""
    return texto[:1].lower() + texto[1:] if texto else texto


#: Caracteres sin glifo en las fuentes del PDF, y su equivalente que sí lo tiene.
_PDF_GLIFOS = {"⌀": "Ø"}


def texto_pdf(text):
    """El texto tal como puede imprimirlo el PDF: «⌀» (U+2300) → «Ø»."""
    if not isinstance(text, str):
        return text
    for raro, bueno in _PDF_GLIFOS.items():
        text = text.replace(raro, bueno)
    return text


# ── reportlab imports ─────────────────────────────────────────────────────── #
try:
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import cm, mm
    from reportlab.platypus import (
        HRFlowable,
        Image,
        KeepTogether,
        Paragraph,
        SimpleDocTemplate,
        Spacer,
        Table,
        TableStyle,
    )
    _REPORTLAB_OK = True

    _RLParagraph = Paragraph

    class Paragraph(_RLParagraph):  # type: ignore[no-redef]
        """El Paragraph de reportlab con el texto pasado por `texto_pdf`: las
        frases del backend llevan «⌀», que no tiene glifo en Helvetica ni en
        Symbol y salía como un cuadrado negro (ZapfDingbats)."""

        def __init__(self, text, *args, **kwargs):
            super().__init__(texto_pdf(text), *args, **kwargs)
except ImportError:
    _REPORTLAB_OK = False
    logger.warning("reportlab not installed — PDF reports disabled. Run: pip install reportlab")


# ──────────────────────────────────────────────────────────────────────────── #
# Data model                                                                   #
# ──────────────────────────────────────────────────────────────────────────── #

@dataclass
class PatientInfo:
    name: str = "Anónimo"
    id: str = ""
    dob: str = ""
    study_date: str = ""
    study_id: str = ""
    institution: str = "SkullApp"
    surgeon: str = ""
    notes: str = ""


@dataclass
class ClipEntry:
    index: int
    name: str
    position_mm: tuple[float, float, float]
    orientation_deg: tuple[float, float, float]
    is_custom: bool = False
    #: El id con el que se colocó: dice si es un NAVARRO (pieza a medida).
    clip_id: str = ""
    #: Los ángulos clínicos de la fila editable (giro, acimut, elevación), si se
    #: guardó; None cuando no hay lista editable para este clip.
    clinical_angles_deg: tuple[float, float, float] | None = None


def clip_type_label(clip_id: str, is_custom: bool) -> str:
    """El tipo real del clip, el mismo en el PDF y en el SR (F1-229, F1-238).

    Un NAVARRO se fabrica bajo pedido para el caso: llamarlo «Catálogo» decía
    que se podía coger de una estantería.
    """
    if str(clip_id).startswith("navarro:"):
        return "Pieza a medida"
    if is_custom or str(clip_id).startswith("custom:"):
        return "Personalizado"
    return "Catálogo"


@dataclass
class CoilEntry:
    index: int
    name: str
    position_mm: tuple[float, float, float]
    coil_type: str = ""
    diameter_mm: float = 0.0
    length_cm: float = 0.0
    manufacturer: str = ""
    is_custom: bool = False


@dataclass
class StentEntry:
    """A deployed stent / flow diverter.

    `kind` distinguishes the two planners, and matters for reading `coverage_pct`:
    - "straight"   → percentage of the neck plus its landing zones the device
                     spans (100 % = bridges it). Never metal coverage over the
                     ostium: that needs the parent-vessel diameter, which this
                     planner does not measure.
    - "centerline" → stent/vessel diameter ratio ×100 (≈100 % is a good fit)
    """
    name: str
    kind: str = "straight"
    manufacturer: str = ""
    diameter_mm: float = 0.0
    length_mm: float = 0.0
    coverage_pct: float = 0.0
    sizing: str = "unknown"
    parent_artery_mm: float = 0.0
    follows_centerline: bool = False


@dataclass
class OrderEntry:
    """A clip being made for this case, as the report needs to state it.

    The report describes the plan, and «the device is being manufactured» is part
    of the plan — arguably the part with the longest tail. Reading the placed
    clip's name alone, a report says «NAVARRO™ T3 Angulado 90° 8.5 mm» whether
    that piece is in the surgeon's hand or still a drawing at a workshop.
    """
    part_no: str
    piece: str                     # series, shape and jaw, named as on the order
    status: str                    # the label, not the code
    workshop: str = ""
    needed_by: str = ""
    urgency: str = ""
    surgeon: str = ""
    pieces: int = 1
    is_drawn_size: bool = True
    override_reason: str = ""
    advised_label: str = ""
    #: Declared on signing: a made-to-order piece is not an approved device.
    not_approved_device: bool = False
    #: What actually arrived, when it has. Empty until reception is recorded.
    measured_jaw_mm: float = 0.0
    measured_force_g: float = 0.0
    jaw_within_tolerance: bool | None = None
    force_within_band: bool | None = None


@dataclass
@dataclass
class ReportCapture:
    """Una captura del visor que el profesional eligió para el informe.

    Las hizo él, con el botón del visor, en el momento que le pareció que
    valía la pena. El informe no elige ninguna por su cuenta ni las mete
    todas: `capture_ids` viene de la petición, en el orden en que se enseñan.
    """
    png: bytes
    label: str = ""
    step: str = ""
    taken_at: str = ""
    #: Una línea con de dónde salió: rumbo, y si la orientación es asumida.
    caption: str = ""


@dataclass
class ReportData:
    patient: PatientInfo = field(default_factory=PatientInfo)
    morphometrics: dict[str, Any] = field(default_factory=dict)
    clips: list[ClipEntry] = field(default_factory=list)
    coils: list[CoilEntry] = field(default_factory=list)
    stent: StentEntry | None = None
    trajectory: dict[str, Any] = field(default_factory=dict)
    #: Las anotaciones tal como las guarda el servidor (annotations.json).
    annotations: list[dict] = field(default_factory=list)
    screenshot_png: bytes | None = None
    #: Las capturas guardadas que el profesional eligió, en su orden. Son
    #: otra cosa que `screenshot_png`: esa es la vista que hubiera en
    #: pantalla al generar el informe; estas las eligió él, una por una.
    captures: list[ReportCapture] = field(default_factory=list)
    #: Server-rendered views of the plan, keyed by view name. Unlike the
    #: screenshot these are fixed viewpoints, so two reports of the same case are
    #: comparable and a report generated with no viewer open still has pictures.
    plan_views: dict[str, bytes] = field(default_factory=dict)
    risk_label: str = ""
    risk_reasons: list = field(default_factory=list)
    treatment: dict[str, Any] = field(default_factory=dict)
    # Clinical context recorded on the decision step but deliberately not
    # scored: {"patient_age": int | None, "has_comorbidities": bool | None}
    clinical: dict[str, Any] = field(default_factory=dict)
    # PHASES 5-year rupture risk, as recorded by POST /api/phases (score,
    # per-factor points and the inputs it was computed from). {} when not run.
    phases: dict[str, Any] = field(default_factory=dict)
    # ELAPSS, riesgo de crecimiento (POST /api/elapss). {} si no se calculó.
    elapss: dict[str, Any] = field(default_factory=dict)
    # UIATS, a favor de tratar y de vigilar (POST /api/uiats). {} si no se calculó.
    uiats: dict[str, Any] = field(default_factory=dict)
    #: Clips being made for this case. Empty for the common case, where the piece
    #: comes off a drawn size.
    manufacture: list[OrderEntry] = field(default_factory=list)
    #: True when a placed clip has a jaw nobody draws and no order is on file for
    #: this session — a report describing a piece that does not exist yet and
    #: that nobody has asked anyone to make.
    unordered_custom_piece: bool = False
    #: Orígenes de rama visibles cerca del cuello, con lo que el barrido admite
    #: no poder ver. Se calculaba y se quedaba en una tarjeta plegable de
    #: morfometría: no entraba en el informe, ni en el SR, ni en la elección de
    #: clip. La lista puede estar vacía; `branch_floor_mm` dice desde qué calibre.
    branches: list[dict[str, Any]] = field(default_factory=list)
    branch_floor_mm: float = 0.0
    #: F1-229: la oclusión y el mapa de calor evaluados con los clips de ahora
    #: ({} si no se evaluaron o los clips se movieron después).
    clip_occlusion: dict[str, Any] = field(default_factory=dict)
    clip_field: dict[str, Any] = field(default_factory=dict)
    #: F1-176: lo que el equipo decidió ({team_decision, decided_by,
    #: other_text}), vacío si no lo registró. Va antes de la recomendación.
    team: dict[str, Any] = field(default_factory=dict)
    #: F1-188: la familia marcada como estrategia (clips, coils, stent,
    #: stent_cl, web) o "". Su sección es el plan; las demás, alternativas.
    device_strategy: str = ""
    #: Vídeo del caso: la talla de WEB elegida ({shape, width_mm, height_mm}),
    #: dimensionada pero sin colocar en el 3D; None si no hay.
    web_elegido: dict[str, Any] | None = None
    #: VINI 3D: el pullback del IVUS virtual con sus figuras
    #: (services.informe_vini3d.Vini3d), o None sin línea central.
    vini3d: Any = None
    #: P15: con qué vóxel se midió (services.resolucion.Resolucion), o None.
    resolution: Any = None
    #: Calidad del estudio calculada al cargar (services.calidad_estudio), o None.
    calidad: Any = None


# ──────────────────────────────────────────────────────────────────────────── #
# Session state → ReportData builder                                           #
# ──────────────────────────────────────────────────────────────────────────── #

def build_report_data_from_session(
    session_id: str,
    *,
    # Fields from the API request (can override / supplement DB values)
    patient_name: str = "",
    patient_dob: str = "",
    patient_sex: str = "",
    hospital_id: str = "",
    surgeon_name: str = "",
    institution: str = "",
    clinical_notes: str = "",
    screenshot_png_b64: str | None = None,
    # Las capturas guardadas que el profesional eligió, en su orden. Necesitan
    # `db` para resolverse: la imagen vive en el archivo durable, no aquí.
    capture_ids: list[int] | None = None,
    # Optional DB session: pass a SQLAlchemy Session to enrich with patient data
    db=None,
) -> ReportData:
    """Build a ReportData from session state keys + optional DB lookup.

    Priority: request params > DB patient row > session state defaults.
    """
    from services.sessions import read_state
    from services.db_models import PlanningSession, Patient

    def _rf(key: str, default: float = 0.0) -> float:
        raw = read_state(session_id, key, "")
        try:
            return float(raw) if raw else default
        except ValueError:
            return default

    def _rs(key: str, default: str = "") -> str:
        return read_state(session_id, key, default) or default

    # ── 1. Morphometrics from session state ───────────────────────────── #
    morpho = {
        "volume_mm3":         _rf("morpho.volume_mm3"),
        "surface_area_mm2":   _rf("morpho.surface_area_mm2"),
        "max_diameter_mm":    _rf("morpho.max_diameter_mm"),
        "neck_diameter_mm":   _rf("morpho.neck_mm"),
        "dome_height_mm":     _rf("morpho.dome_height_mm"),
        "dome_to_neck_ratio": _rf("morpho.dnr"),
        "aspect_ratio":       _rf("morpho.ar"),
        "compactness":        _rf("morpho.compactness", 0.0),
        "bottleneck_factor":  _rf("morpho.bf"),
        "undulation_index":   _rf("morpho.ui"),
        # El cuello lo marcó el profesional (uno o varios puntos) o lo estimó
        # el programa: el informe no puede llamar «estimado» a lo primero.
        # La regla es la del pedido de clip (services/neck_provenance): antes cada
        # documento tenía la suya y el mismo cuello salía «marcado» y «estimado».
        "neck_marked":        neck_is_marked(_rs("morpho.neck_source")),
        "neck_source":        _rs("morpho.neck_source"),
    }
    # Lo que la medida automática no llegó a medir sale «No medido», no 0,00
    # (services/validez_morfometria.py); el DICOM SR, que recibe este mismo
    # diccionario, lo omite.
    from services.validez_morfometria import DEL_CUELLO, DEL_VOLUMEN, validez
    val = validez(session_id)
    for campo in (DEL_VOLUMEN if not val.volumen else ()) + (DEL_CUELLO if not val.cuello else ()):
        morpho[campo] = None
    morpho["max_from_patch"] = val.diametro_del_parche and bool(morpho["max_diameter_mm"])
    morpho["reliable"] = val.fiable
    try:
        risk_reasons = [str(x) for x in json.loads(_rs("morpho.rupture_risk_reasons") or "[]")]
    except ValueError:
        risk_reasons = []
    # Una etiqueta de forma sacada de índices sin medir no se imprime: el
    # apartado de riesgo dice por qué no la hay.
    risk_label = _rs("morpho.rupture_risk", "") if val.fiable else ""

    # ── 2. Treatment decision from session state ───────────────────────── #
    treatment: dict[str, Any] = {}
    if _rs("treatment.recommendation_key"):
        treatment = {
            "recommendation":     _rs("treatment.recommendation"),
            "recommendation_key": _rs("treatment.recommendation_key"),
            "confidence":         _rs("treatment.confidence"),
            "factors":            [],   # serialised separately if needed
            "notes":              [],
        }
        # Deserialise factors (stored as JSON string)
        factors_raw = _rs("treatment.factors_json", "")
        if factors_raw:
            try:
                # Una decisión guardada antes de F1-225/F1-227 trae los textos
                # de entonces («Ya no vota…», «Aspect Ratio bajo»): se leen con
                # los vigentes, sin volver a decidir.
                from services.treatment import modernize_factor
                treatment["factors"] = [modernize_factor(f) if isinstance(f, dict) else f
                                        for f in json.loads(factors_raw)]
            except ValueError as exc:
                logger.warning("Informe: treatment.factors_json ilegible, la sección sale sin ello: %s", exc)
        # The engine's notes. The section has always been ready to print these;
        # nothing ever wrote them, so it always printed none.
        notes_raw = _rs("treatment.notes_json", "")
        if notes_raw:
            try:
                treatment["notes"] = json.loads(notes_raw)
            except ValueError as exc:
                logger.warning("Informe: treatment.notes_json ilegible, la sección sale sin ello: %s", exc)
        perf_raw = _rs("treatment.perforators_json", "")
        if perf_raw:
            try:
                treatment["perforators"] = json.loads(perf_raw) or {}
            except ValueError as exc:
                logger.warning("Informe: treatment.perforators_json ilegible, la sección sale sin ello: %s", exc)
        endo_raw = _rs("treatment.endovascular_json", "")
        if endo_raw:
            try:
                treatment["endovascular"] = json.loads(endo_raw) or {}
            except ValueError as exc:
                logger.warning("Informe: treatment.endovascular_json ilegible, la sección sale sin ello: %s", exc)
        # El JSDB. Es lo único de este paso con un modelo ajustado detrás, así
        # que dejarlo fuera del PDF sería imprimir sólo la parte heurística.
        jsdb_raw = _rs("treatment.jsdb_json", "")
        if jsdb_raw:
            try:
                treatment["jsdb"] = json.loads(jsdb_raw) or {}
            except ValueError as exc:
                logger.warning("Informe: treatment.jsdb_json ilegible, la sección sale sin ello: %s", exc)

    # La decisión del equipo y la estrategia marcada (F1-176, F1-188). Aparte
    # de `treatment`: existen aunque no se haya pedido la recomendación.
    team: dict[str, Any] = {}
    if _rs("treatment.team_decision") in _DECISION_EQUIPO:
        team = {"team_decision": _rs("treatment.team_decision"),
                "decided_by": _rs("treatment.decided_by", ""),
                "other_text": _rs("treatment.team_other", "")}
    device_strategy = _rs("devices.strategy", "")
    if device_strategy not in _ESTRATEGIA:
        device_strategy = ""
    from services.web_barril import leer_elegido
    web_elegido = leer_elegido(session_id)

    # ── 3. Patient info — request params > DB > defaults ─────────────── #
    db_patient_name  = ""
    db_hospital_id   = ""
    db_dob           = ""
    db_institution   = ""

    if db is not None:
        ps = db.query(PlanningSession).filter_by(session_id=session_id).first()
        if ps is not None and ps.patient_id is not None:
            pt = db.get(Patient, ps.patient_id)
            if pt is not None:
                db_patient_name = pt.full_name
                db_hospital_id  = pt.hospital_id or ""
                # WHY str(): la columna es texto (String(10)); .isoformat() daba 500
                # en todo paciente con fecha. str() de un date también es ISO.
                db_dob          = str(pt.dob) if pt.dob else ""
                db_institution  = pt.institution or ""

    patient = PatientInfo(
        name        = patient_name  or db_patient_name  or "Anónimo",
        id          = hospital_id   or db_hospital_id   or "",
        dob         = patient_dob   or db_dob           or "",
        # La fecha del estudio es la de la adquisición DICOM (F1-224): antes se
        # imprimía la de hoy y un estudio de hace un mes salía fechado el día
        # del informe. Sin fecha en la cabecera DICOM, «—»; nunca hoy.
        study_date  = _rs("dicom.acquisition_date") or _rs("dicom.study_date"),
        institution = institution   or db_institution   or "SkullApp",
        surgeon     = surgeon_name,
        notes       = clinical_notes,
    )

    # ── 4. Screenshot ─────────────────────────────────────────────────── #
    screenshot_bytes: bytes | None = None
    if screenshot_png_b64:
        try:
            screenshot_bytes = base64.b64decode(screenshot_png_b64)
        except Exception:
            logger.warning("Could not decode screenshot_png_b64 — skipping image")

    capturas = _load_captures(capture_ids, db)

    # ── 5. Surgical approach trajectory (persisted in session state) ──── #
    trajectory = read_trajectory_state(session_id)
    annotations = read_annotations(session_id)

    # ── 6. Placed devices (persisted by the clip/coil/stent planners) ─── #
    from services.device_state import read_clips, read_coils, read_stent

    def _pos(v, n=3):
        v = list(v or [])
        return tuple((v + [0.0] * n)[:n])

    from services.device_state import read_clip_evaluation, read_placed_clips

    # Los ángulos clínicos viven en la lista editable (giro, acimut, elevación);
    # `orientation` solo guarda el giro, y el PDF imprimía «(0.0, 0.0, 0.0)».
    # Se emparejan por orden y por id: si la lista no corresponde, no se inventa.
    colocados = read_clips(session_id)
    editables = (read_placed_clips(session_id) or {}).get("clips") or []
    def _angulos(i: int, c: dict) -> tuple[float, float, float] | None:
        if len(editables) != len(colocados) or i >= len(editables):
            return None
        e = editables[i]
        if str(e.get("clip_id", "")) != str(c.get("clip_id", "")):
            return None
        return (float(e.get("rotation_deg", 0.0) or 0.0),
                float(e.get("azimuthDeg", 0.0) or 0.0),
                float(e.get("elevationDeg", 0.0) or 0.0))

    clips = [
        ClipEntry(
            index=int(c.get("index", i)),
            name=str(c.get("name", "Clip")),
            position_mm=_pos(c.get("position")),
            orientation_deg=_pos(c.get("orientation")),
            is_custom=bool(c.get("is_custom", False)),
            clip_id=str(c.get("clip_id", "")),
            clinical_angles_deg=_angulos(i, c),
        )
        for i, c in enumerate(colocados)
    ]
    clip_occlusion = read_clip_evaluation(session_id, "occlusion") or {}
    # La luz tras el clip vale solo con la misma pose (giro e inclinación incluidos).
    luz = read_clip_evaluation(session_id, "lumen") or {}
    if clip_occlusion and luz.get("summary"):
        clip_occlusion = {**clip_occlusion, "lumen_summary": luz["summary"]}
    clip_field = read_clip_evaluation(session_id, "field") or {}
    coils = [
        CoilEntry(
            index=int(c.get("index", i + 1)),
            name=str(c.get("name", "Coil")),
            position_mm=_pos(c.get("position")),
            coil_type=str(c.get("coil_type", "")),
            diameter_mm=float(c.get("diameter_mm", 0.0) or 0.0),
            length_cm=float(c.get("length_cm", 0.0) or 0.0),
            manufacturer=str(c.get("manufacturer", "")),
        )
        for i, c in enumerate(read_coils(session_id))
    ]

    # ── 6b. Clips being manufactured for this case ────────────────────── #
    # A breadcrumb, not a dependency: the order store is a separate file and an
    # unreadable one must not cost the surgeon their report.
    manufacture: list[OrderEntry] = []
    unordered_custom = False
    try:
        from services.clip_orders import STATUS_LABELS, _shape_label, list_orders

        for o in list_orders(session_id=session_id):
            r = o.reception or {}
            manufacture.append(OrderEntry(
                part_no=o.part_no,
                piece=f"{o.series} {_shape_label(o)}, mordaza {cifra(o.jaw_mm)} mm",
                status=STATUS_LABELS.get(o.status, o.status),
                workshop=str(o.workshop.get("name", "")),
                needed_by=o.needed_by,
                urgency=o.urgency,
                surgeon=o.surgeon,
                pieces=o.total_pieces,
                is_drawn_size=bool(o.is_drawn_size),
                override_reason=o.override_reason,
                advised_label=o.advised_label,
                not_approved_device=bool(o.accepts_not_approved_device),
                measured_jaw_mm=float(r.get("measured_jaw_mm", 0.0) or 0.0),
                measured_force_g=float(r.get("measured_force_g", 0.0) or 0.0),
                jaw_within_tolerance=r.get("jaw_within_tolerance"),
                force_within_band=r.get("force_within_band"),
            ))

        if not manufacture:
            from services.navarro import (SERIES_SHAPE, STRAIGHT, parse_clip_id,
                                          stock_jaw_mm)
            for c in read_clips(session_id):
                parsed = parse_clip_id(str(c.get("clip_id", "")))
                if parsed and round(parsed[2], 1) not in stock_jaw_mm(
                        SERIES_SHAPE.get(parsed[0], STRAIGHT)):
                    unordered_custom = True
                    break
    except Exception as exc:  # noqa: BLE001 — never fail a report on the register
        logger.warning("Manufacturing orders unavailable for %s: %s", session_id, exc)

    # ── 6c. Ramas visibles cerca del cuello ───────────────────────────── #
    branches: list[dict[str, Any]] = []
    branch_floor = 0.0
    try:
        import math

        from services.branch_origins import thaw_scan

        scan = thaw_scan(session_id)
        if scan is not None:
            branch_floor = scan.calibre_floor_mm
            neck = (_rf("morpho.neck_origin_x"), _rf("morpho.neck_origin_y"),
                    _rf("morpho.neck_origin_z"))
            for o in scan.origins:
                d = math.dist(o.position, neck)
                if d <= 8.0:                      # la zona que mira el panel
                    branches.append({
                        "distance_mm": round(d, 1),
                        "calibre_mm": o.calibre_mm,
                        "parent_calibre_mm": o.parent_calibre_mm,
                    })
            branches.sort(key=lambda b: b["distance_mm"])
    except Exception as exc:  # noqa: BLE001 — nunca hundir un informe por esto
        logger.warning("Branch scan unavailable for %s: %s", session_id, exc)

    # Both stent planners (straight catalogue device and centreline-guided)
    # write the same shape; an empty dict means none was deployed.
    raw_stent = read_stent(session_id)
    stent = None
    if raw_stent and raw_stent.get("name"):
        stent = StentEntry(
            name         = str(raw_stent.get("name", "Stent")),
            kind         = str(raw_stent.get("kind", "straight")),
            manufacturer = str(raw_stent.get("manufacturer", "")),
            diameter_mm  = float(raw_stent.get("diameter_mm", 0.0) or 0.0),
            length_mm    = float(raw_stent.get("length_mm", 0.0) or 0.0),
            coverage_pct = float(raw_stent.get("coverage_pct", 0.0) or 0.0),
            sizing       = str(raw_stent.get("sizing", "unknown")),
            parent_artery_mm   = float(raw_stent.get("parent_artery_mm", 0.0) or 0.0),
            follows_centerline = bool(raw_stent.get("follows_centerline", False)),
        )

    # ── 7. Clinical context (recorded on the decision step, not scored) ── #
    raw_age  = _rs("clinical.patient_age")
    raw_comb = _rs("clinical.has_comorbidities")
    clinical = {
        "patient_age":       int(raw_age) if raw_age.isdigit() else None,
        "has_comorbidities": (raw_comb == "1") if raw_comb else None,
        # La localización que se eligió una vez en Morfometría (F1-165, F1-173).
        # El informe no la imprimía en ningún sitio: solo salía, traducida, en
        # las tablas de PHASES y ELAPSS, y cada una podía decir otra.
        "site":              _rs("clinical.site") or None,
        # P16: PHASES, ELAPSS y UIATS son para aneurismas no rotos. Lo marcado
        # en Decisión (None si no se pidió la recomendación).
        "ruptured":          _roto(_rs("clinical.decision_inputs_json")),
    }

    # ── 8. PHASES score (recorded by POST /api/phases) ─────────────────── #
    phases: dict[str, Any] = {}
    raw_phases = _rs("phases.json")
    if raw_phases:
        try:
            loaded = json.loads(raw_phases)
            if isinstance(loaded, dict):
                phases = loaded
        except (ValueError, TypeError):
            logger.warning("Could not parse phases.json for session %s", session_id)

    elapss: dict[str, Any] = {}
    raw_elapss = _rs("elapss.json")
    if raw_elapss:
        try:
            loaded = json.loads(raw_elapss)
            if isinstance(loaded, dict):
                elapss = loaded
        except (ValueError, TypeError):
            logger.warning("Could not parse elapss.json for session %s", session_id)

    uiats: dict[str, Any] = {}
    raw_uiats = _rs("uiats.json")
    if raw_uiats:
        try:
            loaded = json.loads(raw_uiats)
            if isinstance(loaded, dict):
                uiats = loaded
        except (ValueError, TypeError):
            logger.warning("Could not parse uiats.json for session %s", session_id)

    return ReportData(
        patient      = patient,
        morphometrics= morpho,
        clips        = clips,
        branches     = branches,
        branch_floor_mm = branch_floor,
        clip_occlusion  = clip_occlusion,
        clip_field      = clip_field,
        manufacture  = manufacture,
        unordered_custom_piece = unordered_custom,
        coils        = coils,
        stent        = stent,
        clinical     = clinical,
        phases       = phases,
        elapss       = elapss,
        uiats        = uiats,
        trajectory   = trajectory,
        annotations  = annotations,
        screenshot_png = screenshot_bytes,
        captures     = capturas,
        plan_views   = _render_plan_views(session_id),
        risk_label   = risk_label,
        risk_reasons = risk_reasons,
        treatment    = treatment,
        team         = team,
        device_strategy = device_strategy,
        web_elegido  = web_elegido,
        vini3d       = _vini3d(session_id),
        resolution   = _resolucion(session_id),
        calidad      = _calidad(session_id),
    )


def _roto(raw: str) -> bool | None:
    """`is_ruptured` de las entradas de Decisión; None si no hay o no se lee."""
    if not raw:
        return None
    try:
        v = json.loads(raw).get("is_ruptured")
    except (ValueError, TypeError, AttributeError):
        return None
    return bool(v) if v is not None else None


#: Cómo se nombra cada nivel de calidad del estudio en el informe.
_NIVEL_CALIDAD = {"bueno": "Buena", "aceptable": "Aceptable", "limitado": "Limitada",
                  "no_apto": "No apta para medir en 3D"}


def _calidad(session_id: str) -> dict | None:
    """La calidad del estudio que se guardó al cargar la serie; None si no hay."""
    from services.sessions import read_state
    raw = read_state(session_id, "dicom.calidad", "") or ""
    if not raw:
        return None
    try:
        d = json.loads(raw)
    except ValueError:
        return None
    return d if isinstance(d, dict) and d.get("nivel") else None


def _resolucion(session_id: str):
    """P15; un fallo aquí no puede dejar sin informe."""
    try:
        from services.resolucion import resolucion_sesion
        return resolucion_sesion(session_id)
    except Exception:  # noqa: BLE001
        logger.warning("La resolución no entra en el informe de %s", session_id, exc_info=True)
        return None


def _vini3d(session_id: str):
    """VINI 3D para el informe; un fallo aquí no puede dejar sin informe."""
    try:
        from services.informe_vini3d import datos_vini3d
        return datos_vini3d(session_id)
    except Exception:  # noqa: BLE001
        logger.warning("VINI 3D no entra en el informe de %s", session_id, exc_info=True)
        return None


def _render_plan_views(session_id: str) -> dict[str, bytes]:
    """Fixed viewpoints of the plan, rendered from the session's own meshes.

    Best effort: a report with no pictures is worth more than no report, so any
    failure here is logged and the rest of the document goes out regardless.
    """
    from pathlib import Path as _Path

    try:
        from services.scene_render import (COIL_RGB, DEVICE_RGB, STENT_RGB,
                                           render_plan_views)
        from services.segmentation import read_vtp
        from services.sessions import measured_candidate_vtp_name, session_subdir

        meshes = session_subdir(session_id, "meshes")

        def _read(name: str):
            path = _Path(meshes) / name
            return read_vtp(path) if path.exists() else None

        vessel = _read("vessel_tree.vtp")
        # The isolated sac when one was measured, else the detector's candidate
        # whose numbers the report prints (the one selected for morphometry).
        dome = _read("aneurysm_sac.vtp") or _read(
            measured_candidate_vtp_name(session_id) or "candidate_001.vtp")

        devices = []
        for fname, rgb in (("clips_placed.vtp", DEVICE_RGB),
                           ("coils_packed.vtp", COIL_RGB),
                           ("stent_deployed.vtp", STENT_RGB),
                           ("cl_stent.vtp", STENT_RGB)):
            poly = _read(fname)
            if poly is not None:
                devices.append((poly, rgb))

        if vessel is None and dome is None and not devices:
            return {}
        return render_plan_views(vessel=vessel, dome=dome, devices=devices)
    except Exception as exc:  # noqa: BLE001 — pictures are not worth failing a report
        logger.warning("Plan views failed to render for %s: %s", session_id, exc)
        return {}


def hay_morfometria(m: dict) -> bool:
    """¿Hay alguna cifra medida? Solo cuentan los números: el diccionario lleva
    también marcas (cuello marcado, fiable, Ø del parche) que no son medida."""
    return any(isinstance(v, (int, float)) and not isinstance(v, bool) and v
               for v in m.values())


def _load_captures(capture_ids, db) -> list[ReportCapture]:
    """Las capturas elegidas, EN EL ORDEN EN QUE LAS PIDIERON.

    El orden es del profesional: son su relato del caso, no un volcado por
    fecha. Se respeta aunque la base las devuelva en otro.

    Una captura que ya no esté —fila borrada, fichero movido— se salta con un
    aviso en el log: el informe sale sin esa imagen, que es mejor que no salir.
    """
    if not capture_ids or db is None:
        return []
    from services.db_models import CaseCapture
    from services.storage import get_storage

    filas = {c.id: c for c in db.query(CaseCapture).filter(CaseCapture.id.in_(capture_ids)).all()}
    almacen = get_storage()
    out: list[ReportCapture] = []
    for cid in capture_ids:
        fila = filas.get(cid)
        if fila is None:
            logger.warning("Captura %s pedida para el informe y no existe", cid)
            continue
        if (fila.media_type or "image/png") != "image/png":
            # Un PDF no lleva vídeo, y sus bytes metidos como imagen rompían
            # el informe entero. El selector ya no los ofrece; esto es por si
            # otro cliente los pide igualmente.
            logger.warning("Captura %s es una grabación (%s): no va en el PDF", cid, fila.media_type)
            continue
        try:
            png = almacen.get_bytes(fila.storage_key)
        except Exception:  # noqa: BLE001 — la fila puede sobrevivir al fichero
            logger.warning("Captura %s sin fichero en %s", cid, fila.storage_key)
            continue
        out.append(ReportCapture(
            png=png,
            label=fila.label or f"Captura {cid}",
            step=fila.step or "",
            taken_at=_hora_local(fila.created_at).strftime("%d/%m/%Y %H:%M") if fila.created_at else "",
            caption=_caption_captura(fila),
        ))
    return out


def _caption_captura(fila) -> str:
    """De dónde salió la imagen, en una línea.

    Sale del estado que se guardó CON la captura, no de la sesión de ahora: el
    informe puede generarse semanas después y con otra vista en pantalla.
    """
    try:
        estado = json.loads(fila.state_json or "{}")
    except (ValueError, TypeError):
        estado = {}
    partes: list[str] = []
    rumbo = estado.get("heading")
    if rumbo:
        partes.append(str(rumbo))
    if estado.get("orientation_known") is False:
        # El visor ya lo dice entre corchetes dentro de la imagen; repetirlo
        # aquí es a propósito, porque el pie se lee y la imagen se mira.
        partes.append("orientación asumida, no medida")
    nota = estado.get("level_note")
    if nota:
        partes.append(str(nota))
    return " · ".join(partes)


def read_annotations(session_id: str) -> list[dict]:
    """Las anotaciones de la sesión, o [] si no hay fichero o está corrupto.

    Un annotations.json ilegible no debe costarle al cirujano su informe.
    """
    from services.sessions import session_dir

    try:
        raw = json.loads((session_dir(session_id) / "annotations.json").read_text(encoding="utf-8"))
        items = raw.get("annotations", [])
        return [a for a in items if isinstance(a, dict)]
    except FileNotFoundError:
        return []
    except Exception:
        logger.warning("annotations.json de %s ilegible: el informe sale sin anotaciones", session_id)
        return []


# Las mismas frases que el panel (angleReferenceLabel en el frontend): el PDF y
# la pantalla no pueden contar referencias distintas para el mismo número.
_ANGLE_LABELS = {
    "aneurisma": "Ángulo respecto al eje del aneurisma",
    "vertical": "Ángulo respecto al eje vertical del estudio (sin eje del aneurisma medido)",
}


def read_trajectory_state(session_id: str) -> dict:
    """Read the surgical approach trajectory from session state.

    Returns {} when no trajectory was defined, else a dict with entry/target
    (mm), the approach depth (distance) and the incidence angle vs the aneurysm
    principal axis (falls back to the SI/z axis when no axis is stored).
    """
    import math
    from services.sessions import read_state

    def _f(key: str) -> float | None:
        raw = read_state(session_id, key, "")
        try:
            return float(raw) if raw != "" else None
        except ValueError:
            return None

    ex, ey, ez = _f("trajectory.entry_x"), _f("trajectory.entry_y"), _f("trajectory.entry_z")
    tx, ty, tz = _f("trajectory.target_x"), _f("trajectory.target_y"), _f("trajectory.target_z")
    if None in (ex, ey, ez, tx, ty, tz):
        return {}

    entry = [ex, ey, ez]
    target = [tx, ty, tz]
    vx, vy, vz = tx - ex, ty - ey, tz - ez
    depth = math.sqrt(vx * vx + vy * vy + vz * vz)

    # Incidence angle vs the aneurysm principal axis (if stored), else z-axis.
    ax = _f("morpho.axis_x")
    ay = _f("morpho.axis_y")
    az = _f("morpho.axis_z")
    # El informe tiene que decir contra qué eje se midió: sin eje del saco el
    # ángulo es contra z y nombrar el aneurisma sería afirmar algo que no se usó.
    angle_ref = "aneurisma"
    # axis_measured "0": detect.py escribió el (0,0,1) de reserva porque el PCA
    # falló; es el eje vertical, no el del aneurisma. Las sesiones anteriores a
    # la marca no la tienen y siguen la regla de antes.
    unmeasured = read_state(session_id, "morpho.axis_measured", "") == "0"
    if unmeasured or None in (ax, ay, az) or (ax == 0 and ay == 0 and az == 0):
        ax, ay, az = 0.0, 0.0, 1.0
        angle_ref = "vertical"
    an = math.sqrt(ax * ax + ay * ay + az * az) or 1.0
    if depth > 1e-6:
        dot = (vx * ax + vy * ay + vz * az) / (depth * an)
        dot = max(-1.0, min(1.0, dot))
        angle = math.degrees(math.acos(abs(dot)))  # 0..90, direction-agnostic
    else:
        angle = 0.0

    return {
        "entry": entry, "target": target,
        "depth_mm": round(depth, 1), "angle_deg": round(angle, 1),
        "angle_ref": angle_ref,
        # Lo que el corredor atraviesa. Si la viabilidad del abordaje depende de
        # esto, el documento que se lleva a sesión tiene que llevarlo.
        "verdict": read_state(session_id, "trajectory.verdict", ""),
        "verdict_reason": read_state(session_id, "trajectory.verdict_reason", ""),
        "findings": [f for f in read_state(session_id, "trajectory.findings", "").split(" | ") if f],
    }


# ──────────────────────────────────────────────────────────────────────────── #
# Generator                                                                     #
# ──────────────────────────────────────────────────────────────────────────── #

class ReportGenerator:
    """Build a PDF surgical plan from a ReportData instance.

    Identical to the desktop version (no Qt dependencies).
    """

    _BLUE_DARK  = None   # set in __init__ after lazy check
    _BLUE_MED   = None
    _PURPLE     = None
    _RED        = None
    _YELLOW     = None
    _GREEN      = None
    _GREY_LIGHT = None
    _GREY_MED   = None
    _CLIP_HEX   = "#1e40af"
    _ENDO_HEX   = "#15803d"
    _MDT_HEX    = "#b45309"
    _SURV_HEX   = "#4b5563"

    def __init__(self, data: ReportData) -> None:
        if not _REPORTLAB_OK:
            raise RuntimeError(
                "reportlab is not installed. Run: pip install reportlab"
            )
        self._data = data
        # Colour palette
        self._BLUE_DARK  = colors.HexColor("#1f3a5f")
        self._BLUE_MED   = colors.HexColor("#388bfd")
        self._PURPLE     = colors.HexColor("#4c1d95")
        self._RED        = colors.HexColor("#dc2626")
        self._YELLOW     = colors.HexColor("#d97706")
        self._GREEN      = colors.HexColor("#15803d")
        self._GREY_LIGHT = colors.HexColor("#f3f4f6")
        self._GREY_MED   = colors.HexColor("#d1d5db")

        self._styles = getSampleStyleSheet()
        self._build_styles()

    # ------------------------------------------------------------------ #
    # Public                                                               #
    # ------------------------------------------------------------------ #

    def _build_story(self) -> list:
        """Assemble the flowables of the whole document, in order.

        Split out of generate() so tests can assert a section actually reaches
        the document — writing a _section_* method and forgetting to add it
        here would otherwise pass unnoticed.
        """
        story: list = []
        story += self._section_header()
        story += self._section_patient()
        story += self._section_plan_views()
        story += self._section_screenshot()
        story += self._section_captures()
        story += self._section_morphometrics()
        story += self._section_resolution()
        # F1-236: lo que se eligió, antes de lo que el algoritmo recomendó.
        story += self._section_chosen_plan()
        story += self._section_treatment_decision()
        story += self._section_clips()
        story += self._section_branches()
        story += self._section_manufacture()
        story += self._section_coils()
        story += self._section_stent()
        story += self._section_vini3d()
        story += self._section_trajectory()
        story += self._section_annotations()
        story += self._section_risk()
        story += self._section_phases()
        story += self._section_elapss()
        story += self._section_uiats()
        story += self._section_notes()
        story += self._section_footer()
        return story

    def generate(self, output_path: str | Path) -> Path:
        """Write the PDF to *output_path* and return the resolved Path."""
        p = Path(output_path)
        if p.suffix.lower() != ".pdf":
            p = p.with_suffix(".pdf")
        p.parent.mkdir(parents=True, exist_ok=True)

        doc = SimpleDocTemplate(
            str(p),
            pagesize=A4,
            leftMargin=2*cm, rightMargin=2*cm,
            topMargin=2.5*cm, bottomMargin=2*cm,
            title="PROSPECTIVE — Plan Quirúrgico",
            author=self._data.patient.surgeon or "PROSPECTIVE",
        )

        story = self._build_story()

        doc.build(
            story,
            onFirstPage=self._page_template,
            onLaterPages=self._page_template,
        )
        logger.info("PDF report written: %s", p)
        return p

    # ------------------------------------------------------------------ #
    # Styles                                                               #
    # ------------------------------------------------------------------ #

    def _build_styles(self) -> None:
        s  = self._styles
        base = s["Normal"]

        self._style_h1 = ParagraphStyle(
            "ProspH1", parent=base,
            fontSize=18, textColor=self._BLUE_DARK,
            spaceAfter=4, spaceBefore=0,
            fontName="Helvetica-Bold",
        )
        self._style_h2 = ParagraphStyle(
            "ProspH2", parent=base,
            fontSize=12, textColor=self._BLUE_DARK,
            spaceAfter=3, spaceBefore=8,
            fontName="Helvetica-Bold",
        )
        self._style_h3 = ParagraphStyle(
            "ProspH3", parent=base,
            fontSize=10, textColor=self._BLUE_DARK,
            fontName="Helvetica-Bold",
            spaceAfter=2, spaceBefore=4,
        )
        self._style_body = ParagraphStyle(
            "ProspBody", parent=base,
            fontSize=9, leading=13, spaceAfter=2,
        )
        self._style_small = ParagraphStyle(
            "ProspSmall", parent=base,
            fontSize=7.5, textColor=colors.HexColor("#6b7280"),
            leading=11,
        )
        # Una celda de tabla que puede partirse en líneas: un texto suelto en
        # una celda de ReportLab no se parte y se sale de la columna.
        self._style_cell = ParagraphStyle(
            "ProspCell", parent=base, fontSize=8.5, leading=10.5,
        )
        self._style_center = ParagraphStyle(
            "ProspCenter", parent=base,
            fontSize=9, alignment=TA_CENTER,
        )
        self._style_rec_badge = ParagraphStyle(
            "ProspRecBadge", parent=base,
            fontSize=13, fontName="Helvetica-Bold",
            alignment=TA_CENTER, spaceAfter=2,
        )
        self._style_td_bar_endo = ParagraphStyle(
            "ProspTDBarEndo", parent=base,
            fontSize=8, fontName="Helvetica-Bold",
            textColor=colors.white, alignment=TA_LEFT,
        )
        self._style_td_factor = ParagraphStyle(
            "ProspTdFactor", parent=base, fontSize=8, leading=10.2,
            textColor=self._INK if hasattr(self, "_INK") else colors.black,
        )
        self._style_td_bar_clip = ParagraphStyle(
            "ProspTDBarClip", parent=base,
            fontSize=8, fontName="Helvetica-Bold",
            textColor=colors.white, alignment=TA_RIGHT,
        )
        self._style_td_note = ParagraphStyle(
            "ProspTDNote", parent=base,
            fontSize=8, textColor=colors.HexColor(self._MDT_HEX),
            spaceAfter=2, leading=11,
        )
        self._style_td_disclaimer = ParagraphStyle(
            "ProspTDDisclaimer", parent=base,
            fontSize=7, textColor=colors.HexColor("#9ca3af"),
            leading=10,
        )
        self._style_risk_high = ParagraphStyle(
            "ProspRiskHigh", parent=base,
            fontSize=11, textColor=self._RED,
            fontName="Helvetica-Bold", alignment=TA_CENTER,
        )
        self._style_risk_mod = ParagraphStyle(
            "ProspRiskMod", parent=base,
            fontSize=11, textColor=self._YELLOW,
            fontName="Helvetica-Bold", alignment=TA_CENTER,
        )
        self._style_risk_low = ParagraphStyle(
            "ProspRiskLow", parent=base,
            fontSize=11, textColor=self._GREEN,
            fontName="Helvetica-Bold", alignment=TA_CENTER,
        )

    # ------------------------------------------------------------------ #
    # Page template                                                        #
    # ------------------------------------------------------------------ #

    def _page_template(self, canvas, doc) -> None:
        canvas.saveState()
        w, h = A4

        canvas.setFillColor(self._BLUE_DARK)
        canvas.rect(0, h - 1.4*cm, w, 1.4*cm, fill=1, stroke=0)
        canvas.setFillColor(colors.white)
        canvas.setFont("Helvetica-Bold", 9)
        canvas.drawString(2*cm, h - 0.9*cm, "PROSPECTIVE  |  Plan Quirúrgico Preoperatorio")
        canvas.setFont("Helvetica", 8)
        canvas.drawRightString(
            w - 2*cm, h - 0.9*cm,
            datetime.now().strftime("%d/%m/%Y  %H:%M"),
        )

        canvas.setFillColor(self._BLUE_DARK)
        canvas.rect(0, 0, w, 1.0*cm, fill=1, stroke=0)
        canvas.setFillColor(colors.white)
        canvas.setFont("Helvetica", 7)
        canvas.drawString(2*cm, 0.35*cm, self._data.patient.institution)
        canvas.drawCentredString(w / 2, 0.35*cm, f"Página {doc.page}")
        canvas.drawRightString(w - 2*cm, 0.35*cm, "CONFIDENCIAL — USO CLÍNICO")

        canvas.restoreState()

    # ------------------------------------------------------------------ #
    # Sections                                                             #
    # ------------------------------------------------------------------ #

    def _section_header(self) -> list:
        return [
            Spacer(1, 0.3*cm),
            Paragraph("PROSPECTIVE", self._style_h1),
            Paragraph(
                "Informe de planificación quirúrgica preoperatoria — Aneurisma Cerebral",
                self._style_body,
            ),
            HRFlowable(width="100%", thickness=1.5, color=self._BLUE_MED, spaceAfter=6),
        ]

    def _section_patient(self) -> list:
        pt = self._data.patient
        elems = [Paragraph("Datos del paciente", self._style_h2)]
        data = [
            ["Paciente",      pt.name,         "N.º historia", pt.id or "—"],
            ["F. nacimiento", pt.dob or "—",   "F. estudio",   pt.study_date or "—"],
            ["Institución",   pt.institution,  "Cirujano",     pt.surgeon or "—"],
        ]
        tbl = Table(data, colWidths=[3.2*cm, 6.5*cm, 3.2*cm, 5.0*cm])
        tbl.setStyle(TableStyle([
            ("BACKGROUND",    (0, 0), (0, -1), self._GREY_LIGHT),
            ("BACKGROUND",    (2, 0), (2, -1), self._GREY_LIGHT),
            ("FONTNAME",      (0, 0), (0, -1), "Helvetica-Bold"),
            ("FONTNAME",      (2, 0), (2, -1), "Helvetica-Bold"),
            ("FONTSIZE",      (0, 0), (-1, -1), 8.5),
            ("GRID",          (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ("ROWBACKGROUND", (0, 0), (-1, -1), [colors.white, self._GREY_LIGHT]),
            ("VALIGN",        (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING",    (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ]))
        elems.append(tbl)
        return elems

    def _section_plan_views(self) -> list:
        """The plan from fixed viewpoints, with whatever devices are placed.

        Four named views rather than one camera position: a single picture from
        wherever the user happened to be looking cannot show whether a clip
        clears the vessel behind it, and cannot be compared with the same case
        six months later.
        """
        views = self._data.plan_views
        if not views:
            return []
        # Un informe generado ANTES de colocar el clip enseña cuatro imágenes de
        # una vasculatura sin dispositivo, y se lee como si el plan no tuviera
        # ninguno. Decirlo es la diferencia entre una imagen y una imagen que
        # engaña.
        no_device = not (self._data.clips or self._data.coils or self._data.stent)
        order = [n for n in ("anterior", "izquierda", "superior", "oblicua") if n in views]
        if not order:
            return []

        cells, labels = [], []
        for n in order:
            img = Image(io.BytesIO(views[n]), width=7.6*cm, height=5.7*cm, kind="proportional")
            img.hAlign = "CENTER"
            cells.append(img)
            labels.append(Paragraph(f"<font size=7>Vista {n}</font>", self._style_small))
        # Two per row: four across an A4 column would be thumbnails.
        rows: list = []
        for i in range(0, len(order), 2):
            rows.append(cells[i:i + 2])
            rows.append(labels[i:i + 2])
        t = Table(rows, colWidths=[7.8*cm] * min(2, len(order)), hAlign="CENTER")
        t.setStyle(TableStyle([
            ("ALIGN", (0, 0), (-1, -1), "CENTER"),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
        ]))
        caption = (
            "Vasculatura segmentada (gris, translúcida), saco del aneurisma (azul) "
            "y dispositivos colocados (dorado: clip · violeta: coils · azul claro: "
            "stent), desde puntos de vista fijos. Son representaciones de la "
            "segmentación, no imágenes radiológicas."
        )
        out = [
            Spacer(1, 0.2*cm),
            Paragraph("Plan quirúrgico en 3D", self._style_h2),
            t,
            Paragraph(caption, self._style_small),
        ]
        if no_device:
            out.append(Paragraph(
                "<b>Sin dispositivo colocado.</b> Estas vistas son de la anatomía "
                "segmentada tal y como estaba al generar el informe: el plan todavía "
                "no tenía clip, coils ni stent. Si ya se ha colocado uno, hay que "
                "volver a generar el informe para verlo.",
                self._style_small))
        return out

    def _section_screenshot(self) -> list:
        if not self._data.screenshot_png:
            return []
        elems = [
            Spacer(1, 0.2*cm),
            Paragraph("Imagen 3D del aneurisma", self._style_h2),
        ]
        img_buf = io.BytesIO(self._data.screenshot_png)
        img = Image(img_buf, width=14*cm, height=9*cm, kind="proportional")
        img.hAlign = "CENTER"
        elems.append(img)
        elems.append(Paragraph(
            "Captura de pantalla del visor 3D en el momento de la generación del informe.",
            self._style_small,
        ))
        return elems

    def _section_captures(self) -> list:
        """Las capturas que el profesional eligió, en su orden y con su rótulo.

        Cada una va junta con su título y su pie (`KeepTogether`): una imagen
        que cae en la página siguiente separada de lo que la nombra deja al
        lector sin saber qué está viendo.
        """
        if not self._data.captures:
            return []
        elems: list = [
            Spacer(1, 0.2*cm),
            Paragraph("Capturas del caso", self._style_h2),
            Paragraph(
                "Imágenes guardadas por el profesional durante la planificación, "
                "en el orden en que las eligió.",
                self._style_small,
            ),
        ]
        for c in self._data.captures:
            bloque: list = [Spacer(1, 0.3*cm)]
            titulo = c.label
            if c.taken_at:
                titulo = f"{titulo} — {c.taken_at}"
            bloque.append(Paragraph(titulo, self._style_body))
            try:
                img = Image(io.BytesIO(c.png), width=14*cm, height=9*cm, kind="proportional")
            except Exception:  # noqa: BLE001 — un PNG ilegible no tumba el informe
                logger.warning("Captura «%s» ilegible; se omite del PDF", c.label)
                continue
            img.hAlign = "CENTER"
            bloque.append(img)
            if c.caption:
                bloque.append(Paragraph(c.caption, self._style_small))
            elems.append(KeepTogether(bloque))
        return elems

    def _section_morphometrics(self) -> list:
        m = self._data.morphometrics
        if not hay_morfometria(m):
            return []

        elems = [Paragraph("Morfometría del aneurisma", self._style_h2)]
        site = self._data.clinical.get("site")

        def _num(clave: str, decimales: int, unidad: str = "") -> str:
            """La cifra, o «No medido» si la medida automática no la midió."""
            v = m.get(clave, 0)
            if v is None:
                return "No medido"
            return f"{cifra(v, decimales)} {unidad}".strip()

        rows = [
            ["Parámetro", "Valor", "Referencia clínica"],
            # La localización va con la morfometría porque es donde se elige; la
            # heredan PHASES, ELAPSS, UIATS y la decisión.
            ["Localización",
             site if site and not site.startswith("Desconocida") else "Sin especificar",
             "Elegida en Morfometría"],
            ["Volumen", _num("volume_mm3", 2, "mm³"), "—"],
            ["Área superficial", _num("surface_area_mm2", 2, "mm²"), "—"],
            # Sin saco cerrado, el Ø es el del trozo de malla que marcó el
            # detector: se dice, porque es el que entra en PHASES y en Decisión.
            ["Diámetro máximo (del parche detectado)" if m.get("max_from_patch") else "Diámetro máximo",
             _num("max_diameter_mm", 2, "mm"),
             Paragraph("Corte de 7 mm de PHASES (Greving 2014)"
                       + ("; sin saco aislado, marca el cuello para medirlo" if m.get("max_from_patch") else ""),
                       self._style_cell)],
            # La procedencia con la misma frase que el pedido de clip (F1-215).
            ["Diámetro del cuello (marcado)" if m.get("neck_marked") else "Diámetro del cuello (estimado)",
             _num("neck_diameter_mm", 2, "mm"),
             Paragraph(f"Cuello {neck_provenance_label(m.get('neck_source'))}; "
                       "guía de selección del clip", self._style_cell)],
            ["Altura del domo", _num("dome_height_mm", 2, "mm"), "—"],
            # Los cortes de la etiqueta de riesgo y de la pantalla (F1-160/161):
            # aquí el AR decía 1,3 mientras la insignia cortaba en 1,2.
            # Rótulos en castellano y con BF y UI (F1-225): la pantalla de
            # Morfometría los enseña y el informe los omitía. Los cortes son los
            # de index_thresholds, los mismos que la insignia.
            ["Relación domo/cuello (DNR)", _num("dome_to_neck_ratio", 2),
             f"Moderado ≥ {cifra_corta(IT.DNR_MOD)} · alto ≥ {cifra(IT.DNR_HIGH)}"],
            ["Relación de aspecto (AR)", _num("aspect_ratio", 2),
             f"Moderado ≥ {cifra_corta(IT.AR_MOD)} · alto ≥ {cifra_corta(IT.AR_HIGH)}"],
            ["Factor de abultamiento (BF)", _num("bottleneck_factor", 2),
             f"> {cifra_corta(IT.BF_WIDE)}: cuello estrecho respecto al domo"],
            ["Índice de ondulación (UI)", _num("undulation_index", 3),
             f"Moderado ≥ {cifra_corta(IT.UI_MOD)} · irregular ≥ {cifra_corta(IT.UI_HIGH)}"],
            ["Compacidad", _num("compactness", 3), "1,0 = esfera perfecta"],
        ]
        col_w = [5.5*cm, 4.0*cm, 8.4*cm]
        tbl   = Table(rows, colWidths=col_w)

        ts = TableStyle([
            ("BACKGROUND",    (0, 0), (-1, 0), self._BLUE_DARK),
            ("TEXTCOLOR",     (0, 0), (-1, 0), colors.white),
            ("FONTNAME",      (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE",      (0, 0), (-1, -1), 8.5),
            ("GRID",          (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ("VALIGN",        (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING",    (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ])
        for i in range(1, len(rows)):
            bg = colors.white if i % 2 else self._GREY_LIGHT
            ts.add("BACKGROUND", (0, i), (-1, i), bg)

        # «No medido» no se colorea: llega como None.
        dnr    = m.get("dome_to_neck_ratio") or 0
        ar     = m.get("aspect_ratio") or 0
        dnr_row, ar_row = 7, 8
        if dnr >= IT.DNR_HIGH:
            ts.add("TEXTCOLOR", (1, dnr_row), (1, dnr_row), self._RED)
            ts.add("FONTNAME",  (1, dnr_row), (1, dnr_row), "Helvetica-Bold")
        elif dnr >= IT.DNR_MOD:
            ts.add("TEXTCOLOR", (1, dnr_row), (1, dnr_row), self._YELLOW)
            ts.add("FONTNAME",  (1, dnr_row), (1, dnr_row), "Helvetica-Bold")
        if ar >= IT.AR_HIGH:
            ts.add("TEXTCOLOR", (1, ar_row), (1, ar_row), self._RED)
            ts.add("FONTNAME",  (1, ar_row), (1, ar_row), "Helvetica-Bold")
        elif ar >= IT.AR_MOD:
            ts.add("TEXTCOLOR", (1, ar_row), (1, ar_row), self._YELLOW)
            ts.add("FONTNAME",  (1, ar_row), (1, ar_row), "Helvetica-Bold")

        tbl.setStyle(ts)
        elems.append(tbl)
        return elems

    def _section_resolution(self) -> list:
        """P15 (Dalmer 2026): el vóxel con el que se midió cada cosa.

        Sin él, un «Ø 1,6 mm» no dice si el vaso mide 1,6 o si la rejilla no
        da para más. Va detrás de la morfometría porque es la que más cifras
        en milímetros pone en el informe."""
        r = self._data.resolution
        cal = self._data.calidad
        if (r is None or r.vacia) and not cal:
            return []

        def _vox(v) -> str:
            return " × ".join(cifra(x, 2) for x in v) + " mm"

        def _fila(etiqueta: str, valor: str) -> list:
            return [etiqueta, Paragraph(escape_xml(valor), self._style_cell)]

        rows = []
        if cal:
            etiqueta = _NIVEL_CALIDAD.get(cal.get("nivel", ""), cal.get("nivel", ""))
            partes = [f"{etiqueta}. {cal.get('resumen') or ''}".strip()]
            if cal.get("equipo"):
                partes.append(f"Equipo: {cal['equipo']}.")
            partes += [m["texto"] for m in cal.get("motivos") or []
                       if m.get("nivel") in ("aceptable", "limitado", "no_apto")]
            if cal.get("recomendacion"):
                partes.append(cal["recomendacion"])
            rows.append(_fila("Calidad del estudio", " ".join(partes)))
        if r is not None and not r.vacia and r.estudio_mm is not None:
            rows.append(_fila("Vóxel del estudio",
                              _vox(r.estudio_mm) + (" (x × y × z), tras el preprocesado (remuestreado)"
                                                    if r.preprocesado else " (x × y × z), el del DICOM")))
            if r.factor > 1:
                rows.append(_fila("Malla de la segmentación",
                                  f"a resolución reducida (×{r.factor}): vóxel de {_vox(r.malla_mm)}. "
                                  "De ella salen la morfometría, las secciones y el dimensionado"))
            else:
                rows.append(_fila("Malla de la segmentación",
                                  "a resolución completa, con el vóxel del estudio. De ella salen la "
                                  "morfometría, las secciones y el dimensionado"))
        if r is not None and r.linea_mm:
            rows.append(_fila("Línea central",
                              f"rejilla de {cifra(r.linea_mm, 2)} mm: el Ø inscrito va a saltos de "
                              f"{cifra(r.linea_mm, 2)} mm (un vaso de Ø 2 mm puede salir con "
                              f"{cifra(2 - r.linea_mm / 2, 1)}). La curvatura se mide tras suavizar"))
        if r is not None and r.ramas_mm:
            suelo = r.ramas_suelo_mm or 2 * r.ramas_mm
            rows.append(_fila("Barrido de ramas",
                              f"rejilla de {cifra(r.ramas_mm, 2)} mm: no ve ramas de menos de "
                              f"{cifra(suelo, 2)} mm de diámetro"))
        if not rows:
            return []

        elems: list = [Paragraph("Resolución de las medidas", self._style_h2)]
        tbl = Table(rows, colWidths=[5.5*cm, 12.4*cm])
        tbl.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (0, -1), self._GREY_LIGHT),
            ("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold"),
            ("FONTSIZE", (0, 0), (-1, -1), 8.5),
            ("GRID", (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ]))
        elems.append(tbl)

        lado = r.lado_mayor_mm if r is not None and not r.vacia else None
        if lado:
            nota = (f"Un diámetro medido sobre la malla tiene un error del orden de un vóxel "
                    f"({cifra(lado, 2)} mm, el lado mayor)")
            cuello = float(self._data.morphometrics.get("neck_diameter_mm") or 0.0)
            if cuello > 0:
                nota += (f": en el cuello de {cifra(cuello, 1)} mm eso es ±{cifra(100 * lado / cuello, 0)} %")
            elems.append(Paragraph(escape_xml(nota) + ".", self._style_small))
        return elems

    def _device_heading(self, family: str, base: str) -> str:
        """El título de la sección de una familia de dispositivos (F1-236).

        Antes todas decían «planificados», y un plan con clip y coils parecía
        llevar los dos. Solo la familia marcada como estrategia es el plan; las
        demás se probaron. Sin estrategia marcada no hay plan que nombrar.
        """
        chosen = self._data.device_strategy
        if chosen == family:
            return f"{base} planificados"
        return f"{base} evaluados (alternativa)" if chosen else f"{base} evaluados"

    def _chosen_devices(self) -> list[str]:
        """Los dispositivos colocados de la familia elegida, por su nombre."""
        d = self._data
        fam = d.device_strategy
        if fam == "clips":
            return [c.name for c in d.clips]
        if fam == "coils":
            return [c.name for c in d.coils]
        if fam in ("stent", "stent_cl") and d.stent is not None:
            if (d.stent.kind == "centerline") == (fam == "stent_cl"):
                return [d.stent.name]
        if fam == "web" and d.web_elegido:
            # No se coloca en el 3D, pero la talla elegida es el plan.
            from services.web_barril import etiqueta_web
            w = d.web_elegido
            return [etiqueta_web(w["shape"], w["width_mm"], w["height_mm"])]
        return []

    def _stent_heading(self, family: str, base: str) -> str:
        """Como `_device_heading`, en singular: hay un solo stent."""
        chosen = self._data.device_strategy
        if chosen == family:
            return f"{base} planificado"
        return f"{base} evaluado (alternativa)" if chosen else base

    def _section_chosen_plan(self) -> list:
        """«Plan elegido»: la decisión del equipo y la estrategia marcada.

        F1-236: el informe imprimía la recomendación del algoritmo y todos los
        dispositivos como «planificados», sin decir qué había elegido el
        equipo. Sin decisión registrada, se dice: lo que sigue NO es el plan.
        """
        d = self._data
        elems = [Paragraph("Plan elegido", self._style_h2)]
        team = d.team or {}
        key = team.get("team_decision", "")
        if key in _DECISION_EQUIPO:
            # Texto tecleado a mano: un «<b>» o un «&» rompía el Paragraph de
            # ReportLab y el PDF entero no salía. Escapado, como las anotaciones.
            from xml.sax.saxutils import escape
            texto = _DECISION_EQUIPO[key]
            if key == "otra" and team.get("other_text"):
                texto += f": {escape(str(team['other_text']))}"
            quien = escape((team.get("decided_by") or "").strip())
            elems.append(Paragraph(
                f"Decisión del equipo: <b>{texto}</b>"
                + (f" — por {quien}." if quien else "."), self._style_body))
        else:
            elems.append(Paragraph(
                "El equipo no ha registrado su decisión; lo que sigue es la "
                "recomendación del algoritmo y los dispositivos evaluados.",
                self._style_body))
        if d.device_strategy in _ESTRATEGIA:
            nombres = self._chosen_devices()
            elems.append(Paragraph(
                f"Estrategia de dispositivo: <b>{_ESTRATEGIA[d.device_strategy]}</b>"
                + (f". En el plan: {', '.join(nombres)}." if nombres
                   else ". No hay dispositivos de esa familia colocados en el plan."),
                self._style_body))
        if d.web_elegido:
            from services.numero import cifra_corta
            w = d.web_elegido
            elems.append(Paragraph(
                f"WEB elegido: <b>{w['shape']} {cifra_corta(w['width_mm'])} × "
                f"{cifra_corta(w['height_mm'])} mm</b> (dimensionado, sin colocar en el 3D)",
                self._style_body))
        return elems

    def _section_treatment_decision(self) -> list:
        t = self._data.treatment
        if not t:
            return []

        elems = [Paragraph("Recomendación Terapéutica", self._style_h2)]

        rec_key  = t.get("recommendation_key", "mdt")
        rec_text = t.get("recommendation", "—")
        conf     = t.get("confidence", "—")

        rec_color_hex = {
            "clip":        self._CLIP_HEX,
            "endo":        self._ENDO_HEX,
            "mdt":         self._MDT_HEX,
            "surveillance": self._SURV_HEX,
        }.get(rec_key, self._SURV_HEX)

        elems.append(Paragraph(
            f'<font color="{rec_color_hex}"><b>{rec_text}</b></font>',
            self._style_rec_badge,
        ))
        # P16: «Confianza» es el margen entre los puntos del motor (y la cobertura
        # de datos), no una probabilidad de acertar.
        elems.append(Paragraph(f'Confianza: <b>{conf}</b>', self._style_center))
        elems.append(Paragraph("Margen entre los puntos que el motor da a cada vía, recortado si faltan "
                               "datos; no es una probabilidad de acierto.", self._style_small))
        elems.append(Spacer(1, 0.25*cm))

        # Aquí iba una barra proporcional con los puntos de cada lado. Se
        # retira entera: una barra ES una puntuación dibujada, y la cifra que
        # llevaba encima era un sumatorio con pesos elegidos a mano, sin
        # cohorte detrás. Lo que el motor sostiene —la recomendación, su
        # confianza y los factores que la empujan— se queda.
        # Factors table
        factors = t.get("factors", [])
        if factors:
            elems.append(Paragraph("Factores determinantes:", self._style_h3))
            # «Estrategia» se confundía con la estrategia de dispositivo del
            # plan, y «Clipping» era el único rótulo en inglés (F1-226).
            rows = [["Factor y procedencia", "Favorece"]]
            for f in factors:
                direction = f.get("direction", "neutral")
                dir_label = {"clip": "Clipaje", "endo": "Endovascular"}.get(
                    direction, "Neutro"
                )
                # Un factor que se enseña pero no vota no puede llevar
                # «Clipaje» al lado: se leía como un apoyo que no es.
                if f.get("votes") is False:
                    dir_label = "No influye"
                # El nombre y su origen en la misma celda: un peso sin su
                # procedencia se lee como si estuviera derivado de algo.
                name = f.get("name", "")
                src  = f.get("source", "")
                cell = (f"<b>{name}</b><br/><font size='6.4' color='#64748B'>{src}</font>"
                        if src else f"<b>{name}</b>")
                rows.append([
                    Paragraph(cell, self._style_td_factor),
                    dir_label,
                ])

            col_w = [12.9*cm, 4.0*cm]
            tbl   = Table(rows, colWidths=col_w)
            ts    = TableStyle([
                ("BACKGROUND", (0, 0), (-1, 0), self._BLUE_DARK),
                ("TEXTCOLOR",  (0, 0), (-1, 0), colors.white),
                ("FONTNAME",   (0, 0), (-1, 0), "Helvetica-Bold"),
                ("FONTSIZE",   (0, 0), (-1, -1), 8),
                ("GRID",       (0, 0), (-1, -1), 0.4, self._GREY_MED),
                # Las dos columnas arriba: con la dirección centrada en vertical,
                # un factor de tres líneas dejaba su «Clipaje» a la altura de la
                # procedencia y se leía como del factor siguiente (F1-226).
                ("VALIGN",     (0, 0), (-1, -1), "TOP"),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ("LEFTPADDING",   (0, 0), (-1, -1), 5),
                ("ALIGN",      (1, 0), (1, -1), "CENTER"),
            ])
            for i in range(1, len(rows)):
                bg = colors.white if i % 2 else self._GREY_LIGHT
                ts.add("BACKGROUND", (0, i), (-1, i), bg)
            for i, factor in enumerate(factors, start=1):
                direction = factor.get("direction", "neutral")
                if direction == "clip":
                    ts.add("TEXTCOLOR", (1, i), (1, i), colors.HexColor(self._CLIP_HEX))
                    ts.add("FONTNAME",  (1, i), (1, i), "Helvetica-Bold")
                elif direction == "endo":
                    ts.add("TEXTCOLOR", (1, i), (1, i), colors.HexColor(self._ENDO_HEX))
                    ts.add("FONTNAME",  (1, i), (1, i), "Helvetica-Bold")
            tbl.setStyle(ts)
            elems.append(tbl)

        for note in t.get("notes", []):
            elems.append(Spacer(1, 0.1*cm))
            elems.append(Paragraph(f"<i>Nota:</i> {note}", self._style_td_note))

        # La vía endovascular descrita, gane o no. Una sesión multidisciplinar
        # compara las dos opciones; imprimir sólo la ganadora deja media
        # conversación fuera del documento.
        endo = t.get("endovascular") or {}
        if endo.get("technique") and endo["technique"] != "unknown":
            elems.append(Spacer(1, 0.2*cm))
            elems.append(Paragraph("Si se opta por la vía endovascular:",
                                   self._style_h3))
            elems.append(Paragraph(
                f"<b>{endo.get('technique_label', '')}.</b> "
                f"{endo.get('rationale', '')}", self._style_body))
            if endo.get("durability"):
                elems.append(Paragraph(f"<b>Durabilidad.</b> {endo['durability']}",
                                       self._style_body))
            for caution in endo.get("cautions", []):
                elems.append(Paragraph(f"— {caution}", self._style_td_note))
            if endo.get("sources"):
                elems.append(Paragraph(
                    "Fuentes: " + " · ".join(endo["sources"]), self._style_td_note))

        elems += self._jsdb_block()

        # Clinical context the engine does not weight. It belongs next to the
        # recommendation because it is exactly what the multidisciplinary
        # session weighs on top of the morphometric score.
        ctx = self._clinical_context_text()
        if ctx:
            elems.append(Spacer(1, 0.1*cm))
            elems.append(Paragraph(
                f"<i>Contexto clínico registrado (no ponderado en el cálculo):</i> {ctx}",
                self._style_td_note,
            ))

        elems.append(Spacer(1, 0.15*cm))
        elems.append(Paragraph(
            # Una sola cita y la vigente (F1-228): la lista anterior mezclaba un
            # ensayo de rotos, una escala de MAV y la guía de 2015, sustituida.
            # P16: decía «basado en criterios morfométricos (AHA/ASA 2023)», como
            # si el algoritmo saliera de la guía. Los pesos son de la aplicación.
            "(*) Recomendación generada por reglas con pesos elegidos a mano, sin validar "
            "como predicción del resultado; los factores siguen la guía AHA/ASA 2023 (Hoh BL "
            "et al., Stroke 2023;54:e314–e370). No sustituye el juicio clínico del equipo "
            "neurovascular tratante.",
            self._style_td_disclaimer,
        ))
        return elems

    def _jsdb_block(self) -> list:
        """El riesgo estimado por cada vía, por separado.

        Es lo único de este paso con un modelo ajustado detrás, y lo único que
        puede decir «las dos vías van mal» — el saldo del motor es una resta, y
        un 0 significa empate, nunca eso. Ausente en un aneurisma no roto: la
        cohorte del modelo es toda hemorragia subaracnoidea.
        """
        j = (self._data.treatment or {}).get("jsdb") or {}
        if not j or not j.get("clip"):
            return []

        clip, coil = j["clip"], j["coil"]
        elems: list = [
            Spacer(1, 0.25*cm),
            Paragraph("Riesgo estimado por cada vía — Japan Stroke Data Bank",
                      self._style_h3),
            Paragraph(
                "Modelo ajustado sobre 3 547 hemorragias subaracnoideas "
                "aneurismáticas. Puntúa el riesgo de <b>mal resultado al alta "
                "(mRS &gt; 2)</b> de CADA vía por separado, no cuál elegir. "
                "Sus autores no publican bandas ni un AUC, así que lo que "
                "sostiene es la comparación, no una cifra.",
                self._style_body),
        ]

        head = ["Vía", "Qué la penaliza en este paciente"]
        rows = [[Paragraph(f"<b>{h}</b>", self._style_td_factor) for h in head]]
        for arm, hexcol in ((clip, self._CLIP_HEX), (coil, self._ENDO_HEX)):
            detalle = "; ".join(i["label"] for i in arm.get("items", [])) or "nada"
            rows.append([
                Paragraph(f"<font color='{hexcol}'><b>{arm['label']}</b></font>",
                          self._style_td_factor),
                Paragraph(detalle, self._style_td_factor),
            ])
        tbl = Table(rows, colWidths=[4.2*cm, 12.0*cm])
        tbl.setStyle(TableStyle([
            ("GRID", (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ("BACKGROUND", (0, 0), (-1, 0), self._GREY_LIGHT),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("TOPPADDING", (0, 0), (-1, -1), 3),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ]))
        elems.append(tbl)

        if j.get("verdict"):
            style = (self._style_td_note if j.get("both_poor")
                     else self._style_body)
            elems.append(Paragraph(j["verdict"], style))
        if j.get("missing"):
            elems.append(Paragraph(
                f"Rellenado el {j.get('known_pct', 0)} % del modelo; falta "
                f"{', '.join(j['missing'])}. Una variable desconocida no es una "
                f"variable en cero.", self._style_td_note))
        if j.get("source"):
            elems.append(Paragraph(f"Fuente: {j['source']}",
                                   self._style_td_disclaimer))
        return elems

    def _clinical_context_text(self) -> str:
        """Age / surgical comorbidity as a sentence, or "" when neither is known."""
        c = self._data.clinical
        parts: list[str] = []
        age = c.get("patient_age")
        if age:
            parts.append(f"{age} años")
        if c.get("has_comorbidities") is True:
            parts.append("con comorbilidad quirúrgica")
        elif c.get("has_comorbidities") is False and parts:
            parts.append("sin comorbilidad quirúrgica reseñada")
        return ", ".join(parts) + "." if parts else ""

    def _section_clips(self) -> list:
        clips = self._data.clips
        if not clips:
            return [
                Paragraph("Clips quirúrgicos", self._style_h2),
                Paragraph(
                    "No se han colocado clips en esta sesión.", self._style_body
                ),
            ]

        heading = Paragraph(self._device_heading("clips", "Clips quirúrgicos"), self._style_h2)
        # F1-229: la orientación era la terna cruda «(0.0, 0.0, 0.0)»; ahora los
        # ángulos con los que se coloca el clip en el panel, o «—» si esa lista
        # no se guardó. Y el tipo es el real: un NAVARRO es pieza a medida.
        rows  = [["#", "Nombre / Modelo", "Posición (mm)",
                  "Giro · acimut · elevación (°)", "Tipo"]]
        for c in clips:
            pos = coordenadas(c.position_mm[:3])
            ang = c.clinical_angles_deg
            ori = f"{ang[0]:.0f} · {ang[1]:.0f} · {ang[2]:.0f}" if ang else "—"
            rows.append([
                # El nombre es texto libre en el contrato (PlacedClipState.name):
                # un «<» o un «&» sin escapar abortaba el PDF entero, como pasó
                # con `decided_by`.
                str(c.index + 1), Paragraph(escape_xml(c.name), self._style_cell), pos, ori,
                clip_type_label(c.clip_id, c.is_custom),
            ])

        col_w = [0.7*cm, 5.2*cm, 3.6*cm, 4.6*cm, 3.1*cm]
        tbl   = Table(rows, colWidths=col_w, repeatRows=1)
        ts    = TableStyle([
            ("BACKGROUND",    (0, 0), (-1, 0), self._BLUE_DARK),
            ("TEXTCOLOR",     (0, 0), (-1, 0), colors.white),
            ("FONTNAME",      (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE",      (0, 0), (-1, -1), 8),
            ("GRID",          (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ("ALIGN",         (0, 0), (0, -1), "CENTER"),
            ("VALIGN",        (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING",    (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ])
        for i in range(1, len(rows)):
            ts.add("BACKGROUND", (0, i), (-1, i),
                   colors.white if i % 2 else self._GREY_LIGHT)
        tbl.setStyle(ts)

        # Lo que se comprobó con estos clips puestos. Se evaluaba en pantalla y
        # el informe no decía ni que se hubiera hecho.
        occ = self._data.clip_occlusion
        fld = self._data.clip_field
        oclusion = (escape_xml(str(occ.get("summary") or occ.get("outcome") or ""))
                    if occ else "no evaluada")
        if fld:
            veredicto = _VEREDICTO_CALOR.get(str(fld.get("verdict", "")), "")
            calor = (f"calculado: cubre {float(fld.get('covered_pct', 0)):.0f} % del cuello, "
                     f"residuo {float(fld.get('residual_pct', 0)):.0f} %"
                     + (f" ({veredicto})" if veredicto else ""))
        else:
            calor = "no calculado con estos clips"
        notas = [
            # P16: la oclusión es geometría de la línea de cierre; la pantalla
            # lo dice y el PDF no.
            Paragraph(f"<b>Oclusión (geometría de la línea de cierre, no mecánica):</b> {oclusion}",
                      self._style_body),
            Paragraph(f"<b>Mapa de calor:</b> {calor}", self._style_body),
        ]
        # La otra mitad del clipaje: lo que no debe ocluirse (P1, 18-11).
        if occ and occ.get("lumen_summary"):
            notas.insert(1, Paragraph(
                f"<b>Luz tras el clip:</b> {escape_xml(str(occ['lumen_summary']))} "
                f"<font size='7' color='#6b7280'>Geometría con el clip cerrado, sin deformar el vaso; "
                f"apertura supuesta: el cuello + 0,5 mm por lado.</font>", self._style_body))
        heading.keepWithNext = True
        return [heading, tbl, Spacer(1, 0.1*cm), *notas]

    def _section_branches(self) -> list:
        """Las ramas visibles alrededor del cuello.

        Se calculaba desde el principio y no salía de una tarjeta plegable del
        paso de morfometría: ni informe, ni DICOM SR, ni elección de clip. La
        longitud de la mordaza decide qué queda dentro de la línea de cierre, así
        que este dato pertenece al documento que describe la pieza elegida.

        Se imprime también cuando la lista está vacía, y ahí está el motivo: sin
        el suelo de calibre al lado, «no se encontró ninguna» se lee como «no hay
        ninguna», y son cosas distintas.
        """
        floor = self._data.branch_floor_mm
        branches = self._data.branches
        if not branches and floor <= 0:
            # Sin barrido no hay nada medido que contar, pero la anatomía de la
            # localización sigue valiendo: es independiente de la imagen.
            return self._perforator_territory(standalone=True)

        elems = [Paragraph("Ramas visibles cerca del cuello", self._style_h2)]
        if not branches:
            elems += self._perforator_territory()
            elems.append(Paragraph(
                f"Ninguna rama visible a menos de 8 mm del cuello. "
                f"<b>Esto no afirma que no las haya:</b> por debajo de "
                f"{cifra(floor)} mm de diámetro esta imagen no resuelve un vaso, y "
                f"una arteria perforante mide 0,1–0,5 mm.", self._style_body))
            return elems

        # F1-230: «3,7 mm» sin decir desde dónde se lee como distancia a la
        # línea de cierre o al domo. Es la recta desde el centro del cuello (el
        # punto `morpho.neck_origin_*`) hasta donde nace la rama.
        elems.append(Paragraph(
            "Distancia medida en línea recta desde el centro del plano del cuello "
            "hasta el origen visible de la rama.", self._style_small))
        rows = [["Distancia al cuello (mm)", "Calibre", "Nace de"]]
        for b in branches:
            rows.append([f"{cifra(b['distance_mm'])}",
                         f"Ø {cifra(b['calibre_mm'])} mm",
                         f"Ø {cifra(b['parent_calibre_mm'])} mm"])
        tbl = Table(rows, colWidths=[5.4 * cm, 4.0 * cm, 4.0 * cm])
        ts = TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), self._BLUE_DARK),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE", (0, 0), (-1, -1), 8),
            ("GRID", (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING", (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ])
        for i in range(1, len(rows)):
            ts.add("BACKGROUND", (0, i), (-1, i),
                   colors.white if i % 2 else self._GREY_LIGHT)
        tbl.setStyle(ts)
        elems.append(tbl)
        elems += self._perforator_territory()
        elems.append(Paragraph(
            f"Orígenes de rama medidos sobre la malla, no arterias perforantes: "
            f"una perforante mide 0,1–0,5 mm y la angiografía no la resuelve. "
            f"Este barrido no ve por debajo de {cifra(floor)} mm de diámetro.",
            self._style_td_note))
        return elems

    def _perforator_territory(self, standalone: bool = False) -> list:
        """Las perforantes que la anatomía hace esperar en esta localización.

        Va dentro de la sección de ramas y no aparte, a propósito: es lo que
        completa una lista corta o vacía. Un informe de punta de basilar que solo
        dijera «ninguna rama visible» estaría callando justo lo que ahí importa.
        """
        t = (self._data.treatment or {}).get("perforators") or {}
        if not t.get("arteries"):
            return []
        # Encabezado de sección cuando va sola —sin barrido de ramas que la
        # acompañe— y subtítulo cuando cuelga de la tabla de ramas. Con los dos
        # salía «Perforantes en esta localización» seguido de «Perforantes
        # esperadas por la localización», que es decir lo mismo dos veces.
        out = [Paragraph("Perforantes esperadas por la localización",
                         self._style_h2 if standalone else self._style_h3)]
        if t.get("notice"):
            # F1-231: la localización antigua no dice punta o tronco; el PDF
            # lo dice antes de la tarjeta para que no se lea como la exacta.
            out.append(Paragraph(f"<b>{t['notice']}.</b>", self._style_body))
        out.append(Paragraph(
            f"<b>{t['arteries']}.</b> Irrigan: {_minuscula(t.get('supplies', ''))}. "
            f"Lesionarlas: {_minuscula(t.get('consequence', ''))}.", self._style_body))
        if t.get("surgical_note"):
            out.append(Paragraph(t["surgical_note"], self._style_body))
        out.append(Paragraph(
            "Esto no es una medida de este paciente: es la anatomía de esa "
            "localización. Las variantes son frecuentes, y una perforante puede "
            "nacer donde esta nota no la pone."
            + (" Fuente: " + " · ".join(t["sources"]) if t.get("sources") else ""),
            self._style_td_note))
        return out

    def _section_manufacture(self) -> list:
        """The piece that is being made, and whether it has arrived.

        Absent when there is nothing to say: most cases take a drawn size, and a
        «no manufacturing order» heading on every report is noise that trains
        people to skip the section on the reports where it matters.
        """
        orders = self._data.manufacture
        if not orders:
            if not self._data.unordered_custom_piece:
                return []
            return [
                Paragraph("Fabricación de la pieza", self._style_h2),
                Paragraph(
                    "<b>Se ha planificado una mordaza a medida y no consta ningún "
                    "pedido para este caso.</b> La talla colocada no existe entre las "
                    "dibujadas, así que la pieza hay que encargarla antes de la "
                    "intervención: hasta que se haga, este informe describe un "
                    "dispositivo que todavía no existe.",
                    self._style_body,
                ),
            ]

        elems = [Paragraph("Fabricación de la pieza", self._style_h2)]
        rows = [["Nº de pedido", "Pieza", "Estado", "Taller", "Piezas"]]
        for o in orders:
            rows.append([o.part_no, o.piece, o.status, o.workshop or "por asignar",
                         str(o.pieces)])
        tbl = Table(rows, colWidths=[3.0*cm, 6.2*cm, 3.4*cm, 3.6*cm, 1.0*cm])
        ts = TableStyle([
            ("BACKGROUND",    (0, 0), (-1, 0), self._BLUE_DARK),
            ("TEXTCOLOR",     (0, 0), (-1, 0), colors.white),
            ("FONTNAME",      (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE",      (0, 0), (-1, -1), 8),
            ("GRID",          (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ("VALIGN",        (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING",    (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ])
        for i in range(1, len(rows)):
            ts.add("BACKGROUND", (0, i), (-1, i),
                   colors.white if i % 2 else self._GREY_LIGHT)
        tbl.setStyle(ts)
        elems.append(tbl)

        for o in orders:
            elems += self._order_notes(o)
        return elems

    def _order_notes(self, o: "OrderEntry") -> list:
        """Everything about one order that a table cell would bury."""
        out = []

        # What came back, measured. This is the only place the closing force
        # stops being a design target, so a piece outside the band is the single
        # thing on the page that cannot be allowed to read like a detail.
        if o.measured_jaw_mm > 0:
            bad = [n for n, ok in (("mordaza", o.jaw_within_tolerance),
                                   ("fuerza de cierre", o.force_within_band))
                   if ok is False]
            measured = (f"Pieza recibida: mordaza {cifra(o.measured_jaw_mm, 2)} mm, "
                        f"fuerza {o.measured_force_g:.0f} g.")
            if bad:
                out.append(Paragraph(
                    f"<b>{o.part_no} — fuera de especificación en "
                    f"{' y '.join(bad)}.</b> {measured} No implantar sin que el "
                    f"cirujano responsable lo acepte por escrito.",
                    self._style_body))
            else:
                out.append(Paragraph(f"{o.part_no} — {measured} Dentro de "
                                     f"especificación.", self._style_body))

        if o.override_reason:
            out.append(Paragraph(
                f"{o.part_no} — se aparta de lo recomendado"
                + (f" ({o.advised_label})" if o.advised_label else "")
                + f": {o.override_reason}", self._style_body))

        # Said on every made-to-order piece, not only the ones that go wrong: it
        # is the standing condition under which the whole thing is used.
        if not o.is_drawn_size or o.not_approved_device:
            out.append(Paragraph(
                f"{o.part_no} — pieza fabricada bajo pedido para este caso. No es "
                f"un dispositivo con marcado ni aprobación de mercado, y su fuerza "
                f"de cierre es un objetivo de diseño hasta que se mide en la pieza "
                f"recibida.", self._style_body))
        return out

    def _section_coils(self) -> list:
        coils = self._data.coils
        if not coils:
            return []

        heading = Paragraph(self._device_heading("coils", "Coils de embolización"), self._style_h2)
        rows  = [["#", "Nombre / Modelo", "Tipo", "Ø (mm)", "Long. (cm)", "Fabricante", "Posición (mm)"]]
        for c in coils:
            pos = coordenadas(c.position_mm[:3])
            rows.append([
                str(c.index), c.name,
                _TIPO_COIL.get(c.coil_type, c.coil_type) if c.coil_type else ("A medida" if c.is_custom else "—"),
                f"{c.diameter_mm:.0f}" if c.diameter_mm else "—",
                f"{c.length_cm:.0f}"   if c.length_cm   else "—",
                c.manufacturer if c.manufacturer else "—",
                pos,
            ])

        col_w = [0.6*cm, 4.2*cm, 2.4*cm, 1.4*cm, 1.6*cm, 2.8*cm, 4.7*cm]
        # F1-232: los datos no estaban mal; la tabla se partía. El título y la
        # fila de cabecera se quedaban solos al pie de una página y los coils
        # seguían en la siguiente sin cabecera: se leía una primera fila vacía y
        # cada dato «una fila más abajo». Título y tabla van juntos y, si una
        # tabla larga se parte, la cabecera se repite.
        tbl   = Table(rows, colWidths=col_w, repeatRows=1)
        ts    = TableStyle([
            ("BACKGROUND",    (0, 0), (-1, 0), self._BLUE_DARK),
            ("TEXTCOLOR",     (0, 0), (-1, 0), colors.white),
            ("FONTNAME",      (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE",      (0, 0), (-1, -1), 7.5),
            ("GRID",          (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ("ALIGN",         (0, 0), (0, -1), "CENTER"),
            ("ALIGN",         (3, 1), (4, -1), "CENTER"),
            ("VALIGN",        (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING",    (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ])
        for i in range(1, len(rows)):
            ts.add("BACKGROUND", (0, i), (-1, i),
                   colors.white if i % 2 else self._GREY_LIGHT)
        tbl.setStyle(ts)
        # El título nunca se queda solo al pie de la página.
        heading.keepWithNext = True
        return [heading, tbl]

    def _section_vini3d(self) -> list:
        """VINI 3D: el IVUS virtual a lo largo de la línea central (18-11).

        En pantalla se ve junto al recorrido por dentro del vaso; aquí van la
        vista longitudinal, el corte en la MLA, las medidas, las ramas que caen
        dentro del dispositivo y, si se superpuso un estudio anterior, la
        comparación. Sin línea central no hay sección.
        """
        v = self._data.vini3d
        if v is None:
            return []
        d = v.datos
        r = d.get("summary") or {}
        out: list = [
            Spacer(1, 0.2*cm),
            Paragraph("VINI 3D · SONAR a lo largo de la línea central", self._style_h2),
            Paragraph(
                "Una sección perpendicular a la línea central cada ~0,5 mm, como el «pullback» de un "
                "IVUS: la imagen del volumen en ese plano y el contorno de la luz cortado de la "
                "segmentación. Es una reconstrucción, no un ultrasonido.", self._style_small),
        ]
        if v.vista_l_png:
            out.append(Image(io.BytesIO(v.vista_l_png), width=17*cm, height=4.6*cm, kind="proportional"))
            leyenda = ("Vista longitudinal (la arteria estirada; izquierda = origen de la línea). "
                       "Azul: borde de la luz · ámbar: MLA · gris: referencias · triángulos rojos: "
                       "ramas visibles · barra violeta: ")
            leyenda += (v.dispositivo["nombre"] if v.dispositivo else "sin dispositivo")
            if v.dispositivo and v.dispositivo.get("cuello"):
                leyenda += " · barra ámbar: cuello"
            if v.comparacion:
                leyenda += " · blanco discontinuo: estudio anterior"
            out.append(Paragraph(escape_xml(leyenda) + ".", self._style_small))

        def _fila(etiqueta: str, valor: str) -> list:
            return [etiqueta, Paragraph(escape_xml(valor), self._style_cell)]

        rows = [_fila("Longitud recorrida", f"{cifra(v.longitud_mm)} mm · {d.get('n_sections', 0)} secciones")]
        if r:
            rows.append(_fila("Área luminal mínima (MLA)",
                              f"{cifra(r['mla_mm2'], 2)} mm² a {cifra(r['mla_arc_mm'])} mm · "
                              f"Ø {cifra(r['d_min_mm'], 2)}–{cifra(r['d_max_mm'], 2)} mm"))
            secs = d.get("sections") or []
            m = secs[r["mla_index"]] if 0 <= r.get("mla_index", -1) < len(secs) else {}
            if m.get("d_inscribed_mm") is not None and m.get("circularity") is not None:
                rows.append(_fila("Forma de la luz en la MLA",
                                  f"Ø inscrito {cifra(m['d_inscribed_mm'], 2)} mm · Ø por perímetro "
                                  f"{cifra(m['d_perimeter_mm'], 2)} mm · circularidad {cifra(m['circularity'], 2)}"))
            for nombre, a, arc in (("Referencia proximal", r.get("ref_prox_mm2"), r.get("ref_prox_arc_mm")),
                                   ("Referencia distal", r.get("ref_dist_mm2"), r.get("ref_dist_arc_mm"))):
                rows.append(_fila(nombre, f"{cifra(a, 2)} mm² a {cifra(arc)} mm" if a is not None else "sin sección válida"))
            if r.get("area_stenosis_pct") is not None:
                rows.append(_fila("Estenosis de área", f"{cifra(r['area_stenosis_pct'])} % frente a la referencia media"))
        elif d.get("note"):
            rows.append(_fila("MLA", d["note"]))
        if v.dispositivo:
            rows.append(_fila("Dispositivo", f"{v.dispositivo['nombre']}: de {cifra(v.dispositivo['desde'])} "
                                             f"a {cifra(v.dispositivo['hasta'])} mm"))
        tbl = Table(rows, colWidths=[5.5*cm, 12.4*cm])
        tbl.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (0, -1), self._GREY_LIGHT),
            ("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold"),
            ("FONTSIZE", (0, 0), (-1, -1), 8.5),
            ("GRID", (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ]))
        out += [Spacer(1, 0.15*cm), tbl]

        if v.corte_png:
            out += [Spacer(1, 0.2*cm),
                    Image(io.BytesIO(v.corte_png), width=5.5*cm, height=5.5*cm),
                    Paragraph("Corte en la MLA: contorno de la luz (azul), diámetro mínimo (ámbar) y "
                              "máximo (gris); la barra blanca mide 1 mm.", self._style_small)]

        # Las ramas visibles a lo largo de la línea, y las que tapa el dispositivo.
        if v.ramas:
            dentro = {id(x) for x in v.ramas_en_dispositivo()}
            filas = [["Posición", "Ø rama", "Ø de donde nace", "Dentro del dispositivo"]]
            for x in v.ramas:
                filas.append([f"{cifra(x['arc_mm'])} mm", f"{cifra(x['calibre_mm'], 2)} mm",
                              f"{cifra(x['parent_mm'], 2)} mm", "sí" if id(x) in dentro else "no"])
            t = Table(filas, colWidths=[3.5*cm, 3*cm, 4*cm, 5*cm])
            t.setStyle(TableStyle([
                ("BACKGROUND", (0, 0), (-1, 0), self._GREY_LIGHT),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("FONTSIZE", (0, 0), (-1, -1), 8),
                ("GRID", (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ]))
            out += [Spacer(1, 0.2*cm), Paragraph("<b>Ramas visibles a lo largo de la línea</b>", self._style_body), t]
            if dentro:
                out.append(Paragraph(
                    f"<b>{len(dentro)} rama{'s' if len(dentro) != 1 else ''} visible{'s' if len(dentro) != 1 else ''} "
                    f"queda{'n' if len(dentro) != 1 else ''} bajo el dispositivo.</b> Un flow diverter o un stent "
                    "cubre su origen: comprobarlo antes de decidir.", self._style_body))
        if v.suelo_ramas_mm:
            out.append(Paragraph(
                f"Las perforantes (0,1–0,5 mm) no se ven en esta imagen: por debajo de "
                f"{cifra(v.suelo_ramas_mm)} mm de diámetro no se resuelve un vaso, así que una lista vacía "
                "no prueba que no las haya.", self._style_small))

        st = d.get("stent")
        if st:
            out.append(Paragraph(
                f"<b>Aposición del stent</b> (ruido: {cifra(st['noise_mm'], 2)} mm): separado de la pared en "
                f"{cifra(st['gap_length_mm'])} mm (máx. {cifra(st['max_gap_mm'], 2)} mm), comprimido en "
                f"{cifra(st['compressed_length_mm'])} mm; anclajes proximal {cifra(st['proximal_gap_mm'], 2)} mm "
                f"y distal {cifra(st['distal_gap_mm'], 2)} mm; {cifra(st['neck_length_mm'])} mm sin pared "
                "(cuello o lesión).", self._style_body))

        c = v.comparacion
        if c:
            rp = c.get("summary") or {}
            texto = "<b>Comparación con el estudio anterior</b> (superpuesto en Seguimiento, ruido "
            texto += f"{cifra(c['noise_mm'], 2)} mm): "
            if rp and r:
                texto += (f"MLA {cifra(rp['mla_mm2'], 2)} mm² antes y {cifra(r['mla_mm2'], 2)} mm² ahora. ")
            pares = [(a, b) for a, b in zip(d["sections"], c.get("sections") or [])
                     if a.get("valid") and b.get("valid") and not a.get("in_lesion")
                     and a.get("area_mm2") is not None and b.get("area_mm2") is not None]
            if pares:
                a, b = max(pares, key=lambda ab: abs(ab[0]["area_mm2"] - ab[1]["area_mm2"]))
                texto += (f"Mayor cambio de área en el mismo sitio: {cifra(b['area_mm2'], 2)} → "
                          f"{cifra(a['area_mm2'], 2)} mm² a {cifra(a['arc_mm'])} mm.")
            out.append(Paragraph(texto, self._style_body))

        out.append(Paragraph(
            "Límites: las medidas salen de la segmentación, con un error del orden de un vóxel en el "
            "diámetro; en arterias de 2–4 mm eso puede mover el área en torno a un ±15 %. La pared "
            "intracraneal (~0,3 mm) no se resuelve: no hay medida de placa ni de remodelado.",
            self._style_small))
        return out

    def _section_stent(self) -> list:
        st = self._data.stent
        if st is None:
            return []

        # The two planners report different quantities under `coverage_pct`;
        # labelling them identically would misread a 101 % fit ratio as neck
        # coverage. See StentEntry.
        if st.kind == "centerline":
            title        = self._stent_heading("stent_cl", "Stent sobre la línea central")
            length_label = "Longitud desplegada"
            cov_label    = "Cobertura (Ø stent / Ø vaso)"
            cov_value    = f"{cifra(st.coverage_pct / 100.0, 2)}"
            cov_ref      = "0,90 – 1,15 = buen ajuste"
        else:
            title        = self._stent_heading("stent", "Stent / desviador de flujo")
            length_label = "Longitud nominal"
            cov_label    = "Cuello cruzado por el dispositivo"
            cov_value    = f"{cifra(st.coverage_pct)} %"
            cov_ref      = "100 % = cruza el cuello con anclaje a ambos lados"

        _SIZING_ES = {
            "undersized": "Infradimensionado",
            "nominal":    "Nominal",
            "oversized":  "Sobredimensionado",
            "unknown":    "Sin medir la arteria portadora",
        }

        heading = Paragraph(title, self._style_h2)
        # F1-233: cada referencia en la fila de su valor y ninguna «—» colgando.
        # La tabla se partía entre páginas (la fila «Dimensionado» caía en la
        # siguiente) y la columna de «—» hacía que la referencia que quedaba se
        # leyera junto al valor de otra fila. Ahora la referencia va en la misma
        # celda que su valor, debajo y en pequeño, y la tabla no se parte.
        def _fila(etiqueta: str, valor: str, referencia: str = "") -> list:
            celda = escape_xml(valor)
            if referencia:
                celda += f"<br/><font size='7' color='#6b7280'>{escape_xml(referencia)}</font>"
            return [etiqueta, Paragraph(celda, self._style_cell)]

        rows = [
            _fila("Modelo",           st.name),
            _fila("Fabricante",       st.manufacturer or "no consta"),
            _fila("Diámetro nominal", f"{cifra(st.diameter_mm, 2)} mm"),
            _fila(length_label,       f"{cifra(st.length_mm)} mm"),
            _fila(cov_label,          cov_value, cov_ref),
        ]
        # El dimensionado se juzga contra la arteria portadora, nunca contra el
        # cuello. Sobredimensionar baja la cobertura metálica (Sci Rep 2024).
        if st.parent_artery_mm > 0:
            rows.append(_fila("Arteria portadora", f"{cifra(st.parent_artery_mm, 2)} mm",
                              "referencia de dimensionado"))
            rows.append(_fila("Dimensionado", _SIZING_ES.get(st.sizing, st.sizing),
                              "sobredimensionar baja la cobertura metálica"))
        # Las dos pestañas dicen la geometría, con la misma expresión (F1-206).
        rows.append(_fila("Geometría", stent_geometry_label(st.kind, st.follows_centerline)))
        tbl = Table(rows, colWidths=[5.5*cm, 12.4*cm])
        ts  = TableStyle([
            ("BACKGROUND",    (0, 0), (0, -1), self._GREY_LIGHT),
            ("FONTNAME",      (0, 0), (0, -1), "Helvetica-Bold"),
            ("FONTSIZE",      (0, 0), (-1, -1), 8.5),
            ("GRID",          (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ("VALIGN",        (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING",    (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ])
        tbl.setStyle(ts)
        heading.keepWithNext = True
        return [heading, KeepTogether([tbl])]

    def _section_trajectory(self) -> list:
        tr = self._data.trajectory
        if not tr:
            return []

        elems = [Paragraph("Trayectoria de abordaje", self._style_h2)]
        entry  = tr.get("entry",  [0, 0, 0])
        target = tr.get("target", [0, 0, 0])
        rows   = [
            ["Punto de entrada (mm)",
             coordenadas(entry[:3])],
            ["Punto diana / aneurisma (mm)",
             coordenadas(target[:3])],
            # «Profundidad» se leía como la del campo quirúrgico; es la recta
            # entre los dos puntos marcados, como dice el panel (F1-186).
            ["Distancia entrada–diana", f"{cifra(tr.get('depth_mm', 0))} mm"],
            [_ANGLE_LABELS.get(tr.get("angle_ref", ""), _ANGLE_LABELS["vertical"]),
             f"{cifra(tr.get('angle_deg', 0))} °"],
        ]
        tbl = Table(rows, colWidths=[7*cm, 10.9*cm])
        tbl.setStyle(TableStyle([
            ("BACKGROUND",    (0, 0), (0, -1), self._GREY_LIGHT),
            ("FONTNAME",      (0, 0), (0, -1), "Helvetica-Bold"),
            ("FONTSIZE",      (0, 0), (-1, -1), 8.5),
            ("GRID",          (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ("VALIGN",        (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING",    (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ]))
        elems.append(tbl)

        # ── Qué atraviesa el corredor ──────────────────────────────────── #
        #
        # La trayectoria era dos puntos y una línea: se imprimía la profundidad
        # y el ángulo sin decir si el camino está despejado. El veredicto y lo
        # que se encontró viajan ahora con ella.
        etiqueta = {
            "viable":    "Corredor libre",
            "revisar":   "Revisar el corredor",
            "no_viable": "Corredor bloqueado",
        }.get(tr.get("verdict", ""), "")
        if etiqueta:
            color = {"viable": "#15803D", "revisar": "#B45309",
                     "no_viable": "#B91C1C"}[tr["verdict"]]
            elems.append(Spacer(1, 0.15 * cm))
            elems.append(Paragraph(
                f'<font color="{color}"><b>{etiqueta}.</b></font> '
                f'{tr.get("verdict_reason", "")}', self._style_body))
            for hallazgo in tr.get("findings", []):
                elems.append(Paragraph(f"— {hallazgo}", self._style_td_note))
            elems.append(Paragraph(
                "Medido sobre la malla del paciente. Una perforante de 0,1–0,5 mm "
                "no llega a la malla, así que un corredor limpio aquí no es un "
                "corredor sin perforantes.", self._style_td_disclaimer))
        return elems

    def _section_annotations(self) -> list:
        from xml.sax.saxutils import escape

        from services.annotations import format_measure, measure

        elems = [Paragraph("Anotaciones", self._style_h2)]
        anns = self._data.annotations
        if not anns:
            elems.append(Paragraph("Sin anotaciones.", self._style_body))
            return elems

        tipos = {"regla": "Regla", "angulo": "Ángulo", "region": "Región", "marcador": "Marcador"}
        etiqueta_corte = {"axial": "AX", "coronal": "COR", "sagital": "SAG"}

        def _corte(plano) -> str:
            # Nunca lanza: un plano mal formado no puede tumbar el informe.
            if plano is None:
                return "3D"
            try:
                # Se numera desde 1, como el HUD y el panel del visor.
                return f"{etiqueta_corte[plano['plane']]} {int(plano['index']) + 1}"
            except Exception:
                return "?"

        def _xyz(p):
            # El servidor guarda {x,y,z}; measure() trabaja con [x,y,z].
            return [p["x"], p["y"], p["z"]] if isinstance(p, dict) else list(p)

        rows = [["Nombre", "Tipo", "Valor", "Corte", "Nota"]]
        for a in anns:
            kind = str(a.get("kind", ""))
            try:
                valor = format_measure(measure(kind, [_xyz(p) for p in a.get("points", [])]))
            except Exception:
                valor = ""
            rows.append([
                Paragraph(escape(str(a.get("label", ""))), self._style_td_note),
                escape(tipos.get(kind, kind)),
                valor or "—",
                _corte(a.get("plane")),
                Paragraph(escape(str(a.get("note", ""))), self._style_td_note),
            ])
        tbl = Table(rows, colWidths=[2.8*cm, 2.6*cm, 2.8*cm, 2.2*cm, 7.5*cm], repeatRows=1)
        tbl.setStyle(TableStyle([
            ("BACKGROUND",    (0, 0), (-1, 0), self._GREY_LIGHT),
            ("FONTNAME",      (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE",      (0, 0), (-1, -1), 8.5),
            ("GRID",          (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ("VALIGN",        (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING",    (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ]))
        elems.append(tbl)
        return elems

    def _section_risk(self) -> list:
        risk = self._data.risk_label
        m = self._data.morphometrics
        if not risk and hay_morfometria(m) and m.get("reliable") is False:
            # Antes salía «Riesgo morfométrico bajo» de índices sin medir.
            return [Paragraph("Riesgo morfométrico (forma)", self._style_h2),
                    Paragraph("Sin etiqueta: la medida automática no aisló el saco y los índices "
                              "de forma no se midieron. Marca el cuello en Morfometría para obtenerla.",
                              self._style_body)]
        if not risk:
            return []

        # F1-234: «Evaluación de riesgo de ruptura · RIESGO: ALTO» se leía como
        # el riesgo de rotura del PHASES, y es una etiqueta de forma.
        elems = [Paragraph("Riesgo morfométrico (forma)", self._style_h2)]

        # El porqué son los índices que de verdad cruzaron su umbral en este
        # caso, con su cifra. Si la sesión es anterior a que se guardaran, se
        # dice de qué índices sale la etiqueta, sin atribuírsela a ninguno.
        motivos = getattr(self._data, "risk_reasons", None) or []
        porque = ("; ".join(motivos) + ". " if motivos else
                  "Etiqueta heurística a partir de los índices de forma (AR, DNR, "
                  "ondulación, elipticidad y cociente de tamaño). ")
        # P16: las tres ramas dicen lo mismo de la etiqueta. Antes «Moderado»
        # y «Bajo» daban una pauta («valorar tratamiento», «seguimiento según
        # protocolo») salida de una regla sin validar.
        aviso = ("Es una regla de umbrales sobre la forma, sin validar como predicción "
                 "de rotura; la indicación la pone el equipo tratante.")
        if "Alto" in risk:
            style  = self._style_risk_high
            detail = porque + "Algún índice supera el corte alto. " + aviso
        elif "Moderado" in risk:
            style  = self._style_risk_mod
            detail = porque + "Algún índice supera el corte moderado. " + aviso
        else:
            style  = self._style_risk_low
            detail = "Ningún índice de forma supera sus cortes. " + aviso

        elems.append(Paragraph(f"Riesgo morfométrico {risk.lower()}", style))
        elems.append(Spacer(1, 0.1*cm))
        elems.append(Paragraph(detail, self._style_body))
        elems.append(Paragraph(
            "Describe la forma del saco (índices AR, DNR, ondulación, elipticidad "
            "y cociente de tamaño); no es el riesgo de rotura a 5 años, que es el "
            "PHASES de su propia sección.",
            self._style_td_disclaimer,
        ))
        return elems

    _PHASES_POP  = {"other": "Otra población", "japan": "Japón", "finland": "Finlandia"}
    _PHASES_SITE = {"ica": "ACI (carótida interna)", "mca": "ACM (cerebral media)",
                    "aca_pcom_posterior": "ACA / ACoP / Posterior"}
    # P16: las franjas (corte en 2 y 7 %) son de la aplicación, no de Greving.
    _PHASES_BAND = {"low": "franja baja de la aplicación", "moderate": "franja moderada de la aplicación",
                    "high": "franja alta de la aplicación"}

    def _aviso_roto(self, escala: str) -> list:
        """P16: PHASES, ELAPSS y UIATS son para aneurismas no rotos. Si en
        Decisión está marcado como roto, la cifra se imprime (es lo que se
        calculó) pero con el aviso delante, no en una nota al pie."""
        if self._data.clinical.get("ruptured") is not True:
            return []
        return [Paragraph(
            f"<b>No aplica: el aneurisma está marcado como roto.</b> {escala} se hizo para "
            "aneurismas no rotos; la cifra de abajo no describe este caso.",
            self._style_risk_high)]

    def _section_phases(self) -> list:
        ph = self._data.phases
        if not ph:
            return []

        band  = str(ph.get("risk_band", "low"))
        pts   = ph.get("points", {}) or {}
        inp   = ph.get("inputs", {}) or {}
        style = {"high": self._style_risk_high, "moderate": self._style_risk_mod}.get(
            band, self._style_risk_low
        )

        elems = [Paragraph("PHASES — riesgo de rotura a 5 años", self._style_h2)] + self._aviso_roto("PHASES")
        # El mismo rótulo que la nota de Decisión (services/phases.py): el PDF
        # decía «PHASES 9 — 5.9 %» sin fuente, con la columna de riesgo corrida.
        elems.append(Paragraph(
            f"{phases_label(ph.get('total_score', 0), ph.get('risk_5yr_pct', 0.0))} · "
            f"{self._PHASES_BAND.get(band, band)}",
            style,
        ))
        elems.append(Spacer(1, 0.1*cm))

        # The inputs are printed next to their points so the score is auditable:
        # size auto-fills from the morphometry and can be re-measured later.
        rows = [
            ["Factor", "Valor introducido", "Pts"],
            ["Población (P)",      self._PHASES_POP.get(str(inp.get("population", "")), "—"),
             f"+{pts.get('population', 0)}"],
            ["Hipertensión (H)",   "Sí" if inp.get("hypertension") else "No",
             f"+{pts.get('hypertension', 0)}"],
            ["Edad (A)",           f"{inp.get('age_years', '—')} años",
             f"+{pts.get('age', 0)}"],
            ["Tamaño (S)",         f"{cifra(float(inp.get('size_mm', 0.0)))} mm",
             f"+{pts.get('size', 0)}"],
            ["HSA previa (E)",     "Sí" if inp.get("earlier_sah") else "No",
             f"+{pts.get('sah', 0)}"],
            ["Localización (S)",   self._PHASES_SITE.get(str(inp.get("site", "")), "—"),
             f"+{pts.get('site', 0)}"],
        ]
        tbl = Table(rows, colWidths=[5.5*cm, 8.4*cm, 4.0*cm])
        ts  = TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), self._BLUE_DARK),
            ("TEXTCOLOR",  (0, 0), (-1, 0), colors.white),
            ("FONTNAME",   (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE",   (0, 0), (-1, -1), 8),
            ("GRID",       (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ("VALIGN",     (0, 0), (-1, -1), "MIDDLE"),
            ("ALIGN",      (2, 0), (2, -1), "CENTER"),
            ("TOPPADDING", (0, 0), (-1, -1), 3),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ])
        for i in range(1, len(rows)):
            ts.add("BACKGROUND", (0, i), (-1, i),
                   colors.white if i % 2 else self._GREY_LIGHT)
        tbl.setStyle(ts)
        elems.append(tbl)
        elems.append(Spacer(1, 0.1*cm))
        elems.append(Paragraph(
            "(*) PHASES (Greving et al., <i>Lancet Neurology</i> 2014) estima el riesgo "
            "de rotura a 5 años de un aneurisma <b>no roto</b>; no es aplicable a un "
            "aneurisma ya roto ni sustituye el juicio clínico. Su capacidad para "
            "distinguir los aneurismas que se rompen de los que no es limitada en "
            "series externas a la de derivación (p. ej., una serie retrospectiva "
            "de un centro en 2025 en la que PHASES, ELAPSS y UIATS no discriminaron "
            "fiablemente): es una referencia poblacional, no una predicción para "
            "este paciente.",
            self._style_td_disclaimer,
        ))
        return elems

    _ELAPSS_LOC = {"ica_aca_acom": "ACI / ACA / AComA", "mca": "ACM",
                   "pcom_posterior": "AComP / circulación posterior"}
    _ELAPSS_POP = {"other": "Norteamérica, China o Europa (salvo Finlandia)",
                   "japan": "Japón", "finland": "Finlandia"}

    def _section_elapss(self) -> list:
        el = self._data.elapss
        if not el:
            return []
        pts = el.get("points", {}) or {}
        inp = el.get("inputs", {}) or {}
        elems = [Paragraph("ELAPSS — riesgo de crecimiento a 3 y 5 años", self._style_h2)] + self._aviso_roto("ELAPSS")
        elems.append(Paragraph(
            f"ELAPSS {el.get('total_score', 0)} (banda {el.get('score_band', '—')}) — "
            f"crecimiento {cifra(float(el.get('growth_3yr_pct', 0.0)))} % a 3 años · "
            f"{cifra(float(el.get('growth_5yr_pct', 0.0)))} % a 5 años",
            self._style_body,
        ))
        elems.append(Spacer(1, 0.1*cm))
        rows = [
            ["Factor", "Valor introducido", "Pts"],
            ["HSA previa (E)", "Sí" if inp.get("earlier_sah") else "No", f"+{pts.get('earlier_sah', 0)}"],
            ["Localización (L)", self._ELAPSS_LOC.get(str(inp.get("location", "")), "—"), f"+{pts.get('location', 0)}"],
            ["Edad (A)", f"{inp.get('age_years', '—')} años", f"+{pts.get('age', 0)}"],
            ["Población (P)", self._ELAPSS_POP.get(str(inp.get("population", "")), "—"), f"+{pts.get('population', 0)}"],
            ["Tamaño (S)", f"{cifra(float(inp.get('size_mm', 0.0)))} mm", f"+{pts.get('size', 0)}"],
            ["Forma (S)", "Irregular" if inp.get("irregular") else "Regular", f"+{pts.get('shape', 0)}"],
        ]
        tbl = Table(rows, colWidths=[5.5*cm, 8.4*cm, 4.0*cm])
        ts = TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), self._BLUE_DARK),
            ("TEXTCOLOR",  (0, 0), (-1, 0), colors.white),
            ("FONTNAME",   (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE",   (0, 0), (-1, -1), 8),
            ("GRID",       (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ("VALIGN",     (0, 0), (-1, -1), "MIDDLE"),
            ("ALIGN",      (2, 0), (2, -1), "CENTER"),
            ("TOPPADDING", (0, 0), (-1, -1), 3),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ])
        for i in range(1, len(rows)):
            ts.add("BACKGROUND", (0, i), (-1, i), colors.white if i % 2 else self._GREY_LIGHT)
        tbl.setStyle(ts)
        elems.append(tbl)
        elems.append(Spacer(1, 0.1*cm))
        elems.append(Paragraph(
            "(*) ELAPSS (Backes et al., <i>Neurology</i> 2017) estima el riesgo de "
            "<b>crecimiento</b> de un aneurisma no roto, no el de rotura: orienta cada "
            "cuánto repetir la imagen. Como PHASES, discrimina mal fuera de sus "
            "cohortes de derivación: es una referencia poblacional, no una predicción "
            "para este paciente.",
            self._style_td_disclaimer,
        ))
        return elems

    _UIATS_REC = {"repair": "a favor de TRATAR", "conservative": "a favor de VIGILAR",
                  "not_definitive": "no concluyente (diferencia de 2 puntos o menos)"}

    def _section_uiats(self) -> list:
        u = self._data.uiats
        if not u:
            return []
        elems = [Paragraph("UIATS — tratar frente a vigilar", self._style_h2)] + self._aviso_roto("UIATS")
        elems.append(Paragraph(
            f"Tratar {u.get('repair', 0)} · Vigilar {u.get('conservative', 0)} "
            f"(diferencia {u.get('difference', 0):+d}) — "
            f"{self._UIATS_REC.get(str(u.get('recommendation', '')), '—')}",
            self._style_body,
        ))
        elems.append(Spacer(1, 0.1*cm))
        rep = [f"{l} (+{p})" for l, p in u.get("repair_items", [])]
        con = [f"{l} (+{p})" for l, p in u.get("conservative_items", [])]
        n = max(len(rep), len(con), 1)
        rows = [["A favor de tratar", "A favor de vigilar"]]
        for i in range(n):
            rows.append([rep[i] if i < len(rep) else "", con[i] if i < len(con) else ""])
        tbl = Table(rows, colWidths=[8.95*cm, 8.95*cm])
        ts = TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), self._BLUE_DARK),
            ("TEXTCOLOR",  (0, 0), (-1, 0), colors.white),
            ("FONTNAME",   (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE",   (0, 0), (-1, -1), 8),
            ("GRID",       (0, 0), (-1, -1), 0.4, self._GREY_MED),
            ("VALIGN",     (0, 0), (-1, -1), "TOP"),
            ("TOPPADDING", (0, 0), (-1, -1), 3),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ])
        tbl.setStyle(ts)
        elems.append(tbl)
        elems.append(Spacer(1, 0.1*cm))
        elems.append(Paragraph(
            "(*) UIATS (Etminan et al., <i>Neurology</i> 2015) es un consenso de 69 "
            "especialistas, no un modelo ajustado a desenlaces: con 3 puntos o más de "
            "diferencia sugiere la columna mayor y, con menos, cualquiera de las dos "
            "puede defenderse. En series externas no discriminó de forma fiable. "
            "Ordena la conversación; no sustituye el juicio clínico.",
            self._style_td_disclaimer,
        ))
        return elems

    def _section_notes(self) -> list:
        notes = self._data.patient.notes.strip()
        if not notes:
            return []
        return [
            Paragraph("Notas / observaciones", self._style_h2),
            Paragraph(notes, self._style_body),
        ]

    def _section_footer(self) -> list:
        return [
            Spacer(1, 0.5*cm),
            HRFlowable(width="100%", thickness=0.5, color=self._GREY_MED),
            Spacer(1, 0.1*cm),
            Paragraph(
                "Este documento ha sido generado automáticamente por PROSPECTIVE y es de uso "
                "exclusivo para planificación quirúrgica preoperatoria. No sustituye al juicio "
                "clínico del especialista. Generado el "
                + _fecha_larga(datetime.now()) + ".",
                self._style_small,
            ),
        ]
