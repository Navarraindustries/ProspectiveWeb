"""El WEB elegido: su talla, su pieza 3D y su línea en el informe (vídeo del caso).

La talla se guarda en la sesión (`web.elegido`); no cuenta como dispositivo
colocado: es un dimensionado, y el informe lo dice.
"""
from __future__ import annotations

import os
import tempfile

_tmp = tempfile.mkdtemp(prefix="prospective_web_elegido_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")

import numpy as np
import pymupdf
import pytest
import vtk
from fastapi.testclient import TestClient
from vtkmodules.util.numpy_support import vtk_to_numpy

from main import app
from services.database import Base, engine
from services.report_generator import ReportGenerator, build_report_data_from_session
from services.resumen_dispositivos import resumen_dispositivos
from services.segmentation import write_vtp
from services.sessions import create_session, session_subdir, write_state, write_states
from services.web_barril import barril_web

Base.metadata.create_all(bind=engine)
client = TestClient(app, raise_server_exceptions=True)

TALLA = {"shape": "SL", "width_mm": 7, "height_mm": 4}


def _saco() -> vtk.vtkPolyData:
    s = vtk.vtkSphereSource(); s.SetRadius(3.0)
    s.SetCenter(0, 0, 3.0); s.Update()
    return s.GetOutput()


def _sesion(con_plano: bool = True) -> str:
    sid = create_session()
    vals = {"morpho.max_diameter_mm": "6.0", "morpho.dome_height_mm": "5.0",
            "morpho.neck_mm": "4.5", "morpho.volume_mm3": "94.2", "morpho.dnr": "1.33"}
    if con_plano:
        write_vtp(_saco(), session_subdir(sid, "meshes") / "aneurysm_sac.vtp")
        vals |= {"morpho.sac_vtp_name": "aneurysm_sac.vtp",
                 "morpho.plane_origin_x": "0", "morpho.plane_origin_y": "0",
                 "morpho.plane_origin_z": "0", "morpho.plane_normal_x": "0",
                 "morpho.plane_normal_y": "0", "morpho.plane_normal_z": "1"}
    write_states(sid, vals)
    return sid


def _elegir(sid: str, **talla):
    return client.put(f"/api/web-sizing/{sid}/elegido", json=talla or TALLA)


def _vtp(sid: str):
    return session_subdir(sid, "meshes") / "web_elegido.vtp"


def _limites(poly):
    p = vtk_to_numpy(poly.GetPoints().GetData())
    return p.min(axis=0), p.max(axis=0)


def test_barril_mide_lo_pedido():
    poly = barril_web(np.array([0.0, 0, 0]), np.array([0.0, 0, 1]), 7, 4)
    x0, x1, y0, y1, z0, z1 = poly.GetBounds()
    assert x1 - x0 == pytest.approx(7, abs=0.1)
    assert y1 - y0 == pytest.approx(7, abs=0.1)
    assert z0 == pytest.approx(0, abs=0.1) and z1 == pytest.approx(4, abs=0.1)
    bordes = vtk.vtkFeatureEdges()
    bordes.SetInputData(poly)
    bordes.BoundaryEdgesOn(); bordes.FeatureEdgesOff()
    bordes.NonManifoldEdgesOff(); bordes.ManifoldEdgesOff()
    bordes.Update()
    assert bordes.GetOutput().GetNumberOfCells() == 0


def test_barril_sigue_la_normal():
    poly = barril_web(np.array([0.0, 0, 0]), np.array([1.0, 0, 0]), 7, 4)
    x0, x1, y0, y1, z0, z1 = poly.GetBounds()
    assert x0 == pytest.approx(0, abs=0.1) and x1 == pytest.approx(4, abs=0.1)
    assert y1 - y0 == pytest.approx(7, abs=0.1)
    assert z1 - z0 == pytest.approx(7, abs=0.1)


def test_elegir_guarda_y_devuelve():
    sid = _sesion()
    r = _elegir(sid)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["label"] == "WEB SL 7 × 4 mm"
    assert j["shape"] == "SL" and j["width_mm"] == 7 and j["height_mm"] == 4
    assert f"/meshes/web_elegido.vtp?v=" in j["mesh_url"]
    assert _vtp(sid).exists()
    z0, z1 = _limites(_leer(sid))
    assert z0[2] == pytest.approx(0, abs=0.1) and z1[2] == pytest.approx(4, abs=0.1)
    dim = client.post(f"/api/web-sizing/{sid}").json()
    assert dim["chosen"] == j


def _leer(sid: str):
    from services.segmentation import read_vtp
    return read_vtp(_vtp(sid))


def test_cambiar_y_quitar():
    sid = _sesion()
    _elegir(sid)
    r = _elegir(sid, shape="SLS", width_mm=6, height_mm=4.6)
    assert r.status_code == 200 and r.json()["label"] == "WEB SLS 6 × 4,6 mm"
    assert client.post(f"/api/web-sizing/{sid}").json()["chosen"]["shape"] == "SLS"
    d = client.delete(f"/api/web-sizing/{sid}/elegido")
    assert d.status_code == 204
    assert client.post(f"/api/web-sizing/{sid}").json()["chosen"] is None
    assert not _vtp(sid).exists()


def test_talla_fuera_del_catalogo():
    r = _elegir(_sesion(), shape="SL", width_mm=7, height_mm=9)
    assert r.status_code == 422
    assert "catálogo" in r.json()["detail"]


def test_sin_plano_del_cuello():
    sid = _sesion(con_plano=False)
    r = _elegir(sid)
    assert r.status_code == 200
    assert r.json()["mesh_url"] is None and r.json()["label"] == "WEB SL 7 × 4 mm"
    assert not _vtp(sid).exists()


def test_entra_en_el_resumen():
    sid = _sesion()
    _elegir(sid)
    write_state(sid, "devices.strategy", "web")
    [item] = [i for i in resumen_dispositivos(sid) if i.kind == "web"]
    assert (item.kind, item.label, item.en_plan) == ("web", "WEB SL 7 × 4 mm", True)
    write_state(sid, "devices.strategy", "clips")
    [item] = [i for i in resumen_dispositivos(sid) if i.kind == "web"]
    assert item.en_plan is False
    write_state(sid, "devices.strategy", "")
    [item] = [i for i in resumen_dispositivos(sid) if i.kind == "web"]
    assert item.en_plan is None


def test_linea_en_el_informe(tmp_path):
    sid = _sesion()
    _elegir(sid)
    pdf = ReportGenerator(build_report_data_from_session(sid)).generate(tmp_path / "i.pdf")
    texto = " ".join(" ".join(p.get_text().split()) for p in pymupdf.open(str(pdf)))
    assert "WEB elegido: SL 7 × 4 mm (dimensionado, sin colocar en el 3D)" in texto


def test_no_cuenta_como_colocado():
    sid = _sesion()
    _elegir(sid)
    j = client.get(f"/api/devices/{sid}").json()
    assert "web" not in j["remaining"]
    assert "web" not in j["placed_counts"]


# ── Revisión final del vídeo del caso ─────────────────────────────────────── #

def test_con_estrategia_web_el_informe_lo_nombra_como_plan(tmp_path):
    # Menor 6: con la estrategia «web» y una talla elegida, el plan es ese WEB,
    # no «No hay dispositivos de esa familia colocados».
    sid = _sesion()
    _elegir(sid)
    write_state(sid, "devices.strategy", "web")
    pdf = ReportGenerator(build_report_data_from_session(sid)).generate(tmp_path / "i.pdf")
    texto = " ".join(" ".join(p.get_text().split()) for p in pymupdf.open(str(pdf)))
    assert "Estrategia de dispositivo: WEB. En el plan: WEB SL 7 × 4 mm." in texto
    assert "No hay dispositivos de esa familia" not in texto


def test_con_estrategia_web_sin_talla_lo_dice(tmp_path):
    sid = _sesion()
    write_state(sid, "devices.strategy", "web")
    pdf = ReportGenerator(build_report_data_from_session(sid)).generate(tmp_path / "i.pdf")
    texto = " ".join(" ".join(p.get_text().split()) for p in pymupdf.open(str(pdf)))
    assert "No hay dispositivos de esa familia" in texto


def _mover_plano(sid: str, z: float) -> None:
    write_states(sid, {"morpho.plane_origin_z": str(z)})


def test_la_pieza_se_rehace_si_el_plano_cambia():
    # Menor 3: la pieza se dibujó sobre el plano de entonces; si el cuello se
    # vuelve a marcar, la del vídeo tiene que apoyarse en el nuevo.
    sid = _sesion()
    _elegir(sid)
    _mover_plano(sid, 1.0)
    j = client.post(f"/api/web-sizing/{sid}").json()
    assert j["chosen"]["mesh_url"]
    z0, z1 = _limites(_leer(sid))
    assert z0[2] == pytest.approx(1.0, abs=0.1) and z1[2] == pytest.approx(5.0, abs=0.1)


def test_la_pieza_se_rehace_si_el_saco_es_mas_reciente():
    sid = _sesion()
    _elegir(sid)
    # Otro saco, del otro lado del plano: la pieza tiene que darse la vuelta.
    s = vtk.vtkSphereSource(); s.SetRadius(3.0); s.SetCenter(0, 0, -3.0); s.Update()
    sac = session_subdir(sid, "meshes") / "aneurysm_sac.vtp"
    write_vtp(s.GetOutput(), sac)
    pieza = _vtp(sid)
    t = pieza.stat().st_mtime
    os.utime(pieza, (t - 10, t - 10))
    client.post(f"/api/web-sizing/{sid}")
    z0, z1 = _limites(_leer(sid))
    assert z0[2] == pytest.approx(-4.0, abs=0.1) and z1[2] == pytest.approx(0.0, abs=0.1)


def test_sin_plano_ya_no_hay_pieza():
    sid = _sesion()
    _elegir(sid)
    write_states(sid, {k: "" for k in ("morpho.plane_origin_x", "morpho.plane_origin_y",
                                       "morpho.plane_origin_z", "morpho.plane_normal_x",
                                       "morpho.plane_normal_y", "morpho.plane_normal_z")})
    j = client.post(f"/api/web-sizing/{sid}").json()
    assert j["chosen"]["label"] == "WEB SL 7 × 4 mm" and j["chosen"]["mesh_url"] is None
    assert not _vtp(sid).exists()


def test_limpiar_la_morfometria_olvida_el_web():
    from routers.detect import _clear_morphometry_state
    sid = _sesion()
    _elegir(sid)
    assert _vtp(sid).exists()
    _clear_morphometry_state(sid, session_subdir(sid, "meshes"))
    assert not _vtp(sid).exists()
    assert not [i for i in resumen_dispositivos(sid) if i.kind == "web"]
