# -*- coding: utf-8 -*-
"""Modelos del puerto tubular: el catálogo, el marco canónico y la malla servida.

Los modelos reales no están en el repositorio: aquí se fabrica un STL sintético
(tubo cónico de sección elíptica, hueco, con un cabezal más ancho y un conector
a un lado) con la convención del fichero —eje del tubo en Y, punta en la y
mínima, centrado en x = z = 0, eje mayor del óvalo en X— y se comprueba lo que
sale por la API.
"""
from __future__ import annotations

import os

import numpy as np
import pytest
import vtk
from fastapi.testclient import TestClient
from vtk.util.numpy_support import numpy_to_vtk, numpy_to_vtkIdTypeArray, vtk_to_numpy

from conftest import anonymous_client
from main import app
from services import puerto_modelos
from services.segmentation import read_vtp
from services.sessions import create_session

client = TestClient(app, raise_server_exceptions=True)

N_ANILLO = 64
ALTO_CABEZAL = 12.0
PUNTA = (7.5, 5.0)        # semiejes exteriores en la punta (X, Z del fichero)
BOCA = (12.0, 8.0)        # semiejes exteriores donde empieza el cabezal
CABEZAL = (25.0, 18.0)    # semiejes del cabezal
PARED = 1.0


def _anillo(a: float, b: float, y: float, centro=(0.0, 0.0)) -> np.ndarray:
    t = np.linspace(0.0, 2.0 * np.pi, N_ANILLO, endpoint=False)
    return np.column_stack([centro[0] + a * np.cos(t), np.full(N_ANILLO, y), centro[1] + b * np.sin(t)])


def _escribir_stl(ruta, puntos: np.ndarray, caras: np.ndarray) -> None:
    poly = vtk.vtkPolyData()
    pts = vtk.vtkPoints()
    pts.SetData(numpy_to_vtk(np.ascontiguousarray(puntos, dtype=np.float64), deep=True))
    poly.SetPoints(pts)
    celdas = vtk.vtkCellArray()
    celdas.SetData(3, numpy_to_vtkIdTypeArray(np.ascontiguousarray(caras, dtype=np.int64).ravel(), deep=True))
    poly.SetPolys(celdas)
    w = vtk.vtkSTLWriter()
    w.SetFileName(str(ruta))
    w.SetInputData(poly)
    w.SetFileTypeToBinary()
    assert w.Write() == 1


def fabricar_stl(ruta, *, largo: float = 30.0, y0: float = 40.0, centro=(0.0, 0.0),
                 eje: str = "y", macizo: bool = False, ovalo_en_z: bool = False,
                 escala: float = 1.0) -> dict:
    """Un puerto sintético. Devuelve lo fabricado, para comparar con lo medido.

    `centro` desplaza la pieza del eje del fichero, `eje="x"` la tumba,
    `macizo` le quita la luz, `ovalo_en_z` pone el eje mayor del óvalo en Z y
    `escala` la saca de los milímetros: maneras de no cumplir la convención.
    """
    anillos: list[np.ndarray] = []
    caras: list[np.ndarray] = []

    def unir(i: int, j: int) -> None:
        k = np.arange(N_ANILLO)
        k2 = (k + 1) % N_ANILLO
        a, b = i * N_ANILLO, j * N_ANILLO
        caras.append(np.column_stack([a + k, a + k2, b + k]))
        caras.append(np.column_stack([a + k2, b + k2, b + k]))

    def anillo(a: float, b: float, y: float) -> int:
        anillos.append(_anillo(a, b, y, centro))
        return len(anillos) - 1

    y1 = y0 + largo
    ys = np.linspace(y0, y1, int(largo) + 1)
    fuera = [anillo(PUNTA[0] + (BOCA[0] - PUNTA[0]) * f, PUNTA[1] + (BOCA[1] - PUNTA[1]) * f, y)
             for f, y in zip(np.linspace(0, 1, len(ys)), ys)]
    for i, j in zip(fuera, fuera[1:]):
        unir(i, j)
    # El cabezal: un escalón a lo ancho donde acaba el tubo.
    bajo = anillo(*CABEZAL, y1)
    alto = anillo(*CABEZAL, y1 + ALTO_CABEZAL)
    unir(fuera[-1], bajo)
    unir(bajo, alto)
    if macizo:
        centro_punta = anillo(0.0, 0.0, y0)
        centro_tope = anillo(0.0, 0.0, y1 + ALTO_CABEZAL)
        unir(centro_punta, fuera[0])
        unir(alto, centro_tope)
    else:
        dentro = [anillo(PUNTA[0] + (BOCA[0] - PUNTA[0]) * f - PARED,
                         PUNTA[1] + (BOCA[1] - PUNTA[1]) * f - PARED, y)
                  for f, y in zip(np.linspace(0, 1, len(ys)), ys)]
        for i, j in zip(dentro, dentro[1:]):
            unir(j, i)
        tope = anillo(BOCA[0] - PARED, BOCA[1] - PARED, y1 + ALTO_CABEZAL)
        unir(tope, dentro[-1])
        unir(dentro[0], fuera[0])
        unir(alto, tope)
    puntos = np.vstack(anillos)
    todas = np.vstack(caras)

    # Un conector a un lado (+Z del fichero): el cabezal no es simétrico, y es lo
    # que distingue un giro de un espejo al pasar al marco canónico.
    caja = vtk.vtkCubeSource()
    caja.SetBounds(centro[0] - 4, centro[0] + 4, y1 + 2, y1 + ALTO_CABEZAL - 2,
                   centro[1] + CABEZAL[1] - 1, centro[1] + CABEZAL[1] + 9)
    tri = vtk.vtkTriangleFilter()
    tri.SetInputConnection(caja.GetOutputPort())
    tri.Update()
    p_caja = vtk_to_numpy(tri.GetOutput().GetPoints().GetData()).astype(np.float64)
    c_caja = vtk_to_numpy(tri.GetOutput().GetPolys().GetConnectivityArray()).reshape(-1, 3)
    todas = np.vstack([todas, c_caja + len(puntos)])
    puntos = np.vstack([puntos, p_caja])

    if eje == "x":
        puntos = puntos[:, [1, 0, 2]]
    if ovalo_en_z:
        puntos = puntos[:, [2, 1, 0]]
    puntos = puntos * escala
    _escribir_stl(ruta, puntos, todas)
    return {"largo": largo, "total": largo + ALTO_CABEZAL, "triangulos": len(todas)}


def _semiejes_a(mm_desde_la_punta: float, largo: float) -> tuple[float, float]:
    f = mm_desde_la_punta / largo
    return PUNTA[0] + (BOCA[0] - PUNTA[0]) * f, PUNTA[1] + (BOCA[1] - PUNTA[1]) * f


@pytest.fixture()
def carpeta(tmp_path, monkeypatch):
    raiz = tmp_path / "modelos"
    raiz.mkdir()
    monkeypatch.setenv("PUERTO_MODELOS_ROOT", str(raiz))
    return raiz


def _lista() -> list[dict]:
    r = client.get("/api/port/models")
    assert r.status_code == 200, r.text
    return r.json()


def _malla(modelo: dict, tmp_path) -> np.ndarray:
    r = client.get(modelo["mesh_url"])
    assert r.status_code == 200, r.text
    destino = tmp_path / "servida.vtp"
    destino.write_bytes(r.content)
    poly = read_vtp(destino)
    assert poly.GetNumberOfPolys() > 0
    assert poly.GetPointData().GetNormals() is not None
    return vtk_to_numpy(poly.GetPoints().GetData()).astype(np.float64)


class TestCatalogo:
    def test_carpeta_inexistente_es_lista_vacia(self, tmp_path, monkeypatch):
        monkeypatch.setenv("PUERTO_MODELOS_ROOT", str(tmp_path / "no-existe"))
        assert _lista() == []

    def test_carpeta_vacia_es_lista_vacia(self, carpeta):
        assert _lista() == []

    def test_sin_la_variable_la_carpeta_es_hermana_de_backend(self, monkeypatch):
        from pathlib import Path
        monkeypatch.delenv("PUERTO_MODELOS_ROOT", raising=False)
        assert puerto_modelos.raiz() == Path(__file__).resolve().parent.parent / "modelos_puerto"

    def test_nombre_con_el_patron(self, carpeta):
        fabricado = fabricar_stl(carpeta / "Tubo_15X10X30_Prueba.stl")
        (m,) = _lista()
        assert m["id"] == "tubo_15x10x30_prueba"
        assert m["name"] == "15 × 10 × 30 mm"
        assert m["lumen_mm"] == [15, 10]
        assert m["tube_length_mm"] == 30
        assert m["valid"] is True and m["reason"] == ""
        assert m["triangles"] == fabricado["triangulos"]
        assert m["mesh_url"].startswith("/api/port/models/tubo_15x10x30_prueba/mesh")

    def test_nombre_sin_el_patron(self, carpeta):
        fabricar_stl(carpeta / "Tubo de Ensayo (v2).STL")
        (m,) = _lista()
        assert m["id"] == "tubo-de-ensayo-v2"
        assert m["name"] == "Tubo de Ensayo (v2)"
        assert m["lumen_mm"] is None and m["tube_length_mm"] is None
        assert m["valid"] is True

    def test_la_luz_va_de_mayor_a_menor(self, carpeta):
        fabricar_stl(carpeta / "p_8x13x50.stl", largo=50)
        (m,) = _lista()
        assert m["name"] == "13 × 8 × 50 mm" and m["lumen_mm"] == [13, 8]

    def test_solo_los_stl_y_en_orden(self, carpeta):
        fabricar_stl(carpeta / "b_15X10X50.stl", largo=50)
        fabricar_stl(carpeta / "a_15X10X30.stl", largo=30)
        (carpeta / "notas.txt").write_text("no es un modelo")
        (carpeta / "sub.stl").mkdir()
        assert [m["id"] for m in _lista()] == ["a_15x10x30", "b_15x10x50"]

    def test_dos_ficheros_con_el_mismo_id_no_se_pisan(self, carpeta):
        fabricar_stl(carpeta / "tubo a.stl")
        fabricar_stl(carpeta / "tubo-a.stl", largo=50)
        ids = [m["id"] for m in _lista()]
        assert len(set(ids)) == 2 and "tubo-a" in ids

    @pytest.mark.parametrize("largo", [30.0, 50.0])
    def test_medidas_de_la_malla(self, carpeta, largo):
        fabricado = fabricar_stl(carpeta / "modelo.stl", largo=largo, y0=20.0)
        (m,) = _lista()
        assert m["measured_tube_length_mm"] == pytest.approx(largo, abs=2.0)
        assert m["total_length_mm"] == pytest.approx(fabricado["total"], abs=0.2)
        a, b = _semiejes_a(puerto_modelos.PUNTA_REFERENCIA_MM, largo)
        assert m["tip_outer_mm"] == pytest.approx([2 * a, 2 * b], abs=0.3)

    def test_no_se_vuelve_a_leer_un_fichero_que_no_ha_cambiado(self, carpeta, monkeypatch):
        ruta = carpeta / "modelo.stl"
        fabricar_stl(ruta, largo=30)
        leidos: list[str] = []
        original = puerto_modelos._leer_stl
        monkeypatch.setattr(puerto_modelos, "_leer_stl",
                            lambda r: (leidos.append(str(r)), original(r))[1])
        primero = _lista()
        assert _lista() == primero and len(leidos) == 1
        # Otro fichero con el mismo nombre: otra fecha u otro tamaño, y se mide de nuevo.
        fabricar_stl(ruta, largo=50)
        os.utime(ruta, ns=(ruta.stat().st_atime_ns, ruta.stat().st_mtime_ns + 5_000_000_000))
        (segundo,) = _lista()
        assert len(leidos) == 2
        assert segundo["measured_tube_length_mm"] == pytest.approx(50, abs=2.0)
        assert segundo["mesh_url"] != primero[0]["mesh_url"]   # el navegador no pinta la de antes


class TestMarcoCanonico:
    def test_la_punta_en_el_origen_y_el_eje_en_z(self, carpeta, tmp_path):
        fabricado = fabricar_stl(carpeta / "modelo.stl", largo=30, y0=40.0)
        (m,) = _lista()
        p = _malla(m, tmp_path)
        assert p[:, 2].min() == pytest.approx(0.0, abs=0.2)
        assert p[:, 2].max() == pytest.approx(fabricado["total"], abs=0.2)
        punta = p[p[:, 2] < 0.05]
        centro = (punta.min(axis=0) + punta.max(axis=0)) / 2
        assert np.abs(centro[:2]).max() <= 0.2

    def test_el_eje_mayor_del_ovalo_en_x(self, carpeta, tmp_path):
        fabricar_stl(carpeta / "modelo.stl")
        (m,) = _lista()
        p = _malla(m, tmp_path)
        punta = p[p[:, 2] < 0.05]
        assert np.ptp(punta[:, 0]) == pytest.approx(2 * PUNTA[0], abs=0.2)
        assert np.ptp(punta[:, 1]) == pytest.approx(2 * PUNTA[1], abs=0.2)

    def test_el_cabezal_en_z_positiva(self, carpeta, tmp_path):
        fabricado = fabricar_stl(carpeta / "modelo.stl", largo=30)
        (m,) = _lista()
        p = _malla(m, tmp_path)
        ancho = np.hypot(p[:, 0], p[:, 1]) > BOCA[0] + 2
        assert ancho.any()
        assert p[ancho, 2].min() >= fabricado["largo"] - 0.2

    def test_es_un_giro_y_no_un_espejo(self, carpeta, tmp_path):
        # (X, Y, Z) canónico = (X, −Z, Y) del fichero: el conector, que en el
        # fichero mira a +Z, queda en −Y. Con (X, Z, Y) la pieza saldría reflejada.
        fabricar_stl(carpeta / "modelo.stl")
        (m,) = _lista()
        p = _malla(m, tmp_path)
        assert p[:, 1].min() == pytest.approx(-(CABEZAL[1] + 9), abs=0.2)
        assert p[:, 1].max() == pytest.approx(CABEZAL[1], abs=0.2)

    def test_la_malla_del_servicio_es_la_misma(self, carpeta):
        fabricar_stl(carpeta / "modelo.stl")
        (m,) = _lista()
        assert client.get(m["mesh_url"]).content == puerto_modelos.malla_vtp(m["id"])


class TestFicheroQueNoCumple:
    def _unico(self, tmp_path) -> dict:
        (m,) = _lista()
        assert m["valid"] is False and m["reason"]
        assert m["mesh_url"] is None
        assert m["tip_outer_mm"] is None and m["measured_tube_length_mm"] is None
        r = client.get(f"/api/port/models/{m['id']}/mesh")
        assert r.status_code == 409
        assert r.json()["detail"] == m["reason"]
        return m

    def test_punta_fuera_del_eje(self, carpeta, tmp_path):
        fabricar_stl(carpeta / "modelo.stl", centro=(3.0, 0.0))
        assert "centrada" in self._unico(tmp_path)["reason"]

    def test_tubo_tumbado(self, carpeta, tmp_path):
        fabricar_stl(carpeta / "modelo.stl", eje="x")
        self._unico(tmp_path)

    def test_ovalo_con_el_eje_mayor_en_z(self, carpeta, tmp_path):
        fabricar_stl(carpeta / "modelo.stl", ovalo_en_z=True)
        assert "eje mayor" in self._unico(tmp_path)["reason"]

    def test_fichero_que_no_esta_en_milimetros(self, carpeta, tmp_path):
        fabricar_stl(carpeta / "modelo.stl", y0=0.0, escala=25.4)
        assert "milímetros" in self._unico(tmp_path)["reason"]
        (carpeta / "modelo.stl").unlink()
        fabricar_stl(carpeta / "modelo.stl", y0=0.0, escala=0.001)
        assert "milímetros" in self._unico(tmp_path)["reason"]

    def test_pieza_maciza(self, carpeta, tmp_path):
        fabricar_stl(carpeta / "modelo.stl", macizo=True)
        assert "tubo" in self._unico(tmp_path)["reason"]

    def test_fichero_que_no_es_un_stl(self, carpeta, tmp_path):
        (carpeta / "roto.stl").write_bytes(b"esto no es una malla" * 40)
        self._unico(tmp_path)

    def test_fichero_vacio(self, carpeta, tmp_path):
        (carpeta / "vacio.stl").write_bytes(b"")
        self._unico(tmp_path)

    def test_uno_malo_no_tapa_a_los_buenos(self, carpeta):
        fabricar_stl(carpeta / "a_bueno.stl")
        fabricar_stl(carpeta / "b_malo.stl", centro=(0.0, 4.0))
        assert [(m["id"], m["valid"]) for m in _lista()] == [("a_bueno", True), ("b_malo", False)]


class TestRutas:
    @pytest.mark.parametrize("raro", [
        "no-existe", "..", "%2e%2e", "..%2f..%2fmain.py", "modelo.stl", "MODELO", "modelo%00",
        "..%5c..%5cmain",
    ])
    def test_id_que_no_esta_en_el_catalogo_es_404(self, carpeta, raro):
        fabricar_stl(carpeta / "modelo.stl")
        assert client.get("/api/port/models/modelo/mesh").status_code == 200
        assert client.get(f"/api/port/models/{raro}/mesh").status_code == 404

    def test_la_malla_no_sale_de_la_carpeta(self, carpeta, tmp_path):
        # Un STL válido justo fuera de la carpeta: ningún id llega hasta él.
        fabricar_stl(tmp_path / "fuera.stl")
        assert _lista() == []
        for intento in ("fuera", "..%2ffuera", "%2e%2e%2ffuera", "..%5cfuera"):
            assert client.get(f"/api/port/models/{intento}/mesh").status_code == 404

    def test_la_lista_no_la_captura_la_ruta_de_sesion(self, carpeta):
        # `/api/port/{session_id}` también casa con «models»: si fuese ella la que
        # respondiera, daría el 404 de una sesión que no existe.
        fabricar_stl(carpeta / "modelo.stl")
        r = client.get("/api/port/models")
        assert r.status_code == 200, r.text
        assert isinstance(r.json(), list) and r.json()[0]["id"] == "modelo"
        # Y la de sesión sigue respondiendo lo suyo.
        sid = create_session()
        assert client.get(f"/api/port/{sid}").json()["plan"] is None

    def test_sin_credenciales_es_401(self, carpeta):
        fabricar_stl(carpeta / "modelo.stl")
        anonimo = anonymous_client(app)
        assert anonimo.get("/api/port/models").status_code == 401
        assert anonimo.get("/api/port/models/modelo/mesh").status_code == 401


class TestFichaConModelo:
    """La ficha nombra el modelo solo si sigue en el catálogo."""

    PLAN = {"a": {"x": 0, "y": 0, "z": 42}, "b": {"x": 0, "y": 0, "z": 0}, "dock_distance_mm": 18}

    @staticmethod
    def _texto(sid: str) -> str:
        import pymupdf
        r = client.get(f"/api/port/{sid}/ficha")
        assert r.status_code == 200, r.text
        paginas = [p.get_text() for p in pymupdf.open(stream=r.content, filetype="pdf")]
        assert len(paginas) == 1
        return " ".join(paginas[0].split())

    def test_con_un_modelo_del_catalogo(self, carpeta):
        fabricar_stl(carpeta / "Tubo_15X10X30_Prueba.stl")
        sid = create_session()
        r = client.post(f"/api/port/{sid}", json={**self.PLAN, "model_id": "tubo_15x10x30_prueba", "roll_deg": 40})
        assert r.status_code == 200, r.text
        assert "Modelo 15 × 10 × 30 mm · giro 40°" in self._texto(sid)

    def test_con_un_modelo_que_ya_no_esta(self, carpeta):
        sid = create_session()
        client.post(f"/api/port/{sid}", json={**self.PLAN, "model_id": "se-fue", "roll_deg": 40})
        t = self._texto(sid)
        assert "Modelo" not in t and "giro" not in t

    def test_con_un_modelo_que_no_cumple(self, carpeta):
        fabricar_stl(carpeta / "modelo.stl", centro=(3.0, 0.0))
        sid = create_session()
        client.post(f"/api/port/{sid}", json={**self.PLAN, "model_id": "modelo"})
        assert "Modelo" not in self._texto(sid)

    def test_sin_modelo(self, carpeta):
        fabricar_stl(carpeta / "modelo.stl")
        sid = create_session()
        client.post(f"/api/port/{sid}", json=self.PLAN)
        assert "Modelo" not in self._texto(sid)


class TestLaMedidaUsaLaPuntaDelModelo:
    """Con un modelo elegido, el cilindro de la medida es el de su punta.

    Medía con el diámetro tecleado (15,5 mm exterior por defecto) aunque la
    pieza dibujada fuera otra: los modelos 15 × 10 tienen la punta de unos
    19,3 × 14,1 mm, y la distancia a los vasos salía hasta 1,9 mm más holgada
    de lo que deja la pieza de verdad.
    """

    PLAN = {"a": {"x": 0, "y": 0, "z": 42}, "b": {"x": 0, "y": 0, "z": 0}}

    def test_mide_con_el_ancho_mayor_de_la_punta(self, carpeta):
        fabricar_stl(carpeta / "Tubo_15X10X30_Ancho.stl", escala=1.3)
        (m,) = _lista()
        ancho = m["tip_outer_mm"][0]
        assert ancho > 18.0
        sid = create_session()
        r = client.post(f"/api/port/{sid}", json={**self.PLAN, "model_id": m["id"]})
        assert r.status_code == 200, r.text
        assert r.json()["result"]["outer_diameter_mm"] == pytest.approx(ancho)

    def test_sin_modelo_o_con_uno_que_no_esta_mide_el_cilindro(self, carpeta):
        sid = create_session()
        r = client.post(f"/api/port/{sid}", json=self.PLAN)
        assert r.json()["result"]["outer_diameter_mm"] == pytest.approx(15.5)
        r = client.post(f"/api/port/{sid}", json={**self.PLAN, "model_id": "se-fue"})
        assert r.json()["result"]["outer_diameter_mm"] == pytest.approx(15.5)

    def test_elegir_un_modelo_de_otra_punta_vuelve_a_medir(self, carpeta):
        fabricar_stl(carpeta / "Tubo_15X10X30_Ancho.stl", escala=1.3)
        (m,) = _lista()
        sid = create_session()
        antes = client.post(f"/api/port/{sid}", json=self.PLAN).json()["result"]
        despues = client.post(f"/api/port/{sid}", json={**self.PLAN, "model_id": m["id"]}).json()["result"]
        assert despues["outer_diameter_mm"] != pytest.approx(antes["outer_diameter_mm"])

    def test_la_ficha_dice_con_que_se_midio(self, carpeta):
        import pymupdf
        fabricar_stl(carpeta / "Tubo_15X10X30_Ancho.stl", escala=1.3)
        (m,) = _lista()
        sid = create_session()
        client.post(f"/api/port/{sid}", json={**self.PLAN, "dock_distance_mm": 18, "model_id": m["id"]})
        r = client.get(f"/api/port/{sid}/ficha")
        texto = " ".join(" ".join(p.get_text() for p in pymupdf.open(stream=r.content, filetype="pdf")).split())
        assert "ancho mayor de la punta del modelo" in texto
        assert "Ø interior" not in texto
