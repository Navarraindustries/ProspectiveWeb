"""Sesiones sin paciente: las reanuda solo quien las abrió o un administrador.

`restore_session` pedía `require_patient`, y sin paciente ese permiso se daba a
cualquiera que supiera el identificador de la guardada. Ahora el dueño (el
fichero `.owner`) manda; sin dueño, solo un administrador. Al asignar la sesión
a un paciente por otra persona, quien la abrió no pierde de vista el caso.
"""
from __future__ import annotations

import os
import tempfile
import uuid

_tmp = tempfile.mkdtemp(prefix="prospective_urgencia_acceso_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")
os.environ["STORAGE_BACKEND"] = "local"
os.environ["STUDY_FILES_ROOT"] = f"{_tmp}/study_files"

import shutil

from fastapi.testclient import TestClient

from main import app
from services.access import can_access_patient
from services.auth_service import create_access_token, get_password_hash
from services.database import Base, SessionLocal, engine
from services.db_models import PatientShare, User
from services.sessions import OWNER_FILE, _saved, session_dir, session_owner, session_subdir, write_states
from test_attach_session import _sesion

Base.metadata.create_all(bind=engine)
admin = TestClient(app, raise_server_exceptions=True)


def _medico() -> tuple[TestClient, int]:
    nombre = f"u-{uuid.uuid4().hex[:8]}"
    db = SessionLocal()
    u = User(username=nombre, hashed_password=get_password_hash("x-123456"), role="medico",
             full_name=nombre, is_active=True, status=User.STATUS_ACTIVE)
    db.add(u); db.commit(); uid = u.id; db.close()
    c = TestClient(app, raise_server_exceptions=True)
    c.headers["Authorization"] = f"Bearer {create_access_token(subject=nombre)}"
    return c, uid


def _guardada_de(c: TestClient) -> str:
    """Abre una sesión como `c` y la guarda sin paciente."""
    sid, _ = _sesion()
    r = c.post("/api/sessions/save", json={"session_id": sid, "current_step": 1, "label": "u"})
    assert r.status_code == 200, r.text
    return sid


def test_restore_sin_paciente_de_otro_da_403():
    a, _ = _medico(); b, _ = _medico()
    sid = _guardada_de(a)
    assert b.post(f"/api/sessions/{sid}/restore").status_code == 403


def test_restore_sin_paciente_del_dueno_y_admin_200():
    a, _ = _medico()
    sid = _guardada_de(a)
    assert a.post(f"/api/sessions/{sid}/restore").status_code == 200
    assert admin.post(f"/api/sessions/{sid}/restore").status_code == 200


def test_restore_sin_paciente_ni_dueno_solo_admin():
    a, _ = _medico(); b, _ = _medico()
    sid = _guardada_de(a)
    shutil.rmtree(session_dir(sid))          # solo queda la copia guardada
    (_saved(sid) / OWNER_FILE).unlink(missing_ok=True)
    assert session_owner(sid) is None
    # Tocar la guardada por otra ruta tampoco la hace de B.
    b.get("/api/ground-truth/current", params={"session_id": sid})
    assert session_owner(sid) is None
    assert b.post(f"/api/sessions/{sid}/restore").status_code == 403
    assert admin.post(f"/api/sessions/{sid}/restore").status_code == 200
    assert session_owner(sid) is None


def test_el_dueno_viaja_a_la_guardada():
    a, uid = _medico()
    sid = _guardada_de(a)
    shutil.rmtree(session_dir(sid))
    assert session_owner(sid) == uid


def test_asignar_por_otro_comparte_con_quien_abrio():
    a, uid = _medico()
    sid = _guardada_de(a)
    r = admin.post(f"/api/sessions/{sid}/attach", json={
        "new_patient": {"surname": "Prueba", "hospital_id": f"HC-{uuid.uuid4().hex[:8]}"},
        "new_case": {"dx_principal": "Aneurisma"}})
    assert r.status_code == 200, r.text
    pid = r.json()["patient"]["id"]
    db = SessionLocal()
    try:
        assert db.query(PatientShare).filter_by(patient_id=pid, user_id=uid).count() == 1
        assert can_access_patient(db, db.get(User, uid), pid)
    finally:
        db.close()


def test_asignar_tras_reanudar_comparte_con_el_abridor_original():
    a, uid = _medico()
    sid = _guardada_de(a)
    nuevo = admin.post(f"/api/sessions/{sid}/restore").json()["session_id"]
    r = admin.post(f"/api/sessions/{nuevo}/attach", json={
        "new_patient": {"surname": "Reanudada", "hospital_id": f"HC-{uuid.uuid4().hex[:8]}"},
        "new_case": {"dx_principal": "Aneurisma"}})
    assert r.status_code == 200, r.text
    db = SessionLocal()
    try:
        assert db.query(PatientShare).filter_by(patient_id=r.json()["patient"]["id"], user_id=uid).count() == 1
    finally:
        db.close()


def test_el_compartido_automatico_deja_quien_lo_asigno_y_auditoria():
    import json
    from services.audit import SkullChain
    a, uid = _medico()
    sid = _guardada_de(a)
    r = admin.post(f"/api/sessions/{sid}/attach", json={
        "new_patient": {"surname": "Auditada", "hospital_id": f"HC-{uuid.uuid4().hex[:8]}"},
        "new_case": {"dx_principal": "Aneurisma"}})
    pid = r.json()["patient"]["id"]
    db = SessionLocal()
    try:
        asignador = db.query(User).filter_by(username="admin").one().id
        assert db.query(PatientShare).filter_by(patient_id=pid, user_id=uid).one().shared_by == asignador
    finally:
        db.close()
    bloques = [b for b in SkullChain.instance().get_all_blocks() if b["action"] == "PATIENT_SHARED"]
    assert json.loads(bloques[-1]["payload_json"]) == {"patient_id": pid, "user_ids": [uid]}


def test_asignar_el_mismo_no_crea_compartido():
    a, _ = _medico()
    sid = _guardada_de(a)
    antes = _compartidos()
    r = a.post(f"/api/sessions/{sid}/attach", json={
        "new_patient": {"surname": "Propia", "hospital_id": f"HC-{uuid.uuid4().hex[:8]}"},
        "new_case": {"dx_principal": "Aneurisma"}})
    assert r.status_code == 200, r.text
    assert _compartidos() == antes


def _compartidos() -> int:
    db = SessionLocal()
    try:
        return db.query(PatientShare).count()
    finally:
        db.close()


def test_confirmacion_sobrevive_a_reanudar():
    a, _ = _medico()
    sid, _hc = _sesion()
    write_states(sid, {"detect.n_candidates": "1", "detect.cand_001.centroid_x": "1",
                       "detect.cand_001.centroid_y": "2", "detect.cand_001.centroid_z": "3",
                       "detect.cand_001.diameter_mm": "5"})
    assert a.post("/api/ground-truth", json={
        "session_id": sid, "source": "candidate", "candidate_id": "cand-001"}).status_code == 201
    assert a.post("/api/sessions/save", json={"session_id": sid, "current_step": 1, "label": "u"}).status_code == 200
    r = a.post(f"/api/sessions/{sid}/restore")
    assert r.status_code == 200, r.text
    assert r.json()["lesion_confirmed"] is True
    nuevo = r.json()["session_id"]
    c = a.get("/api/ground-truth/current", params={"session_id": nuevo})
    assert c.status_code == 200 and c.json() is not None


# ── Descartar y renombrar una guardada sin paciente ────────────────────────── #

def test_descartar_sin_paciente_lo_puede_quien_la_abrio():
    a, _ = _medico()
    sid = _guardada_de(a)
    shutil.rmtree(session_dir(sid))          # sin la viva (si no, 409 por origen abierto)
    r = a.delete(f"/api/sessions/saved/{sid}")
    assert r.status_code == 200, r.text


def test_descartar_sin_paciente_de_otro_da_403():
    a, _ = _medico(); b, _ = _medico()
    sid = _guardada_de(a)
    shutil.rmtree(session_dir(sid))
    r = b.delete(f"/api/sessions/saved/{sid}")
    assert r.status_code == 403
    assert r.json()["detail"] == "No autorizado sobre esta sesión."
    assert admin.delete(f"/api/sessions/saved/{sid}").status_code == 200


def test_descartar_sin_paciente_ni_dueno_solo_admin():
    a, _ = _medico()
    sid = _guardada_de(a)
    shutil.rmtree(session_dir(sid))
    (_saved(sid) / OWNER_FILE).unlink(missing_ok=True)
    assert a.delete(f"/api/sessions/saved/{sid}").status_code == 403
    assert admin.delete(f"/api/sessions/saved/{sid}").status_code == 200


def test_renombrar_sin_paciente_sigue_la_misma_regla():
    a, _ = _medico(); b, _ = _medico()
    sid = _guardada_de(a)
    assert b.patch(f"/api/sessions/saved/{sid}", json={"label": "otra"}).status_code == 403
    r = a.patch(f"/api/sessions/saved/{sid}", json={"label": "Mía"})
    assert r.status_code == 200, r.text
    assert r.json()["label"] == "Mía"


# ── Un administrador abre la urgencia: no se la quita a quien la abrió ─────── #

def test_admin_abre_y_guarda_sobre_el_origen_y_el_abridor_la_conserva():
    a, uid = _medico()
    sid, _ = _sesion()
    assert a.post("/api/sessions/save", json={
        "session_id": sid, "current_step": 1, "label": "u", "urgencia": True}).status_code == 200
    nuevo = admin.post(f"/api/sessions/{sid}/restore").json()["session_id"]
    assert session_owner(nuevo) == uid, "la viva del administrador sigue siendo de quien la abrió"
    r = admin.post("/api/sessions/save", json={"session_id": nuevo, "current_step": 4, "urgencia": True})
    assert r.status_code == 200, r.text
    assert nuevo in [i["session_id"] for i in a.get("/api/sessions/urgencias").json()]
    assert a.post(f"/api/sessions/{nuevo}/restore").status_code == 200


def test_restaurar_con_paciente_sigue_siendo_de_quien_reanuda():
    # Con paciente manda la ficha: la viva es de quien la reanuda, como siempre.
    a, uid = _medico()
    sid = _guardada_de(a)
    r = a.post(f"/api/sessions/{sid}/attach", json={
        "new_patient": {"surname": "ConFicha", "hospital_id": f"HC-{uuid.uuid4().hex[:8]}"},
        "new_case": {"dx_principal": "Aneurisma"}})
    assert r.status_code == 200, r.text
    a.post("/api/sessions/save", json={"session_id": sid, "current_step": 1})
    nuevo = admin.post(f"/api/sessions/{sid}/restore").json()["session_id"]
    db = SessionLocal()
    try:
        admin_id = db.query(User).filter_by(username="admin").one().id
    finally:
        db.close()
    assert session_owner(nuevo) == admin_id


# ── Dueño con la cuenta borrada ────────────────────────────────────────────── #

def test_asignar_con_el_abridor_borrado_no_falla():
    a, uid = _medico()
    sid = _guardada_de(a)
    db = SessionLocal()
    try:
        db.delete(db.get(User, uid)); db.commit()
    finally:
        db.close()
    r = admin.post(f"/api/sessions/{sid}/attach", json={
        "new_patient": {"surname": "Huerfana", "hospital_id": f"HC-{uuid.uuid4().hex[:8]}"},
        "new_case": {"dx_principal": "Aneurisma"}})
    assert r.status_code == 200, r.text
    db = SessionLocal()
    try:
        assert db.query(PatientShare).filter_by(patient_id=r.json()["patient"]["id"]).count() == 0
    finally:
        db.close()
