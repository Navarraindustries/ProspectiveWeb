"""Dispositivos propios: catálogo fuera de git, colocación frente al cuello y cuentas de la trenza."""
from __future__ import annotations

import json
import math
import os

os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")

import numpy as np
import pytest
import vtk
from fastapi.testclient import TestClient

from main import app
from services import dispositivos_propios as dp
from services.database import Base, engine
from services.sessions import create_session, session_subdir, write_state

Base.metadata.create_all(bind=engine)
client = TestClient(app, raise_server_exceptions=True)

DESCRIPCION = {"nombre": "Prueba", "stl": "prueba.stl", "eje": "y", "diametro_mm": 5.0, "largo_mm": 55.0,
               "zona_densa_mm": [20, 35], "hilos": 8, "hilo_mm": 0.1,
               "tramos": [{"desde": 0, "hasta": 20, "paso_mm": 10}, {"desde": 20, "hasta": 35, "paso_mm": 1},
                          {"desde": 35, "hasta": 55, "paso_mm": 10}]}


@pytest.fixture
def carpeta(tmp_path, monkeypatch):
    """Un tubo de Ø 5 × 55 mm a lo largo de Y, como el STL de un dispositivo."""
    c = vtk.vtkCylinderSource()
    c.SetRadius(2.5); c.SetHeight(55.0); c.SetCenter(0, 27.5, 0); c.SetResolution(24); c.CappingOff()
    t = vtk.vtkTriangleFilter(); t.SetInputConnection(c.GetOutputPort())
    w = vtk.vtkSTLWriter(); w.SetFileName(str(tmp_path / "prueba.stl")); w.SetInputConnection(t.GetOutputPort()); w.Write()
    (tmp_path / "prueba.json").write_text(json.dumps(DESCRIPCION), encoding="utf-8")
    monkeypatch.setenv(dp.VARIABLE, str(tmp_path))
    return tmp_path


def _recta(largo=100.0, radio=2.0):
    s = np.linspace(0, largo, int(largo * 4) + 1)
    return np.c_[s, np.zeros_like(s), np.zeros_like(s)], np.full(len(s), radio)


def test_sin_carpeta_no_hay_catalogo(tmp_path, monkeypatch):
    monkeypatch.setenv(dp.VARIABLE, str(tmp_path / "no-existe"))
    assert dp.listar() == []
    assert client.get("/api/dispositivos-propios").json() == []


def test_uno_mal_descrito_no_tumba_a_los_demas(carpeta):
    (carpeta / "roto.json").write_text("{", encoding="utf-8")
    (carpeta / "sin-stl.json").write_text(json.dumps({**DESCRIPCION, "stl": "falta.stl"}), encoding="utf-8")
    assert [d.id for d in dp.listar()] == ["prueba"]


def test_cobertura_y_alargamiento_de_la_trenza(carpeta):
    d = dp.buscar("prueba")
    cob = [d.cobertura(t) for t in d.tramos]
    assert cob[1] == pytest.approx(0.64, abs=0.02) and cob[0] == pytest.approx(0.093, abs=0.01)
    assert d.largo_comprimido(5.0) == pytest.approx(55.0, abs=0.01)
    assert d.largo_comprimido(4.0) > 150      # la zona densa casi no tiene paso: al comprimirse se estira mucho


def test_la_zona_densa_cae_en_el_cuello_y_sigue_la_curva(carpeta):
    d = dp.buscar("prueba")
    s = np.linspace(0, 80, 321)
    pts = np.c_[30 * np.sin(s / 30), 30 * (1 - np.cos(s / 30)), np.zeros_like(s)]
    c = dp.colocar(d, pts, np.full(len(s), 2.5), pts[160] + [0, 0, 2.5])
    assert c.cuello_mm == pytest.approx(40, abs=0.3)
    assert (c.desde_mm, c.hasta_mm) == pytest.approx((12.5, 67.5), abs=0.3)
    # Cada vértice queda a 2,5 mm del eje curvo (se dobla, no se queda recto).
    from scipy.spatial import cKDTree
    from vtk.util.numpy_support import vtk_to_numpy
    v = vtk_to_numpy(c.poly.GetPoints().GetData())
    fino = np.c_[30 * np.sin(np.linspace(0, 80, 8001) / 30), 30 * (1 - np.cos(np.linspace(0, 80, 8001) / 30)), np.zeros(8001)]
    assert np.allclose(cKDTree(fino).query(v)[0], 2.5, atol=0.05)
    assert c.avisos == []


def test_avisa_si_no_cabe_o_si_sobra(carpeta):
    d = dp.buscar("prueba")
    pts, r = _recta()
    estrecha = dp.colocar(d, pts, r, np.array([50.0, 0, 0]))
    assert "se alargaría" in estrecha.avisos[0]
    ancha = dp.colocar(d, pts, np.full(len(r), 3.0), np.array([50.0, 0, 0]))
    assert "no apoyaría" in ancha.avisos[0]
    with pytest.raises(ValueError, match="por el lado proximal"):
        dp.colocar(d, pts, r, np.array([10.0, 0, 0]))
    corrido = dp.colocar(d, pts, r, np.array([24.0, 0, 0]))          # faltaban 3,5 mm: se corre
    assert corrido.desde_mm == pytest.approx(0, abs=0.3) and "corrido 3,5 mm" in corrido.avisos[0]
    with pytest.raises(ValueError, match="del cuello"):
        dp.colocar(d, pts, r, np.array([50.0, 8, 0]))


def test_de_punta_a_punta(carpeta):
    sid = create_session()
    url = f"/api/dispositivos-propios/{sid}"
    assert client.get(url).json() is None
    assert client.post(url, json={"id": "otro"}).status_code == 404
    assert client.post(url, json={"id": "prueba"}).status_code == 422          # sin línea central
    pts, r = _recta()
    np.savez(session_subdir(sid, "meshes") / "centerline_points.npz", points=pts.astype(np.float32), radii=r.astype(np.float32))
    for k, v in zip("xyz", (50, 0, 0)):
        write_state(sid, f"morpho.neck_origin_{k}", str(v))
    res = client.post(url, json={"id": "prueba", "desplazamiento_mm": 2})
    assert res.status_code == 200, res.text
    assert res.json()["desde_mm"] == pytest.approx(52 - 27.5, abs=0.3)
    assert (session_subdir(sid, "meshes") / "propio.vtp").exists()
    assert client.get(url).json() == res.json()
    assert client.delete(url).status_code == 204
    assert client.get(url).json() is None
