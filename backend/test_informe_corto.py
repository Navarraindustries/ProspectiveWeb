"""Informe corto de la vía rápida: una página, sin cifras de riesgo.

Sin lesión confirmada o sin recomendación no hay informe (409). Las medidas
llevan el ± del vóxel; el texto no trae «%», «PHASES» ni «puntos».
"""
from __future__ import annotations

import os
import tempfile
from pathlib import Path

_tmp = tempfile.mkdtemp(prefix="prospective_informe_corto_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")
os.environ["STORAGE_BACKEND"] = "local"
os.environ["STUDY_FILES_ROOT"] = f"{_tmp}/study_files"

import pytest
from pypdf import PdfReader

from main import app
from services.database import Base, SessionLocal, engine
from services.db_models import LesionConfirmation
from services.informe_corto import DETALLE_EN_COMPLETO, PIE, SIN_PACIENTE, datos_informe_corto, pdf_informe_corto
from services.sessions import write_states
from fastapi.testclient import TestClient
from test_session_restore_state import _sesion_completa
from test_urgencia_acceso import _medico

Base.metadata.create_all(bind=engine)
admin = TestClient(app, raise_server_exceptions=True)


def _confirmar(sid: str) -> None:
    db = SessionLocal()
    db.add(LesionConfirmation(session_id=sid, source="candidate", retracted=False))
    db.commit(); db.close()


def _con_vóxel(sid: str) -> None:
    write_states(sid, {"dicom.spacing_x": "0.5", "dicom.spacing_y": "0.5", "dicom.spacing_z": "0.5",
                       "seg.mesh_url": "/data/x.vtp", "morpho.surface_area_mm2": "200", "morpho.volume_valid": "1",
                       "morpho.neck_valid": "1"})


def _datos(sid: str):
    db = SessionLocal()
    try:
        return datos_informe_corto(sid, db)
    finally:
        db.close()


def _texto(pdf: Path) -> str:
    return "\n".join(p.extract_text() for p in PdfReader(pdf).pages)


def test_sin_confirmacion_409():
    sid = _sesion_completa()
    r = admin.post("/api/report/short", json={"session_id": sid})
    assert r.status_code == 409, r.text
    assert "lesión" in r.json()["detail"]
    with pytest.raises(ValueError):
        _datos(sid)


def test_sin_decision_409():
    sid = _sesion_completa()
    _confirmar(sid)
    admin.delete(f"/api/treatment-decision/{sid}")
    assert admin.post("/api/report/short", json={"session_id": sid}).status_code == 409


def test_datos_sin_paciente():
    sid = _sesion_completa(); _confirmar(sid)
    d = _datos(sid)
    assert d.paciente == SIN_PACIENTE == "Paciente sin identificar"
    assert [k for k, _ in d.medidas] == ["Ø máximo", "Cuello", "DNR", "AR"]
    assert d.estudio.startswith("TC")
    assert "No roto" in d.clinica and "61 años" in d.clinica
    assert d.localizacion.startswith("ACA")


def test_margen_en_las_medidas():
    sid = _sesion_completa(); _confirmar(sid); _con_vóxel(sid)
    medidas = dict(_datos(sid).medidas)
    assert "±" in medidas["Ø máximo"], medidas
    assert medidas["Ø máximo"].startswith("8,2 ±")


def test_pdf_una_pagina_sin_cifras_de_riesgo(tmp_path):
    sid = _sesion_completa(); _confirmar(sid); _con_vóxel(sid)
    out = tmp_path / "corto.pdf"
    pdf_informe_corto(_datos(sid), out)
    assert len(PdfReader(out).pages) == 1
    assert _datos(sid).motivos
    txt = _texto(out)
    for prohibido in ("%", "PHASES", "puntos"):
        assert prohibido not in txt, prohibido
    assert PIE in txt and SIN_PACIENTE in txt


def test_endpoint_devuelve_el_pdf_de_una_pagina():
    sid = _sesion_completa(); _confirmar(sid)
    r = admin.post("/api/report/short", json={"session_id": sid})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["pdf_url"].startswith(f"/data/sessions/{sid}/reports/") and j["page_count"] == 1


def test_otro_usuario_403():
    a, _ = _medico(); b, _ = _medico()
    sid = _sesion_completa(); _confirmar(sid)
    r = a.post("/api/sessions/save", json={"session_id": sid, "current_step": 1, "label": "u",
                                           "urgencia": True})
    assert r.status_code == 200, r.text
    assert a.post("/api/report/short", json={"session_id": sid}).status_code == 200
    assert b.post("/api/report/short", json={"session_id": sid}).status_code == 403


def _decision_con_cifras(sid: str, recommendation: str) -> None:
    """La decisión guardada, con cifras de riesgo en el titular y en los detalles."""
    from routers.treatment import RESULT_KEY, stored_decision
    d = stored_decision(sid)
    d.recommendation = recommendation
    for f in d.factors:
        f.detail = f"{f.detail} (riesgo 12 %, PHASES 7 puntos)"
        f.votes, f.direction = True, d.recommendation_key if d.recommendation_key in ("clip", "endo") else "clip"
    write_states(sid, {RESULT_KEY: d.model_dump_json()})


def test_titular_es_la_etiqueta_sin_cifras():
    sid = _sesion_completa(); _confirmar(sid)
    _decision_con_cifras(sid, "CLIPPING 72 % QUIRÚRGICO")
    d = _datos(sid)
    clave = "clip"
    assert "%" not in d.recomendacion and clave not in d.recomendacion.lower().split()
    assert d.recomendacion in ("Clipaje quirúrgico", "Tratamiento endovascular",
                               "Discusión multidisciplinaria", "Vigilancia activa")


def test_motivos_sin_cifras_no_quedan_vacios_y_remiten_al_completo():
    sid = _sesion_completa(); _confirmar(sid)
    _decision_con_cifras(sid, "CLIPPING QUIRÚRGICO")
    d = _datos(sid)
    assert d.motivos and d.motivos[-1] == DETALLE_EN_COMPLETO
    assert len(d.motivos) > 1
    for m in d.motivos:
        assert "%" not in m and "PHASES" not in m and "puntos" not in m



def test_salida_temprana_da_motivos_sin_cifras_de_riesgo():
    """Roto de menos de 3 mm: el motor no puntúa factores, y el motivo va en
    las notas. La pantalla de urgencia y el informe corto leen `motivos`."""
    from models.treatment import TreatmentDecisionResult
    from services.treatment import compute_decision
    r = compute_decision(neck_mm=2.0, aspect_ratio=1.0, dnr=1.0, max_diameter_mm=2.1,
                         bottleneck_factor=1.0, undulation_index=0.1, ruptured=True)
    assert r["factors"] == []
    out = TreatmentDecisionResult(**r)
    assert out.etiqueta == "Discusión multidisciplinaria"
    assert out.motivos
    for m in out.motivos:
        assert "%" not in m and "PHASES" not in m and "puntos" not in m
    assert any(m.startswith("Aneurisma muy pequeño") for m in out.motivos)


def _confirmar_candidato(sid: str, rank: int) -> None:
    db = SessionLocal()
    db.add(LesionConfirmation(session_id=sid, source="candidate", candidate_rank=rank, retracted=False))
    db.commit(); db.close()


def test_medida_de_otro_candidato_409():
    # Confirmado cand-002 pero la medida guardada es la de cand-001: el informe
    # no puede poner las cifras de un sitio junto a la lesión confirmada en otro.
    sid = _sesion_completa()
    _confirmar_candidato(sid, 2)
    write_states(sid, {"detect.selected_candidate": "cand-001"})
    r = admin.post("/api/report/short", json={"session_id": sid})
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == "La medida no corresponde a la lesión confirmada: vuelve a medir."


def test_medida_del_candidato_confirmado_da_informe():
    sid = _sesion_completa()
    _confirmar_candidato(sid, 2)
    write_states(sid, {"detect.selected_candidate": "cand-002"})
    assert _datos(sid).medidas[0][0] == "Ø máximo"


# ── Pasada visual: identificador, horas, avisos e imagen ─────────────────── #

def _png_b64(w: int = 800, h: int = 600) -> str:
    import base64
    import io

    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (w, h), (30, 60, 120)).save(buf, "PNG")
    return base64.b64encode(buf.getvalue()).decode()


def _pdf(d, tmp_path, imagen: str | None = None) -> Path:
    import base64
    d.imagen_png = base64.b64decode(imagen) if imagen else None
    out = tmp_path / "corto.pdf"
    pdf_informe_corto(d, out)
    return out


def _abierta_local(iso_utc: str) -> str:
    from datetime import datetime
    from services.report_generator import _hora_local
    return _hora_local(datetime.fromisoformat(iso_utc)).strftime("%d/%m %H:%M")


def _urgencia(sid: str, abierta: str | None = None) -> None:
    """Guarda la sesión como urgencia (lo que hace la vía rápida al subir)."""
    extra = {"urgencia_abierta_en": abierta} if abierta else {}
    r = admin.post("/api/sessions/save", json={"session_id": sid, "current_step": 4, "urgencia": True, **extra})
    assert r.status_code == 200, r.text


def test_identificador_y_las_dos_horas(tmp_path):
    sid = _sesion_completa(); _confirmar(sid)
    _urgencia(sid, "2026-11-30T22:48:00Z")
    d = _datos(sid)
    assert d.referencia == sid[:8] and len(d.referencia) == 8
    txt = _texto(_pdf(d, tmp_path))
    assert f"Urgencia {_abierta_local('2026-11-30T22:48:00')} · ref {sid[:8]}" in txt
    assert "Abierta: " in txt and "Generado: " in txt
    assert _abierta_local("2026-11-30T22:48:00").split()[1] in txt


def test_apertura_sin_hora_guardada_no_inventa_una(tmp_path):
    sid = _sesion_completa(); _confirmar(sid)
    txt = _texto(_pdf(_datos(sid), tmp_path))
    assert f"ref {sid[:8]}" in txt and "Generado: " in txt


def test_datos_incompletos_nombra_lo_que_falta_sin_cifras(tmp_path):
    from routers.treatment import RESULT_KEY, stored_decision
    sid = _sesion_completa(); _confirmar(sid)
    dec = stored_decision(sid)
    dec.missing_inputs = ["Escala de Fisher", "Edad del paciente"]
    write_states(sid, {RESULT_KEY: dec.model_dump_json()})
    d = _datos(sid)
    assert d.faltan == ["Escala de Fisher", "Edad del paciente"]
    txt = _texto(_pdf(d, tmp_path))
    assert "Datos incompletos" in txt and "Escala de Fisher" in txt and "Edad del paciente" in txt


def test_sin_faltantes_no_hay_aviso(tmp_path):
    sid = _sesion_completa(); _confirmar(sid)
    d = _datos(sid)
    d.faltan = []
    assert "Datos incompletos" not in _texto(_pdf(d, tmp_path))


def test_con_imagen_el_pdf_lleva_una_imagen_y_una_pagina(tmp_path):
    sid = _sesion_completa(); _confirmar(sid)
    out = _pdf(_datos(sid), tmp_path, _png_b64())
    pdf = PdfReader(out)
    assert len(pdf.pages) == 1 and len(pdf.pages[0].images) == 1


def test_con_imagen_apaisada_y_con_motivos_largos_sigue_en_una_pagina(tmp_path):
    sid = _sesion_completa(); _confirmar(sid)
    d = _datos(sid)
    d.motivos = d.motivos + ["Un motivo largo " * 8] * 4
    d.faltan = ["Escala de Fisher", "Edad", "WFNS"]
    d.decision_equipo = "Clipaje (equipo)"
    out = _pdf(d, tmp_path, _png_b64(1600, 400))
    pdf = PdfReader(out)
    assert len(pdf.pages) == 1 and len(pdf.pages[0].images) == 1


def test_la_imagen_no_pasa_de_media_pagina(tmp_path):
    sid = _sesion_completa(); _confirmar(sid)
    out = _pdf(_datos(sid), tmp_path, _png_b64(600, 1200))   # vertical
    pagina = PdfReader(out).pages[0]
    import re
    contenido = pagina.get_contents().get_data().decode("latin-1")
    cajas = re.findall(r"([\d.]+) 0 0 ([\d.]+) [\d.]+ [\d.]+ cm\s*/\S+ Do", contenido)
    assert len(cajas) == 1, contenido[:400]
    assert float(cajas[0][1]) <= 841.89 / 2 + 0.5


def test_sin_imagen_una_pagina_sin_imagenes(tmp_path):
    sid = _sesion_completa(); _confirmar(sid)
    pdf = PdfReader(_pdf(_datos(sid), tmp_path))
    assert len(pdf.pages) == 1 and len(pdf.pages[0].images) == 0


def _pdf_del_endpoint(sid: str, **extra) -> PdfReader:
    r = admin.post("/api/report/short", json={"session_id": sid, **extra})
    assert r.status_code == 200, r.text
    # El PDF queda en la carpeta de reports de la sesión.
    from services.sessions import session_subdir
    return PdfReader(session_subdir(sid, "reports") / f"{sid}_short.pdf")


def test_endpoint_con_captura_valida_lleva_imagen_y_con_corrupta_no():
    sid = _sesion_completa(); _confirmar(sid)
    con = _pdf_del_endpoint(sid, screenshot_png_b64=_png_b64())
    assert len(con.pages) == 1 and len(con.pages[0].images) == 1
    # Una captura que no es base64, o que no es un PNG, no tumba el informe: sale sin imagen.
    for mala in ("no-es-base64!!", "QUJD"):
        sin = _pdf_del_endpoint(sid, screenshot_png_b64=mala)
        assert len(sin.pages) == 1 and len(sin.pages[0].images) == 0, mala


def test_con_muchos_motivos_la_imagen_se_encoge_y_sigue_en_una_pagina(tmp_path):
    sid = _sesion_completa(); _confirmar(sid)
    for n in (5, 6, 8):
        d = _datos(sid)
        d.motivos = [f"Motivo número {i} de una línea" for i in range(n)]
        pdf = PdfReader(_pdf(d, tmp_path, _png_b64()))
        assert len(pdf.pages) == 1, n


def test_si_no_queda_hueco_la_imagen_no_se_pinta_y_sigue_una_pagina(tmp_path):
    sid = _sesion_completa(); _confirmar(sid)
    d = _datos(sid)
    d.motivos = [f"Motivo número {i} de una línea" for i in range(22)]
    pdf = PdfReader(_pdf(d, tmp_path, _png_b64()))
    assert len(pdf.pages) == 1 and len(pdf.pages[0].images) == 0


def test_el_pdf_no_dice_pagina_fija(tmp_path):
    sid = _sesion_completa(); _confirmar(sid)
    assert "Página 1" not in _texto(_pdf(_datos(sid), tmp_path))


def test_las_horas_del_navegador_son_las_que_se_imprimen():
    sid = _sesion_completa(); _confirmar(sid); _urgencia(sid)
    pdf = _pdf_del_endpoint(sid, hora_abierta="30/11 23:48", hora_generada="01/12 09:05")
    txt = pdf.pages[0].extract_text()
    assert "Urgencia 30/11 23:48 · ref " + sid[:8] in txt
    assert "Abierta: 30/11 23:48 · Generado: 01/12 09:05" in txt


def test_hora_del_navegador_demasiado_larga_es_422():
    sid = _sesion_completa(); _confirmar(sid)
    r = admin.post("/api/report/short", json={"session_id": sid, "hora_abierta": "x" * 33})
    assert r.status_code == 422


# ── La referencia no cambia al reabrir (revisión final, I1) ──────────────── #

def test_la_referencia_es_la_misma_antes_y_despues_de_reabrir_y_guardar():
    sid = _sesion_completa(); _confirmar(sid); _urgencia(sid)
    assert _datos(sid).referencia == sid[:8]
    viva = admin.post(f"/api/sessions/{sid}/restore").json()
    assert viva["ref"] == sid[:8]
    assert _datos(viva["session_id"]).referencia == sid[:8]
    _urgencia(viva["session_id"])                 # guardar sobre el origen: la fila toma el id nuevo
    assert _datos(viva["session_id"]).referencia == sid[:8]
    otra = admin.post(f"/api/sessions/{viva['session_id']}/restore").json()
    assert otra["ref"] == sid[:8]
    assert _datos(otra["session_id"]).referencia == sid[:8]


def test_urgencia_antigua_sin_referencia_conserva_la_de_su_fila():
    """Guardada antes de apuntar la referencia: vale el id de su fila (el que
    ya imprimía el informe), y el siguiente guardado lo deja escrito."""
    from services.sessions import read_state, saved_session_dir
    sid = _sesion_completa(); _confirmar(sid); _urgencia(sid)
    # Una guardada de antes: sin la clave en el snapshot.
    estado = saved_session_dir(sid) / "state.txt"
    lineas = estado.read_text(encoding="utf-8").splitlines()
    estado.write_text("\n".join(x for x in lineas if not x.startswith("urgencia.ref")), encoding="utf-8")
    viva = admin.post(f"/api/sessions/{sid}/restore").json()
    assert viva["ref"] == sid[:8] and read_state(viva["session_id"], "urgencia.ref", "") == ""
    assert _datos(viva["session_id"]).referencia == sid[:8]
    _urgencia(viva["session_id"])
    assert read_state(viva["session_id"], "urgencia.ref", "") == sid[:8]


# ── Sesión normal: sin la etiqueta de urgencia (M3) ──────────────────────── #

def test_sesion_normal_dice_sesion_y_ref_sin_abierta(tmp_path):
    sid = _sesion_completa(); _confirmar(sid)
    r = admin.post("/api/sessions/save", json={"session_id": sid, "current_step": 6, "label": "normal"})
    assert r.status_code == 200, r.text
    db = SessionLocal()
    try:
        d = datos_informe_corto(sid, db, hora_abierta="30/11 23:48", hora_generada="01/12 09:05")
    finally:
        db.close()
    assert d.urgencia is False and d.abierta is None and d.hora_abierta is None
    txt = _texto(_pdf(d, tmp_path))
    assert f"Sesión · ref {sid[:8]}" in txt
    assert "Urgencia" not in txt and "urgencia" not in txt and "Abierta" not in txt
    assert "Generado: 01/12 09:05" in txt


def test_urgencia_dice_urgencia_y_abierta(tmp_path):
    sid = _sesion_completa(); _confirmar(sid); _urgencia(sid, "2026-11-30T22:48:00Z")
    d = _datos(sid)
    assert d.urgencia is True
    txt = _texto(_pdf(d, tmp_path))
    assert "Informe corto de urgencia" in txt and "Abierta: " in txt


# ── Lo no medido, igual que en pantalla (M8) ─────────────────────────────── #

def test_lo_no_medido_dice_lo_mismo_que_la_pantalla(tmp_path):
    """«Sin cuello» se leía «aneurisma sin cuello»: lo que no se midió dice «No
    medido», y el DNR y el AR dicen además que les falta el cuello."""
    from services.informe_corto import NECESITA_CUELLO_REMITE, NO_MEDIDO_REMITE
    assert NO_MEDIDO_REMITE == "No medido: márcalo en el flujo completo"
    assert NECESITA_CUELLO_REMITE == "No medido: necesita el cuello"
    sid = _sesion_completa(); _confirmar(sid)
    write_states(sid, {"morpho.neck_mm": "0", "morpho.dnr": "0", "morpho.ar": "0"})
    txt = _texto(_pdf(_datos(sid), tmp_path))
    assert txt.count(NO_MEDIDO_REMITE) == 1 and txt.count(NECESITA_CUELLO_REMITE) == 2
    assert "Sin cuello" not in txt


def test_los_datos_incompletos_se_enumeran_con_y(tmp_path):
    sid = _sesion_completa(); _confirmar(sid)
    d = _datos(sid)
    d.faltan = ["localización", "cuello", "relación domo-cuello"]
    txt = _texto(_pdf(d, tmp_path))
    assert "Datos incompletos: localización, cuello y relación domo-cuello." in txt
    d.faltan = ["localización"]
    assert "Datos incompletos: localización." in _texto(_pdf(d, tmp_path))
