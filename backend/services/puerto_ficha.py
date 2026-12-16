"""Ficha dimensional del puerto tubular: una página en PDF, solo cifras (y, con
más de cuatro vasos atravesados, la lista entera en las páginas siguientes).

Es lo que se enseña o se manda a quien deba conocer las dimensiones del puerto
(un colega, quien estudie el diseño), no un plano para fabricar. Por eso no
lleva nada del paciente: ni nombre, ni historia, ni fecha de nacimiento. El
código de caso (`PT-<sesión>-r<revisión>`) es el único hilo hacia la copia
interna.

Tampoco lleva veredicto: da la separación a los vasos como medida y dice lo que
esa medida no garantiza. Los números van con coma decimal y una cifra.

Si el plan lleva un modelo del puerto que está en el catálogo, una fila más de
la tabla de medidas lo nombra con su giro, y el título también (como versión
provisional: los modelos del catálogo no son aún la última versión del
dispositivo). Las medidas no cambian con él: son las del cilindro.
"""
from __future__ import annotations

import logging
from datetime import datetime
from pathlib import Path
from xml.sax.saxutils import escape

import numpy as np

from services.clip_dossier import _bullets, _styles
from services.clip_dossier import _table as _tabla_base

logger = logging.getLogger(__name__)

TITULO = "Ficha de puerto tubular · prototipo genérico"
#: Con un modelo elegido el título lo nombra. «Versión provisional»: los
#: modelos del catálogo no son aún la última versión del dispositivo.
TITULO_CON_MODELO = "Ficha de puerto tubular · {modelo} (versión provisional)"


def titulo_de(datos: dict) -> str:
    """El título de la ficha, en texto llano (el de los metadatos del PDF)."""
    modelo = datos.get("nombre_modelo")
    return TITULO_CON_MODELO.format(modelo=modelo) if modelo else TITULO
SIN_DEFINIR = "Sin definir: interfaz del acople, obturador, material y proceso. Sin aprobar."
CAUTELAS = (
    "Distancias estimadas sobre imagen previa a la cirugía.",
    "El cerebro se desplaza al abrir.",
    "No indica que el corredor sea seguro.",
    "No es un plano liberado para fabricación.",
)
SIN_GEOMETRIA = "geometría de la serie no disponible"
SIN_ACOPLE = "acople sin definir"
# La distancia propuesta (diseño 5.3) no puede leerse como una medida a mano.
DESDE_HUESO = "estimado sobre el hueso de la TC"
# La primera página es una sola: más filas que estas empujarían el esquema a la
# siguiente. Con más vasos, la lista entera va en un anexo detrás.
MAX_ATRAVESADOS = 4
ESTADOS = {"interseccion": "intersección", "contacto": "contacto", "separacion": "separación"}


def codigo_de_caso(session_id: str, revision: int) -> str:
    return f"PT-{session_id[:8]}-r{revision}"


def _n(valor: float) -> str:
    """Una cifra con coma decimal; sin «-0,0»."""
    texto = f"{valor:.1f}"
    if texto == "-0.0":
        texto = "0.0"
    return texto.replace(".", ",")


def _terna(p) -> str:
    return "(" + " ; ".join(_n(v) for v in p) + ") mm"


def _a_lps(a_paciente: np.ndarray, p) -> tuple[float, float, float]:
    v = a_paciente @ np.array([p[0], p[1], p[2], 1.0], dtype=np.float64)
    return float(v[0]), float(v[1]), float(v[2])


def _fecha_local(ahora: datetime | None = None) -> str:
    """«2026-12-02 22:10 (UTC-05:00)». En UTC, una ficha hecha por la noche en
    América salía con la fecha del día siguiente; con la hora local y su
    desfase escrito no hay que adivinar de qué día es."""
    ahora = ahora if ahora is not None else datetime.now().astimezone()
    desfase = ahora.strftime("%z") or "+0000"
    return f"{ahora:%Y-%m-%d %H:%M} (UTC{desfase[:3]}:{desfase[3:5]})"


def _grados(valor: float) -> str:
    """«40°», «22,5°»: los grados enteros sin decimal, que es como se eligen."""
    return _n(valor).removesuffix(",0") + "°"


def datos_de_ficha(session_id: str, revision: int, plan, medidas, vasos,
                   serie_uid: str, modalidad: str, espaciado,
                   a_paciente: np.ndarray | None, ahora: datetime | None = None,
                   modelo: str | None = None, giro_deg: float = 0.0) -> dict:
    """Todo lo que lleva la ficha, ya medido; `render_ficha` solo lo coloca.

    `a_paciente` es el afín 4×4 de mm de la aplicación a paciente (LPS); sin él
    la ficha da el marco de la aplicación y dice que no hay geometría de serie.
    `ahora` es para los tests; por defecto, la hora local de quien la genera.
    `modelo` es el nombre del modelo del puerto elegido, si está en el catálogo;
    sin él la ficha es la del cilindro genérico y el giro no se nombra (un
    cilindro no tiene)."""
    puntos = []
    for nombre, p in (("A", plan.a), ("B", plan.b), ("C", medidas.c)):
        p = tuple(float(v) for v in p) if p is not None else None
        puntos.append({
            "nombre": nombre,
            "app": p,
            "lps": _a_lps(a_paciente, p) if (p is not None and a_paciente is not None) else None,
        })
    return {
        "codigo": codigo_de_caso(session_id, revision),
        "fecha": _fecha_local(ahora),
        "serie_uid": serie_uid or "no disponible",
        "modalidad": modalidad or "no disponible",
        "espaciado": espaciado,
        "hay_geometria": a_paciente is not None,
        "puntos": puntos,
        "profundidad_mm": medidas.profundidad_mm,
        "acople_a_boca_mm": medidas.acople_a_boca_mm,
        "distancia_acople_mm": plan.distancia_acople_mm,
        "origen_acople": plan.origen_acople,
        "diametro_interior_mm": plan.diametro_interior_mm,
        "pared_mm": plan.pared_mm,
        "diametro_exterior_mm": medidas.diametro_exterior_mm,
        "medido_con_el_modelo": plan.diametro_exterior_modelo_mm is not None,
        "vasos": vasos,
        # La pieza es a medida: el tubo del modelo, estirado hasta la profundidad A–B.
        # En la misma fila que el modelo: la ficha cabe en una página.
        "modelo": (f"{modelo} · giro {_grados(giro_deg)} · a medida: tubo de "
                   f"{_n(medidas.profundidad_mm)} mm" if modelo else None),
        "nombre_modelo": modelo or None,
    }


def _table(rows, widths, head=True):
    """La tabla de la ficha de taller, con menos aire: la primera página no puede crecer."""
    from reportlab.platypus import TableStyle

    t = _tabla_base(rows, widths, head)
    t.setStyle(TableStyle([("TOPPADDING", (0, 0), (-1, -1), 2.5),
                           ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5)]))
    return t


def _esquema(d: dict):
    """El eje sobre el que se mide: C (si hay), A y B, con las dos cotas."""
    from reportlab.graphics.shapes import Drawing, Line, String
    from reportlab.lib import colors
    from reportlab.lib.units import mm

    ancho, alto = 170 * mm, 32 * mm
    dib = Drawing(ancho, alto)
    profundidad = d["profundidad_mm"]
    acople = d["distancia_acople_mm"]
    total = profundidad + (acople or 0.0)
    margen = 14 * mm
    util = ancho - 2 * margen

    def x(mm_desde_a: float) -> float:
        # C a la izquierda (fuera), A en medio, B a la derecha (dentro).
        return margen + (mm_desde_a + (acople or 0.0)) / total * util

    y_eje = 19 * mm
    tinta = colors.HexColor("#1f3a5f")
    gris = colors.HexColor("#6b7280")
    dib.add(Line(x(-(acople or 0.0)), y_eje, x(profundidad), y_eje, strokeColor=tinta, strokeWidth=2.5))
    marcas = [("A", 0.0), ("B", profundidad)] + ([("C", -acople)] if acople is not None else [])
    for nombre, pos in marcas:
        dib.add(Line(x(pos), y_eje - 3 * mm, x(pos), y_eje + 3 * mm, strokeColor=tinta, strokeWidth=1.2))
        dib.add(String(x(pos), y_eje + 5 * mm, nombre, fontName="Helvetica-Bold", fontSize=10,
                       fillColor=tinta, textAnchor="middle"))

    def cota(desde: float, hasta: float, y: float, texto: str) -> None:
        dib.add(Line(x(desde), y, x(hasta), y, strokeColor=gris, strokeWidth=0.8))
        for pos in (desde, hasta):
            dib.add(Line(x(pos), y - 1.5 * mm, x(pos), y + 1.5 * mm, strokeColor=gris, strokeWidth=0.8))
            dib.add(Line(x(pos), y_eje - 3 * mm, x(pos), y + 1.5 * mm, strokeColor=gris,
                         strokeWidth=0.3, strokeDashArray=[1, 1]))
        dib.add(String((x(desde) + x(hasta)) / 2, y - 4 * mm, texto, fontName="Helvetica",
                       fontSize=8, fillColor=gris, textAnchor="middle"))

    cota(0.0, profundidad, 10 * mm, f"profundidad {_n(profundidad)} mm")
    if acople is not None:
        cota(-acople, 0.0, 10 * mm, f"A a C {_n(acople)} mm")
    return dib


def _filas_vasos(vasos) -> tuple[list, list]:
    """(filas de la separación, filas de los atravesados); la segunda va vacía si no hay."""
    if not vasos.evaluado:
        return [["Vasos", f"no evaluado: {vasos.motivo or 'sin datos'}"]], []
    estado = ESTADOS.get(vasos.estado, vasos.estado)
    filas = [
        ["Separación mínima a los vasos", f"{_n(vasos.separacion_min_mm)} mm ({estado})"],
        ["A esa separación, profundidad desde A", f"{_n(vasos.profundidad_mm)} mm"],
        ["Resolución de la malla de vasos", f"{_n(vasos.resolucion_malla_mm)} mm"],
    ]
    atravesados = _filas_atravesados(vasos.atravesados[:MAX_ATRAVESADOS])
    resto = len(vasos.atravesados) - MAX_ATRAVESADOS
    if resto > 0:
        atravesados.append([f"y {resto} más: la lista completa está en la página 2", "", "", ""])
    return filas, atravesados if len(atravesados) > 1 else []


def _filas_atravesados(atravesados) -> list:
    filas = [["Vaso atravesado", "Profundidad desde A (mm)", "Calibre (mm)", "Vértices"]]
    for i, v in enumerate(atravesados, 1):
        filas.append([str(i), _n(v.profundidad_mm),
                      _n(v.calibre_mm) if v.calibre_mm is not None else "—", str(v.vertices)])
    return filas


def render_ficha(datos: dict, salida: Path) -> Path:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer, TableStyle

    st = _styles()
    st["h"].spaceBefore = 7   # la primera página es una sola, también con vasos atravesados
    st["h"].spaceAfter = 3
    salida = Path(salida)
    salida.parent.mkdir(parents=True, exist_ok=True)
    titulo = titulo_de(datos)
    # El nombre del modelo puede ser el de un fichero: en un Paragraph, escapado.
    titulo_xml = escape(titulo)
    doc = SimpleDocTemplate(
        str(salida), pagesize=A4, leftMargin=20 * mm, rightMargin=20 * mm,
        topMargin=10 * mm, bottomMargin=10 * mm, title=titulo, author="PROSPECTIVE · SkullApp")

    esp = datos["espaciado"]
    espaciado = " × ".join(_n(v) for v in esp) + " mm" if esp else "no disponible"
    story: list = [
        Paragraph(titulo_xml, st["title"]),
        _table([["Dato", "Valor"],
                ["Código", datos["codigo"]], ["Fecha", datos["fecha"]],
                ["UID de la serie", datos["serie_uid"]], ["Modalidad", datos["modalidad"]],
                ["Espaciado (x, y, z)", espaciado]], [45 * mm, 125 * mm]),
        Paragraph("Puntos del eje", st["h"]),
    ]

    filas = [["Punto", "Marco de la aplicación", "Paciente (LPS)"]]
    for p in datos["puntos"]:
        if p["app"] is None:
            filas.append([p["nombre"], SIN_ACOPLE, ""])
            continue
        lps = _terna(p["lps"]) if p["lps"] is not None else SIN_GEOMETRIA
        filas.append([p["nombre"], _terna(p["app"]), lps])
    story.append(_table(filas, [15 * mm, 70 * mm, 85 * mm]))

    distancia = datos["distancia_acople_mm"]
    if distancia is None:
        acople = SIN_ACOPLE
    else:
        acople = f"{_n(distancia)} mm"
        if datos.get("origen_acople") == "hueso":
            acople += f" · {DESDE_HUESO}"
    medidas = [["Medida", "Valor"],
               ["Profundidad (A a B)", f"{_n(datos['profundidad_mm'])} mm"],
               ["Acople (A a C)", acople],
               ["Acople a boca (C a B)",
                f"{_n(datos['acople_a_boca_mm'])} mm" if datos["acople_a_boca_mm"] is not None
                else SIN_ACOPLE],
               ]
    if datos.get("medido_con_el_modelo"):
        # Con un modelo se mide con su punta: el interior y la pared tecleados
        # no son los de la pieza, y ponerlos junto a ese Ø no cuadraría.
        medidas.append(["Ø de la medida",
                         f"{_n(datos['diametro_exterior_mm'])} mm, ancho mayor de la punta del modelo"])
    else:
        medidas += [["Ø interior", f"{_n(datos['diametro_interior_mm'])} mm"],
                    ["Pared", f"{_n(datos['pared_mm'])} mm"],
                    ["Ø exterior", f"{_n(datos['diametro_exterior_mm'])} mm"]]
    if datos.get("modelo"):
        medidas.append(["Modelo", datos["modelo"]])
    story += [Paragraph("Medidas", st["h"]), _table(medidas, [70 * mm, 100 * mm])]

    separacion, atravesados = _filas_vasos(datos["vasos"])
    story += [Paragraph("Distancia a los vasos", st["h"]),
              _table([["Medida", "Valor"]] + separacion if datos["vasos"].evaluado
                     else separacion, [70 * mm, 100 * mm], head=datos["vasos"].evaluado)]
    if atravesados:
        # La fila «y N más…» ocupa las cuatro columnas: en la primera no cabe.
        tabla = _table(atravesados, [40 * mm, 55 * mm, 40 * mm, 35 * mm])
        if len(datos["vasos"].atravesados) > MAX_ATRAVESADOS:
            tabla.setStyle(TableStyle([("SPAN", (0, -1), (-1, -1))]))
        story += [Spacer(1, 3 * mm), tabla]

    story += [Paragraph("Esquema del eje", st["h"]), _esquema(datos),
              Spacer(1, 3 * mm), Paragraph(SIN_DEFINIR, st["p"]),
              Paragraph("Cautelas", st["h"]), _bullets(list(CAUTELAS), st["warn"])]

    # La primera página es una sola y no crece: con más vasos de los que caben,
    # la lista entera va detrás. Antes se quedaba en «y N más» y la ficha callaba
    # vasos que el eje atraviesa.
    todos = datos["vasos"].atravesados if datos["vasos"].evaluado else ()
    if len(todos) > MAX_ATRAVESADOS:
        anexo = _table(_filas_atravesados(todos), [40 * mm, 55 * mm, 40 * mm, 35 * mm])
        anexo.repeatRows = 1   # la lista puede pasar de página: el encabezado va con ella
        story += [PageBreak(),
                  Paragraph(f"Vasos atravesados ({len(todos)})", st["h"]),
                  Paragraph(f"{titulo_xml} · {escape(datos['codigo'])}", st["p"]),
                  Spacer(1, 2 * mm), anexo]

    def pie(lienzo, documento):
        # El anexo puede pasar de una hoja: cada una dice de qué ficha es.
        lienzo.saveState()
        lienzo.setFont("Helvetica", 7.5)
        lienzo.drawRightString(A4[0] - 20 * mm, 6 * mm,
                               f"{datos['codigo']} · página {documento.page}")
        lienzo.restoreState()

    doc.build(story, onLaterPages=pie)
    logger.info("Port sheet written — %s (%s)", salida.name, datos["codigo"])
    return salida
