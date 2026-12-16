"""El tumor marcado (services/tumor.py, routers/tumor.py).

La prueba que importa es la de ida y vuelta: una esfera se exporta como DICOM
SEG con el exportador de la aplicación (services/dicom_seg.py) sobre una serie
oblicua y desplazada, y al importarlo vuelve a caer donde estaba, con su
volumen. Si un eje se cruzara o el origen se perdiera, la esfera saldría en
otro sitio.
"""
from __future__ import annotations

import os
from pathlib import Path

import numpy as np
import pytest
import vtk
from fastapi.testclient import TestClient

from main import app
from services import tumor as servicio
from services.dicom_seg import build_dicom_seg
from services.segmentation import read_vtp, write_vtp
from services.sessions import create_session, session_subdir
from test_dicom_seg import _esfera, _serie

client = TestClient(app, raise_server_exceptions=True)

CENTRO, RADIO = (8.0, 7.0, 11.0), 4.0


def _sesion_con_seg(tmp_path) -> tuple[str, bytes]:
    """Una sesión con su serie oblicua y el SEG de una esfera exportado por la aplicación."""
    sid = create_session()
    _serie(sid)
    write_vtp(_esfera(CENTRO, RADIO), session_subdir(sid, "meshes") / "vessel_tree.vtp")
    r = build_dicom_seg(sid, tmp_path / "seg.dcm")
    return sid, Path(r.path).read_bytes()


def _subir(sid: str, datos: bytes, nombre="tumor.dcm"):
    return client.post(f"/api/tumor/{sid}", files={"file": (nombre, datos, "application/dicom")})


class TestIdaYVuelta:
    def test_la_esfera_vuelve_a_su_sitio(self, tmp_path):
        sid, seg = _sesion_con_seg(tmp_path)
        r = _subir(sid, seg)
        assert r.status_code == 200, r.text
        b = r.json()
        assert b["same_series"] is True
        c = (b["center"]["x"], b["center"]["y"], b["center"]["z"])
        assert np.linalg.norm(np.subtract(c, CENTRO)) < 0.6
        malla = read_vtp(session_subdir(sid, "meshes") / "tumor.vtp")
        assert np.linalg.norm(np.subtract(malla.GetCenter(), CENTRO)) < 0.6
        esperado_cc = 4.0 / 3.0 * np.pi * RADIO ** 3 / 1000.0
        assert b["volume_cc"] == pytest.approx(esperado_cc, rel=0.25)

    def test_se_puede_leer_y_quitar(self, tmp_path):
        sid, seg = _sesion_con_seg(tmp_path)
        assert client.get(f"/api/tumor/{sid}").json() is None
        _subir(sid, seg)
        assert client.get(f"/api/tumor/{sid}").json()["volume_cc"] > 0
        client.delete(f"/api/tumor/{sid}")
        assert client.get(f"/api/tumor/{sid}").json() is None


class TestCerebro:
    def test_el_cerebro_va_con_el_tumor(self, tmp_path):
        sid, seg = _sesion_con_seg(tmp_path)
        sin_tumor = client.post(f"/api/tumor/{sid}/cerebro", files={"file": ("c.dcm", seg, "application/dicom")})
        assert sin_tumor.status_code == 409
        _subir(sid, seg)
        assert client.get(f"/api/tumor/{sid}").json()["brain_mesh_url"] is None
        r = client.post(f"/api/tumor/{sid}/cerebro", files={"file": ("c.dcm", seg, "application/dicom")})
        assert r.status_code == 200, r.text
        url = r.json()["brain_mesh_url"]
        assert url and "cerebro.vtp" in url
        malla = read_vtp(session_subdir(sid, "meshes") / "cerebro.vtp")
        assert np.linalg.norm(np.subtract(malla.GetCenter(), CENTRO)) < 0.6
        assert client.get(f"/api/tumor/{sid}").json()["brain_mesh_url"]
        client.delete(f"/api/tumor/{sid}/cerebro")
        assert client.get(f"/api/tumor/{sid}").json()["brain_mesh_url"] is None
        # Quitar el tumor se lleva también el cerebro.
        client.post(f"/api/tumor/{sid}/cerebro", files={"file": ("c.dcm", seg, "application/dicom")})
        client.delete(f"/api/tumor/{sid}")
        assert not (session_subdir(sid, "meshes") / "cerebro.vtp").exists()


class TestLoQueNoEsUnTumor:
    def test_un_dicom_que_no_es_seg(self):
        sid = create_session()
        _serie(sid)
        uno = next(session_subdir(sid, "dicom").iterdir()).read_bytes()
        r = _subir(sid, uno)
        assert r.status_code == 422 and "no una segmentación" in r.json()["detail"]

    def test_algo_que_no_es_dicom(self):
        sid = create_session()
        _serie(sid)
        r = _subir(sid, b"no soy un dicom")
        assert r.status_code == 422

    def test_sin_serie_cargada(self, tmp_path):
        _, seg = _sesion_con_seg(tmp_path)
        vacia = create_session()
        r = _subir(vacia, seg)
        assert r.status_code == 409


class TestLaParteQueCapta:
    def test_un_anillo_brillante_capta_y_el_centro_oscuro_no(self):
        # Un «glioblastoma» sintético: centro necrótico oscuro, anillo que brilla
        # el doble que el tejido de alrededor.
        esp = (1.0, 1.0, 1.0)
        z, y, x = np.mgrid[0:60, 0:60, 0:60]
        r = np.sqrt((z - 30) ** 2 + (y - 30) ** 2 + (x - 30) ** 2)
        vol = np.full((60, 60, 60), 100.0)
        vol[r < 10] = 220.0
        vol[r < 6] = 60.0
        mascara = r < 10
        capta = servicio.parte_que_capta(vol, mascara, esp)
        assert capta[30, 30, 38] and not capta[30, 30, 30]
        assert not capta[30, 30, 50]

    def test_un_tumor_que_no_brilla_no_capta(self):
        esp = (1.0, 1.0, 1.0)
        z, y, x = np.mgrid[0:60, 0:60, 0:60]
        r = np.sqrt((z - 30) ** 2 + (y - 30) ** 2 + (x - 30) ** 2)
        vol = np.full((60, 60, 60), 100.0)
        vol[r < 10] = 90.0
        assert not servicio.parte_que_capta(vol, r < 10, esp).any()


# Los casos no van en git: por defecto, en una carpeta Datasets junto al repositorio.
REMIND = Path(os.environ.get("REMIND_ROOT") or Path(__file__).resolve().parents[2] / "Datasets" / "ReMIND")


@pytest.mark.skipif(not (REMIND / "ReMIND-086").is_dir(), reason="casos de ReMIND no descargados")
def test_un_glioblastoma_real_de_remind():
    """ReMIND-086: el volumen tiene que ser el de su tabla clínica (17,3 cc)."""
    import SimpleITK as sitk

    pre = REMIND / "ReMIND-086" / "Preop"
    t1 = next(pre.glob("MR_3D_AX_T1_postcontrast_*"))
    lector = sitk.ImageSeriesReader()
    lector.SetFileNames(lector.GetGDCMSeriesFileNames(str(t1)))
    fuente = lector.Execute()
    seg, _ = servicio.leer_seg(next(pre.glob("SEG_tumor_seg*")) / "00000001.dcm")
    t = servicio.analizar(seg, fuente)
    assert t.volumen_cc == pytest.approx(17.3, abs=0.1)
    assert 8.0 < t.realce_cc < 16.0
