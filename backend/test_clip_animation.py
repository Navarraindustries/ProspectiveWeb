"""Showing a clip go on: the pieces, the hinge, and the run in.

Two families with incompatible layouts have to work through one code path — the
synthetic catalogue clips hinge at one end of the blade, the NAVARRO™ exports
near the middle of the part — so nothing here may be declared per family. The
hinge and the opening axis are read off whatever mesh arrives.

The first test in `TestTheClipSitsOnTheNeck` guards a defect this work exposed:
NAVARRO clips were being posed with the jaw pointing straight up the neck
normal, i.e. driven into the aneurysm, because the exports use a different frame
from the one `pose_transform` expects.
"""
from __future__ import annotations

import os
import tempfile

_tmp = tempfile.mkdtemp(prefix="prospective_anim_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")

import numpy as np
import pytest
import vtk
from fastapi.testclient import TestClient

from main import app
from services import navarro
from services.clip_animation import (
    APPROACH_STANDOFF_MIN_MM,
    blade_swing_deg,
    default_approach,
    jaw_geometry,
    split_blades,
)
from services.database import Base, engine
from services.devices import apply_transform, make_clip_shaped, pose_transform
from services.segmentation import write_vtp
from services.sessions import create_session, session_subdir

Base.metadata.create_all(bind=engine)
client = TestClient(app, raise_server_exceptions=True)

_HAS_NAVARRO = bool(navarro.list_variants(root=navarro.DEFAULT_ROOT))


# Other suites point NAVARRO_ROOT at an empty directory to exercise the built-in
# catalogue alone, and pytest runs them all in one process. This suite states its
# own root per test rather than trusting whatever the environment holds by then.
@pytest.fixture(autouse=True)
def _real_library():
    before = os.environ.get("NAVARRO_ROOT")
    os.environ["NAVARRO_ROOT"] = str(navarro.DEFAULT_ROOT)
    navarro.clear_cache()
    yield
    navarro.clear_cache()
    if before is None:
        os.environ.pop("NAVARRO_ROOT", None)
    else:
        os.environ["NAVARRO_ROOT"] = before


def _pts(poly):
    return np.array([poly.GetPoint(i) for i in range(poly.GetNumberOfPoints())])


def _synthetic(blade=10.0):
    return make_clip_shaped(blade, 1.4, 1.0, "STRAIGHT")


# ── The frame defect this work uncovered ──────────────────────────────────── #

class TestTheClipSitsOnTheNeck:
    """A clip closes ACROSS the neck; it does not point into the dome.

    `pose_transform` aligns a device's local +Z to the neck normal, and the
    synthetic clips are drawn for that — blade length in the plane, blade depth
    along the normal. The NAVARRO™ exports use +Z for the clip's long axis, so
    posed unchanged the jaw ran straight up the normal: measured on a neck at
    z = 0 with the dome above, the 10 mm clip reached +12.5 mm along the normal,
    driving its blades 12.5 mm into the aneurysm.
    """

    def _reach_along_normal(self, poly):
        world = apply_transform(poly, pose_transform((0, 0, 0), (0, 0, 1), 0.0))
        return _pts(world)[:, 2]

    def test_a_synthetic_clip_lies_in_the_neck_plane(self):
        z = self._reach_along_normal(_synthetic(10.0))
        assert abs(z).max() < 3.0, "la hoja sintética debe quedar en el plano del cuello"

    @pytest.mark.skipif(not _HAS_NAVARRO, reason="biblioteca NAVARRO no instalada")
    def test_a_navarro_clip_does_not_drive_into_the_dome(self):
        z = self._reach_along_normal(navarro.mesh_for_id("navarro:t1:0:10.0"))
        # The dome sits on the +normal side; a clip reaching far up it is impaling
        # the sac, not clipping its neck.
        assert z.max() < 4.0, f"el clip se adentra {z.max():.1f} mm en el domo"

    @pytest.mark.skipif(not _HAS_NAVARRO, reason="biblioteca NAVARRO no instalada")
    def test_the_blade_spans_the_neck_instead(self):
        world = apply_transform(navarro.mesh_for_id("navarro:t1:0:10.0"),
                                pose_transform((0, 0, 0), (0, 0, 1), 0.0))
        P = _pts(world)
        in_plane = np.linalg.norm(P[:, :2], axis=1).max()
        assert in_plane > 8.0, "la hoja tiene que cruzar el cuello"


# ── Reading the mechanism off the mesh ────────────────────────────────────── #

class TestJawGeometryIsDerived:
    def test_a_synthetic_clip_is_read_correctly(self):
        g = jaw_geometry(_synthetic(10.0))
        assert g["open_axis"] != g["long_axis"]
        assert g["lever_mm"] > 5.0

    @pytest.mark.skipif(not _HAS_NAVARRO, reason="biblioteca NAVARRO no instalada")
    def test_every_navarro_size_reads_the_same_way(self):
        # A real family hinges in one place; a reading that wandered between
        # sizes would mean the derivation, not the design, was moving.
        #
        # "One place" is now measured FROM THE JAW, not from the mesh origin.
        # `to_device_frame` centres each clip on the middle of its own useful
        # grip, so the origin sits half a jaw ahead of the root and the hinge
        # coordinate necessarily walks by jaw/2 between sizes — 1.5 mm per 3 mm
        # step, which is exactly what it does. What must stay put is the hinge's
        # distance from the jaw, and that is the number the animation swings on.
        # The redrawn T1 is drawn with its blades shut and touching all along
        # the jaw, so it is read in its design frame, as the rehearsal reads it.
        seen = []
        for jaw in navarro.stock_jaw_mm(navarro.STRAIGHT):
            g = jaw_geometry(navarro.mesh_for_id(f"navarro:t1:0:{jaw}.0"),
                             marco_de_diseno=True, hoja_mm=float(jaw))
            seen.append((g["open_axis"], g["long_axis"], g["jaw_direction"],
                         g["hinge"] - jaw / 2.0))
        axes = {(a, l, d) for a, l, d, _h in seen}
        assert len(axes) == 1, f"la derivación cambia entre tallas: {axes}"
        from_jaw = [h for *_r, h in seen]
        assert max(from_jaw) - min(from_jaw) < 1.0, f"la bisagra se mueve: {from_jaw}"

    @pytest.mark.skipif(not _HAS_NAVARRO, reason="biblioteca NAVARRO no instalada")
    def test_the_lever_grows_with_the_jaw(self):
        short = jaw_geometry(navarro.mesh_for_id("navarro:t1:0:8.0"),
                             marco_de_diseno=True, hoja_mm=8.0)["lever_mm"]
        long_ = jaw_geometry(navarro.mesh_for_id("navarro:t1:0:20.0"),
                             marco_de_diseno=True, hoja_mm=20.0)["lever_mm"]
        assert long_ > short + 10.0

    def test_the_opening_never_passes_the_stated_ceiling(self):
        # The designer states the tips part by at most 10 mm — a property of the
        # mechanism, not of the blade in front of it. A 22 mm jaw opens no
        # further than a 10 mm one.
        from services.clip_animation import MAX_TIP_OPENING_MM, tip_opening_mm

        assert tip_opening_mm(7.0) == pytest.approx(7.0)
        assert tip_opening_mm(22.0) == pytest.approx(MAX_TIP_OPENING_MM)
        assert tip_opening_mm(200.0) == pytest.approx(MAX_TIP_OPENING_MM)

    def test_the_tips_actually_part_by_what_was_asked_for(self, ):
        """La punta va por un arco, así que el ángulo se despeja con arcoseno.

        Estaba despejado con arcotangente: el giro cumplía `L·tan θ = medio
        hueco`, pero al girar la punta se desplaza `L·sin θ`, y sin θ < tan θ.
        Todos los clips del ensayo abrían menos que su propio mecanismo —del
        2.0 % en la mordaza de 22 mm al 6.7 % en la de 10— siempre corto, nunca
        de más. Poco en milímetros y equivocado donde importa: la escena
        enseñaba menos holgura alrededor del cuello de la que da el aplicador.
        """
        import math

        from services import navarro
        from services.clip_animation import blade_swing_deg, jaw_geometry, tip_opening_mm

        for jaw in navarro.stock_jaw_mm(navarro.STRAIGHT):
            poly, _src, _exact = navarro.build_jaw(0.0, float(jaw), shape="straight")
            geom = jaw_geometry(poly, marco_de_diseno=True, hoja_mm=float(jaw))
            swing = blade_swing_deg(geom, float(jaw))
            # Lo que de verdad separan las puntas: dos hojas, cada una girando.
            parted = 2 * geom["lever_mm"] * math.sin(math.radians(swing))
            assert parted == pytest.approx(tip_opening_mm(jaw), abs=0.01), (
                f"mordaza {jaw}: abre {parted:.2f} y dice abrir {tip_opening_mm(jaw):.2f}")

    def test_no_clip_opens_past_the_appliers_travel(self):
        # El techo es del aplicador, no de la hoja: corregir el ángulo no puede
        # haber abierto una puerta por arriba.
        import math

        from services import navarro
        from services.clip_animation import (MAX_TIP_OPENING_MM, blade_swing_deg,
                                             jaw_geometry)

        for jaw in navarro.stock_jaw_mm(navarro.STRAIGHT):
            poly, _src, _exact = navarro.build_jaw(0.0, float(jaw), shape="straight")
            geom = jaw_geometry(poly, marco_de_diseno=True, hoja_mm=float(jaw))
            parted = 2 * geom["lever_mm"] * math.sin(
                math.radians(blade_swing_deg(geom, float(jaw))))
            assert parted <= MAX_TIP_OPENING_MM + 0.01, f"mordaza {jaw} abre {parted:.2f}"

    def test_a_longer_blade_needs_less_swing_for_the_same_opening(self):
        # Same 10 mm at the tips over a longer lever is a smaller angle. Getting
        # this backwards would open a long clip like a pair of scissors.
        g = jaw_geometry(_synthetic(10.0))
        assert blade_swing_deg(g, 22.0) < blade_swing_deg(g, 10.0) * 1.05

    def test_the_opening_is_only_a_guess_below_the_ceiling(self):
        from services.clip_animation import opening_is_specified

        assert opening_is_specified(22.0), "por encima del tope no se supone nada"
        assert not opening_is_specified(7.0), "por debajo sigue siendo inferido"


# ── Piezas acodadas cortas y fenestradas: el marco de diseño manda ─────────── #
#
# Medido el 05-12-2026 sobre el catálogo: en las acodadas de mordaza corta
# (75° de 7 mm, 90° de 7 y 10 mm) el mango sube por +Z más de lo que mide la
# hoja y se tomaba por eje largo; en las fenestradas las hojas se tocan a lo
# largo de la mordaza (no hay pasillo en Y) y la apertura salía en Z: el ensayo
# abría las hojas fuera de su plano. Las del catálogo cumplen el marco de diseño
# (hojas a lo largo de X, apertura en Y, normal en Z), del que ya dependen la
# colocación, la alineación y el mapa de calor.

# The redrawn T1 joins them: its blades are drawn shut and touching from the
# tip, like the fenestrated ones, so read blind its hinge lands at the tip.
_PROBLEMATICAS = ["navarro:t3:75:7.0", "navarro:t3:90:7.0", "navarro:t3:90:10.0",
                  "navarro:t4:0:10.0:3.0", "navarro:t4:0:7.0:5.0", "navarro:t4:0:22.0:7.0",
                  "navarro:t1:0:8.0", "navarro:t1:0:14.0", "navarro:t1:0:20.0"]


def _hoja_de(cid: str) -> float:
    return float(cid.split(":")[3])


@pytest.mark.skipif(not _HAS_NAVARRO, reason="biblioteca NAVARRO no instalada")
class TestMarcoDeDiseno:
    @pytest.mark.parametrize("cid", _PROBLEMATICAS)
    def test_las_hojas_van_por_x_y_abren_en_y(self, cid):
        g = jaw_geometry(navarro.mesh_for_id(cid), marco_de_diseno=True, hoja_mm=_hoja_de(cid))
        assert (g["long_axis"], g["open_axis"]) == (0, 1)
        # La mordaza de esta familia apunta a −X y su punta está en −hoja/2.
        assert g["jaw_direction"] == -1
        assert g["tip"] == pytest.approx(-_hoja_de(cid) / 2.0, abs=0.3)

    @pytest.mark.parametrize("cid", _PROBLEMATICAS)
    def test_el_brazo_es_al_menos_la_hoja_y_no_toda_la_pieza(self, cid):
        g = jaw_geometry(navarro.mesh_for_id(cid), marco_de_diseno=True, hoja_mm=_hoja_de(cid))
        hoja = _hoja_de(cid)
        assert hoja * 0.9 <= g["lever_mm"] <= hoja + 6.0

    @pytest.mark.parametrize("cid", _PROBLEMATICAS)
    def test_al_partirla_cada_hoja_queda_a_un_lado_del_plano_y0(self, cid):
        _body, a, b, g = split_blades(navarro.mesh_for_id(cid), marco_de_diseno=True, hoja_mm=_hoja_de(cid))
        assert g["open_axis"] == 1
        ya, yb = _pts(a)[:, 1], _pts(b)[:, 1]
        assert len(ya) > 20 and len(yb) > 20
        assert (ya.min() >= -0.01 and yb.max() <= 0.01) or (yb.min() >= -0.01 and ya.max() <= 0.01)

    def test_las_que_ya_se_leian_bien_no_cambian(self):
        for cid in ("navarro:t3:90:13.0", "navarro:t2:0:16.0"):
            antes = jaw_geometry(navarro.mesh_for_id(cid))
            ahora = jaw_geometry(navarro.mesh_for_id(cid), marco_de_diseno=True, hoja_mm=_hoja_de(cid))
            assert ahora == antes, cid


def test_sin_marco_de_diseno_se_mide_como_siempre():
    # Una pieza importada no garantiza el marco: se sigue midiendo.
    g = jaw_geometry(_synthetic(10.0))
    assert g == jaw_geometry(_synthetic(10.0), marco_de_diseno=False)


# ── Splitting ─────────────────────────────────────────────────────────────── #

class TestSplitBlades:
    def _split(self, poly):
        body, a, b, geom = split_blades(poly)
        return body, a, b, geom

    def test_both_blades_come_away_with_geometry(self):
        _body, a, b, _g = self._split(_synthetic(10.0))
        assert a.GetNumberOfPoints() > 20 and b.GetNumberOfPoints() > 20

    def test_the_blades_land_on_opposite_sides_of_the_gap(self):
        _body, a, b, g = self._split(_synthetic(10.0))
        ax = g["open_axis"]
        assert _pts(a)[:, ax].mean() * _pts(b)[:, ax].mean() < 0

    @pytest.mark.skipif(not _HAS_NAVARRO, reason="biblioteca NAVARRO no instalada")
    def test_a_navarro_clip_splits_into_three_real_pieces(self):
        body, a, b, _g = split_blades(navarro.mesh_for_id("navarro:t1:0:10.0"),
                                      marco_de_diseno=True, hoja_mm=10.0)
        for name, part in (("cuerpo", body), ("hoja+", a), ("hoja-", b)):
            assert part.GetNumberOfPoints() > 100, f"{name} salió vacía"

    @pytest.mark.skipif(not _HAS_NAVARRO, reason="biblioteca NAVARRO no instalada")
    def test_the_blades_sit_on_the_jaw_side_of_the_hinge(self):
        _body, a, b, g = split_blades(navarro.mesh_for_id("navarro:t1:0:10.0"),
                                      marco_de_diseno=True, hoja_mm=10.0)
        la, d, hinge = g["long_axis"], g["jaw_direction"], g["hinge"]
        for part in (a, b):
            beyond = (_pts(part)[:, la] - hinge) * d
            assert beyond.max() > 1.0, "una hoja quedó detrás de la bisagra"


# ── The approach ──────────────────────────────────────────────────────────── #

class TestDefaultApproach:
    def test_it_backs_off_against_the_normal(self):
        # The normal points at the dome, so the only direction certain to be
        # clear of the sac is the opposite one.
        entry, target = default_approach((0.0, 0.0, 0.0), (0.0, 0.0, 1.0), 24.0)
        assert target == (0.0, 0.0, 0.0)
        assert entry[2] < 0.0

    def test_it_stands_far_enough_back_to_be_seen_arriving(self):
        entry, _t = default_approach((0.0, 0.0, 0.0), (0.0, 0.0, 1.0), 5.0)
        assert abs(entry[2]) >= APPROACH_STANDOFF_MIN_MM

    def test_a_longer_clip_starts_further_out(self):
        short, _ = default_approach((0, 0, 0), (0, 0, 1), 10.0)
        long_, _ = default_approach((0, 0, 0), (0, 0, 1), 40.0)
        assert abs(long_[2]) > abs(short[2])


# ── The endpoint ──────────────────────────────────────────────────────────── #

def _session() -> str:
    sid = create_session()
    src = vtk.vtkSphereSource()
    src.SetRadius(6.0)
    src.SetThetaResolution(20)
    src.SetPhiResolution(20)
    src.Update()
    write_vtp(src.GetOutput(), session_subdir(sid, "meshes") / "vessel_tree.vtp")
    return sid


# 13-11: era «yasargil-recto-9mm», que no existe en ningún catálogo; el ensayo
# salía porque el servidor ponía en su lugar una caja genérica de 9 mm.
def _body(clip_id="navarro:t1:0:10.0", traj=False):
    out = {
        "session_id": "x",
        "placements": [{"clip_id": clip_id, "position": {"x": 0, "y": 0, "z": 0},
                        "normal": [0, 0, 1], "rotation_deg": 0}],
    }
    if traj:
        out["trajectory_entry"] = {"x": 0, "y": -40, "z": 0}
        out["trajectory_target"] = {"x": 0, "y": 0, "z": 0}
    return out


class TestEndpoint:
    def test_it_returns_three_meshes_and_a_hinge(self):
        sid = _session()
        r = client.post(f"/api/clips/animation/{sid}", json=_body())
        assert r.status_code == 200, r.text
        b = r.json()
        for k in ("body_url", "blade_a_url", "blade_b_url"):
            assert b[k] and "?v=" in b[k], f"{k} sin token de caché"
        assert b["swing_deg"] > 0
        assert len(b["hinge_axis"]) == 3

    def test_the_opening_is_declared_as_assumed(self):
        # A closed STL records no mechanism; the UI must not imply otherwise.
        sid = _session()
        # Mordaza corta: la apertura no la decide el tope y se supone (con 10 mm
        # ya la decide el tope y no hay nada supuesto).
        assert client.post(f"/api/clips/animation/{sid}", json=_body("navarro:t1:0:7.0")).json()["mechanics_assumed"] is True

    def test_a_marked_corridor_is_used_when_there_is_one(self):
        sid = _session()
        b = client.post(f"/api/clips/animation/{sid}", json=_body(traj=True)).json()
        assert b["approach_is_default"] is False
        assert b["approach_entry"]["y"] == -40

    def test_without_a_corridor_it_falls_back_and_says_so(self):
        sid = _session()
        b = client.post(f"/api/clips/animation/{sid}", json=_body()).json()
        assert b["approach_is_default"] is True
        assert b["approach_entry"]["z"] < 0

    @pytest.mark.skipif(not _HAS_NAVARRO, reason="biblioteca NAVARRO no instalada")
    def test_it_works_for_a_navarro_clip_too(self):
        sid = _session()
        b = client.post(f"/api/clips/animation/{sid}", json=_body("navarro:t1:0:10.0")).json()
        assert b["swing_deg"] > 0
        assert "NAVARRO" in b["clip_name"]

    def test_no_placement_is_refused(self):
        sid = _session()
        r = client.post(f"/api/clips/animation/{sid}",
                        json={"session_id": "x", "placements": []})
        assert r.status_code == 422

    def test_an_unknown_session_is_a_404(self):
        assert client.post("/api/clips/animation/no-existe", json=_body()).status_code == 404


class TestElSacoConstrenido:
    """Los fotogramas del saco estrechándose, que son el punto 7 en pantalla.

    Ninguna prueba los miraba porque la sesión de prueba no tenía saco: el
    endpoint entraba en el `if` solo cuando existe `aneurysm_sac.vtp`, y sin
    fichero se saltaba el bloque entero. Con el caso real sí existía, y allí
    saltó un `name 'devices' is not defined` que el `except` se tragaba con un
    warning: el ensayo salía sin deformación y nadie se enteraba. De ahí que
    esto compruebe los ficheros, no solo que la respuesta traiga 200.
    """

    @staticmethod
    def _con_saco() -> str:
        sid = _session()
        saco = vtk.vtkSphereSource()
        saco.SetRadius(4.0)
        saco.SetCenter(0.0, 0.0, 3.0)
        saco.SetThetaResolution(24)
        saco.SetPhiResolution(24)
        saco.Update()
        write_vtp(saco.GetOutput(), session_subdir(sid, "meshes") / "aneurysm_sac.vtp")
        return sid

    def test_devuelve_cuatro_fotogramas_y_los_escribe(self):
        sid = self._con_saco()
        b = client.post(f"/api/clips/animation/{sid}", json=_body()).json()
        assert len(b["sac_frames"]) == 4, b.get("sac_frames_note", "")
        meshes = session_subdir(sid, "meshes")
        for k in range(1, 5):
            assert (meshes / f"anim_sac_{k}.vtp").exists()

    def test_el_saco_se_estrecha_segun_cierra(self):
        # Sin comprobar la anchura, un fallo que devolviera cuatro copias del
        # saco sin deformar pasaría: el dibujo mentiría y la prueba no.
        from services.segmentation import read_vtp

        sid = self._con_saco()
        b = client.post(f"/api/clips/animation/{sid}", json=_body()).json()
        assert b["sac_frames"], "sin fotogramas que medir"
        meshes = session_subdir(sid, "meshes")

        def _lados(nombre: str) -> tuple[float, float, float]:
            bb = read_vtp(meshes / nombre).GetBounds()
            return (bb[1] - bb[0], bb[3] - bb[2], bb[5] - bb[4])

        # No se mide un eje concreto: cuál se estrecha depende de la pose del
        # clip, y fijar «la x» solo comprobaría la pose de esta prueba. Lo que
        # tiene que pasar en cualquier pose es que la caja se encoja y que
        # ningún lado crezca.
        cajas = [_lados("aneurysm_sac.vtp")] + [_lados(f"anim_sac_{k}.vtp") for k in range(1, 5)]
        vols = [a * b_ * c for a, b_, c in cajas]
        assert vols == sorted(vols, reverse=True), vols
        assert vols[-1] < vols[0]
        for antes, ahora in zip(cajas, cajas[1:]):
            for l0, l1 in zip(antes, ahora):
                assert l1 <= l0 + 1e-6, (antes, ahora)

    def test_sin_saco_el_ensayo_sigue_saliendo(self):
        # El dibujo es un extra: si no hay saco medido, el ensayo del clip no
        # puede caerse por ello.
        sid = _session()
        b = client.post(f"/api/clips/animation/{sid}", json=_body()).json()
        assert b["sac_frames"] == []
        assert b["swing_deg"] > 0


# ── El recorrido del ensayo y los vasos ─────────────────────────────────────── #
#
# Pedido el 05-12-2026: el ensayo bajaba por el corredor y llegaba al cuello de
# lado, atravesando la arteria madre. Ahora el último tramo entra con las puntas
# por delante y todo el recorrido se prueba contra los vasos con la mordaza
# abierta; si cruza uno, se dice entre qué milímetros.

def _tubo_en_z(cx: float, cy: float, radio: float = 2.0, alto: float = 40.0) -> vtk.vtkPolyData:
    s = vtk.vtkCylinderSource()
    s.SetRadius(radio); s.SetHeight(alto); s.SetResolution(48); s.SetCapping(True)
    t = vtk.vtkTransform(); t.Translate(cx, cy, 0.0); t.RotateX(90.0)
    f = vtk.vtkTransformPolyDataFilter(); f.SetInputConnection(s.GetOutputPort()); f.SetTransform(t)
    tri = vtk.vtkTriangleFilter(); tri.SetInputConnection(f.GetOutputPort()); tri.Update()
    return tri.GetOutput()


def _sesion_con(vaso, cuello_mm: float | None = 2.0) -> str:
    from services.sessions import write_states
    sid = create_session()
    write_vtp(vaso, session_subdir(sid, "meshes") / "vessel_tree.vtp")
    if cuello_mm is not None:
        write_states(sid, {"morpho.neck_mm": str(cuello_mm), "morpho.neck_origin_x": "0",
                           "morpho.neck_origin_y": "0", "morpho.neck_origin_z": "0"})
    return sid


def _alineado(giro: float = -90.0) -> dict:
    # La familia lleva el cuerpo por +X: con −90° mira a −Y, a la entrada.
    b = _body(traj=True)
    b["placements"][0]["rotation_deg"] = giro
    return b


@pytest.mark.skipif(not _HAS_NAVARRO, reason="biblioteca NAVARRO no instalada")
class TestRecorridoYVasos:
    def test_alineado_baja_por_el_corredor_y_entra_con_las_puntas_por_delante(self):
        sid = _sesion_con(_tubo_en_z(30.0, 30.0))            # un vaso lejos de todo
        b = client.post(f"/api/clips/animation/{sid}", json=_alineado()).json()
        camino = [np.array([p["x"], p["y"], p["z"]]) for p in b["path"]]
        assert np.allclose(camino[0], (0, -40, 0)) and np.allclose(camino[-1], (0, 0, 0))
        ultimo = camino[-1] - camino[-2]
        assert np.allclose(ultimo / np.linalg.norm(ultimo), (0, 1, 0), atol=1e-6)
        # Con el mango hacia la entrada, todo el camino va por el eje del corredor.
        assert all(abs(p[0]) < 1e-6 and abs(p[2]) < 1e-6 for p in camino)
        assert b["path_checked"] is True and b["path_hits"] == []
        assert b["path_length_mm"] == pytest.approx(40.0, abs=0.01)

    def test_la_entrada_es_corta_si_no_toca_nada_y_larga_si_toca(self):
        # El último tramo saca al clip del eje del corredor: limpio, basta con el
        # largo de la hoja; si toca un vaso, el brazo entero de la mordaza.
        from services import clip_choque as cc

        def ultimo(vaso):
            sid = _sesion_con(vaso)
            b = client.post(f"/api/clips/animation/{sid}", json=_alineado()).json()
            c = [np.array([p["x"], p["y"], p["z"]]) for p in b["path"]]
            return float(np.linalg.norm(c[-1] - c[-2])), b["path_hits"]

        corta, limpio = ultimo(_tubo_en_z(30.0, 30.0))
        larga, choques = ultimo(_tubo_en_z(0.0, -30.0))
        hoja = float(_alineado()["placements"][0]["clip_id"].split(":")[3])
        assert not limpio and choques
        assert corta == pytest.approx(hoja + cc.MARGEN_CORTO_MM, abs=0.01)
        assert larga > corta + 0.5

    def test_un_vaso_que_cruza_el_corredor_se_dice_donde(self):
        # Cruza el corredor a 10 mm de la entrada; lo bastante lejos del cuello
        # para que el mango no lo toque con el clip ya colocado (llega a −19 mm).
        sid = _sesion_con(_tubo_en_z(0.0, -30.0))
        b = client.post(f"/api/clips/animation/{sid}", json=_alineado()).json()
        assert b["path_checked"] is True
        assert len(b["path_hits"]) == 1
        h = b["path_hits"][0]
        assert h["from_mm"] < 10.0 < h["to_mm"]
        # Lo que dura cruzarlo es lo que mide el clip más el vaso, no todo el camino.
        assert h["to_mm"] < 35.0

    def test_si_el_clip_colocado_ya_toca_un_vaso_el_tramo_llega_al_final(self):
        sid = _sesion_con(_tubo_en_z(0.0, -20.0))            # el mango llega a −19 mm
        b = client.post(f"/api/clips/animation/{sid}", json=_alineado()).json()
        assert b["path_hits"][-1]["to_mm"] == pytest.approx(b["path_length_mm"], abs=0.1)

    def test_sin_cuello_medido_no_se_comprueba_y_se_dice(self):
        sid = _sesion_con(_tubo_en_z(0.0, -20.0), cuello_mm=None)
        b = client.post(f"/api/clips/animation/{sid}", json=_alineado()).json()
        assert b["path_checked"] is False
        assert b["path_hits"] == []
        assert "cuello" in b["path_note"]
        assert len(b["path"]) >= 2

    def test_con_el_corredor_por_defecto_tambien_se_prueba(self):
        sid = _sesion_con(_tubo_en_z(30.0, 30.0))
        b = client.post(f"/api/clips/animation/{sid}", json=_body()).json()
        assert len(b["path"]) == 2
        assert b["path_checked"] is True


# ── Dos clips en el vídeo del caso ─────────────────────────────────────────── #
#
# Revisión final del vídeo del caso (C1): el vídeo pide las animaciones de sus
# clips una tras otra y monta la escena después. Si todas se escriben en los
# mismos `anim_*.vtp`, cada clip se pinta con la geometría y el saco del
# último, y el ensayo del panel recarga el clip del vídeo. Con `video_slot`
# cada clip del vídeo tiene sus ficheros; el panel no lo manda y sigue igual.

class TestHuecoDelVideo:
    _con_saco = staticmethod(TestElSacoConstrenido._con_saco)

    @staticmethod
    def _fichero(url: str) -> str:
        return url.split("?")[0].rsplit("/", 1)[-1]

    def test_dos_animaciones_seguidas_no_se_pisan(self):
        from services.segmentation import read_vtp

        sid = self._con_saco()
        meshes = session_subdir(sid, "meshes")
        a = client.post(f"/api/clips/animation/{sid}?video_slot=0", json=_body("navarro:t1:0:7.0"))
        b = client.post(f"/api/clips/animation/{sid}?video_slot=1", json=_body("navarro:t1:0:10.0"))
        assert a.status_code == 200 and b.status_code == 200, (a.text, b.text)
        a, b = a.json(), b.json()
        urls_a = [a["body_url"], a["blade_a_url"], a["blade_b_url"], *a["sac_frames"]]
        urls_b = [b["body_url"], b["blade_a_url"], b["blade_b_url"], *b["sac_frames"]]
        assert len(a["sac_frames"]) == 4 and len(b["sac_frames"]) == 4
        nombres_a = {self._fichero(u) for u in urls_a}
        nombres_b = {self._fichero(u) for u in urls_b}
        assert not nombres_a & nombres_b, (nombres_a, nombres_b)
        assert all(n.startswith("anim_v0_") for n in nombres_a)
        assert all(n.startswith("anim_v1_") for n in nombres_b)
        # Los del primero siguen siendo los suyos (la mordaza de 7 mm, más corta).
        largo = lambda n: max(abs(x) for x in read_vtp(meshes / n).GetBounds())  # noqa: E731
        assert largo(self._fichero(a["blade_a_url"])) < largo(self._fichero(b["blade_a_url"]))

    def test_el_panel_sigue_con_los_ficheros_de_siempre(self):
        sid = self._con_saco()
        b = client.post(f"/api/clips/animation/{sid}", json=_body()).json()
        assert self._fichero(b["body_url"]) == "anim_body.vtp"
        assert [self._fichero(u) for u in b["sac_frames"]] == [f"anim_sac_{k}.vtp" for k in range(1, 5)]

    def test_un_hueco_fuera_de_rango_se_rechaza(self):
        sid = _session()
        assert client.post(f"/api/clips/animation/{sid}?video_slot=9", json=_body()).status_code == 422
        assert client.post(f"/api/clips/animation/{sid}?video_slot=-1", json=_body()).status_code == 422


class TestHuecoDeComparacion:
    _con_saco = staticmethod(TestElSacoConstrenido._con_saco)
    _fichero = staticmethod(TestHuecoDelVideo._fichero)

    @staticmethod
    def _urls(r):
        return [r["body_url"], r["blade_a_url"], r["blade_b_url"], *r["sac_frames"]]

    def test_dos_huecos_no_se_pisan(self):
        from services.segmentation import read_vtp

        sid = self._con_saco()
        meshes = session_subdir(sid, "meshes")
        a = client.post(f"/api/clips/animation/{sid}?comparar_slot=0", json=_body("navarro:t1:0:7.0"))
        b = client.post(f"/api/clips/animation/{sid}?comparar_slot=1", json=_body("navarro:t1:0:10.0"))
        assert a.status_code == 200 and b.status_code == 200, (a.text, b.text)
        a, b = a.json(), b.json()
        assert len(a["sac_frames"]) == 4 and len(b["sac_frames"]) == 4
        nombres_a = {self._fichero(u) for u in self._urls(a)}
        nombres_b = {self._fichero(u) for u in self._urls(b)}
        assert not nombres_a & nombres_b
        assert all(n.startswith("anim_c0_") for n in nombres_a)
        assert all(n.startswith("anim_c1_") for n in nombres_b)
        largo = lambda n: max(abs(x) for x in read_vtp(meshes / n).GetBounds())  # noqa: E731
        assert largo(self._fichero(a["blade_a_url"])) < largo(self._fichero(b["blade_a_url"]))

    def test_no_pisa_panel_ni_video(self):
        sid = self._con_saco()
        meshes = session_subdir(sid, "meshes")
        assert client.post(f"/api/clips/animation/{sid}", json=_body("navarro:t1:0:7.0")).status_code == 200
        assert client.post(f"/api/clips/animation/{sid}?video_slot=0", json=_body("navarro:t1:0:7.0")).status_code == 200
        previos = {p.name: (p.stat().st_mtime_ns, p.read_bytes())
                   for p in list(meshes.glob("anim_*.vtp")) if not p.name.startswith("anim_c")}
        assert previos
        r = client.post(f"/api/clips/animation/{sid}?comparar_slot=0", json=_body("navarro:t1:0:10.0"))
        assert r.status_code == 200, r.text
        for nombre, (mtime, datos) in previos.items():
            p = meshes / nombre
            assert p.stat().st_mtime_ns == mtime and p.read_bytes() == datos, nombre

    def test_rango_y_exclusion(self):
        sid = _session()
        for slot in (2, -1):
            assert client.post(f"/api/clips/animation/{sid}?comparar_slot={slot}", json=_body()).status_code == 422
        r = client.post(f"/api/clips/animation/{sid}?comparar_slot=0&video_slot=0", json=_body())
        assert r.status_code == 422

    def test_invalidacion_borra_anim_c(self):
        from services.invalidacion import olvidar_lo_medido_en_la_malla

        sid = self._con_saco()
        meshes = session_subdir(sid, "meshes")
        assert client.post(f"/api/clips/animation/{sid}?comparar_slot=1", json=_body()).status_code == 200
        assert list(meshes.glob("anim_c1_*.vtp"))
        olvidar_lo_medido_en_la_malla(sid)
        assert not list(meshes.glob("anim_c*.vtp"))
