"""La marca `urgencia` de la sesión guardada (vía rápida de urgencia).

La pone el guardado y nunca se quita; la devuelven el listado y la restauración.
"""
from __future__ import annotations

import importlib.util
import os
import tempfile
from pathlib import Path
from typing import Generator

_tmp = tempfile.mkdtemp(prefix="prospective_urgencia_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")

from alembic.migration import MigrationContext  # noqa: E402
from alembic.operations import Operations  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import text  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from main import app  # noqa: E402
from services.database import Base, engine, get_db  # noqa: E402
from services.db_models import PlanningSession  # noqa: E402
from services.sessions import create_session, session_subdir  # noqa: E402

_Local = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def _db() -> Generator:
    db = _Local()
    try:
        yield db
    finally:
        db.close()


app.dependency_overrides[get_db] = _db
Base.metadata.create_all(bind=engine)
client = TestClient(app, raise_server_exceptions=True)   # admin (conftest)


def _con_volumen() -> str:
    sid = create_session()
    (session_subdir(sid, "meshes") / "vessel_tree.vtp").write_text("x")
    return sid


def _fila(sid: str) -> PlanningSession:
    db = _Local()
    try:
        ps = db.query(PlanningSession).filter_by(session_id=sid).one()
        db.expunge(ps)
        return ps
    finally:
        db.close()


def _guardar(sid: str, **extra) -> None:
    r = client.post("/api/sessions/save", json={"session_id": sid, "current_step": 1, **extra})
    assert r.status_code == 200, r.text


def test_guardar_con_urgencia_marca_la_fila():
    sid = _con_volumen()
    _guardar(sid, urgencia=True)
    assert _fila(sid).urgencia is True


def test_guardar_sin_urgencia_deja_la_fila_en_falso():
    sid = _con_volumen()
    _guardar(sid)
    assert _fila(sid).urgencia is False


def test_guardar_otra_vez_sin_urgencia_no_la_quita():
    sid = _con_volumen()
    _guardar(sid, urgencia=True)
    _guardar(sid)
    assert _fila(sid).urgencia is True


def test_restore_y_reopen_devuelven_urgencia():
    sid = _con_volumen()
    _guardar(sid, urgencia=True)
    r = client.post(f"/api/sessions/{sid}/restore")
    assert r.status_code == 200, r.text
    assert r.json()["urgencia"] is True
    viva = r.json()["session_id"]
    r = client.post(f"/api/sessions/{viva}/reopen")
    assert r.status_code == 200, r.text
    assert r.json()["urgencia"] is True


def test_restore_de_una_normal_devuelve_falso():
    sid = _con_volumen()
    _guardar(sid)
    assert client.post(f"/api/sessions/{sid}/restore").json()["urgencia"] is False


def test_guardar_sobre_el_origen_marca_y_conserva_la_urgencia():
    # Reanudada y guardada sobre su origen (overwrite_origin): la marca viaja.
    sid = _con_volumen()
    _guardar(sid)
    viva = client.post(f"/api/sessions/{sid}/restore").json()["session_id"]
    _guardar(viva, urgencia=True)
    assert _fila(viva).urgencia is True
    otra = client.post(f"/api/sessions/{viva}/restore").json()["session_id"]
    _guardar(otra)
    assert _fila(otra).urgencia is True


def test_el_listado_trae_urgencia():
    sid = _con_volumen()
    _guardar(sid, urgencia=True)
    items = client.get("/api/sessions").json()
    assert [i["urgencia"] for i in items if i["session_id"] == sid] == [True]


def test_migracion_0009_idempotente():
    ruta = Path(__file__).parent / "migrations" / "versions" / "0009_sesion_urgencia.py"
    spec = importlib.util.spec_from_file_location("mig0009", ruta)
    mig = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mig)
    with engine.connect() as c:
        with Operations.context(MigrationContext.configure(c)):
            mig.upgrade()       # create_all ya creó la columna: no falla
            mig.upgrade()
        cols = [r[1] for r in c.execute(text("PRAGMA table_info(planning_sessions)"))]
    assert cols.count("urgencia") == 1


def test_restore_devuelve_cuando_se_abrio():
    # La cabecera de la pantalla única pone la hora en que se abrió la urgencia
    # (el primer guardado), no la de adquisición del DICOM.
    sid = _con_volumen()
    _guardar(sid, urgencia=True)
    creada = _fila(sid).created_at
    r = client.post(f"/api/sessions/{sid}/restore")
    assert r.status_code == 200, r.text
    from datetime import datetime
    assert datetime.fromisoformat(r.json()["created_at"]).replace(tzinfo=None) == creada.replace(tzinfo=None)
