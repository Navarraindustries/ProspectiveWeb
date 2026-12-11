"""Hoja para el paciente: una página en palabras de la calle.

Los textos salen de lo que la sesión ya tiene (localización, diámetro,
estrategia) y lo que no consta no se escribe. Ni porcentajes ni riesgo, siempre
una página, y el círculo con el diámetro exacto sobre el papel.
"""
from __future__ import annotations

import base64
import io
import os
import re
import tempfile
from datetime import date
from pathlib import Path

_tmp = tempfile.mkdtemp(prefix="prospective_hoja_paciente_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")
os.environ["STORAGE_BACKEND"] = "local"
os.environ["STUDY_FILES_ROOT"] = f"{_tmp}/study_files"

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from pypdf import PdfReader

from main import app
from models.treatment import AneurysmLocation
from services.database import Base, SessionLocal, engine
from services.db_models import LesionConfirmation
from services.hoja_paciente import (
    A_TAMANO_REAL, HojaPaciente, PIE, PIE_FOTO, PLAN_PREVISTO, QUE_ES, SIN_ESTRATEGIA, TITULO,
    datos_hoja_paciente, diametro_en_puntos, donde_esta, objeto_cotidiano, pdf_hoja_paciente,
    que_se_hara, tamano_cotidiano,
)
from services.informe_corto import MEDIDA_DE_OTRA
from services.sessions import session_subdir, write_states
from test_session_restore_state import _sesion_completa
from test_urgencia_acceso import _medico

Base.metadata.create_all(bind=engine)
admin = TestClient(app, raise_server_exceptions=True)

HOY = date(2026, 12, 10)
ACM = "En la arteria cerebral media, que lleva sangre al lado de la cabeza."
ACA = "En la parte delantera del cerebro, en la arteria cerebral anterior."
ACI = "En la arteria carótida, la que sube por el cuello hasta el cerebro."
DETRAS = "En la parte de atrás del cerebro."
CLIPS = ("El cirujano colocará una pinza muy pequeña en la base de la burbuja. Así la sangre "
         "deja de entrar y sigue su camino normal por la arteria.")
STENT = ("Por dentro de la arteria se colocará un tubito de malla que desvía la sangre y deja "
         "la burbuja fuera de su camino.")
COILS = ("Por dentro de la arteria se llenará la burbuja con unos hilos muy finos para que la "
         "sangre deje de entrar.")
WEB = ("Por dentro de la arteria se colocará en la burbuja una malla pequeña que cierra su "
       "entrada.")


# ── Los textos ───────────────────────────────────────────────────────────── #

@pytest.mark.parametrize("mm, objeto", [
    (0.4, "un grano de arroz"), (3.9, "un grano de arroz"), (3.94, "un grano de arroz"),
    (4.0, "una lenteja"), (6.9, "una lenteja"), (6.94, "una lenteja"),
    # 6,96 se lee «7,0» en la morfometría: la comparación va con lo que se lee.
    (6.96, "un guisante"), (7.0, "un guisante"), (9.9, "un guisante"),
    (10.0, "una aceituna"), (14.9, "una aceituna"),
    (15.0, "una uva"), (24.9, "una uva"),
    (25.0, "una nuez"), (48.0, "una nuez"),
])
def test_objeto_por_tamano(mm, objeto):
    assert objeto_cotidiano(mm) == objeto


@pytest.mark.parametrize("mm, frase", [
    (5.3, "Mide unos 5 mm, como una lenteja."),
    (5.5, "Mide unos 6 mm, como una lenteja."),
    (2.5, "Mide unos 3 mm, como un grano de arroz."),
    (12.0, "Mide unos 12 mm, como una aceituna."),
    (30.2, "Mide unos 30 mm, como una nuez."),
    # «unos 1 mm» no se dice.
    (1.2, "Mide alrededor de 1 mm, como un grano de arroz."),
    (0.3, "Mide alrededor de 1 mm, como un grano de arroz."),
])
def test_frase_del_tamano(mm, frase):
    assert tamano_cotidiano(mm) == frase


@pytest.mark.parametrize("mm", [None, 0, 0.0, -3.0, float("nan"), float("inf")])
def test_sin_medida_no_hay_frase(mm):
    assert tamano_cotidiano(mm) is None


_SITIOS = {
    "Desconocida / No especificada": None,
    "ACM — Arteria Cerebral Media": ACM,
    "ACA / ACoA — Arteria Comunicante Anterior": ACA,
    "ACI proximal (segm. cavernoso / clinoideo)": ACI,
    "ACI distal (PCOM / oftálmica)": ACI,
    # Sin texto acordado: mejor callar que decirle al paciente un sitio dudoso.
    "ACoP — Arteria Comunicante Posterior": None,
    "Punta basilar": DETRAS, "Tronco basilar": DETRAS, "AICA": DETRAS, "PICA / Vertebral": DETRAS,
    "Otra localización": None,
    "Basilar (punta, tronco o AICA)": DETRAS,
}


@pytest.mark.parametrize("sitio, frase", list(_SITIOS.items()) + [(None, None), ("", None)])
def test_donde_esta(sitio, frase):
    assert donde_esta(sitio) == frase


def test_toda_localizacion_de_la_lista_esta_prevista():
    from typing import get_args
    assert set(get_args(AneurysmLocation)) == set(_SITIOS)


@pytest.mark.parametrize("estrategia, frase", [
    ("clips", CLIPS), ("stent", STENT), ("stent_cl", STENT), ("coils", COILS), ("web", WEB),
    (None, SIN_ESTRATEGIA), ("", SIN_ESTRATEGIA), ("otra-cosa", SIN_ESTRATEGIA),
])
def test_que_se_hara(estrategia, frase):
    assert que_se_hara(estrategia) == frase


def test_textos_fijos_del_encargo():
    assert TITULO == "Su aneurisma, explicado"
    assert QUE_ES == ("Es una zona débil en la pared de una arteria del cerebro que, con el tiempo, "
                      "se ha abombado como una pequeña burbuja.")
    assert PIE_FOTO == ("Su arteria, reconstruida a partir de su escáner. La zona resaltada es el "
                        "aneurisma.")
    assert A_TAMANO_REAL == "Dibujado a tamaño real. Imprima esta hoja al 100 %."
    assert SIN_ESTRATEGIA == "Su médico le explicará las opciones y decidirán juntos."
    assert PLAN_PREVISTO == "Es el plan previsto; su médico puede cambiarlo."
    assert PIE == "Esta hoja le ayuda a entender, pero no sustituye la explicación de su médico."


# ── El PDF ───────────────────────────────────────────────────────────────── #

def _png(w: int = 1200, h: int = 800, modo: str = "RGB") -> bytes:
    buf = io.BytesIO()
    Image.new(modo, (w, h), (30, 60, 120, 255)[:len(modo)]).save(buf, "PNG")
    return buf.getvalue()


def _hoja(**cambios) -> HojaPaciente:
    base = dict(paciente="Ana Prueba Ejemplo", fecha=HOY, donde=ACM, diametro_mm=5.3,
                estrategia="clips", imagen_png=None)
    return HojaPaciente(**{**base, **cambios})


def _pdf(tmp_path, **cambios) -> PdfReader:
    out = tmp_path / "hoja.pdf"
    pdf_hoja_paciente(_hoja(**cambios), out)
    return PdfReader(out)


def _texto(pdf: PdfReader) -> str:
    """El texto en una sola línea: los párrafos parten donde les toca."""
    return re.sub(r"\s+", " ", "\n".join(p.extract_text() for p in pdf.pages))


def _circulos(tmp_path) -> list[float]:
    """Los diámetros (puntos) de los círculos rellenos, ya sobre el papel."""
    import pymupdf
    with pymupdf.open(tmp_path / "hoja.pdf") as doc:
        formas = doc[0].get_drawings()
    return [f["rect"].width for f in formas
            if f["fill"] and len(f["items"]) == 4 and all(i[0] == "c" for i in f["items"])
            and abs(f["rect"].width - f["rect"].height) < 0.02]


def test_diametro_en_puntos():
    assert diametro_en_puntos(25.4) == 72.0
    assert diametro_en_puntos(5.3) == pytest.approx(5.3 * 72 / 25.4)


@pytest.mark.parametrize("mm", [1.1, 3.4, 5.3, 8.25, 12.0, 21.7, 33.3])
def test_el_circulo_mide_en_el_papel_lo_que_el_aneurisma(tmp_path, mm):
    _pdf(tmp_path, diametro_mm=mm)
    esperado = mm * 72 / 25.4
    assert any(abs(d - esperado) < 0.02 for d in _circulos(tmp_path)), (esperado, _circulos(tmp_path))


def test_la_hoja_pide_imprimirse_sin_ajustar(tmp_path):
    # «Ajustar a la página» deja el círculo fuera de tamaño: el PDF lo pide de fábrica.
    assert _pdf(tmp_path).trailer["/Root"]["/ViewerPreferences"]["/PrintScaling"] == "/None"


def test_lleva_todo_en_orden(tmp_path):
    txt = _texto(_pdf(tmp_path, imagen_png=_png()))
    piezas = [TITULO, "Ana Prueba Ejemplo", PIE_FOTO, QUE_ES, "Dónde está el suyo", ACM,
              "Mide unos 5 mm, como una lenteja.", A_TAMANO_REAL, CLIPS, PLAN_PREVISTO,
              "Mis preguntas para el médico", PIE]
    for p in piezas:
        assert p in txt, p
    assert "10 de diciembre de 2026" in txt


def test_los_apartados_van_de_arriba_abajo_en_el_orden_del_encargo(tmp_path):
    import pymupdf
    _pdf(tmp_path, imagen_png=_png())
    with pymupdf.open(tmp_path / "hoja.pdf") as doc:
        alturas = [doc[0].search_for(t)[0].y0 for t in (
            TITULO, "Qué es un aneurisma", "Dónde está el suyo", "Cuánto mide",
            "Qué se va a hacer", "Mis preguntas para el médico", "Esta hoja le ayuda")]
    assert alturas == sorted(alturas)


def test_sin_datos_no_se_rellena_nada(tmp_path):
    pdf = _pdf(tmp_path, paciente=None, donde=None, diametro_mm=None, estrategia=None)
    txt = _texto(pdf)
    for p in (TITULO, QUE_ES, SIN_ESTRATEGIA, "Mis preguntas para el médico", PIE):
        assert p in txt, p
    for p in ("Dónde está", "Cuánto mide", A_TAMANO_REAL, PIE_FOTO, PLAN_PREVISTO, "None",
              "sin identificar"):
        assert p not in txt, p
    assert len(pdf.pages[0].images) == 0


@pytest.mark.parametrize("estrategia", ["clips", "stent", "stent_cl", "coils", "web", None])
@pytest.mark.parametrize("foto", [None, (1200, 800), (1800, 500), (600, 1400)])
@pytest.mark.parametrize("mm", [None, 2.1, 5.3, 24.0, 49.0, 180.0])
def test_una_pagina_en_todos_los_casos(tmp_path, estrategia, foto, mm):
    pdf = _pdf(tmp_path, estrategia=estrategia, diametro_mm=mm, imagen_png=_png(*foto) if foto else None)
    assert len(pdf.pages) == 1
    assert len(pdf.pages[0].images) == (1 if foto else 0)
    assert PIE in _texto(pdf)


def _lineas_de_texto(tmp_path):
    """Las líneas de texto y las fotos. Por líneas y no por bloques: pymupdf
    junta en un bloque columnas vecinas."""
    import pymupdf
    with pymupdf.open(tmp_path / "hoja.pdf") as doc:
        pagina = doc[0]
        bloques = pagina.get_text("dict")["blocks"]
        lineas = [(pymupdf.Rect(ln["bbox"]), "".join(s["text"] for s in ln["spans"]))
                  for b in bloques for ln in b.get("lines", [])]
        fotos = [pymupdf.Rect(b["bbox"]) for b in bloques if b["type"] == 1]
        return pagina.rect, lineas, fotos


@pytest.mark.parametrize("cambios", [
    {}, {"imagen_png": True}, {"imagen_png": True, "diametro_mm": 49.0, "estrategia": "coils"},
    {"paciente": "María de los Ángeles Fernández de Córdoba y Rodríguez de la Torre " * 2,
     "imagen_png": True, "donde": ACI, "estrategia": "clips", "diametro_mm": 33.0},
    {"donde": "Un sitio largo de explicar " * 12, "imagen_png": True},
    {"paciente": None, "donde": None, "diametro_mm": None, "estrategia": None},
])
def test_nada_se_pisa_ni_se_sale_de_la_hoja(tmp_path, cambios):
    if cambios.get("imagen_png"):
        cambios = {**cambios, "imagen_png": _png()}
    _pdf(tmp_path, **cambios)
    hoja, lineas, fotos = _lineas_de_texto(tmp_path)
    for i, (a, ta) in enumerate(lineas):
        assert a.x0 >= 28 and a.x1 <= hoja.x1 - 28 and a.y0 >= 20 and a.y1 <= hoja.y1 - 20, (ta, a)
        for b, tb in lineas[i + 1:]:
            comun = a & b
            assert comun.is_empty or comun.height < 4 or comun.width < 2, (ta, tb)
        for f in fotos:
            comun = a & f
            assert comun.is_empty or comun.height < 2, (ta, f)


def test_un_aneurisma_que_no_cabe_dibujado_sale_sin_dibujo(tmp_path):
    txt = _texto(_pdf(tmp_path, diametro_mm=180.0))
    assert "Mide unos 180 mm" in txt and A_TAMANO_REAL not in txt


def test_nombre_con_simbolos_no_rompe_la_hoja(tmp_path):
    assert "Ana <b> & Cía" in _texto(_pdf(tmp_path, paciente="Ana <b> & Cía"))


def test_foto_ilegible_sale_sin_foto(tmp_path):
    for mala in (b"no soy un png", _png()[:200]):
        pdf = _pdf(tmp_path, imagen_png=mala)
        assert len(pdf.pages) == 1 and len(pdf.pages[0].images) == 0
        assert PIE_FOTO not in _texto(pdf)


def test_foto_con_transparencia_se_acepta(tmp_path):
    assert len(_pdf(tmp_path, imagen_png=_png(modo="RGBA")).pages[0].images) == 1


@pytest.mark.parametrize("estrategia", ["clips", "stent", "coils", "web", None])
def test_ni_porcentajes_ni_riesgo_ni_marcas(tmp_path, estrategia):
    txt = _texto(_pdf(tmp_path, estrategia=estrategia, imagen_png=_png())).replace(A_TAMANO_REAL, "")
    for prohibido in ("%", "riesgo", "PHASES", "rotura", "PROSPECTIVE", "NAVARRO", "WEB", "coil", "stent"):
        assert prohibido.lower() not in txt.lower(), prohibido


def test_la_letra_es_grande(tmp_path):
    """El cuerpo, a 11,5 pt o más; solo los rótulos y notas bajan, hasta 9,5."""
    import pymupdf
    _pdf(tmp_path, imagen_png=_png(), diametro_mm=49.0)
    with pymupdf.open(tmp_path / "hoja.pdf") as doc:
        trozos = [s for b in doc[0].get_text("dict")["blocks"] for ln in b.get("lines", [])
                  for s in ln["spans"]]
    assert min(s["size"] for s in trozos) >= 9.5
    for s in trozos:
        if any(p in s["text"] for p in ("zona débil", "cerebral media", "pinza muy pequeña")):
            assert s["size"] >= 11.5, s


# ── De la sesión a la hoja ───────────────────────────────────────────────── #

def _confirmar(sid: str, **campos) -> None:
    db = SessionLocal()
    db.add(LesionConfirmation(**{"session_id": sid, "source": "candidate", "retracted": False, **campos}))
    db.commit(); db.close()


def _datos(sid: str, **kw) -> HojaPaciente:
    db = SessionLocal()
    try:
        return datos_hoja_paciente(sid, db, **kw)
    finally:
        db.close()


def _lista(**estado) -> str:
    sid = _sesion_completa(); _confirmar(sid)
    if estado:
        write_states(sid, estado)
    return sid


def test_datos_de_la_sesion():
    d = _datos(_lista(**{"clinical.site": "Punta basilar", "devices.strategy": "stent_cl"}), fecha=HOY)
    assert d.paciente is None          # sesión sin paciente: sin nombre, no «sin identificar»
    assert d.fecha == HOY
    assert d.donde == DETRAS and d.diametro_mm == 8.2 and d.estrategia == "stent_cl"


def test_sin_localizacion_en_morfometria_vale_la_de_la_decision():
    assert _datos(_lista()).donde == ACA


def test_sin_estrategia_marcada():
    # Hay clips colocados, pero nadie ha marcado el plan: no se le anuncia nada.
    assert _datos(_lista()).estrategia is None


@pytest.mark.parametrize("estado", [
    {"morpho.max_diameter_mm": ""},
    {"morpho.max_diameter_mm": "no-es-un-numero"},
    {"morpho.volume_valid": "0"},              # el Ø es el del parche del detector
    {"morpho.neck_valid": "0"},                # cuello inválido
    {"morpho.reliable": "0"},
    {"morpho.sac_hit_crop": "1"},              # vaso padre dentro del saco
    {"morpho.neck_mm": "9.5"},                 # cuello mayor que el saco: imposible
])
def test_un_diametro_dudoso_no_se_ensena(estado):
    assert _datos(_lista(**estado)).diametro_mm is None


def test_un_saco_con_ramas_pegadas_no_ensena_su_diametro(monkeypatch):
    # El aviso de Morfometría («partes finas que inflan el Ø máximo») no queda
    # en el estado: se mira otra vez sobre la malla del saco.
    from services import hoja_paciente as hp
    sid = _lista(**{"morpho.sac_vtp_name": "aneurysm_sac.vtp"})
    (session_subdir(sid, "meshes") / "aneurysm_sac.vtp").write_text("x")
    monkeypatch.setattr(hp, "_saco_inflado", lambda ruta: True)
    assert _datos(sid).diametro_mm is None
    monkeypatch.setattr(hp, "_saco_inflado", lambda ruta: False)
    assert _datos(sid).diametro_mm == 8.2


def test_el_saco_inflado_se_mide_de_verdad(tmp_path):
    """Una esfera limpia no; la misma con una rama fina pegada, sí."""
    import vtk
    from services.hoja_paciente import _saco_inflado
    from services.segmentation import write_vtp

    esfera = vtk.vtkSphereSource()
    esfera.SetRadius(2.5); esfera.SetThetaResolution(32); esfera.SetPhiResolution(32)
    esfera.Update()
    write_vtp(esfera.GetOutput(), tmp_path / "limpio.vtp")
    assert _saco_inflado(tmp_path / "limpio.vtp") is False

    # La misma esfera con el polo estirado en un pincho de 4 mm.
    fino = vtk.vtkSphereSource()
    fino.SetRadius(2.5); fino.SetThetaResolution(64); fino.SetPhiResolution(64); fino.Update()
    poly = vtk.vtkPolyData(); poly.DeepCopy(fino.GetOutput())
    puntos = poly.GetPoints()
    puntos.SetPoint(0, 0.0, 0.0, 6.5)      # el polo, estirado
    write_vtp(poly, tmp_path / "rama.vtp")
    assert _saco_inflado(tmp_path / "rama.vtp") is True


# ── La ruta ──────────────────────────────────────────────────────────────── #

RUTA = "/api/report/patient-sheet"


def test_ruta_devuelve_el_pdf():
    sid = _lista(**{"devices.strategy": "clips"})
    r = admin.post(RUTA, json={"session_id": sid, "fecha": "2026-12-10",
                               "screenshot_png_b64": base64.b64encode(_png()).decode()})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["pdf_url"].startswith(f"/data/sessions/{sid}/reports/{sid}_paciente.pdf?v=") and j["page_count"] == 1
    pdf = PdfReader(session_subdir(sid, "reports") / f"{sid}_paciente.pdf")
    assert len(pdf.pages) == 1 and len(pdf.pages[0].images) == 1
    assert "10 de diciembre de 2026" in _texto(pdf) and CLIPS in _texto(pdf)


def test_ruta_sin_decision_tambien_da_hoja():
    # A diferencia del informe corto: la hoja no lleva la recomendación.
    sid = _lista()
    admin.delete(f"/api/treatment-decision/{sid}")
    assert admin.post(RUTA, json={"session_id": sid}).status_code == 200


def test_ruta_captura_ilegible_sale_sin_foto():
    sid = _lista()
    for mala in ("no-es-base64!!", "QUJD"):
        assert admin.post(RUTA, json={"session_id": sid, "screenshot_png_b64": mala}).status_code == 200, mala


def test_ruta_sesion_inexistente_404():
    assert admin.post(RUTA, json={"session_id": "00000000-0000-0000-0000-000000000000"}).status_code == 404


def test_ruta_sin_lesion_confirmada_409():
    sid = _sesion_completa()
    r = admin.post(RUTA, json={"session_id": sid})
    assert r.status_code == 409 and "lesión" in r.json()["detail"]


def test_ruta_sin_aneurisma_409():
    # «No hay lesión» está confirmado: a nadie se le explica un aneurisma que no tiene.
    sid = _sesion_completa(); _confirmar(sid, source="no_lesion")
    assert admin.post(RUTA, json={"session_id": sid}).status_code == 409


def test_ruta_medida_de_otro_candidato_409():
    sid = _sesion_completa(); _confirmar(sid, candidate_rank=2)
    write_states(sid, {"detect.selected_candidate": "cand-001"})
    r = admin.post(RUTA, json={"session_id": sid})
    assert r.status_code == 409 and r.json()["detail"] == MEDIDA_DE_OTRA


def test_ruta_otro_usuario_403():
    a, _ = _medico(); b, _ = _medico()
    sid = _lista()
    r = a.post("/api/sessions/save", json={"session_id": sid, "current_step": 1, "label": "u", "urgencia": True})
    assert r.status_code == 200, r.text
    assert a.post(RUTA, json={"session_id": sid}).status_code == 200
    assert b.post(RUTA, json={"session_id": sid}).status_code == 403


def test_ruta_sin_entrar_401():
    sid = _lista()
    c = TestClient(app, raise_server_exceptions=True)
    c.headers["Authorization"] = "Bearer no-vale"
    assert c.post(RUTA, json={"session_id": sid}).status_code == 401


def test_ruta_deja_rastro_en_la_auditoria(monkeypatch):
    import services.audit as audit
    vistos: list = []
    monkeypatch.setattr(audit, "audit_append", lambda accion, detalle, **kw: vistos.append((accion, detalle)))
    sid = _lista()
    assert admin.post(RUTA, json={"session_id": sid}).status_code == 200
    assert (audit.ACT_REPORT_GENERATED, {"session_id": sid, "pages": 1, "patient_sheet": True}) in vistos
