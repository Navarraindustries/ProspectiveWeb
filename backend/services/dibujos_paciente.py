"""Los dibujos de la hoja para el paciente: vectoriales y propios.

Dos familias: los objetos de casa a tamaño real (la lenteja junto al círculo
del aneurisma) y las tres viñetas del tratamiento (la arteria con su burbuja,
lo que se hace, y cómo queda). Los contornos van siempre en azul oscuro y lo
que importa cambia también de claridad, no solo de color: la hoja se imprime
muchas veces en blanco y negro.
"""
from __future__ import annotations

import math

from reportlab.lib import colors
from reportlab.lib.units import mm

# Los colores del informe completo (ReportGenerator.__init__), los mismos que
# usa el informe corto.
AZUL_OSCURO = colors.HexColor("#1f3a5f")
AZUL = colors.HexColor("#388bfd")
GRIS_CLARO = colors.HexColor("#f3f4f6")
GRIS = colors.HexColor("#d1d5db")
GRIS_TEXTO = colors.HexColor("#6b7280")
AMBAR = colors.HexColor("#b45309")


def aclarado(color, parte: float):
    """El mismo color mezclado con blanco (0 = igual, 1 = blanco)."""
    return colors.linearlyInterpolatedColor(color, colors.white, 0, 1, parte)


SANGRE = aclarado(AZUL, 0.72)
BURBUJA = aclarado(AMBAR, 0.30)
BURBUJA_CERRADA = colors.white


# ── Los objetos, a tamaño real ───────────────────────────────────────────── #

#: Tamaño típico de cada objeto, en mm (ancho, alto) tal como se dibuja.
TAMANO_MM = {
    "un grano de arroz": (6.4, 2.2),
    "una lenteja": (6.0, 6.0),
    "un guisante": (8.0, 8.0),
    "una aceituna": (18.0, 13.5),
    "una uva": (17.0, 24.0),
    "una nuez": (36.0, 30.0),
}


def dibujar_objeto(c, objeto: str, cx: float, cy: float) -> None:
    """La silueta del objeto centrada en (cx, cy), a tamaño real."""
    w, h = (v * mm for v in TAMANO_MM[objeto])
    c.saveState()
    c.translate(cx, cy)
    c.setFillColor(GRIS)
    c.setStrokeColor(AZUL_OSCURO)
    c.setLineWidth(0.9)
    c.setLineCap(1)
    if objeto == "un grano de arroz":
        c.rotate(20)
        c.roundRect(-w / 2, -h / 2, w, h, h / 2, fill=1, stroke=1)
    elif objeto == "una lenteja":
        c.ellipse(-w / 2, -h / 2, w / 2, h / 2, fill=1, stroke=1)
        # El canto: la lenteja vista de frente tiene un borde fino alrededor.
        c.setLineWidth(0.5)
        c.ellipse(-w * 0.36, -h * 0.36, w * 0.36, h * 0.36, fill=0, stroke=1)
    elif objeto == "un guisante":
        c.ellipse(-w / 2, -h / 2, w / 2, h / 2, fill=1, stroke=1)
        _brillo(c, w, h)
    elif objeto == "una aceituna":
        c.ellipse(-w / 2, -h / 2, w / 2, h / 2, fill=1, stroke=1)
        c.setFillColor(colors.white)
        c.ellipse(w * 0.20, -h * 0.15, w * 0.40, h * 0.15, fill=1, stroke=1)
        _brillo(c, w * 0.95, h)
    elif objeto == "una uva":
        cuerpo = h * 0.88
        c.setLineWidth(2.0)
        c.line(0, -h / 2 + cuerpo, w * 0.10, h / 2)
        c.setLineWidth(0.9)
        c.ellipse(-w / 2, -h / 2, w / 2, -h / 2 + cuerpo, fill=1, stroke=1)
        c.translate(0, -h / 2 + cuerpo / 2)
        _brillo(c, w, cuerpo)
    else:
        _nuez(c, w, h)
    c.restoreState()


def _brillo(c, w: float, h: float) -> None:
    """El reflejo blanco de arriba a la izquierda: da bulto sin degradados."""
    c.saveState()
    c.setStrokeColor(colors.white)
    c.setLineWidth(max(1.2, w * 0.05))
    c.setLineCap(1)
    c.arc(-w * 0.33, -h * 0.33, w * 0.33, h * 0.33, 115, 50)
    c.restoreState()


def _nuez(c, w: float, h: float) -> None:
    """De lado, con la costura tumbada y acabada en punta: de frente, con la
    costura en medio y las arrugas a los lados, parecía un cerebro."""
    c.saveState()
    cuerpo = w * 0.94
    c.ellipse(-cuerpo / 2, -h / 2, cuerpo / 2, h / 2, fill=1, stroke=1)
    borde = c.beginPath()
    borde.ellipse(-cuerpo / 2, -h / 2, cuerpo, h)
    c.saveState()
    c.clipPath(borde, stroke=0, fill=0)
    # Los surcos de la cáscara, a rayas cortas que siguen su curva.
    c.setLineWidth(0.8)
    for f, rayas in ((0.36, (14, 10, 40, 9, 22, 100)), (0.62, (20, 8, 26, 12, 12, 100)),
                     (0.85, (6, 9, 18, 8, 30, 100))):
        for lado in (1, -1):
            c.setDash(list(rayas), 0 if lado == 1 else 31)
            c.arc(-cuerpo / 2, -h / 2 * f, cuerpo / 2, h / 2 * f, 32 if lado == 1 else 212, 116)
    c.restoreState()
    # La costura: un cordón que sobresale por los dos extremos.
    p = c.beginPath()
    p.moveTo(-w * 0.5, 0)
    p.curveTo(-w * 0.44, h * 0.065, w * 0.40, h * 0.065, w * 0.44, h * 0.05)
    p.lineTo(w * 0.53, 0)
    p.lineTo(w * 0.44, -h * 0.05)
    p.curveTo(w * 0.40, -h * 0.065, -w * 0.44, -h * 0.065, -w * 0.5, 0)
    p.close()
    c.setFillColor(aclarado(GRIS_TEXTO, 0.45))
    c.drawPath(p, fill=1, stroke=1)
    c.restoreState()


# ── Las tres viñetas del tratamiento ─────────────────────────────────────── #

#: La viñeta se dibuja en estas unidades y se escala al hueco.
VINETA = (100.0, 72.0)
_CX, _CY, _R = 50.0, 52.0, 16.0   # la burbuja
_CUELLO = 33.0                    # la altura del cuello
_FLUJO = 17.0                     # por dónde va la sangre


def _arteria(c):
    """El contorno por dentro: el tubo, el cuello y la burbuja, de un trazo."""
    p = c.beginPath()
    p.moveTo(-6, 20)
    p.curveTo(8, 24.5, 20, 26, 32, 26)
    p.curveTo(39, 26, 42.5, 27.5, 42.5, _CUELLO)
    _contorno_burbuja(p)
    p.curveTo(57.5, 27.5, 61, 26, 68, 26)
    p.curveTo(80, 26, 92, 24.5, 106, 20)
    p.lineTo(106, 2)
    p.curveTo(80, 9.5, 20, 9.5, -6, 2)
    p.close()
    return p


def _contorno_burbuja(p) -> None:
    """Del lado izquierdo del cuello al derecho, por arriba."""
    p.curveTo(42.5, 37, 40.3, 38.6, 37.74, 41.7)
    p.arcTo(_CX - _R, _CY - _R, _CX + _R, _CY + _R, 220, -260)
    p.curveTo(59.7, 38.6, 57.5, 37, 57.5, _CUELLO)


def _burbuja(c):
    p = c.beginPath()
    p.moveTo(42.5, _CUELLO)
    _contorno_burbuja(p)
    p.curveTo(54, _CUELLO - 2.5, 46, _CUELLO - 2.5, 42.5, _CUELLO)
    p.close()
    return p


def _flecha(c, x0, y0, x1, y1, x2, y2, x3, y3, color=AZUL, grosor=2.2) -> None:
    """Una flecha que sigue una curva, con la punta en el final."""
    ang = math.atan2(y3 - y2, x3 - x2)
    largo, medio = grosor * 2.4, grosor * 1.35
    c.saveState()
    c.setStrokeColor(color)
    c.setFillColor(color)
    c.setLineWidth(grosor)
    c.setLineCap(1)
    # La línea acaba en la base de la punta, para que no asome por delante.
    bx, by = x3 - largo * 0.8 * math.cos(ang), y3 - largo * 0.8 * math.sin(ang)
    c.bezier(x0, y0, x1, y1, x2 - (x3 - bx), y2 - (y3 - by), bx, by)
    atras = (x3 - largo * math.cos(ang), y3 - largo * math.sin(ang))
    p = c.beginPath()
    p.moveTo(x3, y3)
    p.lineTo(atras[0] - medio * math.sin(ang), atras[1] + medio * math.cos(ang))
    p.lineTo(atras[0] + medio * math.sin(ang), atras[1] - medio * math.cos(ang))
    p.close()
    c.drawPath(p, fill=1, stroke=0)
    c.restoreState()


def flecha_recta(c, x0: float, x1: float, y: float, **kw) -> None:
    t = (x1 - x0) / 3
    _flecha(c, x0, y, x0 + t, y, x1 - t, y, x1, y, **kw)


def dibujar_vineta(c, estrategia: str, paso: int, x: float, y: float, ancho: float) -> None:
    """La viñeta `paso` (0 la burbuja, 1 el tratamiento, 2 cerrada) con la
    esquina de abajo a la izquierda en (x, y)."""
    k = ancho / VINETA[0]
    c.saveState()
    c.translate(x, y)
    c.scale(k, k)
    marco = c.beginPath()
    marco.roundRect(0, 0, *VINETA, 5)
    c.clipPath(marco, stroke=0, fill=0)
    c.setFillColor(GRIS_CLARO)
    c.rect(0, 0, *VINETA, fill=1, stroke=0)

    familia = {"stent_cl": "stent"}.get(estrategia, estrategia)
    if familia == "clips" and paso == 1:
        _rama_de_pinza(c, _MUELLE_ABIERTA, _PUNTA_DETRAS)
    c.setFillColor(SANGRE)
    c.drawPath(_arteria(c), fill=1, stroke=0)
    c.setFillColor(BURBUJA if paso < 2 else BURBUJA_CERRADA)
    c.drawPath(_burbuja(c), fill=1, stroke=0)
    if paso > 0:
        _DENTRO[familia](c, paso)
    c.setStrokeColor(AZUL_OSCURO)
    c.setLineWidth(1.4)
    c.setLineJoin(1)
    c.drawPath(_arteria(c), fill=0, stroke=1)
    if paso == 0:
        flecha_recta(c, 8, 29, _FLUJO)
        flecha_recta(c, 72, 93, _FLUJO)
        # La sangre que se mete en la burbuja.
        _flecha(c, 37, _FLUJO, 47, _FLUJO, 50, 28, 50, 56)
    elif familia == "stent" and paso == 2:
        # A los lados de la malla: por encima no se vería ni una cosa ni la otra.
        flecha_recta(c, 4, 20, _FLUJO)
        flecha_recta(c, 80, 96, _FLUJO)
    elif paso == 2:
        flecha_recta(c, 10, 91, _FLUJO)
    if familia == "clips" and paso > 0:
        _pinza(c, abierta=paso == 1)
    c.restoreState()


_METAL = aclarado(AZUL_OSCURO, 0.72)
#: La pinza abierta: dónde está el muelle y hasta dónde llega cada rama.
_MUELLE_ABIERTA, _PUNTA_DELANTE, _PUNTA_DETRAS = (72.0, 35.0), (35.0, 42.5), (35.0, 29.5)


def _metal(c, *tramos, grosor: float = 3.6) -> None:
    """Un alambre con contorno: primero todo el oscuro y encima el claro, para
    que los tramos que se tocan se vean de una pieza."""
    for color, g in ((AZUL_OSCURO, grosor), (_METAL, grosor - 1.7)):
        c.saveState()
        c.setStrokeColor(color)
        c.setLineWidth(g)
        c.setLineCap(1)
        for x0, y0, x1, y1 in tramos:
            c.line(x0, y0, x1, y1)
        c.restoreState()


def _rama_de_pinza(c, muelle, punta) -> None:
    _metal(c, (muelle[0] - 3, muelle[1], *punta))


def _pinza(c, abierta: bool) -> None:
    """La pinza en el cuello: abierta, una rama por delante y la otra por
    detrás (esa se pinta antes que la arteria); cerrada, las dos juntas."""
    if abierta:
        mx, my = _MUELLE_ABIERTA
        _rama_de_pinza(c, _MUELLE_ABIERTA, _PUNTA_DELANTE)
    else:
        mx, my = 72.0, _CUELLO
        _metal(c, (mx - 3, my - 1.6, 36, my - 1.2), (mx - 3, my + 1.6, 36, my + 1.2))
    # El muelle: la vuelta del alambre que la mantiene cerrada.
    for color, g in ((AZUL_OSCURO, 3.6), (_METAL, 1.9)):
        c.saveState()
        c.setStrokeColor(color)
        c.setLineWidth(g)
        c.circle(mx + 1.5, my, 4.2, fill=0, stroke=1)
        c.restoreState()


def _dentro_clips(c, paso: int) -> None:
    if paso == 1:
        flecha_recta(c, 10, 91, _FLUJO)


def _cateter(c, hasta: float) -> None:
    """El tubo fino por el que se llega, por dentro de la arteria."""
    for color, grosor in ((AZUL_OSCURO, 5.6), (colors.white, 3.2)):
        c.saveState()
        c.setStrokeColor(color)
        c.setLineWidth(grosor)
        c.bezier(-6, _FLUJO - 6, 8, _FLUJO - 1.5, 20, _FLUJO, hasta, _FLUJO)
        c.restoreState()


def _hilo(c, *curva) -> None:
    c.saveState()
    c.setStrokeColor(AZUL_OSCURO)
    c.setLineWidth(1.6)
    c.setLineCap(1)
    c.bezier(*curva)
    c.restoreState()


def _dentro_stent(c, paso: int) -> None:
    """La malla a lo ancho de la arteria, por delante de la boca de la burbuja."""
    x0, x1 = (30.0, 74.0) if paso == 1 else (25.0, 75.0)
    abre = 12.0 if paso == 1 else 0.0      # lo que tarda en abrirse al salir del tubo
    boca, pleno = (2.0 if abre else 7.6), 7.6
    p = c.beginPath()
    p.moveTo(x0, _FLUJO + boca)
    for x, y in ((x0 + abre, pleno), (x1, pleno), (x1, -pleno), (x0 + abre, -pleno), (x0, -boca)):
        p.lineTo(x, _FLUJO + y)
    p.close()
    c.saveState()
    c.setFillColor(colors.white)
    c.setStrokeColor(AZUL_OSCURO)
    c.drawPath(p, fill=1, stroke=0)
    c.saveState()
    c.clipPath(p, stroke=0, fill=0)
    c.setLineWidth(0.9)
    x = x0 - 20
    while x < x1 + 20:
        c.line(x, _FLUJO - pleno, x + 2 * pleno, _FLUJO + pleno)
        c.line(x, _FLUJO + pleno, x + 2 * pleno, _FLUJO - pleno)
        x += 5.2
    c.restoreState()
    c.setLineWidth(1.6)
    c.setLineJoin(1)
    c.drawPath(p, fill=0, stroke=1)
    c.restoreState()
    if paso == 1:
        _cateter(c, x0 + 1)


def _dentro_coils(c, paso: int) -> None:
    """El hilo hecho un ovillo: vueltas aplastadas, cada una girada."""
    c.saveState()
    c.translate(_CX, _CY)
    c.setStrokeColor(AZUL_OSCURO)
    c.setLineWidth(1.3)
    # A medio hacer, tres vueltas; hecho, el ovillo entero.
    giros, radio = ((15, 75, 135), 11.0) if paso == 1 else (range(0, 180, 30), 15.0)
    for giro in giros:
        c.saveState()
        c.rotate(giro)
        c.ellipse(-radio, -radio * 0.5, radio, radio * 0.5, fill=0, stroke=1)
        c.restoreState()
    c.restoreState()
    if paso == 1:
        _hilo(c, 38, _FLUJO, 50, _FLUJO, 50, 30, 50, 43)
        _cateter(c, 39)


def _cesta(c, rx: float, ry: float, cy: float) -> None:
    """La malla redonda que se abre dentro de la burbuja."""
    c.saveState()
    c.setFillColor(colors.white)
    c.setStrokeColor(AZUL_OSCURO)
    c.setLineWidth(1.6)
    c.ellipse(_CX - rx, cy - ry, _CX + rx, cy + ry, fill=1, stroke=1)
    borde = c.beginPath()
    borde.ellipse(_CX - rx, cy - ry, 2 * rx, 2 * ry)
    c.clipPath(borde, stroke=0, fill=0)
    c.setLineWidth(0.9)
    for f in (0.36, 0.72):
        c.ellipse(_CX - rx * f, cy - ry, _CX + rx * f, cy + ry, fill=0, stroke=1)
    c.line(_CX, cy - ry, _CX, cy + ry)
    for f in (-0.55, 0.0, 0.55):
        c.line(_CX - rx, cy + ry * f, _CX + rx, cy + ry * f)
    c.restoreState()


def _dentro_web(c, paso: int) -> None:
    if paso == 1:
        _cesta(c, 7.0, 9.5, 52.5)
        _hilo(c, 38, _FLUJO, 49, _FLUJO, 50, 28, 50, 44)
        _cateter(c, 39)
        return
    _cesta(c, 14.4, 14.0, 51.2)


_DENTRO = {"clips": _dentro_clips, "stent": _dentro_stent, "coils": _dentro_coils, "web": _dentro_web}
