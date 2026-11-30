"""El ± de cada medida de Morfometría (services/margen_medida.py).

El informe ya decía que un diámetro tiene un error del orden de un vóxel; la
pantalla no lo enseñaba. Con un estudio de 64 filas a 1 mm el margen dobla al
de uno a 0,5, y el clínico tiene que verlo junto a la cifra.
"""
from __future__ import annotations

import math
import os

os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")

import pytest

from services.margen_medida import margen_morfometria
from services.resolucion import lado_malla_mm, resolucion_sesion

# Una esfera de Ø 6 mm con cuello de 3, domo de 6 de ancho y 5 de alto.
D = 6.0
ESFERA = dict(
    surface_area_mm2=math.pi * D ** 2,
    eq_sphere_diam_mm=D,
    dome_width_mm=6.0, neck_mm=3.0, dome_height_mm=5.0,
    dnr=2.0, ar=5.0 / 3.0,
)


class TestFormulas:
    def test_sin_voxel_no_hay_margen(self):
        assert margen_morfometria(None, volume_valid=True, neck_valid=True, **ESFERA) is None
        assert margen_morfometria(0.0, volume_valid=True, neck_valid=True, **ESFERA) is None

    def test_una_longitud_lleva_un_voxel(self):
        m = margen_morfometria(0.62, volume_valid=True, neck_valid=True, **ESFERA)
        assert m["lineal_mm"] == 0.62

    def test_volumen_y_area_coinciden_con_la_derivada_de_la_esfera(self):
        d = 0.5
        m = margen_morfometria(d, volume_valid=True, neck_valid=True, **ESFERA)
        # V = πD³/6 → dV = πD²/2·dD ; A = πD² → dA = 2πD·dD
        assert m["volumen_mm3"] == pytest.approx(math.pi * D ** 2 / 2 * d, abs=0.01)
        assert m["area_mm2"] == pytest.approx(2 * math.pi * D * d, abs=0.01)

    def test_los_cocientes_suman_los_errores_relativos(self):
        d = 0.5
        m = margen_morfometria(d, volume_valid=True, neck_valid=True, **ESFERA)
        assert m["dnr"] == pytest.approx(2.0 * (d / 6.0 + d / 3.0), abs=1e-3)
        assert m["ar"] == pytest.approx(5.0 / 3.0 * (d / 5.0 + d / 3.0), abs=1e-3)
        assert m["bf"] == m["dnr"]

    def test_el_margen_crece_con_el_voxel(self):
        fino = margen_morfometria(0.5, volume_valid=True, neck_valid=True, **ESFERA)
        grueso = margen_morfometria(1.0, volume_valid=True, neck_valid=True, **ESFERA)
        for k in ("lineal_mm", "volumen_mm3", "area_mm2", "dnr", "ar"):
            assert grueso[k] == pytest.approx(2 * fino[k], rel=0.01), k

    def test_sin_volumen_no_hay_margen_de_volumen_ni_de_area(self):
        m = margen_morfometria(0.5, volume_valid=False, neck_valid=True, **ESFERA)
        assert m["volumen_mm3"] is None and m["area_mm2"] is None
        assert m["dnr"] is not None

    def test_sin_cuello_no_hay_margen_de_los_cocientes(self):
        m = margen_morfometria(0.5, volume_valid=True, neck_valid=False, **ESFERA)
        assert m["dnr"] is None and m["ar"] is None and m["bf"] is None
        assert m["volumen_mm3"] is not None

    def test_cocientes_anulados_no_llevan_margen(self):
        anulado = dict(ESFERA, neck_mm=0.0, dnr=0.0, ar=0.0)
        m = margen_morfometria(0.5, volume_valid=True, neck_valid=True, **anulado)
        assert m["dnr"] is None and m["ar"] is None


class TestVoxelDeLaMalla:
    def _sesion(self, **estado) -> str:
        from services.sessions import create_session, write_states
        sid = create_session()
        write_states(sid, estado)
        return sid

    def test_lado_mayor_por_el_factor(self):
        sid = self._sesion(**{
            "dicom.spacing_x": "0.39", "dicom.spacing_y": "0.39", "dicom.spacing_z": "0.62",
            "seg.mesh_url": "/x/vessel_tree.vtp", "seg.downsample_factor": "2",
        })
        assert lado_malla_mm(sid) == pytest.approx(1.24)

    def test_es_el_mismo_que_lee_el_informe(self):
        sid = self._sesion(**{
            "dicom.spacing_x": "0.4", "dicom.spacing_y": "0.4", "dicom.spacing_z": "0.8",
            "seg.mesh_url": "/x/vessel_tree.vtp",
        })
        assert lado_malla_mm(sid) == resolucion_sesion(sid).lado_mayor_mm == pytest.approx(0.8)

    def test_sin_malla_ni_espaciado_es_none(self):
        assert lado_malla_mm(self._sesion()) is None
        sin_malla = self._sesion(**{"dicom.spacing_x": "0.4", "dicom.spacing_y": "0.4",
                                    "dicom.spacing_z": "0.8"})
        assert lado_malla_mm(sin_malla) is None


class TestApi:
    def test_la_morfometria_trae_el_margen(self):
        from services.sessions import write_states
        from test_morphometry_sac import _NECK_PLANE_BODY, _session_with_synthetic_tree

        client, sid = _session_with_synthetic_tree()
        write_states(sid, {
            "dicom.spacing_x": "0.5", "dicom.spacing_y": "0.5", "dicom.spacing_z": "0.7",
            "seg.mesh_url": "/x/vessel_tree.vtp",
        })
        r = client.post(f"/api/morphometry/{sid}/neck-plane", json=_NECK_PLANE_BODY).json()
        m = r["margen"]
        assert m["lineal_mm"] == pytest.approx(0.7)
        assert m["volumen_mm3"] == pytest.approx(r["surface_area_mm2"] * 0.7 / 2, abs=0.02)
        assert m["ar"] > 0 and m["dnr"] > 0

        # Y vuelve igual al reanudar (GET repite el plano guardado).
        again = client.get(f"/api/morphometry/{sid}").json()
        assert again["margen"] == m

    def test_sin_voxel_conocido_el_margen_es_null(self):
        from test_morphometry_sac import _NECK_PLANE_BODY, _session_with_synthetic_tree

        client, sid = _session_with_synthetic_tree()
        r = client.post(f"/api/morphometry/{sid}/neck-plane", json=_NECK_PLANE_BODY).json()
        assert r["margen"] is None
