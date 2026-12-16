"""El puerto a medida de un glioma (services/puerto_a_medida.py y la pieza estirada)."""
from __future__ import annotations

import json
from types import SimpleNamespace

import numpy as np
import pytest
import vtk
from fastapi.testclient import TestClient

from main import app
from services import puerto_a_medida as medida
from services import puerto_modelos
from services.devices import pose_transform
from services.segmentation import write_vtp
from services.sessions import create_session, session_subdir
from test_puerto_modelos import carpeta, fabricar_stl  # noqa: F401 — la carpeta es un fixture

client = TestClient(app, raise_server_exceptions=True)


def _elipsoide(centro, radios, res=48) -> vtk.vtkPolyData:
    s = vtk.vtkSphereSource(); s.SetRadius(1.0); s.SetThetaResolution(res); s.SetPhiResolution(res)
    t = vtk.vtkTransform(); t.Translate(*centro); t.Scale(*radios)
    f = vtk.vtkTransformPolyDataFilter(); f.SetInputConnection(s.GetOutputPort()); f.SetTransform(t); f.Update()
    return f.GetOutput()


def _modelo(id_, luz, tubo):
    return SimpleNamespace(id=id_, valido=True, luz_mm=luz, largo_tubo_medido_mm=tubo)


MODELOS = [_modelo("p13_30", (13.0, 8.0), 30.0), _modelo("p13_50", (13.0, 8.0), 50.0),
           _modelo("p15_50", (15.0, 10.0), 50.0), _modelo("p15_70", (15.0, 10.0), 70.0)]
A = (0.0, 0.0, 0.0)


class TestLaBoca:
    def test_queda_apoyada_en_la_superficie_que_mira_al_tubo(self):
        tumor = _elipsoide((0, 0, 50), (8, 8, 8))
        p = medida.proponer(A, None, tumor, (0, 0, 50), MODELOS)
        assert p.b[2] == pytest.approx(42.0, abs=0.3)
        assert p.profundidad_mm == pytest.approx(42.0, abs=0.3)

    def test_un_objetivo_que_no_toca_el_tumor_se_cambia_por_su_centro_y_se_dice(self):
        tumor = _elipsoide((0, 0, 50), (5, 5, 5))
        p = medida.proponer(A, (40.0, 0.0, 50.0), tumor, (0, 0, 50), MODELOS)
        assert p.b[2] == pytest.approx(45.0, abs=0.3)
        assert any("centro" in a for a in p.avisos)

    def test_sin_tumor_en_el_eje_no_inventa_una_boca(self):
        tumor = _elipsoide((0, 0, 50), (5, 5, 5))
        with pytest.raises(medida.SinTumor):
            medida.proponer(A, (0.0, 0.0, -50.0), tumor, (100.0, 100.0, 100.0), MODELOS)


class TestLaSeccion:
    def test_la_mas_pequena_que_abarca_el_tumor(self):
        p = medida.proponer(A, None, _elipsoide((0, 0, 50), (3, 3, 3)), (0, 0, 50), MODELOS)
        assert p.seccion_mm == (13.0, 8.0) and p.abarca
        assert p.model_id == "p13_50"          # el tubo dibujado más parecido a 47 mm

    def test_una_que_no_cabe_en_la_pequena_pasa_a_la_grande(self):
        p = medida.proponer(A, None, _elipsoide((0, 0, 60), (7, 4.5, 3)), (0, 0, 60), MODELOS)
        assert p.seccion_mm == (15.0, 10.0) and p.abarca

    def test_si_ninguna_abarca_la_mayor_y_se_dice(self):
        p = medida.proponer(A, None, _elipsoide((0, 0, 60), (15, 15, 15)), (0, 0, 60), MODELOS)
        assert p.seccion_mm == (15.0, 10.0) and not p.abarca
        assert any("mover el puerto" in a for a in p.avisos)
        assert p.ancho_tumor_mm[0] == pytest.approx(30.0, abs=0.5)


class TestElGiro:
    @pytest.mark.parametrize("radios", [(9, 3, 3), (3, 9, 3)])
    def test_el_lado_mayor_del_ovalo_sigue_al_del_tumor(self, radios):
        tumor = _elipsoide((0, 0, 60), radios)
        p = medida.proponer(A, None, tumor, (0, 0, 60), MODELOS)
        # El +X del modelo, puesto como lo pone el visor, a lo largo del lado mayor.
        x = np.array(pose_transform(p.b, tuple(np.subtract(A, p.b)), p.giro_deg).TransformVector(1, 0, 0))
        mayor = np.array([1.0, 0, 0]) if radios[0] > radios[1] else np.array([0, 1.0, 0])
        assert abs(float(x @ mayor)) == pytest.approx(1.0, abs=0.02)


class TestLaPiezaEstirada:
    def test_estira_solo_el_tubo(self):
        z = np.array([0.0, 10.0, 30.0, 35.0, 40.0])
        out = puerto_modelos.estirar_tubo(z, 30.0, 45.0)
        assert out.tolist() == pytest.approx([0.0, 15.0, 45.0, 50.0, 55.0])

    def test_el_tubo_mide_lo_pedido_y_el_cabezal_no_cambia(self, carpeta, tmp_path):  # noqa: F811
        fabricar_stl(carpeta / "Tubo_15X10X30.stl", largo=30)
        (m,) = puerto_modelos.listar()
        stl, vtp = puerto_modelos.pieza_estirada(m.id, 42.0)
        assert vtp
        destino = carpeta / "Tubo_15X10X42_estirado.stl"
        destino.write_bytes(stl)
        puerto_modelos._MEDIDOS.clear()
        estirado = next(x for x in puerto_modelos.listar() if x.id.endswith("estirado"))
        assert estirado.valido, estirado.motivo
        assert estirado.largo_tubo_medido_mm == pytest.approx(42.0, abs=1.5)
        assert (estirado.largo_total_mm - estirado.largo_tubo_medido_mm) == pytest.approx(
            m.largo_total_mm - m.largo_tubo_medido_mm, abs=1.5)
        assert estirado.punta_exterior_mm == pytest.approx(m.punta_exterior_mm, abs=0.3)


class TestPorLaApi:
    def _sesion_con_tumor(self, centro=(0, 0, 50), radios=(3, 3, 3)):
        sid = create_session()
        meshes = session_subdir(sid, "meshes")
        write_vtp(_elipsoide(centro, radios), meshes / "tumor.vtp")
        (meshes / "tumor.json").write_text(json.dumps({"centro": list(centro)}), encoding="utf-8")
        return sid

    def test_ajustar_al_tumor(self, carpeta):  # noqa: F811
        fabricar_stl(carpeta / "Tubo_15X10X50.stl", largo=50)
        sid = self._sesion_con_tumor()
        r = client.post(f"/api/port/{sid}/a-medida", json={"a": {"x": 0, "y": 0, "z": 0}})
        assert r.status_code == 200, r.text
        b = r.json()
        assert b["b"]["z"] == pytest.approx(47.0, abs=0.3) and b["model_id"] == "tubo_15x10x50"

    def test_sin_tumor_lo_pide(self):
        sid = create_session()
        r = client.post(f"/api/port/{sid}/a-medida", json={"a": {"x": 0, "y": 0, "z": 0}})
        assert r.status_code == 409 and "tumor" in r.json()["detail"]

    def test_la_pieza_sale_del_plan_guardado(self, carpeta):  # noqa: F811
        fabricar_stl(carpeta / "Tubo_15X10X50.stl", largo=50)
        sid = create_session()
        client.post(f"/api/port/{sid}", json={"a": {"x": 0, "y": 0, "z": 0}, "b": {"x": 0, "y": 0, "z": 44},
                                              "model_id": "tubo_15x10x50"})
        r = client.get(f"/api/port/{sid}/pieza.stl")
        assert r.status_code == 200 and len(r.content) > 1000
        assert "44.0mm" in r.headers["content-disposition"]
        assert client.get(f"/api/port/{sid}/pieza.vtp").status_code == 200

    def test_sin_modelo_no_hay_pieza(self):
        sid = create_session()
        client.post(f"/api/port/{sid}", json={"a": {"x": 0, "y": 0, "z": 0}, "b": {"x": 0, "y": 0, "z": 44}})
        assert client.get(f"/api/port/{sid}/pieza.stl").status_code == 409
