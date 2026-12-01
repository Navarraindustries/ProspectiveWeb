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
