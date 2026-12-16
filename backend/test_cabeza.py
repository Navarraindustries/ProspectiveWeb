"""Piel y hueso de la TC, como contexto translúcido del visor 3D.

Dos mallas gruesas que salen del volumen: `services/cabeza.py` hace la cuenta y
`routers/cabeza.py` la guarda en la sesión. Aquí se fija lo que el visor
necesita de ellas: que caen donde la malla de vasos (mm = índice × espaciado,
también con el espaciado distinto en cada eje), que la piel no se lleva el
soporte de cabeza ni el hueso el contraste suelto, que un volumen recortado o
vacío no tumba nada, y que cambiar de volumen tira las mallas aunque haya un
cálculo a medias.
"""
from __future__ import annotations

import json
import os
import tempfile
import threading
import uuid

_tmp = tempfile.mkdtemp(prefix="prospective_cabeza_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")

import numpy as np
import pytest
import vtk
from fastapi.testclient import TestClient
from vtk.util.numpy_support import vtk_to_numpy

from conftest import anonymous_client
from main import app
from services import cabeza as calculo
from services.auth_service import create_access_token, get_password_hash
from services.database import Base, SessionLocal, engine
from services.db_models import User
from services.sessions import (
    cerrojo_de_sesion,
    create_session,
    read_state,
    session_subdir,
    write_state,
)

Base.metadata.create_all(bind=engine)
client = TestClient(app, raise_server_exceptions=True)

# El fantoma, en milímetros. El centro tiene las tres coordenadas distintas y
# el espaciado es distinto en cada eje: un eje cambiado por otro, o un espaciado
# leído en el orden del volumen (z, y, x), mueve las mallas más de 10 mm.
SP_ZYX = (1.5, 1.0, 0.75)
SP_XYZ = (0.75, 1.0, 1.5)
FORMA = (100, 160, 220)
CENTRO = np.array([90.0, 70.0, 80.0])            # x, y, z
R_PIEL = 55.0
R_HUESO = (44.0, 50.0)                           # cara interna y externa del cráneo
#: El tubo de contraste: a lo largo de x, de 6 mm de calibre. Su punto más
#: lejano del centro queda a 35 mm: a 9 mm de la cara interna del hueso.
TUBO_Y, TUBO_Z, TUBO_MEDIO_LARGO, TUBO_RADIO = 10.0, -5.0, 30.0, 3.0
#: La placa del soporte: 5 mm de grosor, apoyada en la piel por +y.
PLACA_MEDIO_ANCHO, PLACA_GROSOR = 45.0, 5.0
#: Una almohadilla suelta en una esquina (x, y, z de… a…) y un fragmento denso
#: suelto dentro de la cabeza (centro respecto al de la cabeza, y radio).
ALMOHADILLA = ((3.0, 21.0), (135.0, 156.0), (3.0, 24.0))
FRAGMENTO, FRAGMENTO_RADIO = np.array([-10.0, -20.0, 15.0]), 5.0
#: Un seno de aire cerrado dentro de la cabeza: no es piel.
SENO, SENO_RADIO = np.array([15.0, -25.0, -10.0]), 8.0

MOTIVO_NO_TC = "Solo en TC: esta imagen no contiene piel ni cráneo"
MOTIVO_SIN_VOLUMEN = "No hay volumen cargado"


def _fantoma_rm(sp_zyx=SP_ZYX, forma=FORMA) -> np.ndarray:
    """Una cabeza de T1: aire oscuro, cuero cabelludo y médula del hueso
    brillantes (10 mm), la cortical oscura y el cerebro intermedio."""
    z, y, x = np.indices(forma, dtype=np.float32)
    sz, sy, sx = sp_zyx
    r = np.sqrt(((x * sx) - CENTRO[0]) ** 2 + ((y * sy) - CENTRO[1]) ** 2 + ((z * sz) - CENTRO[2]) ** 2)
    vol = np.full(forma, 5.0, dtype=np.float32)
    vol[r < 60] = 600.0          # cuero cabelludo y médula
    vol[r < 50] = 20.0           # cortical interna
    vol[r < 48] = 300.0          # cerebro
    return vol


def _fantoma(sp_zyx=SP_ZYX, forma=FORMA, *, tubo_hasta_el_hueso: bool = False,
             hueso_hu: float = 1000.0) -> np.ndarray:
    """Cabeza esférica de tejido (40 HU) con cáscara de hueso (1000), un tubo de
    contraste (400) dentro, una placa de soporte (200) apoyada fuera y aire.
    Dos cosas sueltas: una almohadilla (100) fuera y un fragmento muy denso
    (1500) dentro, que solo deja fuera la regla de la pieza mayor. Y un seno
    de aire cerrado dentro."""
    z, y, x = (np.arange(n, dtype=np.float32) * s for n, s in zip(forma, sp_zyx))
    z, y, x = z[:, None, None], y[None, :, None], x[None, None, :]
    cx, cy, cz = CENTRO
    d = np.sqrt((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2)
    vol = np.full(forma, -1000.0, dtype=np.float32)
    vol[d <= R_PIEL] = 40.0
    vol[(d > R_HUESO[0]) & (d <= R_HUESO[1])] = hueso_hu
    fx, fy, fz = CENTRO + FRAGMENTO
    vol[(x - fx) ** 2 + (y - fy) ** 2 + (z - fz) ** 2 <= FRAGMENTO_RADIO ** 2] = 1500.0
    ax, ay, az = CENTRO + SENO
    vol[(x - ax) ** 2 + (y - ay) ** 2 + (z - az) ** 2 <= SENO_RADIO ** 2] = -1000.0
    medio_largo = 60.0 if tubo_hasta_el_hueso else TUBO_MEDIO_LARGO
    tubo = (((y - (cy + TUBO_Y)) ** 2 + (z - (cz + TUBO_Z)) ** 2 <= TUBO_RADIO ** 2)
            & (np.abs(x - cx) <= medio_largo) & (d <= R_HUESO[0]))
    vol[tubo] = 400.0
    placa = ((y >= cy + R_PIEL - 1) & (y < cy + R_PIEL - 1 + PLACA_GROSOR)
             & (np.abs(x - cx) <= PLACA_MEDIO_ANCHO) & (d > R_PIEL))
    vol[placa] = 200.0
    (x0, x1), (y0, y1), (z0, z1) = ALMOHADILLA
    vol[(z >= z0) & (z < z1) & (y >= y0) & (y < y1) & (x >= x0) & (x < x1)] = 100.0
    return vol


def _puntos(malla: vtk.vtkPolyData) -> np.ndarray:
    return vtk_to_numpy(malla.GetPoints().GetData()).astype(np.float64)


def _radios(malla: vtk.vtkPolyData) -> np.ndarray:
    return np.linalg.norm(_puntos(malla) - CENTRO, axis=1)


def _aristas_de_borde(malla: vtk.vtkPolyData) -> int:
    fe = vtk.vtkFeatureEdges()
    fe.SetInputData(malla)
    fe.BoundaryEdgesOn()
    fe.FeatureEdgesOff()
    fe.ManifoldEdgesOff()
    fe.NonManifoldEdgesOff()
    fe.Update()
    return fe.GetOutput().GetNumberOfCells()


def _distancia_al_tubo(pts: np.ndarray, medio_largo: float = TUBO_MEDIO_LARGO) -> np.ndarray:
    cx, cy, cz = CENTRO
    fuera_x = np.maximum(np.abs(pts[:, 0] - cx) - medio_largo, 0.0)
    return np.sqrt(fuera_x ** 2 + (pts[:, 1] - (cy + TUBO_Y)) ** 2 + (pts[:, 2] - (cz + TUBO_Z)) ** 2)


@pytest.fixture(scope="module")
def superficies():
    return calculo.superficies_cabeza(_fantoma(), SP_XYZ, "CT")


class TestSuperficies:
    def test_salen_las_dos_y_sin_motivo(self, superficies):
        assert superficies.piel is not None and superficies.hueso is not None
        assert superficies.motivo == ""
        for malla in (superficies.piel, superficies.hueso):
            assert malla.GetNumberOfPolys() > 500
            assert np.isfinite(_puntos(malla)).all()

    def test_la_piel_encierra_la_cabeza(self, superficies):
        piel = superficies.piel
        pts, r = _puntos(piel), _radios(piel)
        # Cerrada: la cabeza cabe entera en el volumen.
        assert _aristas_de_borde(piel) == 0
        # Y es la esfera de 55 mm, a un paso grueso (3 mm) como mucho; la placa
        # apoyada deja un rellano donde toca, de ahí que se mire el 95 %. Nada
        # por dentro: el seno de aire no es una superficie de la piel.
        assert r.min() > R_PIEL - calculo.PIEL_MM
        assert np.percentile(np.abs(r - R_PIEL), 95) < calculo.PIEL_MM
        # La caja es la de la cabeza: la almohadilla suelta de la esquina no está.
        assert np.allclose(pts.min(axis=0), CENTRO - R_PIEL, atol=calculo.PIEL_MM)
        assert np.allclose(pts.max(axis=0)[[0, 2]], (CENTRO + R_PIEL)[[0, 2]], atol=calculo.PIEL_MM)

    def test_la_piel_no_incluye_la_placa_del_soporte(self, superficies):
        pts = _puntos(superficies.piel)
        cx, cy, cz = CENTRO
        # La placa llega a 45 mm del punto de apoyo en x y cruza todo el volumen
        # en z. Fuera del rellano donde toca la piel no queda nada de ella.
        en_la_placa = pts[:, 1] > cy + R_PIEL - 4
        lejos_del_apoyo = np.hypot(pts[:, 0] - cx, pts[:, 2] - cz) > 30
        assert en_la_placa.any()
        assert not (en_la_placa & lejos_del_apoyo).any()
        assert pts[:, 1].max() < cy + R_PIEL - 1 + PLACA_GROSOR + calculo.PIEL_MM

    def test_el_hueso_es_la_cascara_y_no_incluye_el_tubo(self, superficies):
        hueso = superficies.hueso
        r = _radios(hueso)
        # Ni el fragmento denso suelto (a 27 mm del centro) ni nada de fuera.
        assert r.min() > R_HUESO[0] - calculo.HUESO_MM
        assert r.max() < R_HUESO[1] + calculo.HUESO_MM
        # Las dos caras del cráneo, no solo la de fuera.
        assert (r < np.mean(R_HUESO)).sum() > 500 and (r > np.mean(R_HUESO)).sum() > 500
        assert _distancia_al_tubo(_puntos(hueso)).min() > 5

    def test_el_contraste_pegado_al_hueso_tampoco_entra(self):
        # Una arteria que toca la base: llega al umbral y está unida al hueso,
        # pero no tiene dentro nada tan denso como el hueso cortical. La
        # distancia se mide al tramo de dentro: donde el tubo toca la cáscara
        # hay hueso de todas formas.
        s = calculo.superficies_cabeza(_fantoma(tubo_hasta_el_hueso=True), SP_XYZ, "CT")
        assert _distancia_al_tubo(_puntos(s.hueso)).min() > 5
        r = _radios(s.hueso)
        assert (r < np.mean(R_HUESO)).sum() > 500 and (r > np.mean(R_HUESO)).sum() > 500

    def test_un_craneo_poco_denso_sale_por_el_umbral_solo(self):
        # Hay cráneos que no llegan al valor cortical: no se quedan sin hueso,
        # ni pasa por cráneo lo poco que sí llega (aquí, el fragmento suelto).
        s = calculo.superficies_cabeza(_fantoma(hueso_hu=600.0), SP_XYZ, "CT")
        r = _radios(s.hueso)
        assert r.min() > R_HUESO[0] - calculo.HUESO_MM and r.max() < R_HUESO[1] + calculo.HUESO_MM
        assert (r < np.mean(R_HUESO)).sum() > 500 and (r > np.mean(R_HUESO)).sum() > 500
        assert _distancia_al_tubo(_puntos(s.hueso)).min() > 5      # el tubo suelto sigue fuera

    def test_con_el_umbral_solo_el_contraste_pegado_si_entra(self):
        # El límite que se dice en pantalla. Y de paso: el tubo de las pruebas
        # de arriba queda fuera por la regla, no por no llegar al umbral.
        s = calculo.superficies_cabeza(_fantoma(hueso_hu=600.0, tubo_hasta_el_hueso=True), SP_XYZ, "CT")
        assert _distancia_al_tubo(_puntos(s.hueso)).min() < TUBO_RADIO + calculo.HUESO_MM

    def test_cada_malla_cae_en_el_centro_del_fantoma_en_mm(self, superficies):
        # El plan pide un paso grueso de margen; se pide menos de medio milímetro
        # porque el primer bloque no empieza en 0 sino en su centro (hasta
        # 1,1 mm aquí), y con un paso de margen olvidarlo no se vería. En la
        # piel la placa apoyada descentra el eje y: ahí sí, medio paso.
        for malla, margen in ((superficies.hueso, (0.4, 0.4, 0.4)),
                              (superficies.piel, (0.4, calculo.PIEL_MM / 2, 0.4))):
            centro = _puntos(malla).mean(axis=0)
            assert (np.abs(centro - CENTRO) < margen).all(), centro - CENTRO

    def test_el_espaciado_va_en_el_orden_de_las_coordenadas(self):
        # Con el espaciado en el orden del volumen (z, y, x) el fantoma sale
        # estirado y fuera de sitio: la prueba de arriba no pasaría.
        s = calculo.superficies_cabeza(_fantoma(), SP_ZYX, "CT")
        caja = (_puntos(s.piel).min(axis=0) + _puntos(s.piel).max(axis=0)) / 2
        assert not np.allclose(caja, CENTRO, atol=10)

    def test_tope_de_triangulos(self, superficies, monkeypatch):
        for malla in (superficies.piel, superficies.hueso):
            assert malla.GetNumberOfPolys() <= calculo.MAX_TRIANGULOS == 120_000
        monkeypatch.setattr(calculo, "MAX_TRIANGULOS", 3000)
        s = calculo.superficies_cabeza(_fantoma(), SP_XYZ, "CT")
        # Decimadas siguen siendo la misma esfera y la misma cáscara.
        for malla in (s.piel, s.hueso):
            assert 1000 < malla.GetNumberOfPolys() <= 3000
        assert abs(np.median(_radios(s.piel)) - R_PIEL) < calculo.PIEL_MM
        r = _radios(s.hueso)
        assert np.percentile(r, 2) > R_HUESO[0] - calculo.PIEL_MM
        assert np.percentile(r, 98) < R_HUESO[1] + calculo.PIEL_MM

    def test_las_mallas_solo_llevan_geometria_y_normales(self, superficies):
        # Un escalar en los puntos lo pintaría el visor en vez del color de la capa.
        for malla in (superficies.piel, superficies.hueso):
            assert malla.GetPointData().GetScalars() is None
            assert malla.GetPointData().GetNormals() is not None
            assert malla.GetNumberOfStrips() == 0 and malla.GetNumberOfLines() == 0

    def test_las_normales_miran_hacia_fuera_en_la_piel(self, superficies):
        piel = superficies.piel
        normales = vtk_to_numpy(piel.GetPointData().GetNormals())
        hacia_fuera = np.einsum("ij,ij->i", normales, _puntos(piel) - CENTRO)
        assert (hacia_fuera > 0).mean() > 0.99

    @pytest.mark.parametrize("modalidad", ["XA", "", None])
    def test_solo_en_tc(self, modalidad):
        s = calculo.superficies_cabeza(_fantoma(), SP_XYZ, modalidad)
        assert s.piel is None and s.hueso is None
        assert s.motivo == MOTIVO_NO_TC

    def test_en_rm_la_piel_y_no_el_hueso(self):
        # Una cabeza de RM: aire oscuro, cuero cabelludo brillante (la grasa en
        # T1), hueso oscuro y cerebro intermedio. La piel envuelve todo; el
        # hueso no se puede separar del aire y no se inventa.
        s = calculo.superficies_cabeza(_fantoma_rm(), SP_XYZ, "MR")
        assert s.piel is not None and s.hueso is None
        assert s.motivo == calculo.MOTIVO_RM_SIN_HUESO
        radios = np.linalg.norm(_puntos(s.piel) - CENTRO, axis=1)
        assert np.median(radios) == pytest.approx(60.0, abs=4.0)

    def test_sin_volumen(self):
        s = calculo.superficies_cabeza(None, SP_XYZ, "CT")
        assert s.piel is None and s.hueso is None
        assert s.motivo == MOTIVO_SIN_VOLUMEN


class TestVolumenesRaros:
    """Lo que una persona carga de verdad: recortes, cortes sueltos, aire."""

    def test_cabeza_cortada_por_el_borde_del_volumen(self):
        # Medio fantoma: el volumen acaba a mitad de la cabeza, como una TC que
        # no baja del todo. Sale abierta por el corte, sin tapa inventada.
        vol = _fantoma()[:54]
        s = calculo.superficies_cabeza(vol, SP_XYZ, "CT")
        assert s.piel is not None and s.hueso is not None
        pts = _puntos(s.piel)
        assert _aristas_de_borde(s.piel) > 0
        assert pts[:, 2].max() <= 54 * SP_ZYX[0]
        # Sin tapa: en el plano del corte no hay puntos por dentro de la piel.
        en_el_corte = pts[:, 2] > pts[:, 2].max() - calculo.PIEL_MM
        assert np.hypot(pts[en_el_corte, 0] - CENTRO[0], pts[en_el_corte, 1] - CENTRO[1]).min() > R_PIEL - 8

    def test_recorte_sin_borde_de_la_cabeza(self):
        # Un cubo de tejido con un trozo de hueso: no hay piel que sacar.
        vol = np.full((40, 60, 60), 40.0, dtype=np.float32)
        vol[10:30, 20:40, 20:40] = 1000.0
        s = calculo.superficies_cabeza(vol, (1.0, 1.0, 1.0), "CT")
        assert s.piel is None and s.hueso is not None
        assert "piel" in s.motivo

    def test_solo_aire(self):
        vol = np.full((30, 40, 40), -1000.0, dtype=np.float32)
        s = calculo.superficies_cabeza(vol, (1.0, 1.0, 1.0), "CT")
        assert s.piel is None and s.hueso is None
        assert s.motivo and s.motivo not in (MOTIVO_NO_TC, MOTIVO_SIN_VOLUMEN)

    @pytest.mark.parametrize("forma", [(1, 64, 64), (3, 3, 3), (2, 200, 2)])
    def test_volumen_diminuto_no_falla(self, forma):
        vol = np.full(forma, 500.0, dtype=np.float32)
        s = calculo.superficies_cabeza(vol, (0.5, 0.5, 5.0), "CT")
        assert s.piel is None and s.hueso is None and s.motivo

    @pytest.mark.parametrize("espaciado", [(0.0, 1.0, 1.0), (1.0, float("nan"), 1.0), (1.0, 1.0), (-1.0, 1.0, 1.0)])
    def test_espaciado_imposible_no_falla(self, espaciado):
        s = calculo.superficies_cabeza(_fantoma((3.0, 2.0, 1.5), (50, 80, 110)), espaciado, "CT")
        assert s.piel is None and s.hueso is None and s.motivo

    def test_valores_no_finitos_no_llegan_a_la_malla(self):
        vol = _fantoma((3.0, 2.0, 1.5), (50, 80, 110))
        vol[20:24, 30:34, 50:54] = np.nan
        vol[0, 0, 0] = np.inf
        s = calculo.superficies_cabeza(vol, (1.5, 2.0, 3.0), "CT")
        for malla in (s.piel, s.hueso):
            assert malla is not None and np.isfinite(_puntos(malla)).all()

    def test_lee_de_un_volumen_mapeado_sin_tocarlo(self, tmp_path):
        # Así llega del servidor: un memmap de solo lectura.
        ruta = tmp_path / "vol.npy"
        np.save(ruta, _fantoma((3.0, 2.0, 1.5), (50, 80, 110)))
        mapeado = np.load(ruta, mmap_mode="r")
        s = calculo.superficies_cabeza(mapeado, (1.5, 2.0, 3.0), "CT")
        assert s.piel is not None and s.hueso is not None
        del mapeado

    def test_las_muestras_son_gruesas(self):
        # Lo único que se guarda del volumen son dos copias reducidas por
        # bloques: nunca una del volumen entero.
        vol = _fantoma()
        m = calculo.muestrear(vol, SP_XYZ)
        assert m.piel.valores.shape == (50, 53, 55) and m.piel.espaciado_zyx == (3.0, 3.0, 3.0)
        assert m.hueso.valores.shape == (100, 80, 73) and m.hueso.espaciado_zyx == (1.5, 2.0, 2.25)
        assert m.piel.pico is None and m.hueso.pico.shape == m.hueso.valores.shape
        assert m.piel.valores.size + 2 * m.hueso.valores.size < vol.size / 2
        # El primer bloque de 4 vóxeles de 0,75 mm tiene el centro a 1,125 mm.
        assert m.piel.origen_xyz == pytest.approx((1.125, 1.0, 0.75))


# --- La ruta ----------------------------------------------------------------

SP_RUTA_ZYX = (3.0, 2.0, 1.5)
FORMA_RUTA = (50, 80, 110)
PIEL, HUESO = "head_skin.vtp", "head_bone.vtp"


def _sesion(modalidad: str = "CT", *, owner_id: int | None = None) -> str:
    """Una sesión con el fantoma en la caché del volumen, como la deja `services.mpr`."""
    sid = create_session(owner_id=owner_id)
    meshes = session_subdir(sid, "meshes")
    np.save(meshes / "_volume.npy", _fantoma(SP_RUTA_ZYX, FORMA_RUTA))
    (meshes / "_volume_meta.json").write_text(json.dumps({
        "shape": list(FORMA_RUTA), "spacing": list(SP_RUTA_ZYX), "wc": 40.0, "ww": 400.0,
        "modality": modalidad, "volume_id": uuid.uuid4().hex,
    }))
    write_state(sid, "dicom.modality", modalidad)
    return sid


def _sesion_sin_piel() -> str:
    """Un recorte sin borde de la cabeza: tejido con un trozo de hueso."""
    sid = create_session()
    meshes = session_subdir(sid, "meshes")
    vol = np.full((40, 60, 60), 40.0, dtype=np.float32)
    vol[10:30, 20:40, 20:40] = 1000.0
    np.save(meshes / "_volume.npy", vol)
    (meshes / "_volume_meta.json").write_text(json.dumps({
        "shape": [40, 60, 60], "spacing": [1.0, 1.0, 1.0], "wc": 40.0, "ww": 400.0,
        "modality": "CT", "volume_id": "recorte"}))
    write_state(sid, "dicom.modality", "CT")
    return sid


def _en_disco(sid: str, url: str):
    """El fichero al que apunta una URL de malla de la sesión."""
    ruta, _, _version = url.partition("?")
    prefijo = f"/data/sessions/{sid}/meshes/"
    assert ruta.startswith(prefijo), url
    return session_subdir(sid, "meshes") / ruta[len(prefijo):]


@pytest.fixture
def cuentas(monkeypatch):
    """Cuántas veces se calculan las superficies de verdad."""
    llamadas: list[int] = []
    original = calculo.superficies_de_muestras

    def contado(muestras, *resto):
        llamadas.append(1)
        return original(muestras, *resto)

    monkeypatch.setattr(calculo, "superficies_de_muestras", contado)
    return llamadas


class TestRuta:
    def test_tc_devuelve_dos_mallas_que_existen(self):
        sid = _sesion()
        r = client.get(f"/api/head/{sid}")
        assert r.status_code == 200, r.text
        s = r.json()
        assert s["available"] is True and s["reason"] == ""
        piel, hueso = _en_disco(sid, s["skin_url"]), _en_disco(sid, s["bone_url"])
        assert piel.name == PIEL and hueso.name == HUESO
        assert piel.is_file() and hueso.is_file()
        # Y son mallas que el visor puede leer, en mm del volumen.
        from services.segmentation import read_vtp
        for ruta in (piel, hueso):
            malla = read_vtp(ruta)
            caja = (_puntos(malla).min(axis=0) + _puntos(malla).max(axis=0)) / 2
            assert np.allclose(caja, CENTRO, atol=4), caja

    def test_la_segunda_llamada_no_recalcula(self, cuentas):
        sid = _sesion()
        primera = client.get(f"/api/head/{sid}").json()
        segunda = client.get(f"/api/head/{sid}").json()
        assert len(cuentas) == 1
        assert segunda == primera

    def test_una_piel_guardada_con_otro_voxel_se_rehace(self, cuentas):
        # Las mallas de antes de guardar el desenfoque salieron con 3 mm, que
        # dejaba reconocer la cara: no se sirven, se rehacen una vez y se guardan.
        import routers.cabeza as rc

        sid = _sesion()
        client.get(f"/api/head/{sid}")
        hecho = json.loads(read_state(sid, rc.ESTADO_KEY, ""))
        assert hecho["skin_blur_mm"] == calculo.DESENFOQUE_PIEL_MM == 5.0
        del hecho["skin_blur_mm"]
        write_state(sid, rc.ESTADO_KEY, json.dumps(hecho))
        assert client.get(f"/api/head/{sid}").json()["available"] is True
        assert len(cuentas) == 2
        client.get(f"/api/head/{sid}")
        assert len(cuentas) == 2

    def test_sin_piel_no_hace_falta_el_desenfoque(self, cuentas):
        # Si solo salió hueso, el desenfoque de la piel no cuenta: no se recalcula.
        import routers.cabeza as rc

        sid = _sesion_sin_piel()
        client.get(f"/api/head/{sid}")
        hecho = json.loads(read_state(sid, rc.ESTADO_KEY, ""))
        del hecho["skin_blur_mm"]
        write_state(sid, rc.ESTADO_KEY, json.dumps(hecho))
        client.get(f"/api/head/{sid}")
        assert len(cuentas) == 1

    def test_xa_no_tiene_y_no_carga_el_volumen(self, monkeypatch):
        import routers.cabeza as rc

        def no(_sid):
            raise AssertionError("no hace falta el volumen para decir que no es TC")

        monkeypatch.setattr(rc, "_muestras", no)
        sid = _sesion("XA")
        r = client.get(f"/api/head/{sid}")
        assert r.status_code == 200, r.text
        assert r.json() == {"available": False, "reason": MOTIVO_NO_TC, "skin_url": None, "bone_url": None}

    def test_rm_da_la_piel_sin_hueso(self):
        sid = _sesion("MR")
        np.save(session_subdir(sid, "meshes") / "_volume.npy", _fantoma_rm(SP_RUTA_ZYX, FORMA_RUTA))
        b = client.get(f"/api/head/{sid}").json()
        assert b["available"] is True and b["skin_url"] and b["bone_url"] is None
        assert b["reason"] == calculo.MOTIVO_RM_SIN_HUESO

    def test_sin_volumen_cargado(self):
        sid = create_session()
        r = client.get(f"/api/head/{sid}")
        assert r.status_code == 200, r.text
        assert r.json() == {"available": False, "reason": MOTIVO_SIN_VOLUMEN, "skin_url": None, "bone_url": None}
        # Tampoco con la modalidad apuntada y el volumen sin llegar.
        write_state(sid, "dicom.modality", "CT")
        assert client.get(f"/api/head/{sid}").json()["reason"] == MOTIVO_SIN_VOLUMEN

    def test_la_modalidad_sale_del_volumen_si_el_estado_no_la_trae(self):
        sid = _sesion("XA")
        write_state(sid, "dicom.modality", "")
        assert client.get(f"/api/head/{sid}").json()["reason"] == MOTIVO_NO_TC

    def test_sin_piel_no_recalcula_cada_vez(self, cuentas):
        # Solo hueso, y el motivo. Se guarda también lo que no salió, o cada
        # petición volvería a calcular.
        sid = _sesion_sin_piel()
        primera = client.get(f"/api/head/{sid}").json()
        assert primera["available"] is True
        assert primera["skin_url"] is None and primera["bone_url"] is not None
        assert "piel" in primera["reason"]
        assert client.get(f"/api/head/{sid}").json() == primera
        assert len(cuentas) == 1

    def test_una_piel_vieja_que_no_se_deja_borrar_no_se_sirve(self, monkeypatch):
        # Quedó en disco la piel de otro volumen (no se dejó borrar) y el de
        # ahora no tiene piel: ni falla ni la da por suya.
        import routers.cabeza as rc

        sid = _sesion_sin_piel()
        vieja = session_subdir(sid, "meshes") / PIEL
        vieja.write_bytes(b"de otro volumen")

        def no_se_deja(_ruta):
            raise PermissionError("en uso")

        monkeypatch.setattr(rc, "_quitar", no_se_deja)
        r = client.get(f"/api/head/{sid}")
        assert r.status_code == 200, r.text
        assert r.json()["skin_url"] is None and r.json()["bone_url"] is not None
        assert client.get(f"/api/head/{sid}").json()["skin_url"] is None

    def test_sesion_inexistente_es_404(self):
        assert client.get("/api/head/no-existe").status_code == 404

    def test_un_fallo_del_calculo_no_deja_mallas_a_medias(self, monkeypatch):
        sid = _sesion()

        def roto(_muestras, *_resto):
            raise RuntimeError("sin memoria")

        with monkeypatch.context() as m:
            m.setattr(calculo, "superficies_de_muestras", roto)
            sin_excepciones = TestClient(app, raise_server_exceptions=False)
            assert sin_excepciones.get(f"/api/head/{sid}").status_code == 500
        meshes = session_subdir(sid, "meshes")
        assert not (meshes / PIEL).exists() and not (meshes / HUESO).exists()
        assert client.get(f"/api/head/{sid}").json()["available"] is True


class TestCambiaElVolumen:
    def test_olvidar_borra_las_mallas_y_la_siguiente_recalcula(self, cuentas):
        from services.invalidacion import olvidar_lo_hecho_sobre_el_volumen

        sid = _sesion()
        assert client.get(f"/api/head/{sid}").json()["available"] is True
        meshes = session_subdir(sid, "meshes")
        assert (meshes / PIEL).exists() and (meshes / HUESO).exists()

        borrados = olvidar_lo_hecho_sobre_el_volumen(sid)
        assert not (meshes / PIEL).exists() and not (meshes / HUESO).exists()
        assert {PIEL, HUESO} <= set(borrados)

        segunda = client.get(f"/api/head/{sid}").json()
        assert len(cuentas) == 2
        assert segunda["available"] is True
        assert (meshes / PIEL).exists() and (meshes / HUESO).exists()

    def test_cambiar_de_serie_las_tira_y_repetir_la_misma_no(self, monkeypatch):
        # Por la ruta de verdad: la otra serie es otro volumen.
        from routers import upload
        monkeypatch.setattr(upload, "scan_series", lambda d: [
            {"series_uid": "1.2.3", "n_slices": 200, "modality": "CT"},
            {"series_uid": "4.5.6", "n_slices": 150, "modality": "CT"},
        ])
        sid = _sesion()
        write_state(sid, "dicom.series_id", "1.2.3")
        assert client.get(f"/api/head/{sid}").json()["available"] is True
        meshes = session_subdir(sid, "meshes")

        assert client.post(f"/api/upload/{sid}/series/1.2.3").status_code == 200
        assert (meshes / PIEL).exists() and (meshes / HUESO).exists()

        assert client.post(f"/api/upload/{sid}/series/4.5.6").status_code == 200
        assert not (meshes / PIEL).exists() and not (meshes / HUESO).exists()
        # La serie nueva no tiene DICOM en esta prueba: no hay de dónde sacarlas,
        # y desde luego no salen las de antes.
        s = client.get(f"/api/head/{sid}").json()
        assert s["available"] is False and s["skin_url"] is None and s["bone_url"] is None

    def test_cambiar_la_malla_no_las_toca(self, cuentas):
        # Piel y hueso salen del volumen, no de la malla de vasos.
        from services.invalidacion import olvidar_lo_medido_en_la_malla

        sid = _sesion()
        client.get(f"/api/head/{sid}")
        olvidar_lo_medido_en_la_malla(sid)
        meshes = session_subdir(sid, "meshes")
        assert (meshes / PIEL).exists() and (meshes / HUESO).exists()
        client.get(f"/api/head/{sid}")
        assert len(cuentas) == 1

    def test_una_malla_que_no_se_deja_borrar_no_se_reutiliza(self, cuentas, monkeypatch):
        # En Windows no se borra un fichero que el navegador está descargando.
        # La malla vieja se queda en disco, pero no se sirve como la del volumen nuevo.
        import routers.cabeza as rc

        sid = _sesion()
        client.get(f"/api/head/{sid}")

        def no_se_deja(_ruta):
            raise PermissionError("en uso")

        with monkeypatch.context() as m:
            m.setattr(rc, "_quitar", no_se_deja)
            rc.olvidar_superficies(sid)
        meshes = session_subdir(sid, "meshes")
        assert (meshes / PIEL).exists()
        assert client.get(f"/api/head/{sid}").json()["available"] is True
        assert len(cuentas) == 2

    def test_cambiar_de_volumen_a_mitad_del_calculo_no_deja_las_de_antes(self, monkeypatch):
        import routers.cabeza as rc

        original = calculo.superficies_de_muestras
        veces: list[int] = []

        def a_mitad(muestras, *resto):
            resultado = original(muestras, *resto)
            veces.append(1)
            if len(veces) == 1:
                rc.olvidar_superficies(sid)      # otra serie, o preprocesar
            return resultado

        monkeypatch.setattr(calculo, "superficies_de_muestras", a_mitad)
        sid = _sesion()
        r = client.get(f"/api/head/{sid}")
        assert r.status_code == 200, r.text
        s = r.json()
        assert s["available"] is False and s["skin_url"] is None and s["bone_url"] is None
        assert "cambió" in s["reason"]
        meshes = session_subdir(sid, "meshes")
        assert not (meshes / PIEL).exists() and not (meshes / HUESO).exists()
        assert read_state(sid, rc.ESTADO_KEY, "") == ""
        # La siguiente petición calcula sobre el volumen que haya ahora.
        assert client.get(f"/api/head/{sid}").json()["available"] is True
        assert len(veces) == 2

    def test_invalidar_no_espera_al_calculo(self, monkeypatch):
        """Preprocesar invalida con el cerrojo del volumen cogido, y el cálculo
        pide ese cerrojo con el suyo cogido: si invalidar esperase al del
        cálculo, los dos se quedarían esperándose. Con dos hilos de verdad: el
        cerrojo es reentrante y en un solo hilo no se vería."""
        import routers.cabeza as rc
        from services.invalidacion import olvidar_lo_hecho_sobre_el_volumen

        sid = _sesion()
        resultado: dict = {}
        con_el_volumen, soltar, pidiendo = threading.Event(), threading.Event(), threading.Event()
        original = rc._muestras

        def avisando(session_id):
            pidiendo.set()
            return original(session_id)

        monkeypatch.setattr(rc, "_muestras", avisando)

        def preprocesar():
            with cerrojo_de_sesion(sid, "volumen"):
                con_el_volumen.set()
                assert soltar.wait(10)
                olvidar_lo_hecho_sobre_el_volumen(sid)
                resultado["invalidado"] = True

        def pedir():
            resultado["respuesta"] = rc.get_head(sid)

        hilo_volumen = threading.Thread(target=preprocesar)
        hilo_volumen.start()
        assert con_el_volumen.wait(10)
        # El cálculo entra, coge su cerrojo y se queda esperando el del volumen.
        hilo_calculo = threading.Thread(target=pedir)
        hilo_calculo.start()
        assert pidiendo.wait(10)
        hilo_calculo.join(0.3)
        assert hilo_calculo.is_alive()
        soltar.set()
        hilo_volumen.join(10)
        hilo_calculo.join(20)
        assert not hilo_volumen.is_alive(), "la invalidación se quedó esperando al cálculo"
        assert not hilo_calculo.is_alive()
        assert resultado.get("invalidado") is True
        # Ese cálculo empezó antes de que cambiara el volumen: no deja nada.
        assert resultado["respuesta"].available is False
        meshes = session_subdir(sid, "meshes")
        assert not (meshes / PIEL).exists() and not (meshes / HUESO).exists()


def _medico() -> tuple[int, TestClient]:
    nombre = f"med-{uuid.uuid4().hex[:8]}"
    db = SessionLocal()
    u = User(username=nombre, hashed_password=get_password_hash("x" * 12),
             role="medico", full_name=nombre)
    db.add(u); db.commit(); uid = u.id; db.close()
    c = anonymous_client(app)
    c.headers["Authorization"] = f"Bearer {create_access_token(subject=nombre)}"
    return uid, c


class TestAcceso:
    def test_la_sesion_de_otro_no_se_abre(self):
        # El mismo rechazo que el puerto: el control central mira `session_id`.
        dueno_id, dueno = _medico()
        _, ajeno = _medico()
        sid = _sesion(owner_id=dueno_id)
        assert ajeno.get(f"/api/head/{sid}").status_code in (403, 404)
        meshes = session_subdir(sid, "meshes")
        assert not (meshes / PIEL).exists()
        assert dueno.get(f"/api/head/{sid}").json()["available"] is True

    def test_sin_credenciales_es_401(self):
        sid = _sesion()
        assert anonymous_client(app).get(f"/api/head/{sid}").status_code == 401


def test_la_piel_no_deja_ver_rasgos_de_un_centimetro():
    # La piel es la cara del paciente: se desenfoca para que se lea la forma de
    # la cabeza y no los rasgos. Un bulto de tejido de 10 mm sobre la esfera
    # (del tamaño de un labio o un párpado) sobresalía 6,5 mm con el desenfoque
    # de antes (3 mm); con el de ahora apenas asoma.
    vol = _fantoma()
    lado, borde = 10.0, CENTRO[0] + R_PIEL
    cy, cz = CENTRO[1], CENTRO[2]
    vol[int((cz - lado / 2) / SP_ZYX[0]):int((cz + lado / 2) / SP_ZYX[0]),
        int((cy - lado / 2) / SP_ZYX[1]):int((cy + lado / 2) / SP_ZYX[1]),
        int((borde - 2) / SP_ZYX[2]):int((borde + lado) / SP_ZYX[2])] = 40.0
    pts = _puntos(calculo.superficies_cabeza(vol, SP_XYZ, "CT").piel)
    cerca = (np.abs(pts[:, 1] - cy) < 3) & (np.abs(pts[:, 2] - cz) < 3)
    assert cerca.any()
    assert pts[cerca, 0].max() - borde < 3.0
