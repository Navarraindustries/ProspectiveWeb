"""«Urgencias sin asignar»: la lista de las que abrió cada usuario.

Solo salen las marcadas como urgencia y sin paciente; cada usuario ve las suyas
y un administrador todas. El estado dice qué falta: segmentar, confirmar la
lesión o nada (ya hay recomendación).
"""
from __future__ import annotations

import json
import os
import shutil
import tempfile

_tmp = tempfile.mkdtemp(prefix="prospective_urgencia_lista_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")
os.environ["STORAGE_BACKEND"] = "local"
os.environ["STUDY_FILES_ROOT"] = f"{_tmp}/study_files"

from fastapi.testclient import TestClient

from main import app
from services.database import Base, SessionLocal, engine
from services.db_models import LesionConfirmation
from services.sessions import session_dir, session_subdir, write_states
from test_attach_session import _sesion
from test_urgencia_acceso import _medico

Base.metadata.create_all(bind=engine)
admin = TestClient(app, raise_server_exceptions=True)


def _guardar(c: TestClient, urgencia: bool = True) -> str:
    sid, _ = _sesion()
    r = c.post("/api/sessions/save", json={"session_id": sid, "current_step": 1,
                                           "label": "u", "urgencia": urgencia})
    assert r.status_code == 200, r.text
    return sid


def _confirmar(sid: str) -> None:
    db = SessionLocal()
    db.add(LesionConfirmation(session_id=sid, source="manual", retracted=False))
    db.commit(); db.close()


def _ids(c: TestClient) -> list[str]:
    r = c.get("/api/sessions/urgencias")
    assert r.status_code == 200, r.text
    return [i["session_id"] for i in r.json()]


def _item(c: TestClient, sid: str) -> dict:
    return next(i for i in c.get("/api/sessions/urgencias").json() if i["session_id"] == sid)


def test_lista_solo_urgencias_sin_paciente_del_usuario():
    a, _ = _medico(); b, _ = _medico()
    propia = _guardar(a)
    _guardar(a, urgencia=False)                       # sin paciente, no urgente
    adjunta = _guardar(a)
    r = a.post(f"/api/sessions/{adjunta}/attach", json={
        "new_patient": {"surname": "Adjunta"}, "new_case": {"dx_principal": "X"}})
    assert r.status_code == 200, r.text
    _guardar(b)                                        # urgencia de otro
    assert _ids(a) == [propia]


def test_admin_ve_todas_las_sin_asignar():
    a, _ = _medico(); b, _ = _medico()
    sa, sb = _guardar(a), _guardar(b)
    vistas = _ids(admin)
    assert sa in vistas and sb in vistas
    assert vistas.index(sb) < vistas.index(sa), "la más reciente primero"


def test_estados():
    a, _ = _medico()
    sid = _guardar(a)
    assert _item(a, sid)["estado"] == "sin_segmentar"
    assert _item(a, sid)["calidad"] is None and _item(a, sid)["recomendacion"] is None

    (session_subdir(sid, "meshes") / "vessel_tree.vtp").write_text("x")
    assert _item(a, sid)["estado"] == "sin_confirmar"

    write_states(sid, {
        "dicom.calidad": json.dumps({"nivel": "aceptable"}),
        "treatment.recommendation": "CLIPPING QUIRÚRGICO",
        "treatment.recommendation_key": "clip", "treatment.confidence": "Alta",
    })
    r = a.post("/api/sessions/save", json={"session_id": sid, "current_step": 4, "urgencia": True})
    assert r.status_code == 200, r.text
    it = _item(a, sid)
    assert it["estado"] == "sin_confirmar", "sin confirmación no hay «lista», aunque haya decisión"
    assert it["recomendacion"] == "Clipaje quirúrgico"
    assert it["calidad"] == "aceptable"
    _confirmar(sid)
    it = _item(a, sid)
    assert it["estado"] == "lista" and it["recomendacion"] == "Clipaje quirúrgico"


def test_malla_y_confirmacion_sin_decision_es_lista():
    a, _ = _medico()
    sid = _guardar(a)
    (session_subdir(sid, "meshes") / "vessel_tree.vtp").write_text("x")
    _confirmar(sid)
    it = _item(a, sid)
    assert it["estado"] == "lista" and it["recomendacion"] is None


def test_solo_en_la_guardada():
    a, _ = _medico()
    sid = _guardar(a)
    (session_subdir(sid, "meshes") / "vessel_tree.vtp").write_text("x")
    write_states(sid, {"dicom.calidad": json.dumps({"nivel": "bueno"})})
    a.post("/api/sessions/save", json={"session_id": sid, "current_step": 2, "urgencia": True})
    shutil.rmtree(session_dir(sid))                    # caducó la viva: queda la guardada
    it = _item(a, sid)
    assert it["estado"] == "sin_confirmar"
    assert it["calidad"] == "bueno"


def test_al_adjuntar_desaparece():
    a, _ = _medico()
    sid = _guardar(a)
    assert sid in _ids(a)
    r = a.post(f"/api/sessions/{sid}/attach", json={
        "new_patient": {"surname": "Adjunta2"}, "new_case": {"dx_principal": "X"}})
    assert r.status_code == 200, r.text
    assert sid not in _ids(a)
    assert sid not in _ids(admin)


def test_recomendacion_es_la_etiqueta_de_pantalla_y_pdf():
    # La misma etiqueta sin cifras que la pantalla única y el informe corto,
    # no el texto del motor.
    a, _ = _medico()
    sid = _guardar(a)
    write_states(sid, {"treatment.recommendation": "DISCUSIÓN MULTIDISCIPLINARIA (MDT)",
                       "treatment.recommendation_key": "mdt", "treatment.confidence": "Baja"})
    a.post("/api/sessions/save", json={"session_id": sid, "current_step": 4, "urgencia": True})
    assert _item(a, sid)["recomendacion"] == "Discusión multidisciplinaria"


def test_ruta_no_choca_con_session_id():
    assert admin.get("/api/sessions/urgencias").status_code == 200


def test_recomendacion_solo_en_la_guardada():
    a, _ = _medico()
    sid = _guardar(a)
    write_states(sid, {"treatment.recommendation": "TRATAMIENTO ENDOVASCULAR",
                       "treatment.recommendation_key": "endo", "treatment.confidence": "Alta"})
    a.post("/api/sessions/save", json={"session_id": sid, "current_step": 4, "urgencia": True})
    shutil.rmtree(session_dir(sid))
    it = _item(a, sid)
    assert it["recomendacion"] == "Tratamiento endovascular"


def _estado_txt(sid: str) -> str:
    return (session_dir(sid) / "state.txt").read_text(encoding="utf-8")


def test_blob_de_la_decision_solo_en_la_guardada():
    from routers.treatment import _decision_from_split_keys
    a, _ = _medico()
    sid = _guardar(a)
    write_states(sid, {"treatment.recommendation": "CLIPPING QUIRÚRGICO",
                       "treatment.recommendation_key": "clip", "treatment.confidence": "Alta"})
    blob = _decision_from_split_keys(sid)          # un blob válido, como lo escribe `decide`
    write_states(sid, {"treatment.result_json": blob.model_dump_json(),
                       "treatment.recommendation": "OTRA COSA", "treatment.recommendation_key": "endo"})
    a.post("/api/sessions/save", json={"session_id": sid, "current_step": 4, "urgencia": True})
    shutil.rmtree(session_dir(sid))
    assert _item(a, sid)["recomendacion"] == "Clipaje quirúrgico"


def test_blob_corrupto_no_inventa_recomendacion():
    a, _ = _medico()
    sid = _guardar(a)
    write_states(sid, {"treatment.result_json": "{no es json",
                       "treatment.recommendation": "CLIPPING QUIRÚRGICO",
                       "treatment.recommendation_key": "clip", "treatment.confidence": "Alta"})
    a.post("/api/sessions/save", json={"session_id": sid, "current_step": 4, "urgencia": True})
    shutil.rmtree(session_dir(sid))
    assert _item(a, sid)["recomendacion"] is None, "igual que stored_decision: ilegible = sin decisión"


def test_listar_no_escribe_el_estado():
    a, _ = _medico()
    sid = _guardar(a)
    write_states(sid, {"treatment.recommendation": "TRATAMIENTO ENDOVASCULAR",
                       "treatment.recommendation_key": "endo", "treatment.confidence": "Alta"})
    antes = _estado_txt(sid)
    assert _item(a, sid)["recomendacion"] == "Tratamiento endovascular"
    _item(a, sid)
    assert _estado_txt(sid) == antes
    assert "treatment.result_json" not in antes and "treatment.result_json" not in _estado_txt(sid)
