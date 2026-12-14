"""The NAVARRO™ family: the jaw is the blade, and resizing must spare the spring.

Three things these pin down, each of which was a real trap:

1. **The name states the jaw, not the clip.** An 8 mm NAVARRO T1 is 22.42 mm long.
   Measuring the envelope and calling it the blade makes the selector reject, as
   "oversized ×5.3", the very clip that fits a 4 mm neck.
2. **Resizing scales the jaw only.** A uniform scale also scales the spring, and
   the closing force is then no longer the family's — silently, since nothing in
   a mesh records a spring rate.
3. **A design band is not a measurement.** The force is 120–200 g by design and
   uncharacterised, so no clip in this family may report the force criterion as
   met, however well the band happens to sit.
"""
from __future__ import annotations

import math
import os
import tempfile

_tmp = tempfile.mkdtemp(prefix="prospective_navarro_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")

import pytest
from pathlib import Path
import vtk

from services import navarro
from services.clip_selection import (
    BLADE_MAX_RATIO,
    ClipCase,
    evaluate_clip,
    ideal_jaw_mm,
    select_clips,
    suggest_custom_jaw,
)

# Other suites point NAVARRO_ROOT at an empty directory to test the built-in
# catalogue in isolation, and pytest runs them all in one process. So this suite
# states its own root per test rather than trusting whatever the environment
# holds by the time it runs — import order is not something to depend on.
@pytest.fixture(autouse=True)
def _real_library():
    before = os.environ.get("NAVARRO_ROOT")
    os.environ["NAVARRO_ROOT"] = str(navarro.DEFAULT_ROOT)
    yield
    if before is None:
        os.environ.pop("NAVARRO_ROOT", None)
    else:
        os.environ["NAVARRO_ROOT"] = before


pytestmark = pytest.mark.skipif(
    not navarro.list_variants(root=navarro.DEFAULT_ROOT),
    reason="La biblioteca NAVARRO™ no está en esta máquina",
)


def _bounds(poly) -> tuple[float, ...]:
    b = [0.0] * 6
    poly.GetBounds(b)
    return tuple(b)


def _straight(jaw: int):
    # By shape, not by bend: a fenestrated design is drawn at 0° too, and
    # `_straight(7)` used to fall through to a T4 once the straight series
    # stopped drawing a 7.
    return next(v for v in navarro.list_variants()
                if v.shape == navarro.STRAIGHT and v.jaw_mm == jaw)


# ── 1. The jaw is the blade ───────────────────────────────────────────────── #

class TestJawIsTheBlade:
    def test_the_family_is_read_from_the_stl_exports(self):
        vs = navarro.list_variants()
        assert len(vs) >= 42
        assert all(v.path.suffix.lower() == ".stl" for v in vs), (
            "los .obj están en centímetros y sin soldar: no deben entrar"
        )

    def test_the_spec_reports_the_jaw_not_the_overall_length(self):
        spec = navarro.to_spec(_straight(8))
        assert spec.blade_length_mm == 8.0
        # The part really is 22.42 mm long; that is what must NOT be the blade.
        # The redrawn T1 leaves the body at z = 1.50, so the tip is at 9.50.
        assert _bounds(navarro.load_mesh(_straight(8)))[5] == pytest.approx(9.5, abs=0.1)

    def test_total_length_is_the_jaw_plus_the_constant_body(self):
        for jaw in navarro.stock_jaw_mm(navarro.STRAIGHT):
            v = _straight(jaw)
            b = _bounds(navarro.load_mesh(v))
            assert (b[5] - b[4]) == pytest.approx(jaw + navarro.BODY_LENGTH_T1_MM, abs=0.1)
            assert v.total_length_mm == pytest.approx(b[5] - b[4], abs=0.1)

    def test_the_other_series_keep_the_first_body(self):
        # Only T1 was redrawn: the curved, angled and fenestrated designs still
        # sit on the 14.30 mm body, and their sizes are still 7–22 in steps of 3.
        v = next(x for x in navarro.list_variants()
                 if x.shape == navarro.CURVED and x.jaw_mm == 7)
        assert v.body_length_mm == navarro.BODY_LENGTH_MM
        assert navarro.stock_jaw_mm(navarro.CURVED) == (7, 10, 13, 16, 19, 22)
        assert navarro.stock_jaw_mm(navarro.STRAIGHT) == (8, 10, 12, 14, 16, 18, 20)

    def test_the_library_draws_exactly_the_sizes_the_code_announces(self):
        # The order form offers `stock_jaw_mm` as «tallas dibujadas»: if the
        # folder and the constant disagree, the form promises a drawing that is
        # not there.
        for shape in (navarro.STRAIGHT, navarro.CURVED):
            drawn = sorted({v.jaw_mm for v in navarro.list_variants() if v.shape == shape})
            assert tuple(drawn) == navarro.stock_jaw_mm(shape), shape

    def test_the_redrawn_t1_is_read_by_its_own_name(self):
        v = navarro._parse(Path("NAVARRO_T1_RESORTE X2_14mm.stl"))
        assert v is not None
        assert (v.series, v.shape, v.angle_deg, v.jaw_mm) == ("T1", navarro.STRAIGHT, 0.0, 14)

    def test_a_clip_that_fits_is_not_rejected_as_oversized(self):
        # The regression in one line: 8 mm of jaw suits a 4 mm neck; 22.42 mm of
        # envelope does not, and the difference is a `fail`.
        case = ClipCase(neck_mm=4.0, ar=1.3, dome_height_mm=5.2, neck_source="rim")
        cand = evaluate_clip(navarro.to_spec(_straight(8)), case)
        assert cand.viable, cand.headline


# ── 2. Resizing spares the spring ─────────────────────────────────────────── #

class TestResizeJaw:
    def test_the_jaw_reaches_the_requested_length(self):
        src = _straight(8)
        root = navarro.jaw_root_offset(navarro.load_mesh(src), 8, 0.0)
        assert root == pytest.approx(1.5, abs=0.05), "la T1 nueva nace en z = 1,50"
        out = navarro.resize_jaw(navarro.load_mesh(src), 8, 12.5, 0.0)
        b = _bounds(out)
        assert (b[5] - root) == pytest.approx(12.5, abs=0.15)

    def test_the_body_is_left_exactly_as_drawn(self):
        # The whole point: the spring must not change, or the closing force is no
        # longer the one the family will be characterised with.
        src = _straight(8)
        before = _bounds(navarro.load_mesh(src))
        after = _bounds(navarro.resize_jaw(navarro.load_mesh(src), 8, 18.0, 0.0))
        assert after[4] == pytest.approx(before[4], abs=1e-6)   # Zmin: body end
        assert after[0] == pytest.approx(before[0], abs=1e-6)   # X width unchanged
        assert after[1] == pytest.approx(before[1], abs=1e-6)
        assert after[2] == pytest.approx(before[2], abs=1e-6)   # Y depth unchanged
        assert after[3] == pytest.approx(before[3], abs=1e-6)

    def test_a_stretched_jaw_matches_the_drawn_size_it_imitates(self):
        # Stretching the 8 mm design to 20 mm should land on the 20 mm design.
        grown = navarro.resize_jaw(navarro.load_mesh(_straight(8)), 8, 20, 0.0)
        drawn = navarro.load_mesh(_straight(20))
        gb, db = _bounds(grown), _bounds(drawn)
        assert gb[5] == pytest.approx(db[5], abs=0.2), "la punta debe caer en el mismo sitio"
        assert gb[4] == pytest.approx(db[4], abs=0.05)

    def test_an_angled_jaw_grows_along_its_own_axis(self):
        v = next(x for x in navarro.list_variants() if x.angle_deg == 90 and x.jaw_mm == 7)
        out = navarro.resize_jaw(navarro.load_mesh(v), 7, 14.0, 90.0)
        b = _bounds(out)
        # A 90° jaw runs in +X, so growing it must extend X and leave Z alone.
        assert b[1] == pytest.approx(2.5 + 14.0, abs=0.3)
        assert b[5] == pytest.approx(_bounds(navarro.load_mesh(v))[5], abs=0.05)

    def test_the_mesh_stays_a_closed_solid_after_stretching(self):
        # A stretch that tore the surface would be useless for collision testing.
        out = navarro.resize_jaw(navarro.load_mesh(_straight(10)), 10, 17.0, 0.0)
        tri = vtk.vtkTriangleFilter()
        tri.SetInputData(out)
        tri.Update()
        fe = vtk.vtkFeatureEdges()
        fe.SetInputData(tri.GetOutput())
        fe.BoundaryEdgesOn()
        fe.NonManifoldEdgesOn()
        fe.FeatureEdgesOff()
        fe.ManifoldEdgesOff()
        fe.Update()
        assert fe.GetOutput().GetNumberOfCells() == 0

    def test_build_jaw_says_whether_it_had_to_stretch(self):
        _m, src, exact = navarro.build_jaw(0.0, 12.0)
        assert exact and src.jaw_mm == 12
        _m2, _src2, exact2 = navarro.build_jaw(0.0, 13.0)
        assert not exact2


# ── 3. A design band is not a measurement ─────────────────────────────────── #

class TestProvisionalForce:
    def test_the_force_travels_as_a_band(self):
        spec = navarro.to_spec(_straight(10))
        assert spec.force_band == (120.0, 200.0)
        assert spec.force_provisional is True

    def test_the_force_criterion_is_never_reported_as_met(self):
        # However well 120–200 g sits, nobody can claim the criterion is met
        # before the manufacturer characterises the spring.
        for neck in (3.0, 5.0, 8.0, 12.0):
            case = ClipCase(neck_mm=neck, ar=1.3, dome_height_mm=neck * 1.3, neck_source="rim")
            cand = evaluate_clip(navarro.to_spec(_straight(10)), case)
            force = next(c for c in cand.criteria if c.key == "force")
            assert force.verdict != "ok", f"cuello {neck}: la fuerza no está caracterizada"

    def test_the_band_is_shown_rather_than_a_midpoint(self):
        case = ClipCase(neck_mm=5.0, ar=1.3, dome_height_mm=6.5, neck_source="rim")
        cand = evaluate_clip(navarro.to_spec(_straight(8)), case)
        force = next(c for c in cand.criteria if c.key == "force")
        assert "120" in force.detail and "200" in force.detail
        assert "160" not in force.detail, "un punto medio inventa una precisión que no hay"


# ── 4. The family reaches the selector ────────────────────────────────────── #

class TestInSelection:
    def test_the_family_joins_the_catalogue_without_an_import_step(self):
        from services.clip_library import catalogue_with_library

        names = [c.name for c in catalogue_with_library()]
        assert sum(1 for n in names if "NAVARRO" in n) >= 42

    def test_a_neck_the_built_in_catalogue_cannot_serve_now_has_an_answer(self):
        # Las hojas de serie llegan a 20 mm y la familia NAVARRO a 22. Un cuello
        # de 14 mm pide 21 mm de mordaza al quedar aplastado: fuera del catalogo
        # comercial, dentro de la familia. (Con 20 mm de cuello harian falta 30 y
        # no lo cierra ninguna pieza sola — eso es «fabricar», no «NAVARRO».)
        sel = select_clips(ClipCase(neck_mm=14.0, ar=1.3, dome_height_mm=26.0,
                                    neck_source="rim"))
        # Sin inventario cargado el veredicto es el de pieza a medida (F1-190);
        # lo que este test fija —que la familia contesta— es la lista.
        assert sel.outcome in ("stock", "marginal", "manufacture")
        assert any("NAVARRO" in c.clip.name for c in sel.recommended)

    def test_made_to_order_clips_are_labelled_as_such(self):
        sel = select_clips(ClipCase(neck_mm=14.0, ar=1.3, dome_height_mm=18.0,
                                    neck_source="rim"))
        nav = [c for c in sel.recommended if "NAVARRO" in c.clip.name]
        assert nav, "esperaba NAVARRO entre los recomendados para un cuello grande"
        assert all(c.clip.availability == "made_to_order" for c in nav)
        assert any("bajo pedido" in c for c in sel.caveats)

    def test_the_uncharacterised_force_is_surfaced_at_case_level(self):
        sel = select_clips(ClipCase(neck_mm=14.0, ar=1.3, dome_height_mm=18.0,
                                    neck_source="rim"))
        assert any("sin caracterizar" in c for c in sel.caveats)


# ── 5. The automatic custom jaw ───────────────────────────────────────────── #

class TestCustomJaw:
    def test_a_neck_below_the_smallest_drawn_size_gets_an_exact_jaw(self):
        case = ClipCase(neck_mm=3.0, ar=1.3, dome_height_mm=3.9, neck_source="rim")
        cj = suggest_custom_jaw(case, None)
        assert cj is not None
        assert cj.jaw_mm == pytest.approx(ideal_jaw_mm(case), abs=0.1)
        assert cj.jaw_mm < min(navarro.stock_jaw_mm(cj.shape))

    def test_a_neck_above_the_largest_drawn_size_gets_one_too(self):
        case = ClipCase(neck_mm=20.0, ar=1.3, dome_height_mm=26.0, neck_source="rim")
        cj = suggest_custom_jaw(case, None)
        assert cj is not None and cj.jaw_mm > max(navarro.stock_jaw_mm(cj.shape))

    def test_nothing_is_offered_when_a_drawn_size_already_fits(self):
        # Machining a special to save a fraction of a millimetre is not a service.
        #
        # 6,2 mm de cuello y no 5,2: lo que decide es la mordaza que CIERRA el
        # cuello aplastado, y 5,2 pide 7,8 mm, para los que la talla dibujada
        # más próxima —7— se queda corta. Ahí la oferta a medida sí tiene
        # sentido. Con 6,2 hacen falta 9,3 y la talla de 10 los cubre: eso es
        # «ya encaja». Ver `test_una_talla_dibujada_mas_CORTA_no_cancela...`.
        case = ClipCase(neck_mm=6.2, ar=1.3, dome_height_mm=8.1, neck_source="rim")
        assert suggest_custom_jaw(case, None) is None

    def test_the_suggestion_explains_itself(self):
        case = ClipCase(neck_mm=3.0, ar=1.3, dome_height_mm=3.9, neck_source="rim")
        cj = suggest_custom_jaw(case, None)
        assert cj is not None
        assert "mordaza" in cj.reason and "3,0" in cj.reason


# ── 6. The endpoint ───────────────────────────────────────────────────────── #

from fastapi.testclient import TestClient  # noqa: E402

from main import app  # noqa: E402
from services.database import Base, engine  # noqa: E402
from services.sessions import create_session, session_subdir, write_state  # noqa: E402

Base.metadata.create_all(bind=engine)
client = TestClient(app, raise_server_exceptions=True)


class TestEndpoint:
    def test_a_drawn_size_comes_back_as_designed(self):
        sid = create_session()
        r = client.post(f"/api/clips/navarro/{sid}?jaw_mm=12&angle_deg=0")
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["nearest_drawn_mm"] == 12.0
        assert "tal cual" in body["reason"]

    def test_a_custom_size_says_it_was_stretched(self):
        sid = create_session()
        body = client.post(f"/api/clips/navarro/{sid}?jaw_mm=11.5&angle_deg=0").json()
        assert body["jaw_mm"] == 11.5
        assert "estirada" in body["reason"]
        assert "CAD paramétrico" in body["reason"]

    def test_both_a_viewer_mesh_and_an_stl_are_written(self):
        sid = create_session()
        body = client.post(f"/api/clips/navarro/{sid}?jaw_mm=9&angle_deg=45").json()
        assert body["mesh_url"] and body["stl_url"]
        assert "?v=" in body["mesh_url"], "sin token la vista previa anterior queda en caché"
        exports = list(session_subdir(sid, "exports").glob("navarro_*.stl"))
        assert exports and exports[0].stat().st_size > 0

    def test_an_unknown_session_is_a_404(self):
        assert client.post("/api/clips/navarro/no-existe?jaw_mm=9").status_code == 404

    def test_an_absurd_jaw_is_refused_by_the_contract(self):
        sid = create_session()
        assert client.post(f"/api/clips/navarro/{sid}?jaw_mm=0.1").status_code == 422
        assert client.post(f"/api/clips/navarro/{sid}?jaw_mm=999").status_code == 422


# ── 7. Defects found while reviewing the integration ──────────────────────── #

class TestPlacementUsesTheRealClip:
    def test_every_navarro_clip_can_be_addressed_by_its_id(self):
        # The catalogue index was frozen at import from the BUILT-IN catalogue
        # only, so all 42 NAVARRO ids missed it and placing one silently fell
        # back to a generic 9 mm box: the plan and the report then described a
        # clip nobody had chosen.
        from routers.clips import _catalogue_index

        index = _catalogue_index()
        for spec in navarro.family_specs():
            assert spec.identifier in index, spec.name

    def test_the_id_survives_a_round_trip(self):
        # Slugging a display name carrying ™, a degree sign and a decimal point
        # is fragile; the id is structured so the geometry can be rebuilt from it.
        for spec in navarro.family_specs():
            parsed = navarro.parse_clip_id(spec.identifier)
            assert parsed is not None
            assert parsed[2] == spec.blade_length_mm

    def test_placing_one_uses_its_real_geometry(self):
        mesh = navarro.mesh_for_id("navarro:t1:0:8.0")
        b = _bounds(mesh)
        # Longest extent, not a named axis: `mesh_for_id` returns the clip in the
        # app's device frame, so which axis carries the length is not the file's
        # business. The drawn 8 mm clip is 22.42 mm long either way; a generic
        # fallback would not be.
        longest = max(b[1] - b[0], b[3] - b[2], b[5] - b[4])
        assert longest == pytest.approx(22.42, abs=0.2)
        assert mesh.GetNumberOfPoints() > 5000, "esto es la pieza real, no una caja"

    def test_an_id_that_is_not_ours_is_rejected_rather_than_guessed(self):
        assert navarro.parse_clip_id("yasargil-recto-9mm") is None
        assert navarro.parse_clip_id("navarro:t1:0") is None
        with pytest.raises(ValueError):
            navarro.mesh_for_id("custom:3")


class TestTheJawStraddlesTheNeck:
    """Where the clip sits and which way it faces — the two halves of «on the neck».

    `pose_transform` puts a device's LOCAL ORIGIN on the neck and aligns the
    device's +Z with the neck normal. Two things follow, and both were wrong
    once:

    1. **The origin has to be in the middle of the jaw.** The NAVARRO origin is
       not in the jaw at all — for the drawn 7 mm straight the jaw runs
       -9.50..-2.50 mm while the 14.30 mm body runs to +11.80 — so the neck
       landed at the HINGE and the whole jaw hung off to one side.
    2. **The jaw has to lie IN the neck plane**, i.e. square to that +Z. A flat
       -90° turn put the file's long axis in the plane, and the long axis is the
       SHAFT: a bent clip then came out with its blades lifted out of the plane
       by its own bend — half the jaw off-plane at 60°, two thirds at 90°. On
       screen the blades hovered beside the aneurysm instead of closing on it.

    An angled clip IS blades at an angle to the shaft. The blades go on the neck;
    the shaft is what comes in angled, which is the point of buying a bent clip.
    """

    #: After the transform the jaw runs along the device's X for every series,
    #: whatever the bend. That is the invariant, and it is what makes «half a jaw
    #: either side of the origin» mean the same thing for all 66 designs.
    JAW_AXIS = (-1.0, 0.0, 0.0)

    def _project(self, mesh) -> list[float]:
        pts = mesh.GetPoints()
        return [sum(pts.GetPoint(i)[k] * self.JAW_AXIS[k] for k in range(3))
                for i in range(pts.GetNumberOfPoints())]

    def _build(self, angle: float, jaw: float, shape: str = "straight", window: float = 0.0):
        os.environ["NAVARRO_ROOT"] = str(navarro.DEFAULT_ROOT)
        navarro.clear_cache()
        return navarro.build_jaw(angle, jaw, shape=shape, window_mm=window)

    @pytest.mark.parametrize("angle", [0.0, 15.0, 45.0])
    @pytest.mark.parametrize("jaw", [7.0, 13.0, 22.0])
    def test_the_useful_grip_is_centred_on_the_origin(self, angle, jaw):
        # The tip sits half a jaw beyond the origin, so the neck ends up in the
        # middle of the grip: exactly where a clip closes.
        shape = "angled" if angle > 0 else "straight"
        mesh, _src, _exact = self._build(angle, jaw, shape)
        assert max(self._project(mesh)) == pytest.approx(jaw / 2.0, abs=0.05)

    @pytest.mark.parametrize("angle", [0.0, 15.0, 30.0, 45.0, 60.0, 75.0, 90.0])
    def test_the_jaw_lies_in_the_neck_plane_whatever_the_bend(self, angle):
        # The regression this class exists for. Before the fix the off-plane
        # component was sin(bend): 0.87 of the jaw length at 60°.
        shape = "angled" if angle > 0 else "straight"
        _mesh, src, _exact = self._build(angle, 13.0, shape)
        raw = navarro.load_mesh(src)
        axis, _mid = navarro._jaw_axis_and_midpoint(raw, src.jaw_mm, src.angle_deg, src.shape)
        phi = math.degrees(math.atan2(axis[0], axis[2]))
        a = math.radians(-90.0 - phi)
        out_of_plane = abs(-axis[0] * math.sin(a) + axis[2] * math.cos(a))
        assert out_of_plane < 0.01, (
            f"la mordaza a {angle:.0f}° queda {out_of_plane * 100:.1f} % fuera del plano")

    @pytest.mark.parametrize("shape,angle,window", [
        ("straight", 0.0, 0.0), ("curved", 0.0, 0.0),
        ("angled", 60.0, 0.0), ("fenestrated", 0.0, 5.0),
    ])
    def test_every_series_faces_the_neck_the_same_way(self, shape, angle, window):
        # One rule for the four, or the surgeon has to aim differently depending
        # on which clip they picked.
        mesh, _src, _exact = self._build(angle, 13.0, shape, window)
        b = mesh.GetBounds()
        span_across = b[5] - b[4]          # thickness along the neck normal
        span_along = b[1] - b[0]           # jaw axis + shaft
        assert span_along > span_across, "el clip tiene que tenderse sobre el cuello"

    def test_the_shaft_leaves_the_plane_when_the_clip_is_bent(self):
        # The other half of the same coin: a bent clip is bought so the shaft
        # clears the corridor. If the jaw is in the plane, the shaft must not be.
        straight, _s, _e = self._build(0.0, 13.0, "straight")
        bent, _s2, _e2 = self._build(90.0, 13.0, "angled")
        # The redrawn T1 body is 4.70 mm thick (X ±2.35), all of it lying on
        # the neck plane; a bent clip lifts its shaft more than twice that.
        assert (straight.GetBounds()[5] - straight.GetBounds()[4]) < 5.0
        assert (bent.GetBounds()[5] - bent.GetBounds()[4]) > 10.0

    @pytest.mark.parametrize("shape,angle,window", [
        ("straight", 0.0, 0.0),
        ("angled", 15.0, 0.0), ("angled", 30.0, 0.0), ("angled", 45.0, 0.0),
        ("angled", 60.0, 0.0), ("angled", 75.0, 0.0), ("angled", 90.0, 0.0),
        ("curved", 0.0, 0.0), ("fenestrated", 0.0, 5.0),
    ])
    def test_the_blade_actually_closes_on_the_neck(self, shape, angle, window):
        """The number that says it, not just the picture.

        `plane_span` cuts the posed clip with the neck plane, so this is the
        width the blades really present AT the neck — the same figure the plan
        reports as coverage. It caught what the orientation fix alone did not:
        with the jaw square to the plane but the knee holding it 2.69 mm above,
        a 13 mm jaw covered 64 % of a 6 mm neck. Right attitude, wrong height.
        """
        from services import devices

        neck, normal = (0.0, 0.0, 0.0), (0.0, 0.0, 1.0)
        mesh, _src, _exact = self._build(angle, 13.0, shape, window)
        world = devices.apply_transform(
            mesh, devices.pose_transform(neck, normal, 0.0))
        coverage = devices.clip_neck_coverage(world, neck, normal, 6.0)
        assert coverage == pytest.approx(100.0), (
            f"{shape} {angle:.0f}° cubre solo el {coverage:.0f} % del cuello")

    def test_a_stretched_jaw_is_centred_too(self):
        # The size that is machined rather than drawn is the one a surgeon is
        # most likely to order, and it must not be the one that lands wrong.
        mesh, _src, exact = self._build(0.0, 11.5, "straight")
        assert not exact, "11.5 mm no es talla dibujada; este test mira la estirada"
        assert max(self._project(mesh)) == pytest.approx(11.5 / 2.0, abs=0.05)

    def test_it_matches_how_the_catalogue_clips_are_drawn(self):
        # Same convention as `make_clip_shaped`, or the two families would need
        # the surgeon to aim differently depending on which clip was chosen.
        from services import devices

        synthetic = devices.make_clip_shaped(7.0, 0.5, 1.4, "STRAIGHT")
        mesh, _s, _e = self._build(0.0, 7.0, "straight")
        assert max(self._project(mesh)) == pytest.approx(synthetic.GetBounds()[1], abs=0.5)

    def test_the_body_still_hangs_off_the_back(self):
        # Centring the JAW must not centre the whole clip: the spring belongs
        # behind the blades, not draped over the aneurysm.
        mesh, _src, _exact = self._build(0.0, 7.0, "straight")
        proj = self._project(mesh)
        assert max(proj) == pytest.approx(3.5, abs=0.05)
        assert min(proj) < -10.0, "el cuerpo de 14.42 mm tiene que quedar por detrás"


class TestListingIsCached:
    def test_a_repeated_listing_does_not_rewalk_the_tree(self):
        navarro.clear_cache()
        navarro.list_variants()
        key = str(navarro.library_root())
        assert key in navarro._CACHE, (
            "la clave de caché la machacaba el bucle, así que nunca acertaba "
            "y acumulaba entradas basura"
        )
        assert navarro.list_variants() is navarro._CACHE[key][1]

    def test_the_cache_is_keyed_by_folder_not_by_variant(self):
        navarro.clear_cache()
        navarro.list_variants()
        assert all(isinstance(k, str) for k in navarro._CACHE)


class TestPlacingARecommendedClipEndToEnd:
    """Recommend → place → report, with the geometry that was recommended.

    The gap this closes: the panel could offer a NAVARRO clip, and placing it
    produced a generic box under a raw id. What the surgeon chose, what the
    viewer drew and what the report named were three different things.
    """

    def test_a_recommended_clip_can_be_placed_and_named(self):
        from services.device_state import read_clips
        from services.report_generator import build_report_data_from_session

        sid = create_session()
        write_state(sid, "morpho.neck_mm", "12.0")
        write_state(sid, "morpho.ar", "1.3")
        write_state(sid, "morpho.dome_height_mm", "15.6")
        write_state(sid, "morpho.neck_source", "rim")

        body = client.get(f"/api/clips/selection/{sid}").json()
        nav = next((c for c in body["recommended"] if c["clip_id"].startswith("navarro:")), None)
        assert nav is not None, "un cuello de 12 mm debería llegar a la familia NAVARRO"

        r = client.post("/api/clips/plan", json={
            "session_id": sid,
            "placements": [{"clip_id": nav["clip_id"],
                            "position": {"x": 0, "y": 0, "z": 0},
                            "normal": [0, 0, 1], "rotation_deg": 0}],
        })
        assert r.status_code == 200, r.text

        placed = read_clips(sid)
        assert len(placed) == 1
        # Named, not left as a raw id, and it is the clip that was recommended.
        assert "NAVARRO" in placed[0]["name"]
        assert placed[0]["name"] == nav["clip_name"]
        assert build_report_data_from_session(sid).clips

    def test_the_placed_geometry_is_the_designed_part(self):
        # A generic fallback would be a 9 mm box; the real 16 mm design is not.
        from services.navarro import mesh_for_id

        mesh = mesh_for_id("navarro:t1:0:16.0")
        b = _bounds(mesh)
        longest = max(b[1] - b[0], b[3] - b[2], b[5] - b[4])
        assert longest == pytest.approx(16 + navarro.BODY_LENGTH_T1_MM, abs=0.2)


class TestTheFamilyIsNeverHiddenByRanking:
    """An entire kind of clip must not disappear behind a scoring penalty.

    The force of a made-to-order design is still a band, so its force criterion
    is capped at `warn` — correctly, nobody can call it met. A catalogue clip
    with a characterised force scores `ok`. Per clip the gap is small; in
    aggregate it was fatal: with a 6 mm neck, 28 of the 42 NAVARRO™ designs were
    viable and the best ranked 12th of 60, so every one of the six visible slots
    went to stock and the institution's own clips never appeared at all.

    Reported by the user: "probé el case 3 y me recomendó solo los comerciales".
    """

    @pytest.mark.parametrize("neck", [2.5, 4.0, 6.0, 12.0])
    def test_a_made_to_order_clip_is_always_offered_when_one_fits(self, neck):
        sel = select_clips(ClipCase(neck_mm=neck, ar=1.4, dome_height_mm=neck * 1.4,
                                    neck_source="rim"))
        made = [c for c in sel.recommended
                if getattr(c.clip, "availability", "stock") == "made_to_order"]
        assert made, f"con cuello {neck} mm no se ofreció ningún clip bajo pedido"

    def test_the_guarantee_survives_a_catalogue_of_one_kind(self):
        # Symmetric check, rewritten: there is no longer a "stock" kind to
        # contrast with — clips from other manufacturers are reference, not an
        # offer — so what has to hold is that the guarantee does not break when
        # every candidate is made-to-order.
        sel = select_clips(ClipCase(neck_mm=6.0, ar=1.4, dome_height_mm=8.4,
                                    neck_source="rim"))
        assert sel.recommended, "con una familia completa siempre hay algo que ofrecer"
        assert all(getattr(c.clip, "availability", "stock") == "made_to_order"
                   for c in sel.recommended)

    def test_the_scores_are_left_alone(self):
        # The uncertainty is real and stays visible; only visibility changes.
        # The force criterion is capped at `warn` for this family however well
        # the band sits, because the band is a design target and not a
        # measurement — and making the family the whole catalogue must not have
        # quietly promoted it.
        sel = select_clips(ClipCase(neck_mm=6.0, ar=1.4, dome_height_mm=8.4,
                                    neck_source="rim"))
        assert sel.recommended
        forces = [k for c in sel.recommended for k in c.criteria if k.key == "force"]
        assert forces, "el criterio de fuerza tiene que seguir evaluándose"
        assert all(str(getattr(k.verdict, "value", k.verdict)) != "ok" for k in forces), (
            "la fuerza sigue sin caracterizar: ningún clip puede declararla cumplida")

    def test_the_list_stays_sorted_by_score(self):
        sel = select_clips(ClipCase(neck_mm=6.0, ar=1.4, dome_height_mm=8.4,
                                    neck_source="rim"))
        scores = [c.score for c in sel.recommended]
        assert scores == sorted(scores, reverse=True)

    def test_nothing_unusable_sneaks_in_through_the_guarantee(self):
        # A 1.5 mm neck: every NAVARRO™ jaw (7 mm and up) is more than ×3 the
        # neck. That used to be a failed criterion; since the long-blade ruling
        # it is "usable with reservations" (warn), so NAVARRO clips may now be
        # offered here. What the guarantee must still never let through is a
        # clip that cannot close the neck: nothing recommended fails a
        # criterion, no blade is shorter than the flattened neck, and a long
        # blade comes back flagged, not silently promoted.
        case = ClipCase(neck_mm=1.5, ar=1.4, dome_height_mm=2.1, neck_source="rim")
        sel = select_clips(case)
        assert sel.recommended, "con hojas largas como reserva siempre queda algo que ofrecer"
        need = case.jaw_requirement.mm
        for c in sel.recommended:
            assert c.viable
            assert not [k for k in c.criteria if k.verdict == "fail"], c.clip.name
            assert c.clip.blade_length_mm >= need, (
                f"{c.clip.name}: hoja de {c.clip.blade_length_mm} mm, el cuello aplastado pide {need} mm")
            if c.clip.blade_length_mm / case.neck_mm > BLADE_MAX_RATIO:
                blade = next(k for k in c.criteria if k.key == "coverage")
                assert blade.verdict == "warn", c.clip.name
                assert "Hoja larga" in blade.detail
                assert c.verdict != "ok", "una hoja larga no puede quedar como recomendación sin reservas"
