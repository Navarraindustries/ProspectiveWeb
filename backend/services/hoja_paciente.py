"""Hoja para el paciente: una página A4 para explicarle su aneurisma.

La imprime el médico y se la lleva el paciente: habla de usted, con palabras de
la calle, y solo dice lo que la sesión tiene. Sin cifras de riesgo, sin
pronóstico y sin marcas. Lo que no consta (la localización, la medida, el plan)
no sale, y lo que la propia medida da por dudoso, tampoco: aquí no hay sitio
para un «provisional» que el paciente no sabría leer.

Los textos son funciones puras; los dibujos están en `dibujos_paciente`.
"""
from __future__ import annotations

import io
import logging
import math
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

from sqlalchemy.orm import Session

from services.numero import cifra

logger = logging.getLogger(__name__)

TITULO = "Su aneurisma, explicado"
PIE_FOTO = "Su arteria, reconstruida a partir de su escáner. La zona resaltada es el aneurisma."
QUE_ES = ("Es una zona débil en la pared de una arteria del cerebro que, con el tiempo, se ha "
          "abombado como una pequeña burbuja.")
A_TAMANO_REAL = "Dibujado a tamaño real. Imprima esta hoja al 100 %."
SIN_ESTRATEGIA = "Su médico le explicará las opciones y decidirán juntos."
PLAN_PREVISTO = "Es el plan previsto; su médico puede cambiarlo."
PIE = "Esta hoja le ayuda a entender, pero no sustituye la explicación de su médico."

#: Hasta qué tamaño se compara con cada objeto (mm, sin incluirlo).
_OBJETOS = ((4.0, "un grano de arroz"), (7.0, "una lenteja"), (10.0, "un guisante"),
            (15.0, "una aceituna"), (25.0, "una uva"), (math.inf, "una nuez"))

_MEDIA = "En la arteria cerebral media, que lleva sangre al lado de la cabeza."
_ANTERIOR = "En la parte delantera del cerebro, en la arteria cerebral anterior."
_CAROTIDA = "En la arteria carótida, la que sube por el cuello hasta el cerebro."
_POSTERIOR = "En la parte de atrás del cerebro."
#: Por región de la localización clínica (services/clinical_site.py). La
#: comunicante posterior no está a propósito: nace de la carótida pero las
#: escalas la cuentan como circulación posterior, y al paciente no se le da un
#: sitio dudoso.
_DONDE = {"mca": _MEDIA, "aca_acom": _ANTERIOR, "ica": _CAROTIDA, "basilar": _POSTERIOR,
          "basilar_tip": _POSTERIOR, "basilar_trunk": _POSTERIOR, "vertebral": _POSTERIOR}

_TUBITO = ("Por dentro de la arteria se colocará un tubito de malla que desvía la sangre y deja la "
           "burbuja fuera de su camino.")
_PLAN = {
    "clips": "El cirujano colocará una pinza muy pequeña en la base de la burbuja. Así la sangre "
             "deja de entrar y sigue su camino normal por la arteria.",
    "stent": _TUBITO,
    "stent_cl": _TUBITO,
    "coils": "Por dentro de la arteria se llenará la burbuja con unos hilos muy finos para que la "
             "sangre deje de entrar.",
    "web": "Por dentro de la arteria se colocará en la burbuja una malla pequeña que cierra su "
           "entrada.",
}
#: Lo que se lee debajo de cada viñeta.
_VINETAS = {
    "clips": ("Ahora", "Se coloca la pinza", "La burbuja, cerrada"),
    "stent": ("Ahora", "Se coloca el tubito", "La burbuja queda fuera"),
    "stent_cl": ("Ahora", "Se coloca el tubito", "La burbuja queda fuera"),
    "coils": ("Ahora", "Se llena la burbuja", "La burbuja, cerrada"),
    "web": ("Ahora", "Se coloca la malla", "La burbuja, cerrada"),
}


# ── Los textos ───────────────────────────────────────────────────────────── #

def _medible(mm: float | None) -> bool:
    return mm is not None and math.isfinite(mm) and mm > 0


def objeto_cotidiano(mm: float) -> str:
    """Con qué se compara. Va con una cifra decimal, que es como se lee la
    medida: 6,96 sale «7,0» en Morfometría y aquí es ya un guisante."""
    leido = float(Decimal(str(mm)).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))
    return next(nombre for tope, nombre in _OBJETOS if leido < tope)


def tamano_cotidiano(mm: float | None) -> str | None:
    """«Mide unos 5 mm, como una lenteja.»; None sin medida."""
    if not _medible(mm):
        return None
    entero = max(1, int(cifra(mm, 0)))
    cuanto = "alrededor de 1" if entero == 1 else f"unos {entero}"
    return f"Mide {cuanto} mm, como {objeto_cotidiano(mm)}."


def donde_esta(localizacion: str | None) -> str | None:
    """La localización clínica en palabras; None si no se eligió o no tiene texto.

    Sin el lado: la sesión no lo guarda, y no se deduce."""
    from services.clinical_site import _region
    return _DONDE.get(_region(localizacion))


def que_se_hara(estrategia: str | None) -> str:
    return _PLAN.get(estrategia or "", SIN_ESTRATEGIA)


def diametro_en_puntos(mm: float) -> float:
    """Milímetros sobre el papel, en puntos del PDF."""
    return mm * 72 / 25.4


# ── De la sesión a la hoja ───────────────────────────────────────────────── #

@dataclass
class HojaPaciente:
    paciente: str | None
    fecha: date
    donde: str | None = None
    diametro_mm: float | None = None
    estrategia: str | None = None
    #: La captura del visor (PNG), si el navegador la mandó.
    imagen_png: bytes | None = None


def _saco_inflado(ruta: Path) -> bool:
    """¿El saco aislado lleva ramas o ruido que alargan su Ø? Es el aviso de
    Morfometría, que no queda en el estado."""
    try:
        from services.sac_body import sac_body
        from services.segmentation import read_vtp
        cuerpo = sac_body(read_vtp(ruta))
    except Exception as exc:  # noqa: BLE001 — sin poder mirarlo, vale lo demás
        logger.warning("Hoja del paciente: saco sin revisar: %s", exc)
        return False
    return cuerpo is not None and cuerpo.inflated


def _diametro_fiable(session_id: str) -> float | None:
    """El Ø máximo, solo si la sesión lo da por bueno.

    El informe lo imprime también cuando es dudoso, con su advertencia al lado
    (el del parche detectado, el del saco con vaso padre); al paciente se le
    daría como cierto, así que no sale."""
    from services.sessions import read_state, session_subdir
    from services.validez_morfometria import validez

    def _f(clave: str) -> float:
        try:
            return float(read_state(session_id, clave, "") or 0.0)
        except ValueError:
            return 0.0

    mm = _f("morpho.max_diameter_mm")
    val = validez(session_id)
    if not _medible(mm) or not (val.volumen and val.cuello and val.fiable):
        return None
    if read_state(session_id, "morpho.sac_hit_crop", "") == "1":
        return None
    # La misma imposibilidad que avisa Morfometría: la boca no puede ser más
    # ancha que el saco; ese plano no cortó por el cuello.
    if _f("morpho.neck_mm") > mm * 1.02:
        return None
    saco = read_state(session_id, "morpho.sac_vtp_name", "")
    if saco:
        ruta = session_subdir(session_id, "meshes") / saco
        if ruta.exists() and _saco_inflado(ruta):
            return None
    return mm


def datos_hoja_paciente(session_id: str, db: Session, imagen_png: bytes | None = None,
                        fecha: date | None = None) -> HojaPaciente:
    """Lanza `ValueError` sin lesión confirmada o si la medida es de otra, como
    el informe corto. La recomendación no hace falta: la hoja no la lleva."""
    from routers.detect import clinical_site
    from routers.devices import stored_strategy
    from routers.ground_truth import _active
    from routers.treatment import stored_inputs
    from services.access import session_row
    from services.db_models import Patient
    from services.informe_corto import MEDIDA_DE_OTRA, _medida_de_la_confirmada

    fila = _active(db, session_id, None).first()
    if fila is None or fila.source == "no_lesion":
        raise ValueError("Falta confirmar la lesión: sin ella no hay hoja para el paciente.")
    if not _medida_de_la_confirmada(session_id, fila):
        raise ValueError(MEDIDA_DE_OTRA)

    ps = session_row(db, session_id)
    paciente = db.get(Patient, ps.patient_id) if ps is not None and ps.patient_id else None
    # La elegida en Morfometría; una sesión de antes solo la tiene en la decisión.
    entradas = stored_inputs(session_id)
    sitio = clinical_site(session_id) or (entradas.location if entradas is not None else None)
    return HojaPaciente(
        paciente=paciente.full_name if paciente is not None else None,
        fecha=fecha or datetime.now().date(),
        donde=donde_esta(sitio),
        diametro_mm=_diametro_fiable(session_id),
        estrategia=stored_strategy(session_id),
        imagen_png=imagen_png,
    )


# ── La página ────────────────────────────────────────────────────────────── #

_MARGEN = 20 * 72 / 25.4
#: Un círculo mayor no cabe con su objeto al lado: sale la frase sin el dibujo.
_MAX_DIBUJO_MM = 50.0
#: De más holgado a más apretado: (escala de la letra, alto máximo de la foto,
#: ancho de las viñetas, si se dibuja el tamaño). Se usa el primero que cabe en
#: la página. La letra nunca baja de 11,5 pt (12 × 0,96).
_AJUSTES = ((1.40, 250, 1.0, True), (1.30, 240, 1.0, True), (1.22, 235, 1.0, True),
            (1.16, 225, 1.0, True), (1.10, 215, 1.0, True), (1.05, 205, 1.0, True),
            (1.0, 200, 1.0, True), (1.0, 185, 1.0, True), (1.0, 165, 0.95, True),
            (0.96, 150, 0.88, True), (0.96, 130, 0.82, True), (0.96, 105, 0.78, True),
            (0.96, 95, 0.78, False))
_HUECO_MIN, _HUECO_MAX = 14.0, 52.0
_RENGLON_MIN, _RENGLON_MAX = 23.0, 78.0


def _foto(png: bytes | None):
    """La captura lista para pintar, o None si no se lee entera."""
    if not png:
        return None
    from PIL import Image
    from reportlab.lib.utils import ImageReader
    try:
        im = Image.open(io.BytesIO(png))
        im.load()
        return ImageReader(im.convert("RGB"))
    except Exception:  # noqa: BLE001 — una captura ilegible no tumba la hoja
        logger.warning("Hoja del paciente: captura ilegible, sale sin foto")
        return None


@dataclass
class _Bloque:
    """Un trozo de la página: lo que ocupa y cómo se pinta desde su borde de arriba."""
    alto: float
    pintar: Callable[[float], None]


class _Pagina:
    """Compone los bloques con una escala dada. Se mide todo antes de pintar:
    así la hoja es una sola página y reparte el blanco que sobra."""

    def __init__(self, c, d: HojaPaciente, foto, escala: float, alto_foto: float,
                 vinetas: float, con_dibujo: bool):
        from reportlab.lib.styles import ParagraphStyle
        from services import dibujos_paciente as dib

        self.c, self.d, self.foto, self.s = c, d, foto, escala
        self.alto_foto, self.vinetas = alto_foto, vinetas
        self.con_dibujo = con_dibujo and _medible(d.diametro_mm) and d.diametro_mm <= _MAX_DIBUJO_MM
        self.ancho = c._pagesize[0] - 2 * _MARGEN
        self.cuerpo = ParagraphStyle("Cuerpo", fontName="Helvetica", fontSize=12 * escala,
                                     leading=16.5 * escala)
        self.h2 = ParagraphStyle("H2", fontName="Helvetica-Bold", fontSize=14.5 * escala,
                                 leading=18 * escala, spaceAfter=3 * escala, textColor=dib.AZUL_OSCURO)
        self.grande = ParagraphStyle("Grande", parent=self.cuerpo, fontName="Helvetica-Bold",
                                     fontSize=14 * escala, leading=18 * escala, spaceAfter=3)
        self.chico = ParagraphStyle("Chico", parent=self.cuerpo, fontSize=10, leading=13,
                                    textColor=dib.GRIS_TEXTO)

    # ── Piezas ────────────────────────────────────────────────────────────── #

    def _texto(self, x: float, ancho: float, *piezas, aire: float = 0.0) -> _Bloque:
        """Párrafos en columna. Cada pieza, (texto, estilo); `aire` separa los
        apartados (delante de cada título que no sea el primero)."""
        from xml.sax.saxutils import escape

        from reportlab.platypus import Paragraph
        from services.report_generator import texto_pdf

        filas, alto = [], 0.0
        for i, (texto, estilo) in enumerate(piezas):
            p = Paragraph(escape(texto_pdf(texto)), estilo)
            _, h = p.wrap(ancho, 10_000)
            if i and estilo is self.h2:
                alto += aire
            filas.append((p, alto, h))
            alto += h + (estilo.spaceAfter if i < len(piezas) - 1 else 0)

        def pintar(arriba: float) -> None:
            for p, desde, h in filas:
                p.drawOn(self.c, x, arriba - desde - h)
        return _Bloque(alto, pintar)

    def _tarjeta(self, abajo: float, alto: float) -> None:
        """La caja gris con su barra azul, como la recomendación del informe corto."""
        from services import dibujos_paciente as dib
        c = self.c
        c.saveState()
        c.setFillColor(dib.GRIS_CLARO)
        c.rect(_MARGEN, abajo, self.ancho, alto, fill=1, stroke=0)
        c.setFillColor(dib.AZUL)
        c.rect(_MARGEN, abajo, 3, alto, fill=1, stroke=0)
        c.restoreState()

    # ── Bloques ───────────────────────────────────────────────────────────── #

    def cabecera(self) -> _Bloque:
        from reportlab.lib.styles import ParagraphStyle
        from services import dibujos_paciente as dib
        from services.report_generator import _MESES

        c, f = self.c, self.d.fecha
        fecha = f"{f.day} de {_MESES[f.month - 1]} de {f.year}"
        titulo = ParagraphStyle("T", fontName="Helvetica-Bold", fontSize=27, leading=32,
                                textColor=dib.AZUL_OSCURO)
        datos = ParagraphStyle("D", fontName="Helvetica", fontSize=12.5, leading=16,
                               textColor=dib.GRIS_TEXTO)
        nombre = ParagraphStyle("N", fontName="Helvetica-Bold", fontSize=12.5, leading=16)
        arriba = self._texto(_MARGEN, self.ancho, (TITULO, titulo))
        izquierda = self._texto(_MARGEN, self.ancho - 180,
                                (self.d.paciente, nombre) if self.d.paciente else (fecha, datos))

        def pintar(y: float) -> None:
            arriba.pintar(y)
            base = y - arriba.alto - 5
            izquierda.pintar(base)
            c.saveState()
            if self.d.paciente:
                c.setFont("Helvetica", 12.5)
                c.setFillColor(dib.GRIS_TEXTO)
                c.drawRightString(_MARGEN + self.ancho, base - 12.5, fecha)
            c.setStrokeColor(dib.AZUL)
            c.setLineWidth(1.8)
            linea = base - izquierda.alto - 9
            c.line(_MARGEN, linea, _MARGEN + self.ancho, linea)
            c.restoreState()
        return _Bloque(arriba.alto + 5 + izquierda.alto + 10, pintar)

    def lesion(self) -> _Bloque:
        """La foto con su pie y, al lado, qué es y dónde está."""
        piezas = [("Qué es un aneurisma", self.h2), (QUE_ES, self.cuerpo)]
        if self.d.donde:
            piezas += [("Dónde está el suyo", self.h2), (self.d.donde, self.cuerpo)]
        aire = 12 * self.s
        if self.foto is None:
            return self._texto(_MARGEN, self.ancho, *piezas, aire=aire)
        from services import dibujos_paciente as dib
        c = self.c
        w, h = self.foto.getSize()
        k = min(self.ancho * 0.53 / w, self.alto_foto / h)
        fw, fh = w * k, h * k
        # Una foto estrecha no estrecha su pie.
        col = max(fw, self.ancho * 0.33)
        fx = _MARGEN
        pie = self._texto(_MARGEN, col, (PIE_FOTO, self.chico))
        x2 = _MARGEN + col + 20
        texto = self._texto(x2, _MARGEN + self.ancho - x2, *piezas, aire=aire)
        alto = max(fh + 6 + pie.alto, texto.alto)

        def pintar(y: float) -> None:
            c.saveState()
            marco = c.beginPath()
            marco.roundRect(fx, y - fh, fw, fh, 7)
            c.clipPath(marco, stroke=0, fill=0)
            c.drawImage(self.foto, fx, y - fh, fw, fh)
            c.restoreState()
            pie.pintar(y - fh - 6)
            # El texto, centrado con la foto cuando es más corto que ella.
            texto.pintar(y - max(0.0, (fh - texto.alto) / 2))
        return _Bloque(alto, pintar)

    def tamano(self) -> _Bloque | None:
        frase = tamano_cotidiano(self.d.diametro_mm)
        if frase is None:
            return None
        from reportlab.pdfbase.pdfmetrics import stringWidth
        from services import dibujos_paciente as dib
        c, borde = self.c, 12.0
        piezas = [("Cuánto mide", self.h2), (frase, self.grande)]
        if not self.con_dibujo:
            texto = self._texto(_MARGEN + 16, self.ancho - 32, *piezas)

            def solo_texto(y: float) -> None:
                self._tarjeta(y - texto.alto - 2 * borde, texto.alto + 2 * borde)
                texto.pintar(y - borde)
            return _Bloque(texto.alto + 2 * borde, solo_texto)

        objeto = objeto_cotidiano(self.d.diametro_mm)
        diam = diametro_en_puntos(self.d.diametro_mm)
        ow, oh = (diametro_en_puntos(v) for v in dib.TAMANO_MM[objeto])
        rotulos = ("Su aneurisma", objeto[0].upper() + objeto[1:])
        anchos = [max(v, stringWidth(t, "Helvetica", 10)) for v, t in zip((diam, ow), rotulos)]
        dibujo_w, dibujo_h = sum(anchos) + 26, max(diam, oh, 26.0)
        x_dib = _MARGEN + self.ancho - 18 - dibujo_w
        col = x_dib - _MARGEN - 16 - 18
        # La frase, en una línea si se puede: que no se quede sola la última palabra.
        frase_estilo = self.grande.clone("Frase")
        largo = stringWidth(frase, self.grande.fontName, self.grande.fontSize)
        frase_estilo.fontSize = min(self.grande.fontSize, max(12.5, self.grande.fontSize * (col - 1) / largo))
        piezas[1] = (frase, frase_estilo)
        texto = self._texto(_MARGEN + 16, col, *piezas, (A_TAMANO_REAL, self.chico))
        alto_dib = dibujo_h + 18
        alto = max(texto.alto, alto_dib) + 2 * borde

        def pintar(y: float) -> None:
            self._tarjeta(y - alto, alto)
            texto.pintar(y - (alto - texto.alto) / 2)
            base = y - (alto - alto_dib) / 2 - dibujo_h      # bajo los dibujos
            cy = base + dibujo_h / 2
            c1 = x_dib + anchos[0] / 2
            c2 = x_dib + anchos[0] + 26 + anchos[1] / 2
            c.saveState()
            # Sin contorno: el borde de la tinta es el diámetro, ni un pelo más.
            c.setFillColor(dib.AMBAR)
            c.circle(c1, cy, diam / 2, fill=1, stroke=0)
            c.restoreState()
            dib.dibujar_objeto(c, objeto, c2, cy)
            c.saveState()
            c.setFont("Helvetica", 10)
            c.setFillColor(dib.AZUL_OSCURO)
            for x, t in zip((c1, c2), rotulos):
                c.drawCentredString(x, base - 15, t)
            c.restoreState()
        return _Bloque(alto, pintar)

    def plan(self) -> _Bloque:
        piezas = [("Qué se va a hacer", self.h2), (que_se_hara(self.d.estrategia), self.cuerpo)]
        texto = self._texto(_MARGEN, self.ancho, *piezas)
        if self.d.estrategia not in _VINETAS:
            return texto
        from services import dibujos_paciente as dib
        c = self.c
        ancho = (self.ancho - 2 * 24.0) / 3 * self.vinetas
        entre = (self.ancho - 3 * ancho) / 2
        vin_h = ancho * dib.VINETA[1] / dib.VINETA[0]
        nota = self._texto(_MARGEN, self.ancho, (PLAN_PREVISTO, self.cuerpo))
        alto = texto.alto + 10 + vin_h + 24 + nota.alto

        def pintar(y: float) -> None:
            texto.pintar(y)
            abajo = y - texto.alto - 10 - vin_h
            for i, rotulo in enumerate(_VINETAS[self.d.estrategia]):
                x = _MARGEN + i * (ancho + entre)
                dib.dibujar_vineta(c, self.d.estrategia, i, x, abajo, ancho)
                c.saveState()
                c.setFont("Helvetica-Bold", 10)
                c.setFillColor(dib.AZUL_OSCURO)
                c.drawCentredString(x + ancho / 2, abajo - 13, f"{i + 1}. {rotulo}")
                c.restoreState()
                if i:
                    dib.flecha_recta(c, x - entre / 2 - 7, x - entre / 2 + 7, abajo + vin_h / 2,
                                     color=dib.AZUL_OSCURO, grosor=2.4)
            nota.pintar(abajo - 24)
        return _Bloque(alto, pintar)

    def preguntas(self, renglon: float) -> _Bloque:
        from services import dibujos_paciente as dib
        c = self.c
        texto = self._texto(_MARGEN, self.ancho, ("Mis preguntas para el médico", self.h2))

        def pintar(y: float) -> None:
            texto.pintar(y)
            c.saveState()
            c.setStrokeColor(dib.aclarado(dib.GRIS_TEXTO, 0.25))
            c.setLineWidth(0.8)
            for i in range(1, 5):
                fila = y - texto.alto - i * renglon
                c.line(_MARGEN, fila, _MARGEN + self.ancho, fila)
            c.restoreState()
        return _Bloque(texto.alto + 4 * renglon, pintar)


def _pie(c) -> float:
    """El pie, al fondo de la página. Devuelve hasta dónde llega por arriba."""
    from services import dibujos_paciente as dib
    y = 34.0
    c.saveState()
    c.setFillColor(dib.AZUL_OSCURO)
    c.setFont("Helvetica-Bold", 11.5)
    c.drawCentredString(c._pagesize[0] / 2, y, PIE)
    c.restoreState()
    return y + 11.5


def pdf_hoja_paciente(d: HojaPaciente, out: Path) -> None:
    """La página, medida antes de pintarla: se elige la letra más grande con la
    que todo cabe, y el blanco que sobra se reparte entre los huecos y los
    renglones de las preguntas.

    Sin bandas hasta el borde como los informes: con ellas, muchas impresoras
    ofrecen «ajustar a la página», y el círculo dejaría de estar a tamaño real.
    """
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen.canvas import Canvas

    out.parent.mkdir(parents=True, exist_ok=True)
    c = Canvas(str(out), pagesize=A4, lang="es")
    c.setTitle(TITULO)
    c.setViewerPreference("PrintScaling", "None")
    foto = _foto(d.imagen_png)
    arriba, abajo = A4[1] - 44.0, _pie(c) + 22

    for ajuste in _AJUSTES:
        pag = _Pagina(c, d, foto, *ajuste)
        cabecera = pag.cabecera()
        bloques = [b for b in (pag.lesion(), pag.tamano(), pag.plan()) if b is not None]
        n = len(bloques) + 1                       # huecos: bajo la cabecera y entre bloques
        ocupado = (cabecera.alto + sum(b.alto for b in bloques)
                   + pag.preguntas(_RENGLON_MIN).alto + n * _HUECO_MIN)
        sobra = arriba - abajo - ocupado
        if sobra >= 0:
            break
    sobra = max(0.0, sobra)
    # Lo que sobra: mitad para separar y mitad para escribir con holgura.
    hueco = _HUECO_MIN + min(_HUECO_MAX - _HUECO_MIN, sobra / 2 / n)
    renglon = _RENGLON_MIN + min(_RENGLON_MAX - _RENGLON_MIN,
                                 (sobra - n * (hueco - _HUECO_MIN)) / 4)

    y = arriba
    for bloque in (cabecera, *bloques):
        bloque.pintar(y)
        y -= bloque.alto + hueco
    pag.preguntas(renglon).pintar(y)
    c.showPage()
    c.save()
