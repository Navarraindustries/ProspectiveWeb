"""Vista previa del WEB para la comparación: dibuja la pieza sin elegirla."""
from __future__ import annotations

import os
import tempfile

_tmp = tempfile.mkdtemp(prefix="prospective_web_vista_previa_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")

import numpy as np
import pytest
import vtk
from fastapi.testclient import TestClient
from vtkmodules.util.numpy_support import vtk_to_numpy

from main import app
from services.database import Base, engine
from services.segmentation import read_vtp, write_vtp
from services.sessions import create_session, read_state, session_subdir, write_states

Base.metadata.create_all(bind=engine)
client = TestClient(app, raise_server_exceptions=True)

TALLA = {"shape": "SL", "width_mm": 7, "height_mm": 4, "slot": 0}


def _sesion(con_plano: bool = True) -> str:
    sid = create_session()
    vals = {"morpho.max_diameter_mm": "6.0", "morpho.dome_height_mm": "5.0",
            "morpho.neck_mm": "4.5", "morpho.volume_mm3": "94.2", "morpho.dnr": "1.33"}
    if con_plano:
        s = vtk.vtkSphereSource(); s.SetRadius(3.0); s.SetCenter(0, 0, 3.0); s.Update()
        write_vtp(s.GetOutput(), session_subdir(sid, "meshes") / "aneurysm_sac.vtp")
        vals |= {"morpho.sac_vtp_name": "aneurysm_sac.vtp",
                 "morpho.plane_origin_x": "0", "morpho.plane_origin_y": "0",
                 "morpho.plane_origin_z": "0", "morpho.plane_normal_x": "0",
                 "morpho.plane_normal_y": "0", "morpho.plane_normal_z": "1"}
    write_states(sid, vals)
    return sid


def _previa(sid: str, **talla):
    return client.post(f"/api/web-sizing/{sid}/vista-previa", json=talla or TALLA)


def test_no_elige():
    sid = _sesion()
    antes = read_state(sid, "web.elegido", "")
    r = _previa(sid)
    assert r.status_code == 200
    assert read_state(sid, "web.elegido", "") == antes
    meshes = session_subdir(sid, "meshes")
    assert not (meshes / "web_elegido.vtp").exists()
    assert (meshes / "web_cmp_0.vtp").exists()
    # Con una pieza ya elegida, la vista previa no la toca.
    assert client.put(f"/api/web-sizing/{sid}/elegido", json={k: TALLA[k] for k in ("shape", "width_mm", "height_mm")}).status_code == 200
    elegido = read_state(sid, "web.elegido", "")
    pieza = meshes / "web_elegido.vtp"
    mtime = pieza.stat().st_mtime_ns
    assert _previa(sid, shape="SLS", width_mm=6, height_mm=4.6, slot=1).status_code == 200
    assert read_state(sid, "web.elegido", "") == elegido
    assert pieza.stat().st_mtime_ns == mtime


def test_pieza_en_el_plano():
    sid = _sesion()
    r = _previa(sid)
    assert "web_cmp_0.vtp?v=" in r.json()["mesh_url"]
    poly = read_vtp(session_subdir(sid, "meshes") / "web_cmp_0.vtp")
    p = vtk_to_numpy(poly.GetPoints().GetData())
    assert p[:, 2].min() == pytest.approx(0, abs=0.1) and p[:, 2].max() == pytest.approx(4, abs=0.1)
    assert np.ptp(p[:, 0]) == pytest.approx(7, abs=0.1)


def test_sin_plano():
    sid = _sesion(con_plano=False)
    r = _previa(sid)
    assert r.status_code == 200
    assert r.json() == {"mesh_url": None, "reason": "Sin plano del cuello"}
    assert not (session_subdir(sid, "meshes") / "web_cmp_0.vtp").exists()


def test_fuera_de_catalogo():
    sid = _sesion()
    assert _previa(sid, shape="SL", width_mm=7.3, height_mm=4, slot=0).status_code == 422
    assert _previa(sid, shape="SL", width_mm=7, height_mm=4, slot=2).status_code == 422


def test_invalidacion_borra_cmp():
    from services.invalidacion import olvidar_lo_medido_en_la_malla
    sid = _sesion()
    meshes = session_subdir(sid, "meshes")
    assert _previa(sid).status_code == 200
    assert (meshes / "web_cmp_0.vtp").exists()
    olvidar_lo_medido_en_la_malla(sid)
    assert not list(meshes.glob("web_cmp_*.vtp"))
