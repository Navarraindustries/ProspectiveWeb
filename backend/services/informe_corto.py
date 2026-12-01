"""Informe corto de la vía rápida de urgencia: una página A4.

Lleva lo que hace falta para decidir en el momento (paciente, estudio, lesión
confirmada, cuatro medidas con su margen, datos clínicos y la recomendación con
sus motivos) y nada más. Sin cifras de riesgo ni puntuaciones del motor: la
recomendación y por qué. Las medidas, la decisión y el margen son los del flujo
completo (`stored_decision`, `margen_morfometria`); aquí solo se componen.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy.orm import Session

from services.numero import cifra
from services.treatment import ETIQUETA_RECOMENDACION

PIE = "Ayuda a la decisión. No sustituye el juicio clínico."
SIN_PACIENTE = "Paciente sin identificar"
DETALLE_EN_COMPLETO = "Detalle de los motivos en el informe completo."

_MODALIDAD = {"CT": "TC", "MR": "RM", "XA": "Angiografía"}
_ROMANO = {1: "I", 2: "II", 3: "III", 4: "IV", 5: "V"}
_DECISION_EQUIPO = {"clipaje": "Clipaje", "endovascular": "Endovascular",
                    "vigilar": "Vigilar", "otra": "Otra"}
#: Lo que no puede salir en este informe: cifras de riesgo ni del motor.
_PROHIBIDO = ("%", "PHASES", "puntos")


@dataclass
class InformeCorto:
    paciente: str
    fecha: datetime
    estudio: str
    calidad: str | None
    localizacion: str
    confirmada_por: str
    medidas: list[tuple[str, str]]
    clinica: list[str]
    recomendacion: str
    motivos: list[str] = field(default_factory=list)
    decision_equipo: str | None = None


def _permitido(texto: str) -> bool:
    return not any(p in texto for p in _PROHIBIDO)


def _con_margen(valor: float | None, margen: float | None, decimales: int, unidad: str = "") -> str:
    """«8,2 ± 0,3 mm»; sin valor medido, «No medido»; sin vóxel, la cifra sola."""
    if valor is None or not valor > 0:
        return "No medido"
    txt = cifra(valor, decimales)
    if margen:
        txt += f" ± {cifra(margen, decimales)}"
    return f"{txt} {unidad}".strip()


def _medidas(session_id: str) -> list[tuple[str, str]]:
    from services.margen_medida import margen_morfometria
    from services.resolucion import lado_malla_mm
    from services.sessions import read_state
    from services.validez_morfometria import validez

    def _f(clave: str) -> float:
        try:
            return float(read_state(session_id, clave, "") or 0.0)
        except ValueError:
            return 0.0

    val = validez(session_id)
    maximo, cuello = _f("morpho.max_diameter_mm"), _f("morpho.neck_mm")
    dnr, ar = _f("morpho.dnr"), _f("morpho.ar")
    if not val.cuello:
        cuello = dnr = ar = 0.0
    # El ancho de la cúpula no se guarda: es DNR × cuello (services/morphometrics.py).
    m = margen_morfometria(
        lado_malla_mm(session_id),
        volume_valid=val.volumen, neck_valid=val.cuello,
        surface_area_mm2=_f("morpho.surface_area_mm2"), eq_sphere_diam_mm=0.0,
        dome_width_mm=dnr * cuello, neck_mm=cuello,
        dome_height_mm=_f("morpho.dome_height_mm"), dnr=dnr, ar=ar,
    ) or {}
    lineal = m.get("lineal_mm")
    return [
        ("Ø máximo", _con_margen(maximo, lineal, 1, "mm")),
        ("Cuello", _con_margen(cuello, lineal, 1, "mm")),
        ("DNR", _con_margen(dnr, m.get("dnr"), 2)),
        ("AR", _con_margen(ar, m.get("ar"), 2)),
    ]


def _estudio_y_calidad(session_id: str) -> tuple[str, str | None]:
    from services.report_generator import _NIVEL_CALIDAD, _calidad
    from services.sessions import read_state

    modalidad = (read_state(session_id, "dicom.modality", "") or "").upper()
    partes = [_MODALIDAD.get(modalidad, modalidad or "Modalidad sin indicar")]
    cal = _calidad(session_id)
    grosor = (cal or {}).get("grosor_corte_mm")
    if not grosor:
        try:
            grosor = float(read_state(session_id, "dicom.spacing_z", "") or 0.0) or None
        except ValueError:
            grosor = None
    if grosor:
        partes.append(f"cortes de {cifra(grosor, 1)} mm")
    nivel = _NIVEL_CALIDAD.get((cal or {}).get("nivel", ""))
    return " · ".join(partes), (nivel if nivel else None)


def _clinica(entradas) -> list[str]:
    if entradas is None:
        return []
    out = ["Roto" if entradas.is_ruptured else "No roto"]
    if entradas.is_ruptured:
        if entradas.wfns_grade:
            out.append(f"WFNS {_ROMANO.get(entradas.wfns_grade, entradas.wfns_grade)}")
        if entradas.fisher_grade:
            out.append(f"Fisher {entradas.fisher_grade}")
    if entradas.patient_age:
        out.append(f"{entradas.patient_age} años")
    return out


def _motivos(dec) -> list[str]:
    """Los factores que empujan hacia lo recomendado (todos los que votan si es
    una discusión o una vigilancia). Cada uno lleva su nombre; la razón de una
    línea solo si no trae cifras de riesgo. Si alguna se omite, una última
    línea remite al informe completo."""
    empuja = {"clip": "clip", "endo": "endo"}.get(dec.recommendation_key)
    out, omitido = [], False
    for f in dec.factors:
        if not f.votes or f.direction == "neutral":
            continue
        if empuja and f.direction != empuja:
            continue
        if not _permitido(f.name):
            omitido = True
            continue
        if f.detail and not _permitido(f.detail):
            omitido = True
            out.append(f.name)
        else:
            out.append(f"{f.name}: {f.detail}".strip(": "))
    out = out[:6]
    if omitido:
        out.append(DETALLE_EN_COMPLETO)
    return out


def _quien_confirmo(db: Session, fila) -> str:
    from services.db_models import User
    u = db.get(User, fila.created_by) if fila.created_by else None
    return (u.full_name or u.username) if u else "—"


def datos_informe_corto(session_id: str, db: Session) -> InformeCorto:
    """Lanza `ValueError` si no hay lesión confirmada vigente o no hay decisión."""
    from routers.ground_truth import _active
    from routers.treatment import stored_decision, stored_inputs
    from services.access import session_row
    from services.db_models import Patient

    fila = _active(db, session_id, None).first()
    if fila is None or fila.source == "no_lesion":
        raise ValueError("Falta confirmar la lesión: sin ella no hay informe.")
    dec = stored_decision(session_id)
    if dec is None:
        raise ValueError("Falta la recomendación: sin ella no hay informe.")
    entradas = stored_inputs(session_id)

    ps = session_row(db, session_id)
    paciente = db.get(Patient, ps.patient_id) if ps is not None and ps.patient_id else None
    estudio, calidad = _estudio_y_calidad(session_id)
    equipo = dec.team
    decision_equipo = None
    if equipo is not None and equipo.team_decision in _DECISION_EQUIPO:
        decision_equipo = _DECISION_EQUIPO[equipo.team_decision]
        if equipo.team_decision == "otra" and equipo.other_text:
            decision_equipo += f": {equipo.other_text}"
        if equipo.decided_by:
            decision_equipo += f" ({equipo.decided_by})"
    # El titular es siempre la etiqueta sin cifras de la vía, nunca la clave ni
    # el texto del motor (que puede llevar cifras).
    recomendacion = ETIQUETA_RECOMENDACION.get(dec.recommendation_key, "Discusión multidisciplinaria")
    return InformeCorto(
        paciente=paciente.full_name if paciente is not None else SIN_PACIENTE,
        fecha=datetime.now(timezone.utc),
        estudio=estudio, calidad=calidad,
        localizacion=entradas.location if entradas is not None else "Desconocida / No especificada",
        confirmada_por=_quien_confirmo(db, fila),
        medidas=_medidas(session_id),
        clinica=_clinica(entradas),
        recomendacion=recomendacion,
        motivos=_motivos(dec),
        decision_equipo=decision_equipo,
    )


def pdf_informe_corto(d: InformeCorto, out: Path) -> None:
    """Una página A4 con ReportLab."""
    from xml.sax.saxutils import escape

    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import cm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    from services.report_generator import _fecha_larga, texto_pdf

    base = getSampleStyleSheet()["Normal"]
    normal = ParagraphStyle("c", parent=base, fontSize=10.5, leading=14)
    titulo = ParagraphStyle("t", parent=normal, fontName="Helvetica-Bold", fontSize=18, leading=22)
    sec = ParagraphStyle("s", parent=normal, fontName="Helvetica-Bold", fontSize=11,
                         textColor=colors.HexColor("#555555"), spaceBefore=10, spaceAfter=3)
    rec = ParagraphStyle("r", parent=normal, fontName="Helvetica-Bold", fontSize=15, leading=19)
    pie = ParagraphStyle("p", parent=normal, fontSize=9, textColor=colors.HexColor("#666666"))

    def P(txt, st=normal):
        return Paragraph(escape(texto_pdf(str(txt))), st)

    story = [
        P("Informe corto de urgencia", titulo),
        P(f"{d.paciente} · {_fecha_larga(d.fecha.astimezone().replace(tzinfo=None))}"),
        P("Estudio", sec),
        P(d.estudio + (f" · calidad {d.calidad.lower()}" if d.calidad else "")),
        P("Lesión", sec),
        P(f"Localización: {d.localizacion}"),
        P(f"Confirmada por: {d.confirmada_por}"),
        P("Medidas", sec),
    ]
    tabla = Table([[P(k), P(v)] for k, v in d.medidas], colWidths=[4 * cm, 8 * cm])
    tabla.setStyle(TableStyle([("LINEBELOW", (0, 0), (-1, -1), 0.3, colors.HexColor("#cccccc")),
                               ("VALIGN", (0, 0), (-1, -1), "MIDDLE")]))
    story.append(tabla)
    if d.clinica:
        story += [P("Datos clínicos", sec), P(" · ".join(d.clinica))]
    story += [P("Recomendación", sec), P(d.recomendacion, rec)]
    if d.motivos:
        story += [Spacer(1, 4), P("Motivos", sec)]
        story += [P(f"• {m}") for m in d.motivos]
    if d.decision_equipo:
        story += [P("Decisión del equipo", sec), P(d.decision_equipo)]
    story += [Spacer(1, 16), P(PIE, pie)]

    out.parent.mkdir(parents=True, exist_ok=True)
    SimpleDocTemplate(str(out), pagesize=A4, leftMargin=2 * cm, rightMargin=2 * cm,
                      topMargin=2 * cm, bottomMargin=2 * cm,
                      title="Informe corto de urgencia").build(story)
