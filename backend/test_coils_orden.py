# -*- coding: utf-8 -*-
"""La maraña de coils sale con orden de aparición y centro de cada esfera.

El frontend anima la maraña leyendo los datos de punto `orden` y `centro`:
primero la pared del saco, luego el interior, y en cada grupo del domo al cuello.
"""
from __future__ import annotations

import math

import numpy as np
import pytest
import vtk
from fastapi.testclient import TestClient
from vtk.util.numpy_support import vtk_to_numpy

from main import app
from services import devices

client = TestClient(app)

R_SACO = 5.0
ORIGEN = np.array([0.0, 0.0, 0.0])
NORMAL = np.array([0.0, 0.0, 1.0])


def _saco() -> vtk.vtkPolyData:
    """Saco esférico de radio 5 apoyado en z = 0 (centro en z = 5)."""
    s = vtk.vtkSphereSource()
    s.SetRadius(R_SACO)
    s.SetCenter(0.0, 0.0, R_SACO)
    s.SetThetaResolution(32)
    s.SetPhiResolution(32)
    s.Update()
    return s.GetOutput()


def _esferas(malla: vtk.vtkPolyData, n_esferas: int):
    """Trocea la malla en sus esferas (puntos contiguos y del mismo tamaño)."""
    pts = vtk_to_numpy(malla.GetPoints().GetData())
    orden = vtk_to_numpy(malla.GetPointData().GetArray("orden"))
    centro = vtk_to_numpy(malla.GetPointData().GetArray("centro"))
    por = len(pts) // n_esferas
    return [
        (pts[i * por:(i + 1) * por], orden[i * por:(i + 1) * por], centro[i * por:(i + 1) * por])
        for i in range(n_esferas)
    ]


def _masa(**kw):
    malla, placed = devices.coil_mass_in_sac(_saco(), 120.0, **kw)
    assert malla.GetNumberOfPoints() > 0
    r = ((3.0 * 120.0) / (4.0 * math.pi * 60)) ** (1.0 / 3.0)
    return malla, r


def _dist_pared(c: np.ndarray) -> float:
    return R_SACO - float(np.linalg.norm(c - np.array([0.0, 0.0, R_SACO])))


def _centros(malla, r):
    n = malla.GetNumberOfPoints() // 82  # esfera de 10x10: 82 puntos
    return n, _esferas(malla, n)


def test_trae_orden_y_centro():
    malla, r = _masa(origen_cuello=ORIGEN, normal_cuello=NORMAL)
    pd = malla.GetPointData()
    assert pd.GetArray("orden") is not None and pd.GetArray("centro") is not None
    assert pd.GetArray("orden").GetNumberOfTuples() == malla.GetNumberOfPoints()
    assert pd.GetArray("centro").GetNumberOfComponents() == 3
    n, esferas = _centros(malla, r)
    for pts, orden, centro in esferas:
        assert np.ptp(orden) == 0.0
        assert 0.0 <= orden[0] <= 1.0
        assert np.all(centro == centro[0])
        assert np.all(np.linalg.norm(pts - centro[0], axis=1) <= r + 1e-4)


def test_primero_la_pared():
    malla, r = _masa(origen_cuello=ORIGEN, normal_cuello=NORMAL)
    _, esferas = _centros(malla, r)
    pared = [o[0] for _, o, c in esferas if _dist_pared(c[0]) < 1.5 * r]
    interior = [o[0] for _, o, c in esferas if _dist_pared(c[0]) >= 1.5 * r]
    assert pared and interior
    assert np.mean(pared) < np.mean(interior)


def test_dentro_de_cada_grupo_del_domo_al_cuello():
    malla, r = _masa(origen_cuello=ORIGEN, normal_cuello=NORMAL)
    _, esferas = _centros(malla, r)
    for es_pared in (True, False):
        grupo = [(o[0], float(np.dot(c[0] - ORIGEN, NORMAL)))
                 for _, o, c in esferas if (_dist_pared(c[0]) < 1.5 * r) == es_pared]
        grupo.sort()  # por orden creciente
        alturas = [h for _, h in grupo]
        assert alturas == sorted(alturas, reverse=True)


def test_sin_cuello_sigue_saliendo():
    malla, r = _masa()
    n, esferas = _centros(malla, r)
    ords = np.array([o[0] for _, o, _ in esferas])
    assert ords.min() == 0.0 and ords.max() == pytest.approx(1.0)
    pared = [o[0] for _, o, c in esferas if _dist_pared(c[0]) < 1.5 * r]
    interior = [o[0] for _, o, c in esferas if _dist_pared(c[0]) >= 1.5 * r]
    assert max(pared) < min(interior)


def test_ruta_lo_pasa():
    from services.segmentation import read_vtp, write_vtp
    from services.sessions import create_session, session_subdir, write_state
    sid = create_session()
    write_vtp(_saco(), session_subdir(sid, "meshes") / "aneurysm_sac.vtp")
    for k, v in dict(sac_vtp_name="aneurysm_sac.vtp", volume_mm3="523.6", neck_mm="4",
                     neck_origin_x="0", neck_origin_y="0", neck_origin_z="0.5",
                     axis_x="0", axis_y="0", axis_z="1").items():
        write_state(sid, f"morpho.{k}", v)
    r = client.post("/api/coils/plan", json={"session_id": sid, "placements": [
        {"coil_id": "target-360-standard-8mm-20cm",
         "position": {"x": 0.0, "y": 0.0, "z": 0.0}, "packing_density": 0.25}]})
    assert r.status_code == 200, r.text
    malla = read_vtp(session_subdir(sid, "meshes") / "coils_placed.vtp")
    assert malla.GetNumberOfPoints() > 0
    assert malla.GetPointData().GetArray("orden") is not None
    assert malla.GetPointData().GetArray("centro") is not None
    # Con el plano pasado, la pared sale del domo al cuello (altura descendente);
    # sin él, el orden de empate sería el del muestreo aleatorio.
    n, esferas = _centros(malla, ((3.0 * 120.0) / (4.0 * math.pi * 60)) ** (1.0 / 3.0))
    r = float(np.linalg.norm(esferas[0][0][0] - esferas[0][2][0]))
    grupo = sorted((o[0], float(c[0][2])) for _, o, c in esferas if _dist_pared(c[0]) < 1.5 * r)
    assert len(grupo) > 3
    alturas = [h for _, h in grupo]
    assert alturas == sorted(alturas, reverse=True)
