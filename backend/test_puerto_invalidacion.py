# -*- coding: utf-8 -*-
"""Qué le pasa al plan del puerto tubular cuando cambia la malla, la serie o el volumen.

El plan es del cirujano: cambiar la malla o preprocesar solo descarta la medida
(se vuelve a medir con `stale`); cambiar de serie lo borra, porque A y B eran
puntos de otro volumen. Y al restaurar una sesión guardada el plan vuelve.
"""
from __future__ import annotations

import json

from conftest import anonymous_client  # noqa: F401 — asegura el arranque de conftest
from fastapi.testclient import TestClient

from main import app
from services.database import SessionLocal
from services.sessions import create_session, read_state, session_subdir, write_states

PLAN = {"a": {"x": 0, "y": 0, "z": 42}, "b": {"x": 0, "y": 0, "z": 0}}


def _sesion(con_malla: bool = True) -> str:
    """Una sesión con puerto guardado, trayectoria y dispositivos."""
    sid = create_session()
    if con_malla:
        (session_subdir(sid, "meshes") / "vessel_tree.vtp").write_bytes(b"x")
    c = TestClient(app)
    c.post("/api/auth/login", json={"username": "admin", "password": "admin123"})
    assert c.post(f"/api/port/{sid}", json=PLAN).status_code == 200
    write_states(sid, {
        "trajectory.entry_x": "1.0", "trajectory.target_x": "2.0",
        "devices.clips": json.dumps([{"name": "Clip 7 mm"}]),
        "devices.placed_clips.json": json.dumps({"clips": [{"x": 1}]}),
    })
    return sid


def _plan(sid: str):
    from routers.puerto import stored_port
    guardado = stored_port(sid)
    return guardado


def _otros(sid: str) -> dict:
    from routers.report import stored_trajectory
    return {
        "trayectoria": stored_trajectory(sid),
        "entry": read_state(sid, "trajectory.entry_x", ""),
        "target": read_state(sid, "trajectory.target_x", ""),
    }


def test_cambiar_la_malla_conserva_el_plan():
    from services.invalidacion import olvidar_lo_medido_en_la_malla
    sid = _sesion()
    assert _plan(sid)["result"] is not None
    olvidar_lo_medido_en_la_malla(sid)
    guardado = _plan(sid)
    assert guardado["plan"]["a"] == PLAN["a"] and guardado["plan"]["b"] == PLAN["b"]
    assert guardado["result"] is None
    assert guardado["stale"] is True


def test_cambiar_de_serie_borra_el_plan(monkeypatch):
    from routers import upload
    monkeypatch.setattr(upload, "scan_series", lambda d: [
        {"series_uid": "1.2.3", "n_slices": 200, "modality": "CT"},
        {"series_uid": "4.5.6", "n_slices": 150, "modality": "CT"},
    ])
    sid = _sesion()
    write_states(sid, {"dicom.series_id": "1.2.3"})
    c = TestClient(app)
    c.post("/api/auth/login", json={"username": "admin", "password": "admin123"})

    assert c.post(f"/api/upload/{sid}/series/1.2.3").status_code == 200
    assert _plan(sid) is not None                      # la misma serie: el plan sigue

    assert c.post(f"/api/upload/{sid}/series/4.5.6").status_code == 200
    assert _plan(sid) is None
    assert c.get(f"/api/port/{sid}").json()["plan"] is None


def test_preprocesar_conserva_el_plan():
    from services.invalidacion import olvidar_lo_hecho_sobre_el_volumen
    sid = _sesion()
    olvidar_lo_hecho_sobre_el_volumen(sid)
    guardado = _plan(sid)
    assert guardado is not None and guardado["plan"]["a"] == PLAN["a"]
    assert guardado["result"] is None
    assert not (session_subdir(sid, "meshes") / "vessel_tree.vtp").exists()
    assert guardado["stale"] is False                  # sin malla no hay nada que medir


def test_restaurar_devuelve_el_puerto():
    from routers.session_state import _restored_work
    sid = _sesion()
    db = SessionLocal()
    try:
        restaurado = _restored_work(sid, None, db)["port"]
    finally:
        db.close()
    assert restaurado["plan"]["a"] == PLAN["a"] and restaurado["plan"]["b"] == PLAN["b"]
    assert restaurado["revision"] == 1
    assert restaurado["result"]["depth_mm"] == 42.0


def test_restaurar_sin_puerto_devuelve_nulo():
    from routers.session_state import _restored_work
    sid = create_session()
    db = SessionLocal()
    try:
        assert _restored_work(sid, None, db)["port"] is None
    finally:
        db.close()


def test_lo_demas_no_cambia():
    from services.invalidacion import olvidar_lo_hecho_sobre_el_volumen, olvidar_lo_medido_en_la_malla
    # La malla y el volumen siguen borrando los dispositivos; la trayectoria
    # (puntos del cirujano) se queda en los dos casos, como antes.
    for olvidar in (olvidar_lo_medido_en_la_malla, olvidar_lo_hecho_sobre_el_volumen):
        sid = _sesion()
        antes = _otros(sid)
        olvidar(sid)
        despues = _otros(sid)
        assert despues["entry"] == antes["entry"] == "1.0"
        assert despues["target"] == antes["target"] == "2.0"
        assert despues["trayectoria"] == antes["trayectoria"]
        assert read_state(sid, "devices.clips", "") == ""
        assert read_state(sid, "devices.placed_clips.json", "") == ""
