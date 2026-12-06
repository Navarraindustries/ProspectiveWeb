"""Clip application as motion: approach the neck, open, close on it.

A placed clip is shown as a finished fact — geometry already sitting on the
neck. Rehearsing the manoeuvre needs the three moments that matter: coming down
the approach corridor with the jaw open, arriving astride the neck, and closing.
This module produces the pieces a viewer needs to play that.

What is derived and what is assumed
-----------------------------------
**Derived from the mesh**, so it holds for any clip and cannot drift from a
constant written here:

- the jaw-opening axis — the one axis with a clean empty corridor down the
  middle of the blades;
- the hinge — the coordinate along the clip where that corridor starts, i.e.
  where the two blades stop being two things;
- which way the jaw points from the hinge.

Measured this way the NAVARRO™ hinge lands at the same place in all six sizes,
which is what a real family does.

**Specified** by the NAVARRO™ designer: the tips never part by more than 10 mm,
because the applier limits the travel. Above that the opening is not a guess at
all. Below it — a short clip that never reaches the ceiling — how far it opens
is still inferred from how commercial clips behave, and `opening_is_specified`
says which case a given clip falls into.

What this is not
----------------
A visualisation of the intended placement, not a simulation. No tissue yields,
no applier is modelled, and nothing here says whether the corridor can actually
be reached with human hands. It shows, in motion, the placement the rest of the
pipeline computed.
"""
from __future__ import annotations

import logging
import math

logger = logging.getLogger(__name__)

# ── Opening mechanics ─────────────────────────────────────────────────────── #
#: Widest the tips ever part, in mm. SPECIFIED by the NAVARRO™ designer — the
#: applier limits the travel, so this is a property of the mechanism and not of
#: the blade in front of it. A 22 mm jaw opens no further than a 10 mm one.
MAX_TIP_OPENING_MM: float = 10.0

#: Below that ceiling, how far a clip opens for a given blade is still inferred:
#: commercial clips part their tips by roughly one blade length. Only the
#: ceiling above is a stated figure, so a short clip's opening remains a guess
#: while a long one's is governed by the specified limit.
OPEN_TIP_RATIO: float = 1.0

#: A blade that swings past this looks like scissors rather than a clip. Kept as
#: a sanity rail; with a 10 mm ceiling it rarely binds.
MAX_BLADE_SWING_DEG: float = 45.0


def opening_is_specified(blade_mm: float) -> bool:
    """True when the ceiling decides the opening, so nothing is being guessed."""
    return blade_mm * OPEN_TIP_RATIO >= MAX_TIP_OPENING_MM

# ── Approach ──────────────────────────────────────────────────────────────── #
#: How far back the clip starts, as a multiple of its own length.
APPROACH_STANDOFF_RATIO: float = 2.2
APPROACH_STANDOFF_MIN_MM: float = 18.0

_GAP_TOL_MM: float = 0.12
_MIN_SIDE_POINTS: int = 8


def _points(poly):
    import numpy as np

    return np.array([poly.GetPoint(i) for i in range(poly.GetNumberOfPoints())])


def jaw_geometry(poly, *, marco_de_diseno: bool = False, hoja_mm: float | None = None) -> dict:
    """Where the blades part, along which axis, and which way the jaw points.

    Read off the mesh rather than declared, because the two clip families do not
    share a layout: the synthetic catalogue clips hinge at one end of the blade
    and the NAVARRO™ exports hinge near the middle of the part. Both, however,
    have exactly one axis with an empty corridor between the blades, and the
    corridor starts at the hinge.

    **`marco_de_diseno`**: the clip honours the design frame —blades along X,
    opening along Y, blade normal along Z— as every catalogue clip does and as
    placement, `clip_alineacion` and `clip_field` already assume. Then the axes
    are not guessed. Guessing them failed on two kinds of piece (measured
    05-12-2026): the short angled ones (75° 7 mm, 90° 7 and 10 mm), whose handle
    rises along +Z further than the blade is long and won the «largest extent»
    test; and the fenestrated ones, whose blades touch all along the jaw, so Y
    has no corridor and Z was taken for the opening. Either way the rehearsal
    opened the blades out of their own plane. The jaw then points to the short
    side of the origin (the jaw is centred on it, body behind), and where the
    blades touch from the very tip (fenestrated), the hinge is `hoja_mm` behind
    the tip. A clip imported by the user does not promise the frame: leave it
    False and it is measured as before.
    """
    import numpy as np

    P = _points(poly)
    if len(P) < 20:
        raise ValueError("La malla del clip es demasiado pequeña para analizarla.")

    if marco_de_diseno:
        return _jaw_en_marco_de_diseno(P, hoja_mm)

    # The long axis first: the clip's own length is simply its largest extent.
    spans = [float(P[:, a].max() - P[:, a].min()) for a in range(3)]
    long_axis = int(np.argmax(spans))

    # The jaw corridor exists only along the BLADES, never through the body where
    # the two halves are one piece. Looking for it across the whole clip made the
    # 7 mm NAVARRO pick the wrong axis — its spring has points on the mid-plane —
    # so the search runs on the distal fifth at each end, and the end that has a
    # corridor is by definition the jaw.
    lo_all, hi_all = P[:, long_axis].min(), P[:, long_axis].max()
    reach = (hi_all - lo_all) * 0.2
    ends = {+1: P[P[:, long_axis] >= hi_all - reach],
            -1: P[P[:, long_axis] <= lo_all + reach]}

    open_axis, jaw_end = None, None
    for direction, band in ends.items():
        if len(band) < _MIN_SIDE_POINTS * 2:
            continue
        for axis in range(3):
            if axis == long_axis:
                continue
            mid = int((np.abs(band[:, axis]) <= _GAP_TOL_MM).sum())
            pos = int((band[:, axis] > _GAP_TOL_MM).sum())
            neg = int((band[:, axis] < -_GAP_TOL_MM).sum())
            if mid == 0 and pos > _MIN_SIDE_POINTS and neg > _MIN_SIDE_POINTS:
                open_axis, jaw_end = axis, direction
                break
        if open_axis is not None:
            break
    if open_axis is None:
        # Blades that touch when closed leave no corridor; take the axis whose
        # mid-plane is emptiest, which is the same axis in practice.
        counts = [int((np.abs(P[:, a]) <= _GAP_TOL_MM).sum()) if a != long_axis else 10**9
                  for a in range(3)]
        open_axis = int(np.argmin(counts))
        jaw_end = +1 if (hi_all - np.median(P[:, long_axis])) > (np.median(P[:, long_axis]) - lo_all) else -1

    lo, hi = float(lo_all), float(hi_all)
    hinge_pos = _bisagra_desde_la_punta(P, long_axis, open_axis, int(jaw_end), lo, hi)
    if hinge_pos is None:
        hinge_pos = float(lo if jaw_end > 0 else hi)
    return _geometria(open_axis, long_axis, hinge_pos, int(jaw_end), lo, hi)


def _bisagra_desde_la_punta(P, long_axis: int, open_axis: int, jaw_end: int,
                            lo: float, hi: float, *, primera: list | None = None) -> float | None:
    """Walk inwards from the tip; the hinge is where the corridor first closes.

    `primera`, if given, receives whether the corridor was already closed at the
    very first populated band — blades that touch from the tip.
    """
    import numpy as np

    step = max(0.25, (hi - lo) / 60.0)
    direction = -jaw_end
    start = hi if jaw_end > 0 else lo
    vistas = 0
    for k in range(1, 61):
        a = start + direction * step * k
        b = a + direction * step
        band = P[(P[:, long_axis] >= min(a, b)) & (P[:, long_axis] < max(a, b))]
        if len(band) < _MIN_SIDE_POINTS:
            continue
        vistas += 1
        if int((np.abs(band[:, open_axis]) <= _GAP_TOL_MM).sum()) > 0:
            if primera is not None:
                primera.append(vistas == 1)
            return float(a)
    return None


def _jaw_en_marco_de_diseno(P, hoja_mm: float | None) -> dict:
    """`jaw_geometry` for a clip that honours the design frame (see there)."""
    lo, hi = float(P[:, 0].min()), float(P[:, 0].max())
    # Same reading as `clip_field.blade_frame`: the longer side from the origin
    # is the body or the hinge bar; the jaw points to the shorter one.
    jaw_end = -1 if hi > -lo else 1
    tip = hi if jaw_end > 0 else lo
    cerrada_en_la_punta: list = []
    hinge_pos = _bisagra_desde_la_punta(P, 0, 1, jaw_end, lo, hi, primera=cerrada_en_la_punta)
    if (hinge_pos is None or (cerrada_en_la_punta and cerrada_en_la_punta[0])) and hoja_mm:
        hinge_pos = tip - jaw_end * float(hoja_mm)
    if hinge_pos is None:
        hinge_pos = float(lo if jaw_end > 0 else hi)
    return _geometria(1, 0, hinge_pos, jaw_end, lo, hi)


def _geometria(open_axis: int, long_axis: int, hinge_pos: float, jaw_dir: int,
               lo: float, hi: float) -> dict:
    tip = hi if jaw_dir > 0 else lo
    return {
        "open_axis": int(open_axis),
        "long_axis": int(long_axis),
        "hinge": float(hinge_pos),
        "jaw_direction": int(jaw_dir),
        "tip": float(tip),
        "lever_mm": abs(float(tip) - float(hinge_pos)),
    }


def tip_opening_mm(blade_mm: float) -> float:
    """How far the tips part at full open, in mm.

    Whatever the blade would suggest, never past the mechanism's own ceiling.
    """
    return min(MAX_TIP_OPENING_MM, max(0.0, blade_mm * OPEN_TIP_RATIO))


def blade_swing_deg(geom: dict, blade_mm: float) -> float:
    """How far each blade turns to reach full opening, in degrees.

    Half the tip separation over the lever arm from the hinge. The geometry is
    exact once the opening is known, so the only uncertainty left is the opening
    itself, and above the ceiling there is none.

    **Arcsine, not arctangent.** The tip does not slide along a line at the end
    of the lever: it rides an arc, so turning by θ carries it `lever·sin θ` to
    the side, not `lever·tan θ`. Solving with the tangent set an angle whose
    TANGENT equalled the half-gap, and since sin θ < tan θ every clip in the
    rehearsal opened short of its own mechanism — measured, 2.0 % on the 22 mm
    jaw up to 6.7 % on the 10 mm one, always in the same direction, never wide.
    Small in millimetres and wrong in the way that matters: the picture showed
    less clearance around the neck than the applier actually gives.
    """
    lever = max(0.5, geom["lever_mm"])
    half_gap = tip_opening_mm(blade_mm) / 2.0
    # A half-gap past the lever has no angle that reaches it; the rail below
    # would clamp it anyway, but asin is undefined there rather than merely
    # large.
    ratio = min(1.0, half_gap / lever)
    return min(MAX_BLADE_SWING_DEG, math.degrees(math.asin(ratio)))


def split_blades(poly, *, marco_de_diseno: bool = False, hoja_mm: float | None = None):
    """Separate a closed clip into (body, blade_positive, blade_negative).

    The cut runs along the jaw corridor, so each blade comes away whole. Each
    half is left open at the cut face — invisible from outside, and harmless
    because this geometry is for display: the collision test keeps using the
    closed solid.
    """
    import vtk

    geom = jaw_geometry(poly, marco_de_diseno=marco_de_diseno, hoja_mm=hoja_mm)
    axis, long_axis = geom["open_axis"], geom["long_axis"]
    hinge, jaw_dir = geom["hinge"], geom["jaw_direction"]

    def _clip(normal, origin, inside_out):
        plane = vtk.vtkPlane()
        plane.SetOrigin(*origin)
        plane.SetNormal(*normal)
        c = vtk.vtkClipPolyData()
        c.SetInputData(poly)
        c.SetClipFunction(plane)
        c.SetInsideOut(inside_out)
        c.Update()
        return c.GetOutput()

    long_n = [0.0, 0.0, 0.0]
    long_n[long_axis] = float(jaw_dir)
    at_hinge = [0.0, 0.0, 0.0]
    at_hinge[long_axis] = hinge

    # Everything behind the hinge is the body and never moves.
    body = _clip(long_n, at_hinge, 1)

    open_n = [0.0, 0.0, 0.0]
    open_n[axis] = 1.0

    def _blade(inside_out):
        half = _clip(open_n, [0.0, 0.0, 0.0], inside_out)
        c = vtk.vtkClipPolyData()
        plane = vtk.vtkPlane()
        plane.SetOrigin(*at_hinge)
        plane.SetNormal(*long_n)
        c.SetInputData(half)
        c.SetClipFunction(plane)
        c.SetInsideOut(0)          # keep the jaw side of the hinge
        c.Update()
        return c.GetOutput()

    return body, _blade(0), _blade(1), geom


def default_approach(
    neck_origin: tuple[float, float, float],
    neck_normal: tuple[float, float, float],
    clip_length_mm: float,
) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """Where the clip comes from when no approach corridor has been marked.

    Along the neck normal, from the side away from the dome. The normal already
    points at the dome, so backing off against it is the one direction that is
    certain to be free of the aneurysm — the surgeon's own corridor may differ,
    which is exactly why marking Entrada/Diana overrides this.
    """
    import numpy as np

    n = np.asarray(neck_normal, dtype=float)
    ln = float(np.linalg.norm(n))
    n = n / ln if ln > 1e-9 else np.array([0.0, 0.0, 1.0])
    standoff = max(APPROACH_STANDOFF_MIN_MM, clip_length_mm * APPROACH_STANDOFF_RATIO)
    o = np.asarray(neck_origin, dtype=float)
    entry = o - n * standoff
    return (float(entry[0]), float(entry[1]), float(entry[2])), (
        float(o[0]), float(o[1]), float(o[2]))
