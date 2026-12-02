"""Pasada visual de la vía rápida, parte de datos: la hora de apertura única,
la localización «Desconocida» al reabrir y descartar con la sesión viva propia."""
from __future__ import annotations

import os
import tempfile
from datetime import datetime, timezone

_tmp = tempfile.mkdtemp(prefix="prospective_urgencia_visual_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")
os.environ["STORAGE_BACKEND"] = "local"
os.environ["STUDY_FILES_ROOT"] = f"{_tmp}/study_files"

from fastapi.testclient import TestClient

from main import app
from services.database import Base, SessionLocal, engine
from services.db_models import PlanningSession
from services.sessions import SAVES_ROOT, create_session, session_exists, session_subdir
from test_urgencia_acceso import _guardada_de, _medico

Base.metadata.create_all(bind=engine)
admin = TestClient(app, raise_server_exceptions=True)

DESCONOCIDA = "Desconocida / No especificada"
ACOM = "ACA / ACoA — Arteria Comunicante Anterior"


def _con_malla() -> str:
    sid = create_session()
    (session_subdir(sid, "meshes") / "vessel_tree.vtp").write_text("x")
    return sid


def _guardar(c, sid, **extra):
    r = c.post("/api/sessions/save", json={"session_id": sid, "current_step": 1, "urgencia": True, **extra})
    assert r.status_code == 200, r.text
    return r


# ── Hora de apertura única ────────────────────────────────────────────────── #

def test_el_primer_guardado_escribe_la_apertura_y_no_se_pisa():
    sid = _con_malla()
    _guardar(admin, sid, urgencia_abierta_en="2026-11-30T22:48:00Z")
    _guardar(admin, sid, urgencia_abierta_en="2026-11-30T22:52:00Z")
    viva = admin.post(f"/api/sessions/{sid}/restore").json()
    assert viva["abierta_en"].startswith("2026-11-30T22:48:00")
    assert viva["created_at"] is not None
    # Reabrir la viva la devuelve igual.
    r = admin.post(f"/api/sessions/{viva['session_id']}/reopen").json()
    assert r["abierta_en"].startswith("2026-11-30T22:48:00")


def test_apertura_con_zona_se_guarda_en_utc():
    sid = _con_malla()
    _guardar(admin, sid, urgencia_abierta_en="2026-11-30T23:48:00+01:00")
    assert admin.post(f"/api/sessions/{sid}/restore").json()["abierta_en"].startswith("2026-11-30T22:48:00")


def test_sin_apertura_respaldo_a_created_at_en_restore_y_lista():
    sid = _con_malla()
    _guardar(admin, sid)   # sesión antigua: nunca envió la hora
    r = admin.post(f"/api/sessions/{sid}/restore").json()
    assert r["abierta_en"] == r["created_at"]
    item = next(i for i in admin.get("/api/sessions/urgencias").json() if i["session_id"] == sid)
    assert item["abierta_en"] == item["created_at"]


def test_la_lista_trae_la_apertura():
    sid = _con_malla()
    _guardar(admin, sid, urgencia_abierta_en="2026-11-30T22:48:00Z")
    item = next(i for i in admin.get("/api/sessions/urgencias").json() if i["session_id"] == sid)
    assert item["abierta_en"].startswith("2026-11-30T22:48:00")


def test_guardar_sobre_el_origen_conserva_la_apertura():
    sid = _con_malla()
    _guardar(admin, sid, urgencia_abierta_en="2026-11-30T22:48:00Z")
    viva = admin.post(f"/api/sessions/{sid}/restore").json()["session_id"]
    _guardar(admin, viva, urgencia_abierta_en="2026-12-01T09:00:00Z")
    assert admin.post(f"/api/sessions/{viva}/restore").json()["abierta_en"].startswith("2026-11-30T22:48:00")


# ── Referencia única (revisión final, I1) ─────────────────────────────────── #

def _item(sid: str) -> dict:
    return next(i for i in admin.get("/api/sessions/urgencias").json() if i["session_id"] == sid)


def test_la_referencia_viaja_en_restore_reopen_y_lista():
    sid = _con_malla()
    _guardar(admin, sid)
    assert _item(sid)["ref"] == sid[:8]
    viva = admin.post(f"/api/sessions/{sid}/restore").json()
    assert viva["ref"] == sid[:8]
    assert admin.post(f"/api/sessions/{viva['session_id']}/reopen").json()["ref"] == sid[:8]


def test_abrir_y_guardar_no_cambia_la_referencia():
    sid = _con_malla()
    _guardar(admin, sid)
    viva = admin.post(f"/api/sessions/{sid}/restore").json()["session_id"]
    _guardar(admin, viva)                 # la fila pasa al id nuevo
    assert _item(viva)["ref"] == sid[:8]
    otra = admin.post(f"/api/sessions/{viva}/restore").json()
    assert otra["ref"] == sid[:8]
    _guardar(admin, otra["session_id"])
    assert _item(otra["session_id"])["ref"] == sid[:8]


def test_guardar_sin_la_marca_una_urgencia_reabierta_conserva_la_referencia():
    """«Guardar progreso» del flujo completo no manda `urgencia`: la fila ya lo es."""
    sid = _con_malla()
    _guardar(admin, sid)
    viva = admin.post(f"/api/sessions/{sid}/restore").json()["session_id"]
    r = admin.post("/api/sessions/save", json={"session_id": viva, "current_step": 3})
    assert r.status_code == 200, r.text
    assert _item(viva)["ref"] == sid[:8]


# ── Localización al reabrir ───────────────────────────────────────────────── #

def _con_sitio(sitio: str) -> str:
    sid = _con_malla()
    r = admin.put(f"/api/morphometry/{sid}/site", json={"site": sitio})
    assert r.status_code == 200, r.text
    _guardar(admin, sid)
    return sid


def test_la_localizacion_desconocida_vuelve_al_restaurar_y_reabrir():
    sid = _con_sitio(DESCONOCIDA)
    viva = admin.post(f"/api/sessions/{sid}/restore").json()
    assert viva["site"] == DESCONOCIDA
    assert admin.post(f"/api/sessions/{viva['session_id']}/reopen").json()["site"] == DESCONOCIDA


def test_una_localizacion_real_vuelve_al_restaurar():
    sid = _con_sitio(ACOM)
    assert admin.post(f"/api/sessions/{sid}/restore").json()["site"] == ACOM


def test_sin_localizacion_elegida_vuelve_null():
    sid = _con_malla()
    _guardar(admin, sid)
    assert admin.post(f"/api/sessions/{sid}/restore").json()["site"] is None


# ── Descartar con la sesión viva propia ───────────────────────────────────── #

def _existe_fila(sid: str) -> bool:
    db = SessionLocal()
    try:
        return db.query(PlanningSession).filter_by(session_id=sid).first() is not None
    finally:
        db.close()


def test_descartar_con_la_viva_propia_la_borra_y_despues_la_guardada():
    c, _ = _medico()
    sid = _guardada_de(c)
    viva = c.post(f"/api/sessions/{sid}/restore").json()["session_id"]
    r = c.delete(f"/api/sessions/saved/{sid}")
    assert r.status_code == 200 and r.json() == {"vivas_cerradas": [viva]}
    assert not session_exists(viva) and not (SAVES_ROOT / sid).exists() and not _existe_fila(sid)


def test_descartar_con_la_viva_de_un_administrador_es_409_aunque_el_dueno_sea_el_medico():
    # El administrador reanuda: la copia conserva al médico como dueño (.owner),
    # pero quien la tiene abierta es el administrador y es su trabajo sin guardar.
    a, _ = _medico()
    sid = _guardada_de(a)
    viva_admin = admin.post(f"/api/sessions/{sid}/restore").json()["session_id"]
    r = a.delete(f"/api/sessions/saved/{sid}")
    assert r.status_code == 409
    assert r.json()["detail"] == ("La está usando otra persona: no se puede descartar hasta que la "
                                  "cierre o caduque.")
    assert session_exists(viva_admin) and (SAVES_ROOT / sid).is_dir() and _existe_fila(sid)


def test_el_administrador_descarta_su_propia_copia_abierta():
    a, _ = _medico()
    sid = _guardada_de(a)
    viva_admin = admin.post(f"/api/sessions/{sid}/restore").json()["session_id"]
    r = admin.delete(f"/api/sessions/saved/{sid}")
    assert r.status_code == 200 and r.json() == {"vivas_cerradas": [viva_admin]}
    assert not session_exists(viva_admin) and not (SAVES_ROOT / sid).exists() and not _existe_fila(sid)


def test_con_una_viva_de_cada_uno_no_se_borra_nada():
    a, _ = _medico()
    sid = _guardada_de(a)
    viva_a = a.post(f"/api/sessions/{sid}/restore").json()["session_id"]
    viva_admin = admin.post(f"/api/sessions/{sid}/restore").json()["session_id"]
    assert a.delete(f"/api/sessions/saved/{sid}").status_code == 409
    assert admin.delete(f"/api/sessions/saved/{sid}").status_code == 409
    assert session_exists(viva_a) and session_exists(viva_admin) and (SAVES_ROOT / sid).is_dir()


def test_viva_antigua_sin_quien_la_abrio_cae_al_dueno():
    from services.sessions import _live
    c, uid = _medico()
    sid = _guardada_de(c)
    viva = c.post(f"/api/sessions/{sid}/restore").json()["session_id"]
    # Una viva de antes de registrar quién la abrió: sin la clave, manda el dueño.
    estado = _live(viva) / "state.txt"
    estado.write_text("\n".join(l for l in estado.read_text(encoding="utf-8").splitlines()
                                if not l.startswith("origin.restored_by")) + "\n", encoding="utf-8")
    assert c.delete(f"/api/sessions/saved/{sid}").status_code == 200
    assert not session_exists(viva)


def test_el_descarte_apunta_las_vivas_cerradas_en_la_auditoria():
    import json
    from services.audit import SkullChain
    c, _ = _medico()
    sid = _guardada_de(c)
    viva = c.post(f"/api/sessions/{sid}/restore").json()["session_id"]
    c.delete(f"/api/sessions/saved/{sid}")
    bor = [b for b in SkullChain.instance().get_all_blocks() if b["action"] == "SAVED_SESSION_DELETED"][-1]
    assert json.loads(bor["payload_json"])["vivas_cerradas"] == [viva]
