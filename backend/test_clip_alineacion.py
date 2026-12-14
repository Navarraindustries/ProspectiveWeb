# -*- coding: utf-8 -*-
"""El giro que deja el mango del clip mirando a la entrada del corredor.

Tres cosas que comprobar, cada una donde puede fallar por su cuenta:

1. **La cuenta** (`giro_hacia_entrada`): se comprueba contra
   `devices.pose_transform`, que es quien coloca de verdad la pieza. Si la cuenta
   y la pose no usaran la misma convención, el clip giraría hacia otro lado sin
   que ningún número lo dijera.
2. **De qué lado sale el mango** (`mango_local`): se mide en la malla porque las
   dos familias lo tienen en lados opuestos, y hasta ahora ninguna prueba fijaba
   ese signo. Equivocarlo es alinear el clip exactamente al revés.
3. **La ruta**, con una pieza de cada tipo y con lo que «no aplica».
"""
from __future__ import annotations

import math
import os
import tempfile
import uuid

_tmp = tempfile.mkdtemp(prefix="prospective_alineacion_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")

import numpy as np
import pytest
import vtk
from fastapi.testclient import TestClient

from conftest import anonymous_client
from main import app
from services import clip_library, navarro
from services.auth_service import create_access_token, get_password_hash
from services.clip_alineacion import (
    MOTIVO_CORREDOR,
    MOTIVO_MANGO,
    MOTIVO_SIN_ENTRADA,
    giro_hacia_entrada,
    mango_local,
)
from services.database import Base, SessionLocal, engine
from services.db_models import User
from services.devices import (
    combine, make_clip, make_clip_shaped, pose_transform, write_stl,
)
from services.segmentation import write_vtp
from services.sessions import create_session, session_subdir

Base.metadata.create_all(bind=engine)
client = TestClient(app, raise_server_exceptions=True)

_HAY_FAMILIA = bool(navarro.list_variants(root=navarro.DEFAULT_ROOT))
_sin_familia = pytest.mark.skipif(not _HAY_FAMILIA, reason="biblioteca NAVARRO no instalada")


# Otras baterías apuntan NAVARRO_ROOT a una carpeta vacía y pytest las corre en
# el mismo proceso: aquí cada prueba dice cuál es la suya (como test_clip_animation).
@pytest.fixture(autouse=True)
def _familia_real():
    antes = os.environ.get("NAVARRO_ROOT")
    os.environ["NAVARRO_ROOT"] = str(navarro.DEFAULT_ROOT)
    navarro.clear_cache()
    yield
    navarro.clear_cache()
    if antes is None:
        os.environ.pop("NAVARRO_ROOT", None)
    else:
        os.environ["NAVARRO_ROOT"] = antes


def _unitario(v) -> np.ndarray:
    v = np.asarray(v, dtype=float)
    return v / np.linalg.norm(v)


def _angulo(a, b) -> float:
    return math.degrees(math.acos(float(np.clip(np.dot(_unitario(a), _unitario(b)), -1.0, 1.0))))


def _girar(normal, giro_deg, vector) -> np.ndarray:
    """Un vector del marco de la pieza, llevado al mundo por la pose de verdad."""
    m = pose_transform((0.0, 0.0, 0.0), normal, giro_deg).GetMatrix()
    return np.array([sum(m.GetElement(r, c) * vector[c] for c in range(3)) for r in range(3)])


def _en_plano(v, normal) -> np.ndarray:
    n = _unitario(normal)
    v = np.asarray(v, dtype=float)
    return v - np.dot(v, n) * n


def _acodado(grados: float) -> tuple[float, float, float]:
    """Un mango que se levanta `grados` sobre el plano de las hojas."""
    t = math.radians(grados)
    return (math.cos(t), 0.0, math.sin(t))


# ── La cuenta ─────────────────────────────────────────────────────────────── #

_INCLINADA_40 = (math.sin(math.radians(40.0)), 0.0, math.cos(math.radians(40.0)))
_NORMALES = [(0.0, 0.0, 1.0), (0.0, 0.0, -1.0), _INCLINADA_40, (1.0, 2.0, -0.5), (1.0, 0.0, 0.0)]
_ENTRADAS = [(40.0, 5.0, 12.0), (-30.0, 25.0, -8.0), (3.0, -50.0, 20.0), (-12.0, -9.0, -40.0)]
_MANGOS = [(1.0, 0.0, 0.0), (-1.0, 0.0, 0.0), _acodado(45.0), _acodado(75.0), (0.6, 0.5, -0.3)]
_POSICION = (4.0, -7.0, 11.0)


class TestElGiro:
    @pytest.mark.parametrize("normal", _NORMALES)
    @pytest.mark.parametrize("entrada", _ENTRADAS)
    @pytest.mark.parametrize("mango", _MANGOS)
    def test_el_mango_queda_sobre_la_sombra_de_la_entrada(self, normal, entrada, mango):
        # Hay que aplicar el giro devuelto con la pose de verdad: es la única
        # manera de saber que la cuenta y la colocación hablan del mismo giro.
        r = giro_hacia_entrada(_POSICION, normal, entrada, mango, 17.0)
        hacia = np.asarray(entrada) - np.asarray(_POSICION)
        if not r.aplica:
            # Solo vale no aplicar por lo que dice el motivo, no por comodidad.
            assert _angulo(hacia, normal) < 10.0 or _angulo(hacia, normal) > 170.0, r.motivo
            return
        girado = _girar(normal, r.giro_deg, mango)
        assert _angulo(_en_plano(girado, normal), _en_plano(hacia, normal)) < 1.0
        assert -180.0 < r.giro_deg <= 180.0

    @pytest.mark.parametrize("normal", _NORMALES)
    @pytest.mark.parametrize("mango", _MANGOS)
    def test_el_residual_es_el_angulo_que_queda(self, normal, mango):
        entrada = (40.0, 5.0, 12.0)
        r = giro_hacia_entrada(_POSICION, normal, entrada, mango, 0.0)
        assert r.aplica, r.motivo
        girado = _girar(normal, r.giro_deg, mango)
        hacia = np.asarray(entrada) - np.asarray(_POSICION)
        assert r.residual_deg == pytest.approx(_angulo(girado, hacia), abs=0.01)

    def test_un_mango_plano_y_una_entrada_a_30_grados_dejan_30(self):
        # El giro no levanta el mango: lo que el corredor sube sobre el plano
        # del cuello se queda sin cerrar, y eso es lo que el panel tiene que decir.
        t = math.radians(30.0)
        entrada = (50.0 * math.cos(t) * 0.6, 50.0 * math.cos(t) * 0.8, 50.0 * math.sin(t))
        r = giro_hacia_entrada((0.0, 0.0, 0.0), (0.0, 0.0, 1.0), entrada, (-1.0, 0.0, 0.0), 0.0)
        assert r.aplica
        assert r.residual_deg == pytest.approx(30.0, abs=0.01)

    def test_un_mango_acodado_como_el_corredor_no_deja_nada(self):
        t = math.radians(45.0)
        entrada = (0.0, 30.0 * math.cos(t), 30.0 * math.sin(t))
        r = giro_hacia_entrada((0.0, 0.0, 0.0), (0.0, 0.0, 1.0), entrada, _acodado(45.0), 0.0)
        assert r.aplica
        assert r.giro_deg == pytest.approx(90.0, abs=0.01)
        assert r.residual_deg == pytest.approx(0.0, abs=0.01)

    def test_los_dos_lados_del_mango_dan_giros_opuestos(self):
        # Lo que separa a las dos familias: mismo corredor, media vuelta de diferencia.
        entrada = (25.0, 10.0, 6.0)
        a = giro_hacia_entrada((0, 0, 0), (0, 0, 1), entrada, (1.0, 0.0, 0.0), 0.0)
        b = giro_hacia_entrada((0, 0, 0), (0, 0, 1), entrada, (-1.0, 0.0, 0.0), 0.0)
        assert abs(abs(a.giro_deg - b.giro_deg) - 180.0) < 1e-6

    def test_el_giro_va_envuelto(self):
        # Entrada justo detrás del mango: media vuelta, y tiene que ser +180 y no -180.
        r = giro_hacia_entrada((0, 0, 0), (0, 0, 1), (-30.0, 0.0, 5.0), (1.0, 0.0, 0.0), 0.0)
        assert r.giro_deg == pytest.approx(180.0)
        for grados in range(-179, 181, 7):
            t = math.radians(grados)
            r = giro_hacia_entrada((0, 0, 0), (0, 0, 1), (30 * math.cos(t), 30 * math.sin(t), 4.0),
                                   (1.0, 0.0, 0.0), 0.0)
            assert -180.0 < r.giro_deg <= 180.0
            assert r.giro_deg == pytest.approx(grados, abs=1e-6)


class TestCuandoNoAplica:
    def _no_aplica(self, r, motivo: str, giro_actual: float):
        assert r.aplica is False
        assert r.motivo == motivo
        # El clip no se mueve: vuelve el giro que venía, y ningún número roto.
        assert r.giro_deg == giro_actual
        assert r.residual_deg is None
        assert math.isfinite(r.giro_deg)

    @pytest.mark.parametrize("normal", [(0.0, 0.0, 1.0), _INCLINADA_40, (1.0, 2.0, -0.5)])
    @pytest.mark.parametrize("sentido", [+1.0, -1.0])
    def test_el_corredor_llega_por_la_normal(self, normal, sentido):
        n = _unitario(normal)
        entrada = tuple(np.asarray(_POSICION) + sentido * 35.0 * n)
        r = giro_hacia_entrada(_POSICION, normal, entrada, (1.0, 0.0, 0.0), 37.0)
        self._no_aplica(r, MOTIVO_CORREDOR, 37.0)

    def test_el_umbral_son_diez_grados(self):
        def a(grados):
            t = math.radians(grados)
            return giro_hacia_entrada((0, 0, 0), (0, 0, 1), (40 * math.sin(t), 0.0, 40 * math.cos(t)),
                                      (1.0, 0.0, 0.0), 5.0)
        assert a(9.0).aplica is False
        assert a(11.0).aplica is True
        # Y lo mismo viniendo por debajo del plano del cuello.
        assert a(171.0).aplica is False
        assert a(169.0).aplica is True

    def test_la_entrada_esta_encima_del_clip(self):
        r = giro_hacia_entrada(_POSICION, (0.0, 0.0, 1.0), _POSICION, (1.0, 0.0, 0.0), -12.5)
        self._no_aplica(r, MOTIVO_SIN_ENTRADA, -12.5)

    @pytest.mark.parametrize("mango", [(0.0, 0.0, 1.0), (0.0, 0.0, -1.0), _acodado(85.0)])
    def test_el_mango_sale_por_la_normal(self, mango):
        r = giro_hacia_entrada(_POSICION, _INCLINADA_40, (40.0, 5.0, 12.0), mango, 90.0)
        self._no_aplica(r, MOTIVO_MANGO, 90.0)

    def test_un_mango_a_75_grados_todavia_se_orienta(self):
        # La acodadura más cerrada de la familia que aún deja sombra en el plano.
        r = giro_hacia_entrada(_POSICION, _INCLINADA_40, (40.0, 5.0, 12.0), _acodado(75.0), 0.0)
        assert r.aplica

    @pytest.mark.parametrize("roto", ["posicion", "normal", "entrada", "mango"])
    def test_un_dato_roto_no_devuelve_nan(self, roto):
        datos = {"posicion": (0.0, 0.0, 0.0), "normal": (0.0, 0.0, 1.0),
                 "entrada": (30.0, 0.0, 5.0), "mango": (1.0, 0.0, 0.0)}
        datos[roto] = (float("nan"), 0.0, 1.0)
        r = giro_hacia_entrada(datos["posicion"], datos["normal"], datos["entrada"], datos["mango"], 8.0)
        assert r.aplica is False and r.motivo
        assert r.giro_deg == 8.0 and r.residual_deg is None

    def test_una_normal_nula_se_trata_como_la_trata_la_pose(self):
        # `pose_transform` toma +Z cuando la normal no tiene longitud; la cuenta
        # tiene que girar respecto al mismo eje o no coincidirían.
        r = giro_hacia_entrada((0, 0, 0), (0.0, 0.0, 0.0), (0.0, 30.0, 5.0), (1.0, 0.0, 0.0), 0.0)
        assert r.aplica and r.giro_deg == pytest.approx(90.0)


# ── De qué lado sale el mango ─────────────────────────────────────────────── #

class TestElMangoSeMide:
    def _mango(self, malla) -> np.ndarray:
        m = np.asarray(mango_local(malla))
        assert np.linalg.norm(m) == pytest.approx(1.0, abs=1e-9)
        # El mango vive en el plano de simetría de la pieza: no se va hacia una hoja.
        assert abs(m[1]) < 1e-6
        return m

    def test_una_sintetica_recta_lo_tiene_hacia_menos_x(self):
        # La bisagra está en x = −L/2 y las hojas van hacia +X: lo proximal es −X.
        m = self._mango(make_clip_shaped(10.0, 1.4, 1.0, "STRAIGHT"))
        assert m[0] < -0.99

    @pytest.mark.parametrize("forma,angulo", [
        ("STRAIGHT", 0.0), ("CURVED", 0.0), ("ANGLED", 90.0), ("ANGLED_45", 45.0),
        ("BAYONET", 0.0), ("FENESTRATED", 0.0),
    ])
    @pytest.mark.parametrize("largo,ancho,alto", [(5.0, 1.4, 1.0), (10.0, 1.4, 1.0), (7.0, 0.5, 1.4)])
    def test_todas_las_formas_sinteticas_igual(self, forma, angulo, largo, ancho, alto):
        # Las formas sintéticas doblan la HOJA, no el mango (que no está
        # modelado): la bisagra sigue en −X sea cual sea la forma. La de 7 mm
        # tiene la barra de bisagra más alta que ancha, que es el caso en que
        # su sección engaña sobre hacia dónde «se alarga».
        m = self._mango(make_clip_shaped(largo, ancho, alto, forma, angulo))
        assert m[0] < -0.99

    def test_la_caja_generica_tambien(self):
        assert self._mango(make_clip(9.0))[0] < -0.99

    def test_una_sintetica_con_ventana(self):
        # El anillo de la ventana también cruza el plano medio, junto a la bisagra.
        m = self._mango(make_clip_shaped(10.0, 1.4, 1.0, "FENESTRATED", 0.0, 4.0))
        assert m[0] < -0.98

    @_sin_familia
    @pytest.mark.parametrize("mordaza", [7.0, 13.0, 22.0])
    def test_una_recta_de_la_familia_lo_tiene_hacia_mas_x(self, mordaza):
        # Al revés que las sintéticas: mordaza por −X, cuerpo y mango por +X.
        m = self._mango(navarro.mesh_for_id(f"navarro:t1:0:{mordaza}"))
        assert m[0] > 0.99

    @_sin_familia
    @pytest.mark.parametrize("acodadura", [15.0, 30.0, 45.0, 60.0, 75.0, 90.0])
    @pytest.mark.parametrize("mordaza", [7.0, 22.0])
    def test_una_acodada_lo_levanta_lo_que_dice_su_nombre(self, acodadura, mordaza):
        # Las hojas se quedan en el plano del cuello y el mango sube: su ángulo
        # sobre el plano ES la acodadura. La de 90° con mordaza de 7 mm es la
        # pieza en la que el mango es más largo que la mordaza.
        m = self._mango(navarro.mesh_for_id(f"navarro:t3:{acodadura:.0f}:{mordaza}"))
        assert m[2] > 0.0
        assert _angulo(m, _acodado(acodadura)) < 2.0

    @_sin_familia
    def test_una_curva_tambien_lo_levanta(self):
        m = self._mango(navarro.mesh_for_id("navarro:t2:0:13.0"))
        assert m[0] > 0.5 and m[2] > 0.3

    @_sin_familia
    def test_una_fenestrada_de_la_familia(self):
        m = self._mango(navarro.mesh_for_id("navarro:t4:0:13.0:5.0"))
        assert m[0] > 0.99

    def test_dos_hojas_sueltas_no_tienen_mango_que_medir(self):
        hojas = []
        for lado in (+1.0, -1.0):
            c = vtk.vtkCubeSource()
            c.SetXLength(10.0); c.SetYLength(0.5); c.SetZLength(1.4)
            c.SetCenter(0.0, lado * 0.85, 0.0)
            c.Update()
            hojas.append(c.GetOutput())
        with pytest.raises(ValueError):
            mango_local(combine(hojas))

    def test_una_pieza_centrada_en_su_union_tampoco(self):
        # Sin un lado más lejos que el otro no hay «hacia el mango» que valga.
        bola = vtk.vtkSphereSource()
        bola.SetRadius(5.0)
        bola.SetThetaResolution(24); bola.SetPhiResolution(24)
        bola.Update()
        with pytest.raises(ValueError):
            mango_local(bola.GetOutput())

    def test_una_malla_vacia(self):
        with pytest.raises(ValueError):
            mango_local(vtk.vtkPolyData())


# ── La ruta ───────────────────────────────────────────────────────────────── #

def _sesion(owner_id: int | None = None) -> str:
    sid = create_session(owner_id=owner_id)
    src = vtk.vtkSphereSource()
    src.SetRadius(6.0)
    src.Update()
    write_vtp(src.GetOutput(), session_subdir(sid, "meshes") / "vessel_tree.vtp")
    return sid


_POS = {"x": 12.0, "y": -4.0, "z": 30.0}


def _cuerpo(sid: str, clip_id: str, entrada, normal=(0.0, 0.0, 1.0), giro=0.0) -> dict:
    return {
        "session_id": sid,
        "placement": {"clip_id": clip_id, "position": _POS, "normal": list(normal),
                      "rotation_deg": giro},
        "trajectory_entry": {"x": entrada[0], "y": entrada[1], "z": entrada[2]},
    }


def _cuatro(b: dict) -> dict:
    return {k: b[k] for k in ("applicable", "rotation_deg", "residual_deg", "reason")}


def _alinear(sid: str, clip_id: str, entrada, **kw):
    return client.post("/api/clips/align", json=_cuerpo(sid, clip_id, entrada, **kw))


def _desde_el_clip(dx: float, dy: float, dz: float) -> tuple[float, float, float]:
    return (_POS["x"] + dx, _POS["y"] + dy, _POS["z"] + dz)


def _lado_del_mango(sid: str, clip_id: str, normal, giro_deg: float, proximal) -> np.ndarray:
    """Hacia dónde queda, en el mundo y desde el clip, lo proximal de la pieza colocada.

    Con la malla que la ruta coloca de verdad y la pose de verdad; `proximal`
    escoge en el marco de la pieza qué puntos son «el lado del mango».
    """
    from routers.clips import _clip_geometry_for

    local = _clip_geometry_for(clip_id, session_subdir(sid, "meshes"))
    P = np.array([local.GetPoint(i) for i in range(local.GetNumberOfPoints())])
    centro_local = P[proximal(P)].mean(axis=0)
    return _girar(normal, giro_deg, centro_local)


@pytest.fixture
def clip_de_biblioteca():
    """Un clip del hospital: el único camino por el que hoy se coloca una pieza sintética."""
    ruta = os.path.join(_tmp, f"recto_{uuid.uuid4().hex[:6]}.stl")
    write_stl(make_clip_shaped(9.0, 1.2, 1.0, "STRAIGHT"), ruta)
    with open(ruta, "rb") as fh:
        clip = clip_library.add_clip(
            raw=fh.read(), source_filename="recto.stl",
            name=f"Recto de prueba {uuid.uuid4().hex[:6]}", kind="stock", closing_force_g=110.0)
    from services.clip_library import to_spec
    yield to_spec(clip).identifier
    clip_library.delete_clip(clip.id)


class TestLaRuta:
    def test_una_pieza_sintetica_gira_la_bisagra_hacia_la_entrada(self, clip_de_biblioteca):
        sid = _sesion()
        normal = _INCLINADA_40
        entrada = _desde_el_clip(-20.0, 35.0, 10.0)
        r = _alinear(sid, clip_de_biblioteca, entrada, normal=normal, giro=25.0)
        assert r.status_code == 200, r.text
        b = r.json()
        assert set(b) == {"applicable", "rotation_deg", "residual_deg", "reason",
                          "ideal_rotation_deg", "collision_checked", "avoided_collision"}
        # Sin cuello medido no se puede separar el cuello de lo demás: no se comprueba.
        assert b["collision_checked"] is False and b["avoided_collision"] is False
        assert b["ideal_rotation_deg"] == b["rotation_deg"]
        assert b["applicable"] is True and b["reason"] == ""
        hacia = np.asarray(entrada) - np.array([_POS["x"], _POS["y"], _POS["z"]])
        # La bisagra de la sintética es su extremo de x más negativa.
        mango = _lado_del_mango(sid, clip_de_biblioteca, normal, b["rotation_deg"],
                                lambda P: P[:, 0] < P[:, 0].min() + 0.5)
        assert _angulo(_en_plano(mango, normal), _en_plano(hacia, normal)) < 1.0
        assert b["residual_deg"] == pytest.approx(_angulo(mango, hacia), abs=0.5)

    @_sin_familia
    def test_una_recta_de_la_familia_gira_el_cuerpo_hacia_la_entrada(self):
        sid = _sesion()
        normal = (1.0, 2.0, -0.5)
        entrada = _desde_el_clip(30.0, -10.0, 22.0)
        b = _alinear(sid, "navarro:t1:0:10.0", entrada, normal=normal).json()
        assert b["applicable"] is True
        hacia = np.asarray(entrada) - np.array([_POS["x"], _POS["y"], _POS["z"]])
        # El cuerpo de la familia queda más allá de la mordaza, que mide 10 mm
        # y está centrada en el origen.
        cuerpo = _lado_del_mango(sid, "navarro:t1:0:10.0", normal, b["rotation_deg"],
                                 lambda P: np.abs(P[:, 0]) > 6.0)
        # 2°, no 1°: se mide el centro de los puntos del cuerpo, y el de la T1 de
        # resorte doble no es simétrico (la cola del muelle sale hacia un lado),
        # así que ese centro cae 1,5° fuera del eje que se alinea.
        assert _angulo(_en_plano(cuerpo, normal), _en_plano(hacia, normal)) < 2.0
        assert b["residual_deg"] == pytest.approx(_angulo(_en_plano(hacia, normal), hacia), abs=0.5)

    @_sin_familia
    def test_la_misma_entrada_gira_al_reves_una_familia_y_otra(self, clip_de_biblioteca):
        # Es el fallo que esta ruta existe para no cometer: tratar las dos
        # familias igual deja una de ellas con las hojas hacia el cirujano.
        sid = _sesion()
        entrada = _desde_el_clip(0.0, 40.0, 8.0)
        sintetica = _alinear(sid, clip_de_biblioteca, entrada).json()["rotation_deg"]
        familia = _alinear(sid, "navarro:t1:0:10.0", entrada).json()["rotation_deg"]
        assert sintetica == pytest.approx(-90.0, abs=0.01)
        assert familia == pytest.approx(90.0, abs=0.01)

    @_sin_familia
    def test_una_acodada_cierra_el_angulo_si_el_corredor_sube_como_ella(self):
        sid = _sesion()
        t = math.radians(45.0)
        entrada = _desde_el_clip(-40.0 * math.cos(t), 0.0, 40.0 * math.sin(t))
        b = _alinear(sid, "navarro:t3:45:10.0", entrada).json()
        assert b["applicable"] is True
        assert b["rotation_deg"] == pytest.approx(180.0, abs=0.01)
        assert b["residual_deg"] < 2.0
        # La recta, por el mismo corredor, deja sin cerrar justo lo que sube.
        recta = _alinear(sid, "navarro:t1:0:10.0", entrada).json()
        assert recta["residual_deg"] == pytest.approx(45.0, abs=1.0)

    @_sin_familia
    def test_la_acodada_a_90_no_se_orienta_con_el_giro(self):
        sid = _sesion()
        b = _alinear(sid, "navarro:t3:90:7.0", _desde_el_clip(30.0, 5.0, 10.0), giro=-41.5).json()
        assert _cuatro(b) == {"applicable": False, "rotation_deg": -41.5, "residual_deg": None,
                     "reason": MOTIVO_MANGO}

    def test_el_corredor_por_la_normal_no_mueve_el_clip(self, clip_de_biblioteca):
        sid = _sesion()
        n = _unitario(_INCLINADA_40)
        entrada = _desde_el_clip(*(n * 45.0))
        b = _alinear(sid, clip_de_biblioteca, entrada, normal=_INCLINADA_40, giro=37.0).json()
        assert _cuatro(b) == {"applicable": False, "rotation_deg": 37.0, "residual_deg": None,
                     "reason": MOTIVO_CORREDOR}

    def test_la_entrada_encima_del_clip_tampoco(self, clip_de_biblioteca):
        sid = _sesion()
        b = _alinear(sid, clip_de_biblioteca, _desde_el_clip(0.0, 0.0, 0.0), giro=12.0).json()
        assert _cuatro(b) == {"applicable": False, "rotation_deg": 12.0, "residual_deg": None,
                     "reason": MOTIVO_SIN_ENTRADA}

    def test_una_normal_mal_formada_no_tumba_la_ruta(self, clip_de_biblioteca):
        # La normal es una lista sin longitud fija en el modelo: con dos números
        # la cuenta no puede hacerse, y eso es un «no aplica», no un 500.
        r = _alinear(_sesion(), clip_de_biblioteca, _desde_el_clip(10.0, 20.0, 5.0),
                     normal=(0.0, 1.0), giro=-30.0)
        assert r.status_code == 200, r.text
        b = r.json()
        assert b["applicable"] is False and b["reason"]
        assert b["rotation_deg"] == -30.0 and b["residual_deg"] is None

    def test_no_escribe_nada_en_la_sesion(self, clip_de_biblioteca):
        # Pedir el giro no coloca ni guarda: lo aplica el panel, si el usuario quiere.
        sid = _sesion()
        carpeta = session_subdir(sid, "meshes")
        antes = sorted(p.name for p in carpeta.iterdir())
        assert _alinear(sid, clip_de_biblioteca, _desde_el_clip(10.0, 20.0, 5.0)).status_code == 200
        assert sorted(p.name for p in carpeta.iterdir()) == antes

    def test_una_sesion_que_no_existe_es_un_404(self):
        r = _alinear(str(uuid.uuid4()), "navarro:t1:0:10.0", (0.0, 40.0, 0.0))
        assert r.status_code == 404

    def test_un_clip_que_no_es_un_clip_es_un_422(self):
        r = _alinear(_sesion(), "__otros__", (0.0, 40.0, 0.0))
        assert r.status_code == 422

    def test_sin_entrada_es_un_422(self):
        cuerpo = _cuerpo(_sesion(), "navarro:t1:0:10.0", (0.0, 40.0, 0.0))
        del cuerpo["trajectory_entry"]
        assert client.post("/api/clips/align", json=cuerpo).status_code == 422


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
    def test_la_sesion_de_otro_medico_no_se_alinea(self):
        # La sesión viaja en el cuerpo, no en la ruta: el control central la mira igual.
        dueno_id, _ = _medico()
        _, ajeno = _medico()
        sid = _sesion(owner_id=dueno_id)
        r = ajeno.post("/api/clips/align", json=_cuerpo(sid, "navarro:t1:0:10.0", (0.0, 40.0, 0.0)))
        assert r.status_code == 403
        # Y antes de mirar si el cuerpo está completo: así la recorre
        # test_acceso_sesiones, que solo manda la sesión.
        assert ajeno.post("/api/clips/align", json={"session_id": sid}).status_code == 403

    def test_sin_cuenta_tampoco(self):
        anonimo = anonymous_client(app)
        r = anonimo.post(
            "/api/clips/align", json=_cuerpo(_sesion(), "navarro:t1:0:10.0", (0.0, 40.0, 0.0)))
        assert r.status_code == 401
        assert anonimo.post("/api/clips/align", json={}).status_code == 401


# ── Alinear sin meter la hoja en un vaso ─────────────────────────────────── #
#
# Pedido el 05-12-2026: con el mango hacia la entrada, la hoja podía quedar
# dentro de la arteria madre, y el ensayo enseñaba el clip atravesándola. Ahora
# el giro se elige entre los que no chocan, el más cercano al ideal.

def _tubo_en_z(centro_xy, radio: float, z0: float, z1: float) -> vtk.vtkPolyData:
    s = vtk.vtkCylinderSource()                     # eje Y por defecto
    s.SetRadius(radio); s.SetHeight(z1 - z0); s.SetResolution(48); s.SetCapping(True)
    t = vtk.vtkTransform()
    t.Translate(centro_xy[0], centro_xy[1], (z0 + z1) / 2.0)
    t.RotateX(90.0)                                 # Y → Z
    f = vtk.vtkTransformPolyDataFilter(); f.SetInputConnection(s.GetOutputPort()); f.SetTransform(t)
    tri = vtk.vtkTriangleFilter(); tri.SetInputConnection(f.GetOutputPort()); tri.Update()
    return tri.GetOutput()


def _sesion_con_vaso(vaso: vtk.vtkPolyData, cuello_mm: float | None = 2.0) -> str:
    from services.sessions import write_states
    sid = create_session()
    write_vtp(vaso, session_subdir(sid, "meshes") / "vessel_tree.vtp")
    if cuello_mm is not None:
        write_states(sid, {"morpho.neck_mm": str(cuello_mm), "morpho.neck_origin_x": str(_POS["x"]),
                           "morpho.neck_origin_y": str(_POS["y"]), "morpho.neck_origin_z": str(_POS["z"])})
    return sid


def _alcance_del_mango(clip_id: str) -> float:
    """Hasta dónde llega, desde el centro de la mordaza, el lado de la pieza que no es la mordaza."""
    from routers.clips import _clip_geometry_for
    import tempfile as _t
    from pathlib import Path
    local = _clip_geometry_for(clip_id, Path(_t.mkdtemp()))
    P = np.array([local.GetPoint(i) for i in range(local.GetNumberOfPoints())])
    return float(np.abs(P[:, 0]).max())


def _choca_en_el_plan(sid: str, clip_id: str, giro: float) -> bool:
    from routers.clips import _clip_geometry_for, comprobar_choque
    from services.devices import apply_transform, pose_transform
    local = _clip_geometry_for(clip_id, session_subdir(sid, "meshes"))
    t = pose_transform((_POS["x"], _POS["y"], _POS["z"]), (0.0, 0.0, 1.0), giro)
    r = comprobar_choque(session_subdir(sid, "meshes") / "vessel_tree.vtp", apply_transform(local, t),
                         (_POS["x"], _POS["y"], _POS["z"]), 2.0)
    assert r.comprobado
    return r.choque


class TestAlinearSinChoque:
    def test_si_el_giro_ideal_mete_el_mango_en_un_vaso_se_queda_en_el_libre_mas_cercano(self, clip_de_biblioteca):
        # La entrada está hacia +Y: el giro ideal pone el mango a lo largo de +Y.
        # Un vaso vertical justo ahí, a media distancia del mango.
        alcance = _alcance_del_mango(clip_de_biblioteca)
        vaso = _tubo_en_z((_POS["x"], _POS["y"] + alcance - 2.0), 2.0, _POS["z"] - 15, _POS["z"] + 15)
        sid = _sesion_con_vaso(vaso)
        b = _alinear(sid, clip_de_biblioteca, _desde_el_clip(0.0, 40.0, 0.0)).json()
        assert b["applicable"] is True
        assert b["collision_checked"] is True
        assert b["avoided_collision"] is True
        assert _choca_en_el_plan(sid, clip_de_biblioteca, b["ideal_rotation_deg"])
        assert not _choca_en_el_plan(sid, clip_de_biblioteca, b["rotation_deg"])
        # El libre más cercano, no uno cualquiera: a menos de 90° del ideal.
        dif = abs(((b["rotation_deg"] - b["ideal_rotation_deg"]) + 180) % 360 - 180)
        assert 0 < dif < 90
        assert b["residual_deg"] == pytest.approx(dif, abs=1.0)

    def test_si_ningun_giro_libra_no_gira_y_lo_dice(self, clip_de_biblioteca):
        # El clip entero dentro de la luz de un vaso ancho: choque con cualquier giro.
        vaso = _tubo_en_z((_POS["x"], _POS["y"]), 25.0, _POS["z"] - 20, _POS["z"] + 20)
        sid = _sesion_con_vaso(vaso)
        b = _alinear(sid, clip_de_biblioteca, _desde_el_clip(0.0, 40.0, 0.0), giro=12.0).json()
        assert b["applicable"] is False
        assert b["rotation_deg"] == 12.0
        assert b["collision_checked"] is True
        assert "ningún giro" in b["reason"]

    def test_si_el_ideal_esta_libre_es_el_de_siempre(self, clip_de_biblioteca):
        vaso = _tubo_en_z((_POS["x"] + 40.0, _POS["y"]), 2.0, _POS["z"] - 15, _POS["z"] + 15)
        sid = _sesion_con_vaso(vaso)
        b = _alinear(sid, clip_de_biblioteca, _desde_el_clip(0.0, 40.0, 0.0)).json()
        assert b["applicable"] is True and b["collision_checked"] is True
        assert b["avoided_collision"] is False
        assert b["rotation_deg"] == b["ideal_rotation_deg"]

    def test_sin_cuello_medido_no_se_comprueba_y_se_dice(self, clip_de_biblioteca):
        alcance = _alcance_del_mango(clip_de_biblioteca)
        vaso = _tubo_en_z((_POS["x"], _POS["y"] + alcance - 2.0), 2.0, _POS["z"] - 15, _POS["z"] + 15)
        sid = _sesion_con_vaso(vaso, cuello_mm=None)
        b = _alinear(sid, clip_de_biblioteca, _desde_el_clip(0.0, 40.0, 0.0)).json()
        assert b["applicable"] is True
        assert b["collision_checked"] is False
        assert b["rotation_deg"] == b["ideal_rotation_deg"]
