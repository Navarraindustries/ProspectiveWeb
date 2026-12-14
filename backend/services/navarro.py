"""The NAVARRO™ clip family — the institution's own made-to-order designs.

These are not catalogue clips anyone stocks: they are parametric designs meant to
be manufactured for the case at hand. That changes two things about how the rest
of the system must treat them, and both are encoded here rather than left to the
caller to remember.

What the files are
------------------
`NAVARRO™ - Variantes/` holds each variant twice, and only one export is usable:

- **`.obj` — unusable.** Written in CENTIMETRES (measured ratio 9.996–10.008
  against the STL across all 41 pairs) and, worse, exported without welding
  vertices: the 7 mm clip reads as 14 334 loose triangles with 43 002 boundary
  edges. It is a triangle soup, not a solid, so it cannot be collision-tested.
- **`.stl` — the real thing.** Already in MILLIMETRES, watertight, one piece
  (0 boundary edges, 107.1 mm³ at 7 mm to 186.1 mm³ at 22 mm). No rescaling.

The T1 straight series was redrawn on 14-12-2026 with a double spring
(`NAVARRO_T1_RESORTE X2_<jaw>mm.stl`, 8–20 mm in steps of 2) and replaced the
first drawing (7–22 mm in steps of 3). Its body is a different part — thicker
(X ±2.35), wider (Y ±5.00), 14.42 mm long — and its jaw leaves the body at
z = 1.50 instead of 2.50. So the body and the drawn sizes are per series now
(`body_length_mm`, `stock_jaw_mm`), not one figure for the whole family.

Geometry, measured rather than assumed
--------------------------------------
The first drawing — still T2, T3 and T4 — shares one body (the spring and the
applier grip):

    body envelope   X[-1.80, 1.80]  Y[-4.81, 4.81]  Z[-11.80, 2.50]

and the jaw grows along the axis (sin θ, 0, cos θ), where θ is the angle in the
file name. `total length = jaw + 14.30 mm` holds exactly across the straight
sizes. Where the jaw *starts* along that axis is not a single constant — 2.50 mm
at 0° and 90°, up to 3.95 mm at 15°, because the knee occupies room — so it is
read off each mesh (`jaw_root_offset`) rather than assumed.

The name states the JAW, not the clip: "7mm" is 7 mm of useful grip, on a clip
21.30 mm long overall. That distinction is the whole reason this module exists —
measuring the bounding box and calling it the blade would record 21.30 mm for a
clip that grips 7 mm, and the selector would reject the very clip that fits.

Why resizing the jaw is legitimate
----------------------------------
The jaw tapers (≈4.3 mm at the root to ≈1.7 mm at the tip). Sampling the taper
at ten stations along each size and normalising by jaw length, the profiles agree
to within ~0.05 mm across the 10/13/16/19/22 mm sizes — the designs are the same
shape stretched, not six separately drawn parts. So scaling the jaw region along
its own axis reproduces the family's own design language instead of inventing a
shape. `resize_jaw` does exactly that, and nothing else: the body, the spring and
every cross-section perpendicular to the jaw axis are untouched, which is what
keeps whatever closing force the spring ends up having.

A stretched mesh is a faithful preview for display and collision testing. It is
NOT the manufacturing master — that comes from the parametric CAD, and
`resize_jaw` says so in what it returns.
"""
from __future__ import annotations

import functools
import logging
import math
import os
import re
import time
from dataclasses import dataclass
from pathlib import Path

from services.numero import cifra

logger = logging.getLogger(__name__)

#: Default location of the design library, beside the backend.
DEFAULT_ROOT = Path(__file__).resolve().parents[2] / "NAVARRO™ - Variantes"


def library_root() -> Path:
    """Where the designs live. Read per call, not frozen at import.

    Two reasons: a test can point at an empty directory to exercise "no family
    installed" whatever this machine happens to have, and moving the folder does
    not need a server restart.
    """
    return Path(os.environ.get("NAVARRO_ROOT", "") or DEFAULT_ROOT)

MANUFACTURER = "NAVARRO™"

# ── Measured constants ─────────────────────────────────────────────────────── #

#: Length of the fixed body (spring + grip) of the first drawing: constant
#: across every T2, T3 and T4 design.
BODY_LENGTH_MM: float = 14.30
#: The redrawn T1 (double spring, 14-12-2026): the same measure, constant across
#: its seven sizes (14.41–14.42 mm).
BODY_LENGTH_T1_MM: float = 14.42
#: Where the jaw leaves the body on a straight clip, measured along its axis.
#: The bent variants sit further out (2.50 mm at 0° and 90°, up to 3.95 mm at
#: 15°, because the knee takes up room), and the offset is constant per angle but
#: not across angles — so `jaw_root_offset` derives it from the mesh instead of
#: assuming this value. Kept as the documented straight-clip figure.
JAW_ROOT_Z_MM: float = 2.50
#: Body envelope of the first drawing (T2–T4). The redrawn T1 measures
#: X ±2.35, Y ±5.00, Z down to -12.92.
BODY_X = (-1.80, 1.80)
BODY_Z_MIN = -11.80

#: Jaw lengths that exist as drawn CAD in the first drawing (T2, T3, T4).
#: Anything else is a stretch of these. Ask `stock_jaw_mm(shape)` rather than
#: reading this: the straight series has its own sizes.
STOCK_JAW_MM: tuple[int, ...] = (7, 10, 13, 16, 19, 22)
#: The redrawn T1 (double spring, 14-12-2026).
STOCK_JAW_T1_MM: tuple[int, ...] = (8, 10, 12, 14, 16, 18, 20)

# ── Closing force ──────────────────────────────────────────────────────────── #
# Not characterised yet: the manufacturer has given a design band, not a value.
# It travels as a band on purpose — collapsing it to a midpoint would let the
# selector report a precision the part does not have. The spring is identical
# across all 42 variants, so when the real figure arrives it is ONE number for
# the whole family, set here.
CLOSING_FORCE_MIN_G: float = 120.0
CLOSING_FORCE_MAX_G: float = 200.0
FORCE_IS_PROVISIONAL: bool = True


def force_statement(target_g: float) -> dict:
    """La única manera de decir la fuerza de cierre de una pieza de la familia.

    La misma pieza salía con tres cifras: 120 g «Óptima» en el mapa de calor (el
    mínimo de la banda), 125 g en Fabricación (el centro de la ventana del
    cuello) y 120–200 g en el pedido (la banda). Quien las leía no sabía cuál era
    la fuerza de la pieza (F1-202, F1-213). Ahora hay UNA cifra —el objetivo,
    llevado dentro de la banda de diseño, que es todo lo que la familia promete—
    y su banda, y la tarjeta, la ficha, el dossier y el pedido salen de aquí.
    """
    lo, hi = CLOSING_FORCE_MIN_G, CLOSING_FORCE_MAX_G
    t = float(min(max(float(target_g), lo), hi))
    tail = " (sin caracterizar; se mide en la pieza)" if FORCE_IS_PROVISIONAL else ""
    return {
        "target_g": t,
        "band_g": [lo, hi],
        "provisional": FORCE_IS_PROVISIONAL,
        "text": f"Fuerza objetivo {t:.0f} g dentro de la banda de diseño {lo:.0f}–{hi:.0f} g{tail}",
        # La forma corta de las filas: la misma cadena que `forceWithBand` del
        # frontend, para que la ficha, la tarjeta y el dossier se lean iguales.
        "short": f"{t:.0f} g · banda {lo:.0f}–{hi:.0f} g",
    }


#: The four drawn series and what each one is.
STRAIGHT, CURVED, ANGLED, FENESTRATED = "straight", "curved", "angled", "fenestrated"


def stock_jaw_mm(shape: str = STRAIGHT) -> tuple[int, ...]:
    """The drawn jaw sizes of the series that carries `shape`.

    One list for the whole family stopped being true when T1 was redrawn: a
    straight 13 mm is now a stretch, a straight 12 mm is drawn, and the curved
    series still draws 13 and not 12. Asking by shape is what keeps «talla
    dibujada» honest in the order, the report and the custom-jaw offer.
    """
    return STOCK_JAW_T1_MM if shape == STRAIGHT else STOCK_JAW_MM


def stock_steps_label(shape: str = STRAIGHT) -> str:
    """«8–20 mm en pasos de 2», for the notes that explain a stretched jaw."""
    sizes = stock_jaw_mm(shape)
    step = sizes[1] - sizes[0] if len(sizes) > 1 else 0
    return f"{min(sizes)}–{max(sizes)} mm en pasos de {step}"


def drawn_jaw_range_mm() -> tuple[float, float]:
    """The shortest and longest jaw drawn in ANY series.

    What an order is checked against before anything is stretched: beyond this
    no series has a drawing to stretch from.
    """
    every = STOCK_JAW_MM + STOCK_JAW_T1_MM
    return float(min(every)), float(max(every))


def body_length_for(series: str) -> float:
    """Measured body length (spring + grip) of a series."""
    return BODY_LENGTH_T1_MM if series.upper() == "T1" else BODY_LENGTH_MM

#: Window diameters drawn for the fenestrated series, in millimetres.
STOCK_WINDOW_MM: tuple[int, ...] = (3, 5, 7)

#: The jaw of a curved clip runs along an ARC, so nothing that assumes a
#: straight axis applies to it — not the root offset, and not the stretch. It is
#: offered in its six drawn sizes only; see `can_resize`.
CURVED_IS_DRAWN_ONLY = True


def shape_label(shape: str, angle_deg: float = 0.0, window_mm: float = 0.0) -> str:
    """How a piece of this family is named, from the three things that name it.

    The rule was written out five times — here, in the order dossier, in the
    order form, in the orders register and in the custom-jaw offer — and the
    copies drifted exactly where it matters: the ones that only had an angle to
    hand called a curved clip and a fenestrated clip «Recto», because a bend of
    zero is all a straight clip and a curved clip have in common.
    """
    if shape == CURVED:
        return "Curvo"
    if shape == FENESTRATED:
        return f"Fenestrado ventana {window_mm:.0f} mm"
    if angle_deg > 0:
        return f"Angulado {angle_deg:.0f}°"
    return "Recto"


@dataclass(frozen=True)
class NavarroVariant:
    """One drawn design: a series, its shape, a bend angle and a jaw length."""
    series: str            # "T1" | "T2" | "T3" | "T4"
    angle_deg: float       # 0 except T3: 15/30/45/60/75/90
    jaw_mm: int
    path: Path
    #: straight | curved | angled | fenestrated. Derived from the series, not
    #: from the angle: a 0° fenestrated is not a straight clip.
    shape: str = STRAIGHT
    #: Inner window diameter, fenestrated only. 0 for every other series.
    window_mm: int = 0

    @property
    def shape_label(self) -> str:
        return shape_label(self.shape, self.angle_deg, self.window_mm)

    @property
    def name(self) -> str:
        return f"NAVARRO™ {self.series} {self.shape_label} {self.jaw_mm} mm"

    @property
    def total_length_mm(self) -> float:
        """Developed length along the centreline — body plus jaw, unrolled.

        Not the end-to-end extent: a curved clip measures 19.50 mm across its
        bounding box for a developed 21.30, because the jaw bends away instead
        of running on. Developed length is the one that is the same question for
        all four series, so it is the one this reports.

        The window lengthens the piece for real: measured across all 18
        fenestrated exports the tip sits at `jaw + window + 4.50` against
        `jaw + 2.50` for a straight clip, so the window costs `window + 2.00`.
        """
        if self.shape == FENESTRATED:
            return self.jaw_mm + self.body_length_mm + self.window_mm + 2.0
        return self.jaw_mm + self.body_length_mm

    @property
    def body_length_mm(self) -> float:
        """The body this design is drawn on: the redrawn T1 has its own."""
        return body_length_for(self.series)

    @property
    def can_resize(self) -> bool:
        """Whether a jaw length other than the drawn one may be machined from this.

        Straight, angled and fenestrated jaws run in a straight line, and the
        taper profile is the same shape across the drawn sizes (~0.05 mm), so
        stretching along that line reproduces the family's own design language.
        A curved jaw does not: stretching an arc along a straight axis changes
        its curvature into something nobody drew.
        """
        return self.shape != CURVED

    @property
    def jaw_axis(self) -> tuple[float, float, float]:
        """Unit vector the jaw runs along, in the file's own frame.

        Meaningless for the curved series, which is why `can_resize` is false
        there and the centring reads the arc off the mesh instead.
        """
        t = math.radians(self.angle_deg)
        return (math.sin(t), 0.0, math.cos(t))


#: `T1 — Straight (7mm)` · `T2 — Curved(7mm)` (no space, as exported) ·
#: `T3 — Angled 45° (7mm)` · `T4 — Fenestrated (7x3mm)` = jaw × window.
_NAME_RE = re.compile(
    r"(T\d)\s*—\s*(Straight|Curved|Angled|Fenestrated)"
    r"(?:\s*(\d+)\s*°)?"
    r"\s*\(\s*(\d+)\s*(?:[x×]\s*(\d+)\s*)?mm\s*\)",
    re.I,
)
#: The redrawn T1, named as the designer exports it:
#: `NAVARRO_T1_RESORTE X2_8mm`. Only the straight series is drawn this way so
#: far; a series that needs an angle or a window in its name is not read from
#: this pattern until one arrives and its name can be checked.
_NAME_V2_RE = re.compile(r"NAVARRO_(T1)_RESORTE\s*X2_(\d+)\s*mm", re.I)

_KIND_SHAPE = {"straight": STRAIGHT, "curved": CURVED,
               "angled": ANGLED, "fenestrated": FENESTRATED}


def _parse(path: Path) -> NavarroVariant | None:
    v2 = _NAME_V2_RE.search(path.name)
    if v2:
        series, jaw = v2.groups()
        return NavarroVariant(series=series.upper(), angle_deg=0.0,
                              jaw_mm=int(jaw), path=path, shape=STRAIGHT)
    m = _NAME_RE.search(path.name)
    if not m:
        return None
    series, kind, angle, jaw, window = m.groups()
    shape = _KIND_SHAPE[kind.lower()]
    return NavarroVariant(
        series=series.upper(),
        angle_deg=float(angle) if angle else 0.0,
        jaw_mm=int(jaw),
        path=path,
        shape=shape,
        window_mm=int(window) if (window and shape == FENESTRATED) else 0,
    )


# Selecting one clip walks this catalogue several times, and the family only
# grows as the curved and fenestrated series arrive. So the listing is cached —
# but the disk is re-checked at most once every REVALIDATE_SEC, because a naive
# "invalidate on newest mtime" cache measured SLOWER than no cache at all:
# stat-ing every file to decide whether to reuse the list costs more than
# rebuilding it. A short window keeps repeated calls free while still honouring
# the promise that dropping a file into the folder is enough.
REVALIDATE_SEC: float = 5.0
_CACHE: dict[str, tuple[float, list["NavarroVariant"]]] = {}


def clear_cache() -> None:
    """Forget the cached listing. For tests, and after adding designs by hand."""
    _CACHE.clear()


def list_variants(root: Path | None = None) -> list[NavarroVariant]:
    """Every drawn design, from the STL exports only (see the module docstring)."""
    base = Path(root) if root is not None else library_root()
    if not base.is_dir():
        return []
    key = str(base)
    hit = _CACHE.get(key)
    if hit is not None and (time.monotonic() - hit[0]) < REVALIDATE_SEC:
        return hit[1]
    out: list[NavarroVariant] = []
    seen: set[tuple[str, str, float, int, int]] = set()
    for p in sorted(base.rglob("*.stl")):
        v = _parse(p)
        if v is None:
            logger.warning("NAVARRO: unrecognised file name, skipped: %s", p.name)
            continue
        # The window is part of the identity: a 10×3 and a 10×5 fenestrated are
        # different pieces, and a signature without it would drop one of them.
        sig = (v.series, v.shape, v.angle_deg, v.jaw_mm, v.window_mm)
        if sig in seen:            # the same design is exported under two folders
            continue
        seen.add(sig)
        out.append(v)
    out = sorted(out, key=lambda v: (v.series, v.angle_deg, v.jaw_mm, v.window_mm))
    _CACHE[key] = (time.monotonic(), out)
    return out


def available_angles(root: Path | None = None) -> list[float]:
    return sorted({v.angle_deg for v in list_variants(root)})


def _implied_shape(angle_deg: float, shape: str | None) -> str:
    """The series a caller meant when it named only a bend.

    Defaulting to straight would silently drop the angle: `build_jaw(45, 7)`
    came back with a T1 recto, an entirely different piece under the number the
    caller asked for. A bend means the angled series unless told otherwise.
    """
    if shape is not None:
        return shape
    return ANGLED if angle_deg > 0 else STRAIGHT


def nearest_variant(angle_deg: float, jaw_mm: float,
                    root: Path | None = None, shape: str | None = None,
                    window_mm: float = 0.0) -> NavarroVariant | None:
    """The drawn design closest to what was asked for, within the SHAPE asked for.

    Shape is not negotiable and never traded away: a fenestrated case answered
    with the nearest straight clip is a different operation, and that
    substitution is exactly what used to happen when the search ranked only on
    angle and jaw. Within one shape, the bend wins over the jaw length — the
    bend is a different part, the jaw is the dimension the family varies — and
    for the fenestrated series the window is compared before the jaw, for the
    same reason: the window is the branch it has to spare.
    """
    want = _implied_shape(angle_deg, shape)
    pool = [v for v in list_variants(root) if v.shape == want]
    if not pool:
        return None
    if want == FENESTRATED:
        return min(pool, key=lambda v: (abs(v.window_mm - window_mm),
                                        abs(v.jaw_mm - jaw_mm)))
    return min(pool, key=lambda v: (abs(v.angle_deg - angle_deg),
                                    abs(v.jaw_mm - jaw_mm)))


# ── Geometry ───────────────────────────────────────────────────────────────── #

@functools.lru_cache(maxsize=256)
def _stl_leido(ruta: str, _mtime: float):
    """Un STL leído una vez por versión del fichero (la fecha va en la clave).
    Leer y parsear el mismo diseño una y otra vez era buena parte del tiempo
    de la selección de clips y de la batería de tests."""
    import vtk

    reader = vtk.vtkSTLReader()
    reader.SetFileName(ruta)
    reader.Update()
    return reader.GetOutput()


def load_mesh(variant: NavarroVariant):
    """Read one design's STL. Raises if the file is gone or unreadable.

    Devuelve una copia: quien la reciba puede transformarla sin tocar la de la
    caché."""
    import vtk

    try:
        leido = _stl_leido(str(variant.path), variant.path.stat().st_mtime)
    except OSError as exc:
        raise ValueError(f"No se pudo leer la geometría de {variant.path.name}") from exc
    if leido is None or leido.GetNumberOfPoints() == 0:
        raise ValueError(f"No se pudo leer la geometría de {variant.path.name}")
    poly = vtk.vtkPolyData()
    poly.DeepCopy(leido)
    return poly


def jaw_root_offset(poly, jaw_mm: float, angle_deg: float) -> float:
    """Distance along the jaw axis from the origin to where the jaw begins.

    Derived, not assumed: the tip sits at `offset + jaw`, so the offset is the
    farthest projection minus the jaw the design is named for. Measured this way
    it comes out constant for a given bend (identical at 7 mm and 22 mm) and
    different between bends — 2.50 mm straight, 3.95 mm at 15° — which is the
    knee taking up room. Reading it off the mesh means a redrawn CAD cannot
    silently invalidate a constant sitting in this file.
    """
    t = math.radians(angle_deg)
    ax = (math.sin(t), 0.0, math.cos(t))
    pts = poly.GetPoints()
    best = -1e30
    for i in range(pts.GetNumberOfPoints()):
        x, _y, z = pts.GetPoint(i)
        proj = x * ax[0] + z * ax[2]
        if proj > best:
            best = proj
    return best - float(jaw_mm)


def resize_jaw(poly, from_jaw_mm: float, to_jaw_mm: float, angle_deg: float):
    """Stretch ONLY the jaw, along its own axis, leaving the body untouched.

    A point's offset along the jaw axis from the root plane is scaled by
    `to/from`; everything at or behind the root, and every dimension across the
    axis, is left exactly as drawn. That preserves the spring — and so whatever
    closing force it has — which a uniform scale would not: scaling the whole
    clip by 1.5 also makes the spring 1.5x, and its force is no longer the
    family's.

    Returns a new polydata. The caller is responsible for telling the user this
    is a preview, not the manufacturing master.
    """
    import vtk

    if from_jaw_mm <= 0 or to_jaw_mm <= 0:
        raise ValueError("Las longitudes de mordaza deben ser positivas.")
    k = float(to_jaw_mm) / float(from_jaw_mm)
    out = vtk.vtkPolyData()
    out.DeepCopy(poly)
    if abs(k - 1.0) < 1e-9:
        return out

    t = math.radians(angle_deg)
    ax = (math.sin(t), 0.0, math.cos(t))
    # Where the jaw starts, read off this very mesh (see jaw_root_offset).
    d0 = jaw_root_offset(poly, from_jaw_mm, angle_deg)

    points = out.GetPoints()
    for i in range(points.GetNumberOfPoints()):
        x, y, z = points.GetPoint(i)
        s = x * ax[0] + z * ax[2] - d0
        if s <= 0.0:
            continue                       # body side of the root plane: untouched
        grow = s * (k - 1.0)
        points.SetPoint(i, x + ax[0] * grow, y, z + ax[2] * grow)
    points.Modified()
    out.Modified()
    return out


def _jaw_axis_and_midpoint(poly, jaw_mm: float, angle_deg: float,
                           shape: str) -> tuple[tuple[float, float, float],
                                                tuple[float, float, float]]:
    """Where the jaw runs and where its middle is, both in the file's own frame.

    Two numbers, one per shape, and everything downstream is the same for all
    four: rotate that direction into the neck plane, then slide that midpoint
    onto the origin.
    """
    if shape == CURVED:
        mid = _curved_jaw_midpoint(poly)
        root = _curved_jaw_root(poly)
        dx, dz = mid[0] - root[0], mid[2] - root[2]
        n = math.hypot(dx, dz)
        if n < 1e-6:                       # degenerate: fall back to the shaft
            return (0.0, 0.0, 1.0), mid
        return (dx / n, 0.0, dz / n), mid

    theta = math.radians(angle_deg)
    axis = (math.sin(theta), 0.0, math.cos(theta))
    return axis, _jaw_centroid(poly, jaw_mm, axis)


def _jaw_centroid(poly, jaw_mm: float,
                  axis: tuple[float, float, float]) -> tuple[float, float, float]:
    """Middle of the jaw, measured on the mesh rather than assumed.

    Taking a point `root + jaw/2` ALONG the axis from the file origin assumes the
    jaw's centreline passes through that origin. It does for a straight clip and
    it does not for a bent one: the knee lifts the jaw sideways, so the jaw of a
    90° design runs 2.69 mm off the origin's plane. Centring on that ray left the
    blades in a plane PARALLEL to the neck — right orientation, wrong height,
    and the neck coverage came out 64 % for a 13 mm jaw on a 6 mm neck.

    The centroid of the points that actually belong to the jaw has no such
    assumption in it.
    """
    pts = poly.GetPoints()
    n = pts.GetNumberOfPoints()
    proj = [pts.GetPoint(i)[0] * axis[0] + pts.GetPoint(i)[2] * axis[2] for i in range(n)]
    tip = max(proj)
    root = tip - float(jaw_mm)
    sx = sy = sz = 0.0
    k = 0
    for i in range(n):
        if proj[i] >= root:
            x, y, z = pts.GetPoint(i)
            sx += x; sy += y; sz += z; k += 1
    half = root + float(jaw_mm) / 2.0
    if k == 0:
        return (half * axis[0], 0.0, half * axis[2])

    # Two different questions, and only one of them is answered by measuring.
    #
    # ALONG the axis the middle is `root + jaw/2` by definition, and it has to
    # be: the centroid is biased toward the root, because the jaw is tapered and
    # the blades flare where they meet the hinge, so more points sit at the back.
    # Using it put the tip 1.92 mm out instead of 3.50 for a 7 mm jaw — half the
    # grip stopped being half the grip.
    #
    # ACROSS the axis, though, nothing can be assumed: the knee lifts a bent jaw
    # off the origin's plane, and that offset is only knowable by looking. So the
    # measured centroid contributes its perpendicular part, and nothing else.
    cx, cy, cz = sx / k, 0.0, sz / k
    along = cx * axis[0] + cz * axis[2]
    perp = (cx - along * axis[0], cy, cz - along * axis[2])
    return (half * axis[0] + perp[0], perp[1], half * axis[2] + perp[2])


def _curved_jaw_root(poly) -> tuple[float, float, float]:
    """Centre of the curved jaw where it leaves the body."""
    pts = poly.GetPoints()
    band = []
    for i in range(pts.GetNumberOfPoints()):
        x, _y, z = pts.GetPoint(i)
        if abs(z - JAW_ROOT_Z_MM) <= 0.35:
            band.append((x, z))
    if not band:
        return (0.0, 0.0, JAW_ROOT_Z_MM)
    return (sum(b[0] for b in band) / len(band), 0.0,
            sum(b[1] for b in band) / len(band))


def _curved_jaw_midpoint(poly) -> tuple[float, float, float]:
    """Middle of a curved jaw, measured on the mesh.

    The body is identical across the whole family, so everything above
    `JAW_ROOT_Z_MM` is jaw. Its centre at the root and its centre at the tip
    give the chord; the midpoint of that chord is where the neck belongs. For
    the shallow arcs this family draws the chord midpoint sits within a few
    tenths of the arc midpoint, and unlike the arc it needs no assumption about
    the curve's shape.
    """
    pts = poly.GetPoints()
    n = pts.GetNumberOfPoints()
    root_band: list[tuple[float, float, float]] = []
    tip_band: list[tuple[float, float, float]] = []
    z_top = max(pts.GetPoint(i)[2] for i in range(n))
    for i in range(n):
        x, y, z = pts.GetPoint(i)
        if abs(z - JAW_ROOT_Z_MM) <= 0.35:
            root_band.append((x, y, z))
        if z >= z_top - 0.35:
            tip_band.append((x, y, z))
    if not root_band or not tip_band:
        return (0.0, 0.0, JAW_ROOT_Z_MM)

    def mean(band):
        k = len(band)
        return (sum(b[0] for b in band) / k, 0.0, sum(b[2] for b in band) / k)

    r, t = mean(root_band), mean(tip_band)
    return ((r[0] + t[0]) / 2.0, 0.0, (r[2] + t[2]) / 2.0)


def to_device_frame(poly, jaw_mm: float, angle_deg: float,
                    shape: str = STRAIGHT):
    """Put a NAVARRO mesh in the app's device frame: rotated AND centred on its jaw.

    Two separate disagreements with the app's convention, and both placed the
    clip wrong.

    **Orientation.** `pose_transform` aligns a device's local +Z to the neck
    normal, and `make_clip_shaped` is drawn for that: blade length along +X, jaw
    opening along +Y, blade DEPTH along +Z, so the blade lies in the neck plane
    and spans it — which is what clipping a neck means. The NAVARRO exports use
    +Z for the clip's long axis instead, so posed as-is the jaw pointed straight
    up the neck normal, into the dome: the 10 mm clip reached +12.5 mm along the
    normal while the synthetic Yasargil of the same size stayed within ±0.5 mm.
    A -90° turn about Y reconciles them — the file's X (blade depth, ±1.80 mm)
    becomes +Z, its Z (the jaw axis) lies in the plane, its Y (the jaw opening)
    stays in the plane.

    **Origin.** Rotating was not enough. `pose_transform` puts the mesh's LOCAL
    ORIGIN on the neck, and the synthetic clips are drawn with the jaw straddling
    that origin (a 7 mm blade spans -3.75..+3.54 mm). The NAVARRO origin is not
    in the jaw at all: for the 7 mm straight design the jaw runs -9.50..-2.50 mm
    and the 14.30 mm body runs the other way to +11.80 mm. So the neck landed at
    the HINGE, with the whole jaw hanging off to one side and the body crossing
    the aneurysm — visible on screen as a clip whose blades never meet the neck
    they are supposed to close.

    Shifting by `jaw_root + jaw/2` along the jaw axis puts the MIDDLE OF THE
    USEFUL GRIP on the origin, which is where the neck belongs: the blades then
    close on the neck with half the grip either side. The shift is measured off
    this mesh (`jaw_root_offset`) rather than assumed, so a redrawn CAD cannot
    silently invalidate it, and it follows the bend — the knee at 15° pushes the
    root from 2.50 mm to 3.95 mm.

    Applied after any resizing, because `resize_jaw` and `jaw_root_offset` both
    reason in the file's own frame.
    """
    import vtk

    axis, shift = _jaw_axis_and_midpoint(poly, jaw_mm, angle_deg, shape)

    # Turn the JAW into the neck plane, not the shaft. A flat -90° put the
    # file's long axis in the plane, which is the shaft — so a bent clip came
    # out with its blades lifted out of the plane by exactly its bend: 50 % of
    # the jaw length off-plane at 60°, two thirds at 90°. On screen the blades
    # hovered beside the aneurysm instead of straddling the neck.
    #
    # What an angled clip IS, is blades at an angle to the shaft: the blades lie
    # on the neck and the shaft comes in angled, clear of the corridor. So the
    # rotation follows the JAW direction — φ is where the jaw points in the
    # file's frame, and -90° - φ lands it on the device's X, inside the plane,
    # for all four shapes at once. Straight clips have φ = 0 and are unchanged.
    phi = math.degrees(math.atan2(axis[0], axis[2]))

    t = vtk.vtkTransform()
    # PreMultiply (VTK default): the LAST call is applied to a point FIRST, so
    # the translation happens in the file's own frame and the rotation after it.
    t.RotateY(-90.0 - phi)
    t.Translate(-shift[0], -shift[1], -shift[2])

    f = vtk.vtkTransformPolyDataFilter()
    f.SetInputData(poly)
    f.SetTransform(t)
    f.Update()
    return f.GetOutput()


def build_jaw(angle_deg: float, jaw_mm: float, root: Path | None = None,
              shape: str | None = None, window_mm: float = 0.0):
    """Geometry for a jaw length, drawn or stretched, in the shape asked for.

    Returns `(polydata, source_variant, exact)`. `exact` is True when the design
    exists as drawn CAD and nothing was stretched.

    A curved jaw is never stretched: `can_resize` is false for that series, so
    the nearest DRAWN size is returned and `exact` reports honestly whether that
    is the size that was asked for. Silently returning a stretched arc under the
    requested label would be a piece nobody drew wearing a number somebody
    trusted.
    """
    src = nearest_variant(angle_deg, jaw_mm, root, shape=shape, window_mm=window_mm)
    if src is None:
        raise FileNotFoundError(
            f"La biblioteca NAVARRO™ no tiene la serie «{shape}» en este servidor "
            f"({library_root()})."
        )
    mesh = load_mesh(src)
    same_jaw = abs(src.jaw_mm - jaw_mm) < 1e-6
    same_bend = abs(src.angle_deg - angle_deg) < 1e-6
    exact = same_jaw and same_bend
    if not exact and src.can_resize:
        mesh = resize_jaw(mesh, src.jaw_mm, jaw_mm, src.angle_deg)
    elif not exact:
        # Curved: fall back to the drawn size rather than deform the arc. `exact`
        # stays False — the caller asked for a size this series does not have,
        # and saying otherwise would put a number on a piece that is not it.
        jaw_mm = float(src.jaw_mm)
    return to_device_frame(mesh, jaw_mm, src.angle_deg, src.shape), src, exact


# ── Feeding the selector ───────────────────────────────────────────────────── #

def _shape_for(angle_deg: float, shape: str = STRAIGHT):
    """Map a drawn design onto the selector's shape vocabulary.

    The SERIES decides, not the angle: a fenestrated clip is drawn at 0° and is
    emphatically not a straight clip — reading the angle alone is what let a
    fenestrated case be answered with a straight piece. Only within the angled
    series does the bend pick between the two angled classes, because the
    selector knows three straight-ish classes and the family bends in 15° steps.
    The real angle travels separately in the spec, and it is the real angle that
    gets manufactured.
    """
    from services.clips import ClipShape

    if shape == CURVED:
        return ClipShape.CURVED
    if shape == FENESTRATED:
        return ClipShape.FENESTRATED
    if angle_deg <= 7.5:
        return ClipShape.STRAIGHT
    if angle_deg <= 52.5:
        return ClipShape.ANGLED_45
    return ClipShape.ANGLED


def navarro_shape_for(clip_shape) -> str:
    """The drawn series that answers a `ClipShape` the selector asked for.

    The inverse of `_shape_for`. Both angled classes come from the same T3
    series — the bend that separates them travels as a number, not as a series.
    """
    from services.clips import ClipShape

    if clip_shape == ClipShape.CURVED:
        return CURVED
    if clip_shape == ClipShape.FENESTRATED:
        return FENESTRATED
    if clip_shape in (ClipShape.ANGLED, ClipShape.ANGLED_45, ClipShape.BAYONET):
        # The family draws no bayonet, and the fall-through used to answer one
        # with STRAIGHT — the worst of the four. A bayonet exists to carry the
        # shaft out of the line of sight in a deep field, which is precisely what
        # a straight clip does not do and an angled one does. Nearest answer, not
        # nearest alphabetically. Whoever asks has to SAY they substituted.
        return ANGLED
    return STRAIGHT


#: Prefix marking an id this module owns.
ID_PREFIX = "navarro"


#: Which series carries which shape. The id records the series, so the shape
#: comes back with it and nothing has to be inferred from a bend angle.
SERIES_SHAPE = {"T1": STRAIGHT, "T2": CURVED, "T3": ANGLED, "T4": FENESTRATED}


def clip_id(series: str, angle_deg: float, jaw_mm: float,
            window_mm: float = 0.0) -> str:
    """`navarro:t1:0:7.0`, or `navarro:t4:0:7.0:3.0` for a fenestrated one.

    The window is a fifth field rather than a change of format, so ids already
    written into signed orders keep parsing.
    """
    base = f"{ID_PREFIX}:{series.lower()}:{angle_deg:.0f}:{jaw_mm:.1f}"
    return f"{base}:{window_mm:.1f}" if window_mm > 0 else base


def parse_clip_id(cid: str) -> tuple[str, float, float, float] | None:
    """`(series, angle, jaw, window)`. None when the id is not one of ours."""
    parts = (cid or "").split(":")
    if len(parts) not in (4, 5) or parts[0] != ID_PREFIX:
        return None
    try:
        return (parts[1].upper(), float(parts[2]), float(parts[3]),
                float(parts[4]) if len(parts) == 5 else 0.0)
    except ValueError:
        return None


def shape_of_id(cid: str) -> str:
    """The drawn shape an id names, or straight when it says nothing."""
    parsed = parse_clip_id(cid)
    return SERIES_SHAPE.get(parsed[0], STRAIGHT) if parsed else STRAIGHT


def mesh_for_id(cid: str):
    """The real geometry behind a NAVARRO id, drawn or stretched to size."""
    parsed = parse_clip_id(cid)
    if parsed is None:
        raise ValueError(f"'{cid}' no es un identificador NAVARRO™")
    series, angle, jaw, window = parsed
    mesh, _src, _exact = build_jaw(angle, jaw,
                                   shape=SERIES_SHAPE.get(series, STRAIGHT),
                                   window_mm=window)
    return mesh


def spec_for_id(cid: str):
    """The `ClipSpec` behind ANY NAVARRO id, drawn or stretched. None if not ours.

    The catalogue lists the drawn sizes only, so a stretched jaw placed in the
    plan (`navarro:t1:0:13.0` once T1 was redrawn in even sizes) had no spec, and
    the pressure field came back with no criteria at all for a piece the
    selector itself had offered.
    """
    parsed = parse_clip_id(cid)
    if parsed is None:
        return None
    series, angle, jaw, window = parsed
    src = nearest_variant(angle, jaw, shape=SERIES_SHAPE.get(series, STRAIGHT),
                          window_mm=window)
    if src is None:
        return None
    if not src.can_resize:
        return to_spec(src)
    return to_spec(src, jaw)


def to_spec(variant: NavarroVariant, jaw_mm: float | None = None):
    """A `ClipSpec` the selector can score.

    `blade_length_mm` is the JAW — the useful grip that has to span the neck —
    never the overall length. Width and height come from the drawn cross-section
    at the jaw root; the spring length is the measured body.
    """
    from services.clips import ClipSpec

    jaw = float(jaw_mm if jaw_mm is not None else variant.jaw_mm)
    custom = jaw_mm is not None and abs(jaw - variant.jaw_mm) > 1e-6
    shape = _shape_for(variant.angle_deg, variant.shape)
    label = (f"NAVARRO™ {variant.series} {variant.shape_label} {cifra(jaw)} mm"
             + (" (a medida)" if custom else ""))
    return ClipSpec(
        # Structured, so the placement endpoint can rebuild the real geometry
        # from the id alone instead of guessing from a slugged display name.
        clip_id=clip_id(variant.series, variant.angle_deg, jaw, variant.window_mm),
        name=label,
        shape=shape,
        blade_length_mm=jaw,
        # Measured across the jaw at its root: 2.37 mm thick, 4.4 mm deep.
        blade_width_mm=2.37,
        blade_height_mm=4.40,
        spring_length_mm=variant.body_length_mm,
        closing_force_g=CLOSING_FORCE_MIN_G,
        manufacturer=MANUFACTURER,
        # The drawn window, so the selector can check it against the branch the
        # clip has to spare instead of treating every clip as solid-bladed.
        fenestration_mm=float(variant.window_mm),
        closing_force_max_g=CLOSING_FORCE_MAX_G,
        force_provisional=FORCE_IS_PROVISIONAL,
        availability="made_to_order",
        bend_angle_deg=variant.angle_deg,
    )


def family_specs(root: Path | None = None) -> list:
    """Every drawn NAVARRO™ design as a `ClipSpec`, for the selector."""
    return [to_spec(v) for v in list_variants(root)]
