"""Tier 1 (reliability guard) + Tier 2 (semi-automatic closed-sac) morphometry.

Uses synthetic VTK meshes so it runs without the DICOM corpus:
  • an open spherical cap  → must be flagged unreliable (volume/neck nulled)
  • a sphere-on-cylinder vessel tree clipped at a neck plane → closed sac with a
    valid neck (Tier 2), analysis reliable.
"""
from __future__ import annotations

import numpy as np
import pytest
import vtk

from services.morphometrics import MorphometricAnalyzer
from services.sac_isolation import (
    isolate_closed_sac,
    isolate_sac_volumetric,
    measure_neck,
)


def _sphere(radius: float, center=(0.0, 0.0, 0.0), res: int = 40) -> vtk.vtkPolyData:
    s = vtk.vtkSphereSource()
    s.SetRadius(radius)
    s.SetCenter(*center)
    s.SetThetaResolution(res)
    s.SetPhiResolution(res)
    s.Update()
    return s.GetOutput()


def _open_cap() -> vtk.vtkPolyData:
    """A hemisphere — clipping a closed sphere leaves an open boundary."""
    plane = vtk.vtkPlane()
    plane.SetOrigin(0.0, 0.0, 0.0)
    plane.SetNormal(0.0, 0.0, 1.0)
    clip = vtk.vtkClipPolyData()
    clip.SetInputData(_sphere(3.0))
    clip.SetClipFunction(plane)
    clip.Update()
    return clip.GetOutput()


def _vessel_tree() -> vtk.vtkPolyData:
    """Aneurysm sac (sphere) on a parent artery (cylinder along +Y).

    Built as an implicit union sampled by marching cubes so the result is a
    *single connected manifold* — like real segmentation output — rather than
    two interpenetrating but topologically separate primitive surfaces.
    """
    sphere = vtk.vtkSphere()
    sphere.SetRadius(3.0)
    sphere.SetCenter(0.0, 7.0, 0.0)
    cyl = vtk.vtkCylinder()           # infinite cylinder; bounded by sample region
    cyl.SetRadius(1.5)
    cyl.SetCenter(0.0, 0.0, 0.0)
    cyl.SetAxis(0.0, 1.0, 0.0)
    union = vtk.vtkImplicitBoolean()
    union.SetOperationTypeToUnion()
    union.AddFunction(sphere)
    union.AddFunction(cyl)

    sample = vtk.vtkSampleFunction()
    sample.SetImplicitFunction(union)
    sample.SetModelBounds(-4.0, 4.0, -7.0, 11.0, -4.0, 4.0)
    sample.SetSampleDimensions(48, 96, 48)
    sample.ComputeNormalsOff()

    contour = vtk.vtkContourFilter()
    contour.SetInputConnection(sample.GetOutputPort())
    contour.SetValue(0, 0.0)          # inside = implicit fn < 0
    contour.Update()
    return contour.GetOutput()


# ── Tier 1 ──────────────────────────────────────────────────────────────── #

def test_open_cap_flagged_unreliable():
    mr = MorphometricAnalyzer().analyze(_open_cap())
    assert mr.reliable is False
    assert mr.watertight is False
    assert mr.neck_diameter_mm == 0.0     # neck nulled, not a garbage grazing value
    assert mr.volume_mm3 == 0.0           # open-mesh volume nulled
    assert mr.dome_to_neck_ratio == 0.0
    assert "cuello" in mr.reliability_note or "abierta" in mr.reliability_note
    # F1-152: la nota dice qué hacer y no cuenta aristas de borde.
    assert "aristas" not in mr.reliability_note
    assert "marca cuello y ápice" in mr.reliability_note


def test_closed_sphere_volume_survives_even_if_auto_neck_degenerates():
    """A watertight sphere keeps a plausible volume; only the neck may be nulled."""
    mr = MorphometricAnalyzer().analyze(_sphere(3.0))
    assert mr.watertight is True
    # Volume of a Ø6 sphere ≈ 113 mm³ — must be plausible, never nulled here.
    assert 80.0 < mr.volume_mm3 < 140.0


# ── Tier 2 ──────────────────────────────────────────────────────────────── #

def test_neck_plane_isolates_closed_sac_with_valid_neck():
    vessel = _vessel_tree()
    origin = (0.0, 3.0, 0.0)     # neck plane in the parent-artery region
    normal = (0.0, 1.0, 0.0)     # toward the dome (sphere at +Y)

    sac = isolate_closed_sac(vessel, origin, normal, dome_seed=(0.0, 7.0, 0.0))
    assert sac.n_boundary_edges == 0            # watertight sac
    assert 2.0 < sac.neck_diameter_mm < 4.0     # ≈ cylinder Ø 3 mm

    mr = MorphometricAnalyzer().analyze(
        sac.poly_data,
        neck_plane=(sac.neck_origin, sac.neck_normal, sac.neck_diameter_mm),
    )
    assert mr.reliable is True
    assert mr.volume_mm3 > 0.0
    assert mr.max_diameter_mm > 5.0             # ≈ sphere Ø 6 mm
    assert 2.0 < mr.neck_diameter_mm < 4.0
    assert mr.dome_height_mm > 3.0
    assert mr.dome_to_neck_ratio > 1.0


def test_measure_neck_matches_cylinder_diameter():
    vessel = _vessel_tree()
    diam, area = measure_neck(
        vessel, (0.0, 3.0, 0.0), (0.0, 1.0, 0.0), (0.0, 7.0, 0.0)
    )
    assert 2.0 < diam < 4.0    # parent-artery Ø ≈ 3 mm
    assert area > 0.0


# ── Tier 2 volumetric (robust, production path) ─────────────────────────── #

def _sac_volume() -> np.ndarray:
    """Synthetic volume: sac (sphere) on a parent artery (cylinder along +Z).

    HU 1000 inside, 0 outside.  World coord = index (spacing 1 mm).
    """
    vol = np.zeros((60, 60, 60), dtype=np.float32)
    zz, yy, xx = np.mgrid[0:60, 0:60, 0:60]
    sphere = (xx - 30) ** 2 + (yy - 30) ** 2 + (zz - 40) ** 2 <= 16   # r = 4, centre z=40
    cyl = ((xx - 30) ** 2 + (yy - 30) ** 2 <= 4) & (zz <= 40)         # r = 2, parent
    vol[sphere | cyl] = 1000.0
    return vol


def test_volumetric_isolation_is_watertight_with_valid_neck():
    vol = _sac_volume()
    mesh, neck = isolate_sac_volumetric(
        vol, spacing=(1.0, 1.0, 1.0),
        neck_origin=(30.0, 30.0, 35.0),   # in the parent, below the sphere
        neck_normal=(0.0, 0.0, 1.0),      # toward the dome (+Z)
        apex=(30.0, 30.0, 43.0),          # inside the sphere near its top
        lower=500.0, upper=2000.0,
        max_radius=9.0, half_extent_mm=14.0,
    )
    assert mesh.GetNumberOfPoints() > 50

    fe = vtk.vtkFeatureEdges()
    fe.SetInputData(mesh)
    fe.BoundaryEdgesOn(); fe.FeatureEdgesOff(); fe.NonManifoldEdgesOff(); fe.ManifoldEdgesOff()
    fe.Update()
    assert fe.GetOutput().GetNumberOfCells() == 0     # watertight by construction
    assert 2.0 < neck < 6.0                            # ≈ parent Ø 4 mm

    mr = MorphometricAnalyzer().analyze(
        mesh, neck_plane=((30.0, 30.0, 35.0), (0.0, 0.0, 1.0), neck)
    )
    assert mr.reliable is True
    assert mr.volume_mm3 > 0.0
    assert mr.max_diameter_mm > 6.0                    # ≈ sphere Ø 8 mm


def test_volumetric_isolation_respects_the_edited_mesh():
    """Una vena pegada al saco que se borró de la malla no vuelve desde el umbral.

    El umbral sobre el volumen no sabe de recortes ni borrados: antes la vena
    volvía al saco y el Ø máximo se medía hasta ella (Caso 130, angio-TC).
    """
    vol = _sac_volume()
    zz, yy, xx = np.mgrid[0:60, 0:60, 0:60]
    vena = ((yy - 30) ** 2 + (zz - 42) ** 2 <= 2) & (xx >= 30) & (xx <= 55)
    vol[vena] = 1000.0
    args = dict(spacing=(1.0, 1.0, 1.0), neck_origin=(30.0, 30.0, 35.0),
                neck_normal=(0.0, 0.0, 1.0), apex=(30.0, 30.0, 43.0),
                lower=500.0, upper=2000.0, max_radius=9.0, half_extent_mm=14.0)

    con_vena, _ = isolate_sac_volumetric(vol, **args)
    assert con_vena.GetBounds()[1] > 37.5               # llega hasta la vena

    malla_editada = _sphere(4.2, center=(30.0, 30.0, 40.0))   # sin la vena
    sin_vena, neck = isolate_sac_volumetric(vol, **args, keep_mesh=malla_editada)
    assert sin_vena.GetBounds()[1] < 36.5               # solo el saco (+1 mm de margen)
    assert 2.0 < neck < 6.0

    # Con el ápice fuera de la malla, no se restringe (mejor eso que ningún saco).
    lejos = _sphere(2.0, center=(10.0, 10.0, 10.0))
    igual, _ = isolate_sac_volumetric(vol, **args, keep_mesh=lejos)
    assert igual.GetNumberOfPoints() == con_vena.GetNumberOfPoints()


# ── Tier 2 persistence: the manual plane must survive re-measure + restore ── #

def _session_with_synthetic_tree():
    """A live session holding the sphere-on-cylinder tree + a candidate cap."""
    from fastapi.testclient import TestClient
    from main import app
    from services.sessions import create_session, session_subdir, write_state
    from services.segmentation import write_vtp

    sid = create_session()
    meshes = session_subdir(sid, "meshes")
    write_vtp(_vessel_tree(), meshes / "vessel_tree.vtp")
    write_vtp(_open_cap(), meshes / "cand_001.vtp")     # detector output: open cap
    write_state(sid, "detect.best_vtp_name", "cand_001.vtp")
    return TestClient(app, raise_server_exceptions=True), sid


_NECK_PLANE_BODY = {
    "origin":    {"x": 0.0, "y": 3.0, "z": 0.0},
    "normal":    [0.0, 1.0, 0.0],
    "dome_seed": {"x": 0.0, "y": 7.0, "z": 0.0},
}


def test_manual_neck_plane_is_persisted_and_replayed_by_get_morphometry():
    """GET /morphometry must not silently downgrade a manual measurement.

    Regression: the automatic analysis of the detector cap is unreliable
    (neck 0), so re-running it — which is exactly what «Reanudar» does —
    used to wipe the clinician's closed-sac measurement.
    """
    from services.sessions import read_state

    client, sid = _session_with_synthetic_tree()

    auto = client.get(f"/api/morphometry/{sid}").json()
    assert auto["neck_source"] == "auto"
    assert auto["reliable"] is False                  # open cap → degenerate

    manual = client.post(f"/api/morphometry/{sid}/neck-plane", json=_NECK_PLANE_BODY)
    assert manual.status_code == 200, manual.text
    manual = manual.json()
    assert manual["neck_source"] == "manual"
    assert manual["reliable"] is True
    assert 2.0 < manual["neck_mm"] < 4.0

    # The plane itself is on record, not just the numbers it produced.
    assert read_state(sid, "morpho.neck_source") == "manual"
    assert float(read_state(sid, "morpho.plane_origin_y")) == 3.0
    assert float(read_state(sid, "morpho.plane_normal_y")) == 1.0
    assert float(read_state(sid, "morpho.plane_seed_y")) == 7.0

    # Re-measuring the session replays the plane instead of falling back.
    again = client.get(f"/api/morphometry/{sid}").json()
    assert again["neck_source"] == "manual"
    assert again["reliable"] is True
    assert again["neck_mm"] == manual["neck_mm"]
    assert again["max_diameter_mm"] == manual["max_diameter_mm"]


def test_manual_neck_plane_survives_save_and_restore():
    """Save → restore (the «Reanudar» path) must come back with the manual sac."""
    from services.sessions import rehydrate_session, snapshot_session

    client, sid = _session_with_synthetic_tree()
    manual = client.post(f"/api/morphometry/{sid}/neck-plane", json=_NECK_PLANE_BODY).json()

    snapshot_session(sid)
    restored = rehydrate_session(sid)

    after = client.get(f"/api/morphometry/{restored}").json()
    assert after["neck_source"] == "manual"
    assert after["reliable"] is True
    assert after["neck_mm"] == manual["neck_mm"]
    assert after["volume_mm3"] == manual["volume_mm3"]


def test_morphometry_persists_every_field_the_report_reads():
    """The PDF/DICOM-SR read morphometry from session state, not from the API.

    Regression: `surface_area_mm2` and `compactness` were never written, so the
    report silently printed «0.00 mm²» and «0.000» — next to a "1.0 = esfera
    perfecta" reference — while the UI showed the real values.
    """
    from services.report_generator import build_report_data_from_session

    client, sid = _session_with_synthetic_tree()
    api = client.post(f"/api/morphometry/{sid}/neck-plane", json=_NECK_PLANE_BODY).json()

    morpho = build_report_data_from_session(session_id=sid).morphometrics
    for field in (
        "volume_mm3", "surface_area_mm2", "max_diameter_mm", "neck_diameter_mm",
        "dome_height_mm", "dome_to_neck_ratio", "aspect_ratio", "compactness",
    ):
        assert morpho[field] > 0.0, f"el informe leería {field} como 0"

    # …and the numbers must be the ones the clinician saw on screen.
    assert morpho["surface_area_mm2"] == pytest.approx(api["surface_area_mm2"], abs=0.01)
    assert morpho["compactness"] == pytest.approx(api["compactness"], abs=1e-4)
    assert 0.0 <= morpho["compactness"] <= 1.0     # PDF prints it as "1.0 = esfera"


def test_parent_artery_is_exposed_as_the_stent_planner_reads_it():
    """F1-205: el «Diámetro nominal» del stent recto empezaba en 4 mm, el valor
    por defecto del catálogo, con la arteria portadora ya medida. La pantalla
    no tenía la cifra hasta después de desplegar; ahora la morfometría la da,
    la misma que lee el planificador (`morpho.parent_artery_mm`)."""
    from services.sessions import read_state, write_state

    client, sid = _session_with_synthetic_tree()
    api = client.post(f"/api/morphometry/{sid}/neck-plane", json=_NECK_PLANE_BODY).json()
    assert "parent_artery_mm" in api
    raw = read_state(sid, "morpho.parent_artery_mm", "")
    assert api["parent_artery_mm"] == (round(float(raw), 2) if raw else None)

    # Y vuelve con GET /morphometry (reanudar), leída del mismo sitio.
    write_state(sid, "morpho.parent_artery_mm", "4.83")
    from routers.detect import _parent_artery_out
    assert _parent_artery_out(sid) == 4.83
    write_state(sid, "morpho.parent_artery_mm", "")
    assert _parent_artery_out(sid) is None


def test_un_clic_en_la_pared_coloca_desde_el_centro_del_cuello():
    """El clic cae en la pared del vaso: medido así, el clip quedaba corrido un
    radio del cuello (caso 013, 10-12). El plano y las medidas no cambian, y
    reanudar da lo mismo."""
    from services.sessions import read_state

    client, sid = _session_with_synthetic_tree()
    centrado = client.post(f"/api/morphometry/{sid}/neck-plane", json=_NECK_PLANE_BODY).json()
    en_la_pared = {**_NECK_PLANE_BODY, "origin": {"x": 0.0, "y": 3.0, "z": 1.45}}
    pared = client.post(f"/api/morphometry/{sid}/neck-plane", json=en_la_pared).json()

    assert pared["neck_mm"] == pytest.approx(centrado["neck_mm"], rel=0.02)
    assert pared["max_diameter_mm"] == pytest.approx(centrado["max_diameter_mm"], rel=0.02)
    o = [float(read_state(sid, f"morpho.plane_origin_{k}")) for k in "xyz"]
    assert o == pytest.approx([0.0, 3.0, 0.0], abs=0.25)
    assert pared["plane_origin"]["z"] == pytest.approx(0.0, abs=0.25)

    otra_vez = client.get(f"/api/morphometry/{sid}").json()
    assert otra_vez["neck_mm"] == pared["neck_mm"]
    assert otra_vez["max_diameter_mm"] == pared["max_diameter_mm"]
    assert otra_vez["plane_origin"] == pared["plane_origin"]


def test_neck_origin_is_exposed_and_sits_on_the_neck_plane():
    """Device planning needs the neck centre, and must not re-derive it.

    Regression: the API exposed only `centroid` and `principal_axis`, so the
    frontend approximated the neck as centroid − axis·(dome/2). That landed on
    the parent vessel (0 % neck coverage) and collapsed onto the centroid —
    inside the dome — whenever the dome height was not measured.
    """
    from services.sessions import read_state

    client, sid = _session_with_synthetic_tree()

    # Automatic run: still has to publish a neck origin for the planners.
    auto = client.get(f"/api/morphometry/{sid}").json()
    assert auto["neck_origin"] is not None

    manual = client.post(f"/api/morphometry/{sid}/neck-plane", json=_NECK_PLANE_BODY).json()
    no = manual["neck_origin"]
    assert no is not None

    # Same point the perforator analysis uses — one source of truth.
    assert no["x"] == pytest.approx(float(read_state(sid, "morpho.neck_origin_x")), abs=1e-6)
    assert no["y"] == pytest.approx(float(read_state(sid, "morpho.neck_origin_y")), abs=1e-6)
    assert no["z"] == pytest.approx(float(read_state(sid, "morpho.neck_origin_z")), abs=1e-6)

    # The neck plane sits at y = 3 with normal +Y (see _NECK_PLANE_BODY), so a
    # point *on the neck* projects onto the plane, not up inside the dome.
    assert no["y"] == pytest.approx(3.0, abs=1.5), \
        f"el punto de colocación no cae en el plano del cuello: {no}"


def test_morphometry_measures_the_selected_candidate_and_replays_it():
    """La morfometría automática mide el candidato elegido, no siempre cand-001.

    Regresión: en Case 3 la lesión es cand-002 y el panel describía otro sitio.
    """
    from fastapi.testclient import TestClient
    from main import app
    from services.sessions import create_session, read_state, session_subdir, write_state
    from services.segmentation import write_vtp

    sid = create_session()
    meshes = session_subdir(sid, "meshes")
    write_vtp(_sphere(3.0), meshes / "aneurysm_cand_001.vtp")                 # Ø 6 mm
    write_vtp(_sphere(5.0, center=(40.0, 0.0, 0.0)), meshes / "aneurysm_cand_002.vtp")  # Ø 10 mm
    write_state(sid, "detect.n_candidates", "2")
    write_state(sid, "detect.best_vtp_name", "aneurysm_cand_001.vtp")
    client = TestClient(app, raise_server_exceptions=True)

    # Sin parámetro, como antes: el mejor candidato.
    first = client.get(f"/api/morphometry/{sid}").json()
    assert first["candidate_id"] == "cand-001"
    assert first["max_diameter_mm"] == pytest.approx(6.0, abs=0.5)

    chosen = client.get(f"/api/morphometry/{sid}", params={"candidate_id": "cand-002"})
    assert chosen.status_code == 200, chosen.text
    chosen = chosen.json()
    assert chosen["candidate_id"] == "cand-002"
    assert chosen["max_diameter_mm"] == pytest.approx(10.0, abs=0.5)
    assert read_state(sid, "detect.selected_candidate") == "cand-002"

    # Una repetición sin parámetro («Reanudar») mide el mismo sitio.
    replay = client.get(f"/api/morphometry/{sid}").json()
    assert replay["candidate_id"] == "cand-002"
    assert replay["max_diameter_mm"] == pytest.approx(chosen["max_diameter_mm"], abs=1e-6)

    # Ids fuera de rango o mal formados: 422, y el nombre de fichero nunca sale de la entrada.
    for bad in ("cand-003", "cand-000", "../vessel_tree", "cand-2"):
        r = client.get(f"/api/morphometry/{sid}", params={"candidate_id": bad})
        assert r.status_code == 422, (bad, r.text)
    assert read_state(sid, "detect.selected_candidate") == "cand-002"


def _plano_marcado(sid: str, *, de: str | None) -> None:
    """Un plano de cuello marcado a mano, como lo deja POST neck-plane."""
    from services.sessions import write_states
    estado = {"morpho.plane_origin_x": "0", "morpho.plane_origin_y": "0", "morpho.plane_origin_z": "-2",
              "morpho.plane_normal_x": "0", "morpho.plane_normal_y": "0", "morpho.plane_normal_z": "1",
              "morpho.neck_source": "rim", "morpho.rim_points": "1,0,-2;0,1,-2;-1,0,-2",
              "morpho.neck_perimeter_mm": "9.9", "detect.selected_candidate": "cand-001"}
    if de is not None:
        estado["morpho.plane_candidate"] = de
    write_states(sid, estado)


@pytest.mark.parametrize("dueno", ["cand-001", None])          # None: sesión de antes de guardar el dueño
def test_el_plano_de_un_candidato_no_se_repite_en_otro(dueno):
    """BE-1: se marcaba el cuello en cand-001, se elegía cand-002 y GET
    /morphometry reproducía el plano de cand-001 con el nombre de cand-002: el
    PDF describía una lesión con las medidas de otra."""
    from fastapi.testclient import TestClient
    from main import app
    from routers.detect import _read_saved_neck_plane
    from services.sessions import create_session, read_state, session_subdir, write_state
    from services.segmentation import write_vtp

    sid = create_session()
    meshes = session_subdir(sid, "meshes")
    write_vtp(_sphere(3.0), meshes / "aneurysm_cand_001.vtp")
    write_vtp(_sphere(5.0, center=(40.0, 0.0, 0.0)), meshes / "aneurysm_cand_002.vtp")
    write_state(sid, "detect.n_candidates", "2")
    write_state(sid, "detect.best_vtp_name", "aneurysm_cand_001.vtp")
    _plano_marcado(sid, de=dueno)
    client = TestClient(app, raise_server_exceptions=True)

    r = client.get(f"/api/morphometry/{sid}", params={"candidate_id": "cand-002"})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["candidate_id"] == "cand-002"
    assert j["max_diameter_mm"] == pytest.approx(10.0, abs=0.5)
    # El plano, el borde y el perímetro eran de cand-001: no quedan colgados de cand-002.
    assert _read_saved_neck_plane(sid) is None
    assert read_state(sid, "morpho.rim_points", "") == ""
    assert read_state(sid, "morpho.neck_source", "") not in ("manual", "rim")
    assert read_state(sid, "detect.selected_candidate") == "cand-002"


def test_el_plano_de_su_candidato_si_se_repite():
    """La otra cara: «Reanudar» repite la medida marcada del candidato elegido."""
    from fastapi.testclient import TestClient
    from main import app
    from routers.detect import _read_saved_neck_plane
    from services.sessions import create_session, session_subdir, write_state
    from services.segmentation import write_vtp

    sid = create_session()
    meshes = session_subdir(sid, "meshes")
    write_vtp(_sphere(3.0), meshes / "aneurysm_cand_001.vtp")
    write_state(sid, "detect.n_candidates", "1")
    write_state(sid, "detect.best_vtp_name", "aneurysm_cand_001.vtp")
    _plano_marcado(sid, de="cand-001")
    client = TestClient(app, raise_server_exceptions=True)
    assert client.get(f"/api/morphometry/{sid}").status_code == 200
    assert client.get(f"/api/morphometry/{sid}", params={"candidate_id": "cand-001"}).status_code == 200
    # Sin malla vascular el plano no aísla un saco y responde la automática,
    # pero el plano se conserva para volver a marcar (como hasta ahora).
    assert _read_saved_neck_plane(sid) is not None
