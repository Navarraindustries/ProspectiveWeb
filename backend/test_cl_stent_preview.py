"""Vista previa del flow diverter sin guardar (comparación de dispositivos)."""
from __future__ import annotations

import os
import tempfile

_tmp = tempfile.mkdtemp(prefix="prospective_clstent_prev_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")

import numpy as np
from fastapi.testclient import TestClient

from main import app
from services.database import Base, engine
from services.device_state import read_stent
from services.invalidacion import olvidar_lo_medido_en_la_malla
from services.sessions import create_session, read_state, session_subdir

Base.metadata.create_all(bind=engine)
client = TestClient(app, raise_server_exceptions=True)


def _sesion(con_linea: bool = True) -> str:
    sid = create_session()
    if con_linea:
        t = np.linspace(0, np.pi, 40)
        pts = np.stack([20 * np.cos(t), 20 * np.sin(t), t * 3], axis=1).astype(np.float32)
        radii = np.full(40, 1.8, dtype=np.float32)
        np.savez(session_subdir(sid, "meshes") / "centerline_points.npz", points=pts, radii=radii)
    return sid


def _vista_previa(sid: str, slot: int = 0, **extra):
    cuerpo = {"device_id": None, "diameter_mm": 3.5, "length_mm": 20.0,
              "start_arc_mm": 5.0, "end_arc_mm": 40.0, "slot": slot, **extra}
    return client.post(f"/api/cl-stent/{sid}/vista-previa", json=cuerpo)


def test_no_guarda():
    sid = _sesion()
    antes = read_stent(sid)
    estado = (session_subdir(sid, "meshes").parent / "state.txt")
    texto_antes = estado.read_text(encoding="utf-8") if estado.exists() else ""
    r = _vista_previa(sid)
    assert r.status_code == 200, r.text
    assert read_stent(sid) == antes
    assert not (session_subdir(sid, "meshes") / "cl_stent.vtp").exists()
    assert (session_subdir(sid, "meshes") / "cl_stent_cmp_0.vtp").exists()
    texto_despues = estado.read_text(encoding="utf-8") if estado.exists() else ""
    assert texto_despues == texto_antes
    assert "cl_stent_cmp_0.vtp" in r.json()["stent_mesh_url"]
    assert "?v=" in r.json()["stent_mesh_url"]


def test_devuelve_cifras():
    a, b = _sesion(), _sesion()
    prev = _vista_previa(a).json()
    normal = client.post(f"/api/cl-stent/{b}", json={
        "session_id": b, "stent_diameter_mm": 3.5, "start_arc_mm": 5.0, "end_arc_mm": 40.0,
        "catalogue_length_mm": 20.0}).json()
    for k in ("length_mm", "nominal_diameter_mm", "mean_vessel_diameter_mm",
              "coverage_ratio", "total_arc_mm", "warning", "apposition", "coverage"):
        assert prev[k] == normal[k], k


def test_dos_huecos():
    sid = _sesion()
    assert _vista_previa(sid, 0).status_code == 200
    assert _vista_previa(sid, 1, diameter_mm=4.5).status_code == 200
    m = session_subdir(sid, "meshes")
    assert (m / "cl_stent_cmp_0.vtp").exists() and (m / "cl_stent_cmp_1.vtp").exists()
    assert (m / "cl_stent_cmp_0.vtp").read_bytes() != (m / "cl_stent_cmp_1.vtp").read_bytes()


def test_hueco_fuera_de_rango():
    assert _vista_previa(_sesion(), 2).status_code == 422


def test_sin_linea_central():
    sid = _sesion(con_linea=False)
    prev = _vista_previa(sid)
    normal = client.post(f"/api/cl-stent/{sid}", json={"session_id": sid, "stent_diameter_mm": 3.5})
    assert prev.status_code == normal.status_code == 409
    assert prev.json()["detail"] == normal.json()["detail"]


def test_invalidacion_borra_cmp():
    sid = _sesion()
    _vista_previa(sid, 0)
    _vista_previa(sid, 1)
    m = session_subdir(sid, "meshes")
    olvidar_lo_medido_en_la_malla(sid)
    assert not (m / "cl_stent_cmp_0.vtp").exists()
    assert not (m / "cl_stent_cmp_1.vtp").exists()
