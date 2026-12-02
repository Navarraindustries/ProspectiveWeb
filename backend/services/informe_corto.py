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
from services.treatment import DETALLE_EN_COMPLETO, ETIQUETA_RECOMENDACION, motivos_de

PIE = "Ayuda a la decisión. No sustituye el juicio clínico."
SIN_PACIENTE = "Paciente sin identificar"

_MODALIDAD = {"CT": "TC", "MR": "RM", "XA": "Angiografía"}
_ROMANO = {1: "I", 2: "II", 3: "III", 4: "IV", 5: "V"}
_DECISION_EQUIPO = {"clipaje": "Clipaje", "endovascular": "Endovascular",
                    "vigilar": "Vigilar", "otra": "Otra"}

#: Clave del estado donde el primer guardado de una urgencia apunta su referencia.
REF_KEY = "urgencia.ref"


def referencia(guardada: str | None, id_de_la_fila: str) -> str:
    """Lo que une el papel con la pantalla y la lista: la referencia que apuntó
    el primer guardado (viaja en el snapshot, así que «Abrir» no la cambia);
    sin ella (una sesión de antes, o una normal), los 8 primeros caracteres del
    id de su fila guardada, que es el que ya imprimía el informe."""
    return (guardada or "").strip() or id_de_la_fila[:8]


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
    #: La referencia de la sesión (`referencia`): lo que une el papel con la pantalla.
    referencia: str = ""
    #: Es una urgencia (vía rápida): solo entonces lleva la etiqueta y la apertura.
    urgencia: bool = False
    #: Cuándo se abrió la urgencia (hora local del servidor); None si no consta.
    abierta: datetime | None = None
    #: Lo que la decisión echó en falta (nombres, sin cifras).
    faltan: list[str] = field(default_factory=list)
    #: La captura del visor (PNG), si el navegador la mandó.
    imagen_png: bytes | None = None
    #: Las horas ya formateadas por el navegador («30/11 23:48»), las mismas que
    #: ve en la etiqueta y la lista; sin ellas se usa la hora local del servidor.
    hora_abierta: str | None = None
    hora_generada: str | None = None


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


def _quien_confirmo(db: Session, fila) -> str:
    from services.db_models import User
    u = db.get(User, fila.created_by) if fila.created_by else None
    return (u.full_name or u.username) if u else "—"


#: El candidato medido no es el confirmado (se cambió la confirmación después de medir).
MEDIDA_DE_OTRA = "La medida no corresponde a la lesión confirmada: vuelve a medir."


def _medida_de_la_confirmada(session_id: str, fila) -> bool:
    """¿Las medidas guardadas son las del candidato confirmado?

    GET /morphometry apunta en `detect.selected_candidate` el candidato que
    midió (`cand-00N`); la confirmación dice cuál es la lesión. Solo se compara
    cuando hay las dos cosas y una medida: sin medida el informe dice «No
    medido», y una marca a mano que no coincide con ningún candidato no
    nombra ninguno."""
    from routers.ground_truth import _confirmed_id
    from services.sessions import read_state

    confirmado = _confirmed_id(fila)
    medido = read_state(session_id, "detect.selected_candidate", "") or ""
    hay_medida = bool(read_state(session_id, "morpho.max_diameter_mm", ""))
    if not (confirmado and medido and hay_medida):
        return True
    return confirmado == medido


def _apertura(session_id: str, ps) -> datetime | None:
    """Cuándo se abrió la urgencia, en hora local del servidor (la de la cabecera
    del informe completo): la que apuntó el primer guardado; sin ella, la de ese
    primer guardado; sin fila guardada, no consta."""
    from services.report_generator import _hora_local
    from services.sessions import read_state

    raw = read_state(session_id, "urgencia.abierta_en", "") or ""
    try:
        if raw:
            return _hora_local(datetime.fromisoformat(raw))
    except ValueError:
        pass
    return _hora_local(ps.created_at) if ps is not None and ps.created_at else None


def datos_informe_corto(session_id: str, db: Session, imagen_png: bytes | None = None,
                        hora_abierta: str | None = None, hora_generada: str | None = None) -> InformeCorto:
    """Lanza `ValueError` si no hay lesión confirmada vigente, si la medida es
    de otro candidato o si no hay decisión. `imagen_png` es la captura del visor."""
    from routers.ground_truth import _active
    from routers.treatment import stored_decision, stored_inputs
    from services.access import session_row
    from services.db_models import Patient

    fila = _active(db, session_id, None).first()
    if fila is None or fila.source == "no_lesion":
        raise ValueError("Falta confirmar la lesión: sin ella no hay informe.")
    if not _medida_de_la_confirmada(session_id, fila):
        raise ValueError(MEDIDA_DE_OTRA)
    dec = stored_decision(session_id)
    if dec is None:
        raise ValueError("Falta la recomendación: sin ella no hay informe.")
    entradas = stored_inputs(session_id)

    from services.sessions import read_state

    ps = session_row(db, session_id)
    urgencia = bool(ps is not None and ps.urgencia)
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
        motivos=motivos_de(dec),
        decision_equipo=decision_equipo,
        referencia=referencia(read_state(session_id, REF_KEY, ""),
                              ps.session_id if ps is not None else session_id),
        urgencia=urgencia,
        # Una sesión normal no se «abre» como urgencia: sin apertura ni su hora.
        abierta=_apertura(session_id, ps) if urgencia else None,
        faltan=list(dec.missing_inputs),
        imagen_png=imagen_png,
        hora_abierta=((hora_abierta or "").strip() or None) if urgencia else None,
        hora_generada=(hora_generada or "").strip() or None,
    )


#: Lo que falta porque no se marcó el cuello, con el mismo texto que la
#: pantalla (`PantallaUnica`: «No medido» arriba y la nota debajo). El DNR y el
#: AR decían «Sin cuello», que se leía «aneurisma sin cuello».
NO_MEDIDO_REMITE = "No medido: márcalo en el flujo completo"
NECESITA_CUELLO_REMITE = "No medido: necesita el cuello"
_REMITE = {"Cuello": NO_MEDIDO_REMITE, "DNR": NECESITA_CUELLO_REMITE, "AR": NECESITA_CUELLO_REMITE}


def enumerar(piezas: list[str]) -> str:
    """«a, b y c», como la pantalla (`textoDatosIncompletos`)."""
    if len(piezas) <= 1:
        return "".join(piezas)
    return f"{', '.join(piezas[:-1])} y {piezas[-1]}"


def _imagen(png: bytes, ancho_max, alto_max, hueco_min=0, reserva=0):
    """La captura como flowable que se encoge a lo que de verdad queda en la
    página (menos `reserva`, para lo que va debajo), sin deformarla y sin pasar
    de `ancho_max` x `alto_max`. Si queda menos de `hueco_min`, no se pinta.
    None si no es un PNG legible."""
    import io

    from reportlab.lib.utils import ImageReader
    from reportlab.platypus import Flowable

    try:
        lector = ImageReader(io.BytesIO(png))
        w, h = lector.getSize()
        if not (w > 0 and h > 0):
            return None
    except Exception:  # noqa: BLE001 — una captura ilegible no tumba el informe
        return None

    class _Captura(Flowable):
        def __init__(self) -> None:
            super().__init__()
            self._w = self._h = 0.0

        def wrap(self, disp_w, disp_h):
            alto = min(alto_max, disp_h - reserva)
            if alto < hueco_min:
                self._w = self._h = 0.0
            else:
                k = min(min(ancho_max, disp_w) / w, alto / h)
                self._w, self._h = w * k, h * k
            return self._w, self._h

        def draw(self) -> None:
            if self._h > 0:
                self.canv.drawImage(lector, 0, 0, self._w, self._h)

    cap = _Captura()
    cap.hAlign = "CENTER"
    return cap


def pdf_informe_corto(d: InformeCorto, out: Path) -> None:
    """Una página A4 con ReportLab, con la cabecera, los colores y los tipos del
    informe completo (`ReportGenerator`). La captura del visor, si hay, ocupa
    como mucho media página."""
    from xml.sax.saxutils import escape

    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import cm
    from reportlab.platypus import (
        HRFlowable, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle,
    )

    from services.report_generator import _hora_local, texto_pdf

    # Los colores del informe completo (ReportGenerator.__init__).
    azul_oscuro = colors.HexColor("#1f3a5f")
    azul = colors.HexColor("#388bfd")
    gris_claro = colors.HexColor("#f3f4f6")
    gris = colors.HexColor("#d1d5db")
    ambar = colors.HexColor("#b45309")

    base = getSampleStyleSheet()["Normal"]
    normal = ParagraphStyle("ProspBody", parent=base, fontSize=9.5, leading=13, spaceAfter=2)
    chico = ParagraphStyle("ProspSmall", parent=base, fontSize=7.5, leading=11,
                           textColor=colors.HexColor("#6b7280"))
    h1 = ParagraphStyle("ProspH1", parent=base, fontName="Helvetica-Bold", fontSize=18, leading=22,
                        textColor=azul_oscuro, spaceAfter=4)
    h2 = ParagraphStyle("ProspH2", parent=base, fontName="Helvetica-Bold", fontSize=12,
                        textColor=azul_oscuro, spaceBefore=8, spaceAfter=3)
    rec = ParagraphStyle("ProspRec", parent=base, fontName="Helvetica-Bold", fontSize=15,
                         leading=19, textColor=azul_oscuro)
    aviso = ParagraphStyle("ProspAviso", parent=normal, fontSize=8.5, leading=11, textColor=ambar)

    def P(txt, st=normal):
        return Paragraph(escape(texto_pdf(str(txt))), st)

    # Las horas, como las ve la persona en pantalla (formateadas por el navegador);
    # sin ellas, la hora local del servidor.
    generado = d.hora_generada or _hora_local(
        d.fecha.astimezone(timezone.utc).replace(tzinfo=None)).strftime("%d/%m %H:%M")
    # La etiqueta de urgencia y la apertura, solo en una urgencia: una sesión
    # normal (el informe corto desde el informe completo) dice «Sesión».
    titulo = "Informe corto de urgencia" if d.urgencia else "Informe corto"
    if d.urgencia:
        abierta = d.hora_abierta or (f"{d.abierta:%d/%m %H:%M}" if d.abierta else None)
        ident = f"Urgencia {abierta} · ref {d.referencia}" if abierta else f"Urgencia · ref {d.referencia}"
        horas = f"Abierta: {abierta or 'sin registrar'} · Generado: {generado}"
    else:
        ident, horas = f"Sesión · ref {d.referencia}", f"Generado: {generado}"

    story = [
        Spacer(1, 0.2 * cm),
        P(titulo, h1),
        P(ident, normal),
        P(horas, chico),
        HRFlowable(width="100%", thickness=1.5, color=azul, spaceBefore=3, spaceAfter=4),
        P(d.paciente, normal),
        P("Estudio", h2),
        P(d.estudio + (f" · calidad {d.calidad.lower()}" if d.calidad else "")),
        P("Lesión", h2),
        P(f"Localización: {d.localizacion}"),
        P(f"Confirmada por: {d.confirmada_por}"),
        P("Medidas", h2),
    ]
    filas = [[P(k), P(_REMITE[k] if v == "No medido" and k in _REMITE else v)]
             for k, v in d.medidas]
    tabla = Table(filas, colWidths=[4 * cm, 10 * cm])
    tabla.setStyle(TableStyle([("LINEBELOW", (0, 0), (-1, -1), 0.3, gris),
                               ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                               ("TOPPADDING", (0, 0), (-1, -1), 2),
                               ("BOTTOMPADDING", (0, 0), (-1, -1), 2)]))
    tabla.hAlign = "LEFT"
    story.append(tabla)
    if d.clinica:
        story += [P("Datos clínicos", h2), P(" · ".join(d.clinica))]
    if d.faltan:
        story += [Spacer(1, 3), P("Datos incompletos: " + enumerar(d.faltan)
                                  + ". La recomendación se calcula con lo que consta.", aviso)]
    # La recomendación, en caja: lo primero que se lee de un vistazo.
    caja = Table([[P(d.recomendacion, rec)]], colWidths=[17 * cm])
    caja.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), gris_claro),
                              ("LINEBEFORE", (0, 0), (0, -1), 3, azul),
                              ("LEFTPADDING", (0, 0), (-1, -1), 8),
                              ("TOPPADDING", (0, 0), (-1, -1), 5),
                              ("BOTTOMPADDING", (0, 0), (-1, -1), 5)]))
    story += [P("Recomendación", h2), caja]
    if d.motivos:
        story += [P("Motivos", h2)]
        story += [P(f"• {m}") for m in d.motivos]
    if d.decision_equipo:
        story += [P("Decisión del equipo", h2), P(d.decision_equipo)]
    if d.imagen_png:
        # Tope: media página; en la práctica, lo que de verdad queda en la hoja.
        img = _imagen(d.imagen_png, 17 * cm, 7.5 * cm, hueco_min=3.5 * cm, reserva=1.4 * cm)
        if img is not None:
            story += [Spacer(1, 6), img]
    story += [Spacer(1, 6), P(PIE, chico)]

    def plantilla(canvas, doc):
        """Las bandas del informe completo: cabecera y pie en azul oscuro."""
        canvas.saveState()
        w, h = A4
        canvas.setFillColor(azul_oscuro)
        canvas.rect(0, h - 1.4 * cm, w, 1.4 * cm, fill=1, stroke=0)
        canvas.setFillColor(colors.white)
        canvas.setFont("Helvetica-Bold", 9)
        canvas.drawString(2 * cm, h - 0.9 * cm, f"PROSPECTIVE  |  {titulo}")
        canvas.setFont("Helvetica", 8)
        canvas.drawRightString(w - 2 * cm, h - 0.9 * cm, f"ref {d.referencia}")
        canvas.setFillColor(azul_oscuro)
        canvas.rect(0, 0, w, 1.0 * cm, fill=1, stroke=0)
        canvas.setFillColor(colors.white)
        canvas.setFont("Helvetica", 7)
        canvas.drawRightString(w - 2 * cm, 0.35 * cm, "CONFIDENCIAL — USO CLÍNICO")
        canvas.restoreState()

    out.parent.mkdir(parents=True, exist_ok=True)
    SimpleDocTemplate(str(out), pagesize=A4, leftMargin=2 * cm, rightMargin=2 * cm,
                      topMargin=2.2 * cm, bottomMargin=1.6 * cm,
                      title=titulo).build(
        story, onFirstPage=plantilla, onLaterPages=plantilla)
