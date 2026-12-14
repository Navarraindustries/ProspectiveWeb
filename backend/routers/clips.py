"""Surgical clip library and planning router."""
from __future__ import annotations

import asyncio
import copy
import functools
import json
import logging
import time
from dataclasses import replace

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from typing import Annotated

from services.auth_service import get_current_user
from services.audit import audit_device
from services.db_models import User
from pydantic import BaseModel

from models import ClipLibraryItem, ClipPlanRequest, ClipPlanResult, ClipRecommendation
from models.detection import Position3D
from models.clips import (
    BranchUnderClipOut,
    ClipAlignRequest,
    ClipAlignResult,
    ClipAnimationResult,
    ClipPathHit,
    ClipCandidateOut,
    ClipCaseOut,
    ClipCriterion,
    ClipFieldClip,
    ClipFieldResult,
    ClipFieldSummary,
    ClipFitCheck,
    ClipSelectionResult,
    CustomJawOut,
    ManufactureSpecOut,
    MultiClipConstructOut,
    BranchLumenOut,
    OcclusionOut,
    ParentLumenSection,
)
from services.clips   import catalogue_to_api
from services.clip_manufacture import resolve_perfect_clip
from services.numero import cifra
from services.clip_selection import (
    bend_for_approach,
    ClipCandidate,
    ClipCase,
    ClipSelection,
    ManufactureSpec,
    derive_manufacture_spec,
    evaluate_clip,
    select_clips,
)
from services.sessions import (
    export_url, mesh_url, read_state, report_url, session_exists, session_subdir,
    write_state,
)
from services.errores import mensaje_error

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["clips"])

#: The neck the picker ranks against when the case has none. Not a measurement
#: and never presented as one — a middling anterior-circulation neck, there so
#: that an unmeasurable mesh leaves the clip step usable instead of empty.
_TYPICAL_NECK_MM = 4.0
_TYPICAL_AR = 1.4

#: Un cerrojo por sesión para los endpoints que escriben ficheros de la sesión.
_cerrojos: dict[str, asyncio.Lock] = {}


def _de_una_en_una_por_sesion(fn):
    """Corre el endpoint (síncrono) en un hilo; los de una misma sesión, de uno en uno.

    Eran `async def` sin ningún `await`: su cálculo (colocar clips, el cierre
    animado, la oclusión, la pieza a medida…) corría dentro del bucle de
    eventos y dejaba el servidor entero sin responder mientras tanto, como la
    selección de clips (218e3d2). En hilos, dos peticiones de la misma sesión
    podrían escribir los mismos ficheros a la vez; antes las serializaba el
    bucle, ahora el cerrojo, y las de sesiones distintas ya no se esperan.
    """
    @functools.wraps(fn)
    async def envoltura(*args, **kwargs):
        sid = kwargs.get("session_id") or getattr(kwargs.get("req"), "session_id", None) or ""
        cerrojo = _cerrojos.setdefault(sid, asyncio.Lock())
        async with cerrojo:
            return await asyncio.to_thread(fn, *args, **kwargs)
    return envoltura


def _clip_geometry_for(clip_id: str, meshes_dir):
    """The real geometry for this clip id, in the clip's own local frame.

    Three sources, most specific first: a mesh imported into this session, a
    NAVARRO™ design (built at its jaw length, drawn or stretched), and — for the
    built-in catalogue, which has no meshes — a shape-aware synthetic clip at the
    catalogue's dimensions. Shared by placement and by the animation, so what is
    shown moving is the same solid that was placed.
    """
    from services import devices
    from services.segmentation import read_vtp

    index = _catalogue_index()
    if clip_id.startswith("custom:"):
        idx = clip_id.split(":", 1)[1]
        # Solo un número: con «../» el nombre salía de la carpeta de la sesión
        # y podía cargar la malla de otra.
        path = meshes_dir / f"custom_clip_{idx}.vtp" if idx.isdigit() else None
        if path is not None and path.exists():
            return read_vtp(path)
        logger.warning("Custom clip %s not found; falling back to synthetic", clip_id)

    if clip_id.startswith("navarro:"):
        try:
            from services.navarro import mesh_for_id
            return mesh_for_id(clip_id)
        except Exception as exc:  # noqa: BLE001 — never fail a plan on geometry
            logger.warning("NAVARRO geometry unavailable for %s: %s", clip_id, exc)

    spec = index.get(clip_id)
    if spec is None:
        logger.warning("Unknown clip id %s; placing a default 9 mm clip", clip_id)
        return devices.make_clip(9.0)
    return devices.make_clip_shaped(
        blade_length_mm=spec.blade_length_mm,
        blade_width_mm=spec.blade_width_mm,
        blade_height_mm=spec.blade_height_mm,
        shape=spec.shape.name,
        angle_deg=spec.bend_angle_deg or (
            90.0 if spec.shape.name == "ANGLED" else 45.0 if spec.shape.name == "ANGLED_45" else 0.0
        ),
        fenestration_mm=spec.fenestration_mm,
    )


def _clip_conocido(clip_id: str, index) -> bool:
    """¿Es `clip_id` un clip que alguien pueda haber elegido? Uno del catálogo,
    uno importado en la sesión, o un NAVARRO™ bien formado de una serie que
    existe (también a medida: el catálogo solo lista las tallas dibujadas)."""
    if clip_id in index or clip_id.startswith("custom:"):
        return True
    from services.navarro import SERIES_SHAPE, parse_clip_id
    parsed = parse_clip_id(clip_id)
    return bool(parsed) and parsed[0] in SERIES_SHAPE and parsed[2] > 0


def _exigir_clips_conocidos(placements) -> None:
    """422 si algún clip del montaje no es un clip (13-11).

    `_clip_geometry_for` pone en silencio una caja genérica de 9 mm ante un id
    que no reconoce, y así llegó al plan «__otros__», el separador de la lista
    del panel: el plan, la verificación y el informe describían un clip que
    nadie había elegido. Mejor decirlo que dibujar otra cosa."""
    index = _catalogue_index()
    malos = [pl.clip_id for pl in placements if not _clip_conocido(pl.clip_id, index)]
    if malos:
        nombres = ", ".join(f"«{m}»" for m in malos)
        raise HTTPException(
            status_code=422,
            detail=f"{nombres} no es un clip del catálogo: elige uno de la lista.",
        )


def _jaw_from_id(clip_id: str) -> float:
    """The jaw a NAVARRO id names, or 0.0 when it names nothing."""
    try:
        from services.navarro import parse_clip_id
        parsed = parse_clip_id(clip_id)
    except Exception:  # noqa: BLE001
        return 0.0
    return float(parsed[2]) if parsed else 0.0


def _catalogue_index() -> dict[str, "object"]:
    """id → ClipSpec across every source the selector can recommend from.

    Built per call, not frozen at import: the library and the NAVARRO™ family are
    read from disk and can grow while the server runs. Freezing this was a real
    defect — a NAVARRO clip could be recommended and then, when placed, silently
    fall back to a generic 9 mm box, so the plan and the report described a clip
    nobody had chosen.
    """
    from services.clip_library import catalogue_with_library

    return {spec.identifier: spec for spec in catalogue_with_library()}

# Custom clip uploads: cap size and remember display names per session.
_MAX_CLIP_BYTES = 8 * 1024 * 1024
_CUSTOM_REGISTRY_KEY = "clips.custom_registry"


class CustomClipInfo(BaseModel):
    clip_id: str
    name: str


def _load_float(session_id: str, key: str, default: float) -> float:
    try:
        raw = read_state(session_id, key, "")
        return float(raw) if raw else default
    except (ValueError, Exception):
        return default


def _custom_registry(session_id: str) -> dict:
    raw = read_state(session_id, _CUSTOM_REGISTRY_KEY, "")
    if not raw:
        return {}
    try:
        v = json.loads(raw)
        return v if isinstance(v, dict) else {}
    except (ValueError, TypeError):
        return {}


def _custom_index(clip_id: str) -> int | None:
    """Numeric suffix of a `custom:N` clip id, or None when it is not one."""
    if not clip_id.startswith("custom:"):
        return None
    try:
        return int(clip_id.split(":", 1)[1])
    except (ValueError, IndexError):
        return None


def _next_custom_index(registry: dict) -> int:
    """One past the highest index ever used.

    Deriving it from `len(registry)` was fine while entries could only be added;
    now that one can be deleted, reusing an index would silently point a new
    import at the surviving `.vtp` of a clip the user thought they removed.
    """
    used = [i for i in (_custom_index(k) for k in registry) if i is not None]
    return max(used) + 1 if used else 0


def _custom_clip_name(session_id: str, clip_id: str) -> str:
    return _custom_registry(session_id).get(clip_id, "Clip personalizado")


@router.get(
    "/clips",
    response_model=list[ClipLibraryItem],
    summary="Get clip device library",
    description=(
        "Returns every clip this institution can actually obtain: the NAVARRO™ "
        "family read off disk, plus the hospital's own library entries. Each one "
        "carries blade length, shape, closing force and the required applier. "
        "Clips from other manufacturers are dimensional reference rather than an "
        "offer, and are not listed here (`OFFER_COMMERCIAL_CLIPS`)."
    ),
)
def get_clip_library() -> list[ClipLibraryItem]:
    return [ClipLibraryItem(**item, blade_drop_mm=round(_caida_hoja_mm(item["id"]), 2))
            for item in catalogue_to_api()]


@router.get(
    "/clips/recommendations/{session_id}",
    response_model=list[ClipRecommendation],
    summary="Get clip recommendations from the Clip Recommender assistant",
    description=(
        "Ranks the clips this institution can obtain against the session's "
        "morphometry and clinical case, and returns the shortlist flat, for the "
        "model picker. This is the same ranking that "
        "`/clips/selection/{session_id}` explains criterion by criterion, reduced "
        "to id, name and score — not a second opinion."
    ),
)
def get_clip_recommendations(session_id: str) -> list[ClipRecommendation]:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    # One ranker for the whole application. There used to be two: this endpoint
    # ran the legacy scorer over the commercial reference table while the panel
    # directly above it in the same screen ran `select_clips` over the NAVARRO™
    # family. They disagreed about everything — which clips, in what order, under
    # what ids — and the picker won, because the picker is what feeds placement.
    # It offered eight clips no index resolves, preselected the first, and placing
    # one silently substituted a generic 9 mm box. Two rankings is one too many.
    #
    selection = _run_selection(session_id, case_id=None, verify=False)

    # A neck that could not be measured still has to leave the surgeon able to
    # place something: on an open mesh the selector has nothing to rank and used
    # to answer with an empty picker, which blocked the clip step outright while
    # the coil catalogue stayed available. So the ranking falls back to a typical
    # neck — but it says so on every line, which the version this replaced did
    # not: it returned a general ordering that read exactly like a case-specific
    # one, and nothing on screen distinguished the two.
    note = ""
    if selection.outcome == "unmeasured":
        generic = replace(_build_case(session_id, None),
                          neck_mm=_TYPICAL_NECK_MM, ar=_TYPICAL_AR)
        selection = select_clips(generic)
        note = "Sin medida de cuello: orden general, no específico de este caso. "

    return [
        ClipRecommendation(
            clip_id=c.clip.identifier,
            clip_name=c.clip.name,
            score=round(c.score / 100.0, 3),      # the API scale is 0-1
            reason=note + c.headline,
            suggested_placement=None,             # the plan endpoint poses it
        )
        for c in selection.recommended
    ]


@router.post(
    "/clips/custom/{session_id}",
    response_model=CustomClipInfo,
    summary="Upload a custom clip mesh (STL/OBJ)",
    description=(
        "Imports a user-supplied clip geometry (STL or OBJ), centres it at the "
        "origin and stores it for placement. Returns a `custom:*` clip_id usable "
        "in the clip plan alongside catalogue clips."
    ),
)
async def upload_custom_clip(
    session_id: str,
    file: UploadFile = File(...),
) -> CustomClipInfo:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    name = file.filename or "clip"
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext not in ("stl", "obj"):
        raise HTTPException(status_code=422, detail="Formato no soportado. Usa STL u OBJ.")
    raw = await file.read()
    if len(raw) > _MAX_CLIP_BYTES:
        raise HTTPException(status_code=413, detail="El archivo supera el límite de 8 MB.")

    meshes_dir = session_subdir(session_id, "meshes")
    custom_dir = meshes_dir / "custom_clips"
    custom_dir.mkdir(parents=True, exist_ok=True)

    registry = _custom_registry(session_id)
    idx = _next_custom_index(registry)
    clip_id = f"custom:{idx}"

    import tempfile
    from pathlib import Path as _Path
    import vtk
    from services.segmentation import write_vtp

    tmp = custom_dir / f"_upload_{idx}.{ext}"
    tmp.write_bytes(raw)
    try:
        reader = vtk.vtkSTLReader() if ext == "stl" else vtk.vtkOBJReader()
        reader.SetFileName(str(tmp))
        reader.Update()
        poly = reader.GetOutput()
        if poly is None or poly.GetNumberOfPoints() == 0:
            raise ValueError("La malla del clip está vacía o no se pudo leer.")
        # Centre at the origin so pose_transform places it at the neck.
        b = [0.0] * 6
        poly.GetBounds(b)
        cx, cy, cz = (b[0] + b[1]) / 2, (b[2] + b[3]) / 2, (b[4] + b[5]) / 2
        tf = vtk.vtkTransform()
        tf.Translate(-cx, -cy, -cz)
        f = vtk.vtkTransformPolyDataFilter()
        f.SetInputData(poly)
        f.SetTransform(tf)
        f.Update()
        write_vtp(f.GetOutput(), meshes_dir / f"custom_clip_{idx}.vtp")
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=422, detail=mensaje_error(f"No se pudo importar el clip", exc))
    finally:
        try:
            _Path(tmp).unlink()
        except OSError:
            pass

    registry[clip_id] = name
    write_state(session_id, _CUSTOM_REGISTRY_KEY, json.dumps(registry))
    logger.info("Custom clip imported — session=%s id=%s name=%s", session_id, clip_id, name)
    return CustomClipInfo(clip_id=clip_id, name=name)


from dataclasses import dataclass as _dataclass  # noqa: E402


@_dataclass(frozen=True)
class ResultadoChoque:
    choque: bool
    contactos: int
    cuello_excluido: bool
    #: False si no se pudo mirar: sin malla del vaso o con la prueba rota. Antes
    #: ese caso salía como «sin choque», igual que un clip comprobado.
    comprobado: bool
    motivo: str = ""


def comprobar_choque(vessel_path, clips_world, neck_origin, neck_mm: float) -> ResultadoChoque:
    """¿Entra el clip en algún vaso fuera del cuello? (devices.vessel_overlap)."""
    from services import devices
    from services.segmentation import read_vtp
    if not vessel_path.exists():
        return ResultadoChoque(False, 0, False, comprobado=False, motivo="no hay malla del vaso")
    excluido = False
    try:
        vessel = read_vtp(vessel_path)
        radio = 0.0
        if neck_mm > 0.1:
            from services.clip_fit import exclusion_radius
            radio = exclusion_radius(neck_mm)
            excluido = True
        n = devices.vessel_overlap(vessel, clips_world, neck_origin, radio)
    except Exception as exc:  # noqa: BLE001 — se dice que no se comprobó
        logger.warning("Clip collision check failed: %s", exc)
        return ResultadoChoque(False, 0, excluido, comprobado=False, motivo=f"la prueba falló: {exc}")
    return ResultadoChoque(n > 0, int(n), excluido, comprobado=True)


@router.post(
    "/clips/plan",
    response_model=ClipPlanResult,
    summary="Compute clip placement plan",
    description=(
        "Builds a real 3D mesh of each placed clip, checks collision against the "
        "segmented vessel with vtkCollisionDetectionFilter, and estimates neck "
        "coverage from the intersection of the clips with the neck plane. "
        "Returns the combined clip mesh URL (.vtp) for the 3D viewer."
    ),
)
@_de_una_en_una_por_sesion
def plan_clips(
    req: ClipPlanRequest,
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> ClipPlanResult:
    if not session_exists(req.session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{req.session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    import time
    from services import devices
    from services.segmentation import read_vtp, write_vtp

    # No placements → nothing to build; report an empty plan.
    if not req.placements:
        return ClipPlanResult(
            clips_mesh_url="",
            trajectory_mesh_url=None,
            neck_coverage_pct=0.0,
            collision_detected=False,
            warning=None,
        )
    _exigir_clips_conocidos(req.placements)

    meshes_dir = session_subdir(req.session_id, "meshes")
    vessel_path = meshes_dir / "vessel_tree.vtp"

    # ── Build a real mesh for every placed clip at its pose ─────────────── #
    index = _catalogue_index()

    def _clip_local(clip_id: str):
        return _clip_geometry_for(clip_id, meshes_dir)

    clip_polys = []
    for pl in req.placements:
        local = _clip_local(pl.clip_id)
        t = devices.pose_transform(
            (pl.position.x, pl.position.y, pl.position.z),
            tuple(pl.normal) if pl.normal else (0.0, 0.0, 1.0),
            pl.rotation_deg,
        )
        clip_polys.append(devices.apply_transform(local, t))

    clips_world = devices.combine(clip_polys)

    # ── The neck, needed by both the collision test and the coverage ─────── #
    neck_mm = _load_float(req.session_id, "morpho.neck_mm", 0.0)
    neck_origin = (
        _load_float(req.session_id, "morpho.neck_origin_x", 0.0),
        _load_float(req.session_id, "morpho.neck_origin_y", 0.0),
        _load_float(req.session_id, "morpho.neck_origin_z", 0.0),
    )
    neck_axis = (
        _load_float(req.session_id, "morpho.axis_x", 0.0),
        _load_float(req.session_id, "morpho.axis_y", 0.0),
        _load_float(req.session_id, "morpho.axis_z", 1.0),
    )

    # ── Real collision, against everything the clip has no business touching ─ #
    #
    # The neck region comes out first. A clip that is correctly placed closes ON
    # the neck — that is the whole manoeuvre — so testing it against a mesh that
    # still contains the neck asks «is the clip where it should be?» and reports
    # «yes» as a collision. Measured on the same geometry and the same six rolls
    # the verification uses: 0 of 6 clean against the whole tree, 4 of 6 once the
    # neck is carved out. Every placement looked fouled, and the two rolls that
    # really did foul the parent vessel were buried in the noise.
    #
    # `clip_fit` had always done this; only this path never learnt it, so the
    # panel that judges a candidate and the panel that places it disagreed about
    # the same clip on the same mesh.
    # Y se cuenta lo que ENTRA en otro vaso, no lo que roza (devices.vessel_overlap):
    # una hoja paralela y a ras de la arteria madre —la orientación correcta—
    # roza su pared, y el cruce de superficies la daba por «Choca».
    choque = comprobar_choque(vessel_path, clips_world, neck_origin, neck_mm)
    collision, n_contacts, neck_excluded = choque.choque, choque.contactos, choque.cuello_excluido

    coverage = devices.clip_neck_coverage(clips_world, neck_origin, neck_axis, neck_mm)

    # ── Trajectory cylinder (entry → target) ─────────────────────────────── #
    trajectory_url = None
    if req.trajectory_entry and req.trajectory_target:
        try:
            line = _trajectory_mesh(req.trajectory_entry, req.trajectory_target)
            traj_name = "trajectory.vtp"
            write_vtp(line, meshes_dir / traj_name)
            trajectory_url = mesh_url(req.session_id, traj_name)
        except Exception as exc:
            logger.warning("Trajectory mesh skipped: %s", exc)

    # ── Persist the combined clip mesh (real URL, cache-busted) ──────────── #
    clips_name = "clips_placed.vtp"
    write_vtp(clips_world, meshes_dir / clips_name)
    clips_url = f"{mesh_url(req.session_id, clips_name)}?v={int(time.time() * 1000)}"

    # ── Persist placed clips for the report / session restore ────────────── #
    from services.device_state import save_clips
    save_clips(req.session_id, [
        {
            "index": i,
            # The id, not only the display name. Without it the manufacturing
            # step could not tell WHICH design was placed and re-derived one
            # from the case instead — so a clip chosen on screen and the clip in
            # the dossier could be different pieces.
            "clip_id": pl.clip_id,
            "name": (_custom_clip_name(req.session_id, pl.clip_id)
                     if pl.clip_id.startswith("custom:")
                     else (index[pl.clip_id].name if pl.clip_id in index else pl.clip_id)),
            "position": [pl.position.x, pl.position.y, pl.position.z],
            "orientation": [0.0, 0.0, float(pl.rotation_deg)],
            # La normal de la hoja: con el giro, es la pose que evalúa el mapa
            # de calor, y su huella la necesita para no dar por buena una
            # cobertura calculada con el clip orientado de otra manera.
            "normal": list(pl.normal) if pl.normal else None,
            "is_custom": pl.clip_id.startswith("custom:"),
        }
        for i, pl in enumerate(req.placements)
    ])

    # Las ramas que la pieza elegida alcanza. Se calculaba en morfometría y se
    # quedaba allí: el aviso vivía en una tarjeta plegable, y la longitud de la
    # mordaza —que es lo que decide hasta dónde llega la línea de cierre— se
    # elegía sin verlo.
    branches: list[BranchUnderClipOut] = []
    try:
        from services.branch_origins import branches_under_clip
        branches = [
            BranchUnderClipOut(
                index=b.index,
                position_mm=Position3D(x=b.position[0], y=b.position[1], z=b.position[2]),
                calibre_mm=b.calibre_mm,
                distance_to_clip_mm=b.distance_to_clip_mm,
            )
            for b in branches_under_clip(req.session_id, clips_world)
        ]
    except Exception as exc:  # noqa: BLE001 — nunca hundir un plan por esto
        logger.warning("Branch check skipped for %s: %s", req.session_id, exc)

    warning = None
    if branches:
        closest = branches[0]
        warning = (f"{len(branches)} rama(s) visible(s) al alcance del clip; la más "
                   f"próxima a {cifra(closest.distance_to_clip_mm)} mm "
                   f"(⌀ {cifra(closest.calibre_mm)} mm). Comprobar en el ensayo.")
    if collision and neck_excluded:
        warning = (f"El clip toca el vaso fuera del cuello ({n_contacts} contactos) — "
                   f"probar otro giro o reposicionar.")
    elif collision:
        # Sin cuello medido no se puede separar lo que el clip debe tocar de lo
        # que no, así que el número está, y lo que significa también.
        warning = (f"Contacto con la malla ({n_contacts} puntos), sin poder separar el "
                   f"cuello: un clip bien puesto lo toca por definición. Ejecuta la "
                   f"morfometría para que esta comprobación distinga una cosa de la otra.")
    elif not choque.comprobado:
        # Antes salía como un clip comprobado y limpio.
        warning = f"No se pudo comprobar si el clip choca con los vasos ({choque.motivo}): revisarlo en el ensayo."
    elif neck_mm <= 0.1:
        warning = "Ejecuta la morfometría para medir la extensión de las hojas sobre el cuello."
    elif coverage < 95.0:
        warning = "Las hojas no alcanzan toda la anchura del cuello — considerar reposicionar o añadir un clip."

    audit_device("clips", req.session_id, current_user, {
        "clips": [pl.clip_id for pl in req.placements],
        "neck_coverage_pct": round(coverage, 1), "collision": bool(collision),
        "collision_checked": choque.comprobado,
    })
    return ClipPlanResult(
        clips_mesh_url=clips_url,
        trajectory_mesh_url=trajectory_url,
        neck_coverage_pct=round(coverage, 1),
        collision_detected=collision,
        neck_region_excluded=neck_excluded,
        branches_under_clip=branches,
        warning=warning,
    )


def _trajectory_mesh(entry, target):
    """A thin cylinder from the entry point to the target (surgical approach)."""
    import vtk
    line = vtk.vtkLineSource()
    line.SetPoint1(entry.x, entry.y, entry.z)
    line.SetPoint2(target.x, target.y, target.z)
    line.Update()
    tube = vtk.vtkTubeFilter()
    tube.SetInputData(line.GetOutput())
    tube.SetRadius(0.4)
    tube.SetNumberOfSides(12)
    tube.Update()
    out = vtk.vtkPolyData()
    out.DeepCopy(tube.GetOutput())
    return out


# ── Custom clip library: list / remove ────────────────────────────────────── #

@router.get(
    "/clips/custom/{session_id}",
    response_model=list[CustomClipInfo],
    summary="Custom clips imported in this session",
    description=(
        "The imported clips survive in the session directory, but the browser "
        "forgets them on resume, so the dropdown lost geometry that was still on "
        "disk. This restores the list."
    ),
)
def list_custom_clips(session_id: str) -> list[CustomClipInfo]:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    registry = _custom_registry(session_id)
    return [
        CustomClipInfo(clip_id=cid, name=name)
        for cid, name in sorted(registry.items(), key=lambda kv: _custom_index(kv[0]) or 0)
    ]


@router.delete(
    "/clips/custom/{session_id}/{clip_index}",
    response_model=list[CustomClipInfo],
    summary="Remove an imported custom clip",
    description=(
        "Deletes the imported geometry and its catalogue entry. Without it a "
        "mis-imported file stayed in the dropdown for the rest of the session. "
        "Returns the remaining custom clips.\n\n"
        "Clips already placed in the plan are untouched — clear those from the "
        "devices step."
    ),
)
@_de_una_en_una_por_sesion
def delete_custom_clip(session_id: str, clip_index: int) -> list[CustomClipInfo]:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    clip_id = f"custom:{clip_index}"
    registry = _custom_registry(session_id)
    if clip_id not in registry:
        raise HTTPException(status_code=404, detail=f"No hay un clip personalizado '{clip_id}'.")

    del registry[clip_id]
    write_state(session_id, _CUSTOM_REGISTRY_KEY, json.dumps(registry))

    path = session_subdir(session_id, "meshes") / f"custom_clip_{clip_index}.vtp"
    if path.exists():
        try:
            path.unlink()
        except OSError as exc:  # noqa: BLE001 — the catalogue entry is already gone
            logger.warning("Could not delete %s for %s: %s", path.name, session_id, exc)

    logger.info("Custom clip removed — session=%s id=%s", session_id, clip_id)
    return [
        CustomClipInfo(clip_id=cid, name=name)
        for cid, name in sorted(registry.items(), key=lambda kv: _custom_index(kv[0]) or 0)
    ]


# ── Criteria-based clip selection ─────────────────────────────────────────── #
# The endpoint above answers "rank the catalogue". This one answers the question
# a surgeon actually has: does anything I own fit this aneurysm, and if not,
# what do I have to have made?


def _case_identity(session_id: str, case_id: int | None) -> tuple[str, str]:
    """Patient name and case label, for the INTERNAL dossier only.

    Never reaches the workshop copy: that document is built from a separate dict
    that has no field to put this in.
    """
    from services.database import SessionLocal
    from services.db_models import Patient, PlanningSession, Study

    db = SessionLocal()
    try:
        study = db.get(Study, int(case_id)) if case_id else None
        if study is None:
            ps = (db.query(PlanningSession)
                    .filter(PlanningSession.session_id == session_id)
                    .order_by(PlanningSession.id.desc()).first())
            if ps is not None and ps.study_id:
                study = db.get(Study, ps.study_id)
        if study is None:
            return "", ""
        pat = db.get(Patient, study.patient_id) if study.patient_id else None
        name = f"{pat.surname}, {pat.given_name}".strip(" ,") if pat else ""
        return name, (study.dx_principal or study.region_anatomica or f"Caso {study.id}")
    except Exception as exc:  # noqa: BLE001 — paperwork must not fail on a DB hiccup
        logger.warning("Case identity lookup failed for %s: %s", session_id, exc)
        return "", ""
    finally:
        db.close()


def _case_record(session_id: str, case_id: int | None) -> tuple[str, str, str]:
    """Region, laterality and aneurysm type for this session's clinical case.

    A live session that has never been saved has no DB row, so the case is
    looked up by the id the workspace already holds. Failing to find it is not
    an error: the selection then judges on geometry alone and says so in its
    caveats, which beats guessing a location.
    """
    from services.database import SessionLocal
    from services.db_models import PlanningSession, Study

    db = SessionLocal()
    try:
        study = None
        if case_id:
            study = db.get(Study, int(case_id))
        if study is None:
            ps = (db.query(PlanningSession)
                    .filter(PlanningSession.session_id == session_id)
                    .order_by(PlanningSession.id.desc())
                    .first())
            if ps is not None and ps.study_id:
                study = db.get(Study, ps.study_id)
        if study is None:
            return "", "", ""
        return (study.region_anatomica or "", study.lateralidad or "",
                study.tipo_aneurisma or "")
    except Exception as exc:  # noqa: BLE001 — the selection must survive a DB hiccup
        logger.warning("Case lookup failed for session %s: %s", session_id, exc)
        return "", "", ""
    finally:
        db.close()


def _build_case(session_id: str, case_id: int | None) -> ClipCase:
    """Assemble everything that changes which clip fits, from what was measured."""
    region, laterality, aneurysm_type = _case_record(session_id, case_id)
    neck_source = read_state(session_id, "morpho.neck_source", "auto") or "auto"

    # El corredor de abordaje, si se ha establecido uno. Su ángulo contra el eje
    # cuello→domo decide qué acodadura necesita la pieza para que las hojas
    # queden cruzadas sobre el cuello con el mango saliendo por donde entra la
    # mano. Sin trayectoria marcada no hay criterio, en vez de suponer una.
    angulo_abordaje = None
    try:
        from services.report_generator import read_trajectory_state
        tr = read_trajectory_state(session_id)
        if tr:
            angulo_abordaje = float(tr.get("angle_deg", 0.0))
    except Exception as exc:  # noqa: BLE001 — la selección no se hunde por esto
        logger.warning("Approach angle unavailable for %s: %s", session_id, exc)
    return ClipCase(
        neck_mm          = _load_float(session_id, "morpho.neck_mm", 0.0),
        # El contorno medido manda sobre la regla de x1,5 cuando existe.
        neck_perimeter_mm= _load_float(session_id, "morpho.neck_perimeter_mm", 0.0),
        dome_height_mm   = _load_float(session_id, "morpho.dome_height_mm", 0.0),
        max_diameter_mm  = _load_float(session_id, "morpho.max_diameter_mm", 0.0),
        ar               = _load_float(session_id, "morpho.ar", 0.0),
        dnr              = _load_float(session_id, "morpho.dnr", 0.0),
        bf               = _load_float(session_id, "morpho.bf", 0.0),
        parent_artery_mm = _load_float(session_id, "morpho.parent_artery_mm", 0.0),
        approach_angle_deg = angulo_abordaje,
        neck_source      = neck_source,
        neck_tilt_deg    = _load_float(session_id, "morpho.neck_tilt_deg", 0.0),
        # An automatic neck on a detector cap is exactly the case where the
        # numbers look fine and mean nothing, so trust only a marked plane.
        neck_reliable    = True,
        region           = region,
        laterality       = laterality,
        aneurysm_type    = aneurysm_type,
    )


def _neck_plane(session_id: str) -> tuple[tuple[float, float, float], tuple[float, float, float]] | None:
    """The marked neck plane, or None when the neck was never placed by hand."""
    keys = ("morpho.plane_origin_x", "morpho.plane_origin_y", "morpho.plane_origin_z",
            "morpho.plane_normal_x", "morpho.plane_normal_y", "morpho.plane_normal_z")
    vals = [read_state(session_id, k, "") for k in keys]
    if not all(vals):
        return None
    try:
        o = tuple(float(v) for v in vals[:3])
        n = tuple(float(v) for v in vals[3:])
    except ValueError:
        return None
    if not any(abs(c) > 1e-9 for c in n):
        return None
    return o, n  # type: ignore[return-value]


def _criteria_out(cand: ClipCandidate) -> list[ClipCriterion]:
    return [ClipCriterion(key=c.key, label=c.label, verdict=c.verdict, detail=c.detail)
            for c in cand.criteria]


def _candidate_out(cand: ClipCandidate) -> ClipCandidateOut:
    v = cand.verified
    f_lo, f_hi = cand.clip.force_band
    return ClipCandidateOut(
        clip_id          = cand.clip.identifier,
        clip_name        = cand.clip.name,
        manufacturer     = cand.clip.manufacturer,
        shape            = cand.clip.shape.value,
        blade_length_mm  = cand.clip.blade_length_mm,
        blade_height_mm  = cand.clip.blade_height_mm,
        blade_drop_mm    = round(_caida_hoja_mm(cand.clip.identifier), 2),
        closing_force_g  = cand.clip.closing_force_g,
        score            = cand.score,
        verdict          = cand.verdict,
        headline         = cand.headline,
        coverage_ratio   = cand.coverage_ratio,
        safety_margin_mm = cand.safety_margin_mm,
        availability     = getattr(cand.clip, "availability", "stock"),
        bend_angle_deg   = getattr(cand.clip, "bend_angle_deg", 0.0),
        closing_force_min_g = f_lo,
        closing_force_max_g = f_hi,
        force_provisional   = getattr(cand.clip, "force_provisional", False),
        criteria         = _criteria_out(cand),
        fit              = None if v is None else ClipFitCheck(
            collision=v.collision, n_contacts=v.n_contacts, span_mm=v.span_mm,
            neck_coverage_pct=v.neck_coverage_pct, clean_rolls=v.clean_rolls,
            n_rolls=v.n_rolls, note=v.note,
        ),
    )


def _spec_out(spec: ManufactureSpec, stl_url: str | None = None) -> ManufactureSpecOut:
    from services.navarro import force_statement

    # La banda y la frase salen de la misma función que el dossier y la tarjeta
    # del mapa de calor: una cifra de fuerza, dicha igual en todas partes.
    fuerza = force_statement(spec.closing_force_g)
    return ManufactureSpecOut(
        force_band_g     = list(fuerza["band_g"]),
        force_statement  = fuerza["text"],
        blade_length_mm  = spec.blade_length_mm,
        blade_width_mm   = spec.blade_width_mm,
        blade_height_mm  = spec.blade_height_mm,
        spring_length_mm = spec.spring_length_mm,
        shape            = spec.shape.value,
        angle_deg        = spec.angle_deg,
        closing_force_g  = spec.closing_force_g,
        fenestration_mm  = spec.fenestration_mm,
        neck_mm          = spec.neck_mm,
        label            = spec.label,
        reasons          = spec.reasons,
        confidence_notes = spec.confidence_notes,
        stl_url          = stl_url,
    )


def _run_selection(session_id: str, case_id: int | None, verify: bool) -> ClipSelection:
    """Analytic pass over the catalogue, then geometry on the survivors."""
    case = _build_case(session_id, case_id)
    selection = select_clips(case)
    if not verify or not selection.recommended:
        return selection

    plane = _neck_plane(session_id)
    if plane is None:
        return selection
    mesh_path = session_subdir(session_id, "meshes") / "vessel_tree.vtp"
    if not mesh_path.exists():
        return selection
    try:
        from services.clip_fit import verify_all
        from services.segmentation import read_vtp
        vessel = read_vtp(mesh_path)
        verify_all(selection.recommended, case, vessel, plane[0], plane[1])
        # Geometry can demote a candidate below the bar entirely, so the split
        # between recommended and rejected has to be redrawn — not just re-sorted.
        from services.clip_selection import repartition_after_verification
        repartition_after_verification(selection)
    except Exception as exc:  # noqa: BLE001 — verification is a bonus, not a gate
        logger.warning("Clip geometry verification failed — session=%s: %s", session_id, exc)
    return selection


#: Selecciones en curso, por (sesión, caso, verificar): la verificación
#: geométrica tarda ~20 s en el Caso 3 y Dispositivos la pide dos veces al
#: entrar; la segunda espera a la primera en vez de repetirla.
_selecciones_en_curso: dict[tuple, asyncio.Future] = {}


async def _seleccion_compartida(session_id: str, case_id: int | None, verify: bool) -> ClipSelection:
    clave = (session_id, case_id, verify)
    fut = _selecciones_en_curso.get(clave)
    if fut is None:
        # En un hilo: dentro del bucle de eventos, los ~20 s de colocar clips
        # contra la malla dejaban el servidor entero sin responder (ni mallas,
        # ni cortes, ni el resto de pestañas) y la escena 3D sin encuadrar.
        fut = asyncio.ensure_future(asyncio.to_thread(_run_selection, session_id, case_id, verify))
        _selecciones_en_curso[clave] = fut
        fut.add_done_callback(lambda f: _selecciones_en_curso.pop(clave) if _selecciones_en_curso.get(clave) is f else None)
    # Copia: el endpoint retoca la selección (pieza colocada) y la comparten.
    return copy.deepcopy(await asyncio.shield(fut))


@router.get(
    "/clips/selection/{session_id}",
    response_model=ClipSelectionResult,
    summary="Which clip fits this aneurysm, and why — or what to have made",
    description=(
        "Judges every clip in the catalogue against this session's morphometry and "
        "the clinical case, criterion by criterion (blade vs neck, closing force, "
        "shape vs location, fenestration calibre), then poses the best candidates on "
        "the measured neck plane and checks them against the patient's own mesh.\n\n"
        "Never returns an empty list: when nothing in the inventory fits, `outcome` "
        "is `manufacture` and `manufacture` carries the specification to send out — "
        "dimensions, shape, closing force and window calibre.\n\n"
        "Geometric verification needs a hand-marked neck plane and a segmented mesh; "
        "without them the analytic criteria still apply and `fit` stays null."
    ),
)
async def clip_selection(
    session_id: str,
    case_id: int | None = Query(None, description="Clinical case, when the session is not yet saved"),
    verify: bool = Query(True, description="Run the geometric check on the top candidates"),
) -> ClipSelectionResult:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    selection = await _seleccion_compartida(session_id, case_id, verify)
    # La pieza colocada manda también aquí, no solo en Fabricación y el pedido.
    # La fijaba el frontend (`pinToPlaced`) con el prefill del pedido, pero el
    # resumen seguía nombrando la pieza del selector: «La alternativa a medida
    # sería: Curvo de 12.0 mm · 125 g» mientras Fabricación describía otra
    # (F1-192). Es la misma sustitución que `_advice` y `clip_manufacture_spec`.
    piece_label = ""
    if selection.manufacture is not None:
        from services.clip_manufacture import perfect_from_id, placed_navarro_id
        from services.clip_selection import pin_manufacture

        placed_id = placed_navarro_id(session_id)
        pinned = perfect_from_id(placed_id, selection.manufacture) if placed_id else None
        if pinned is not None:
            pin_manufacture(selection, pinned.spec)
            piece_label = pinned.label
    c = selection.case
    manufacture_out = None
    if selection.manufacture is not None:
        manufacture_out = _spec_out(selection.manufacture)
        manufacture_out.piece_label = piece_label
    return ClipSelectionResult(
        outcome     = selection.outcome,
        summary     = selection.summary,
        stock_count = selection.stock_count or 0,
        case        = ClipCaseOut(
            neck_mm=c.neck_mm,
            required_jaw_mm=c.jaw_requirement.mm,
            required_jaw_source=c.jaw_requirement.source,
            required_jaw_detail=c.jaw_requirement.detail,
            approach_angle_deg=c.approach_angle_deg,
            approach_bend_deg=(None if c.approach_angle_deg is None
                               else round(bend_for_approach(c.approach_angle_deg), 1)),
            dome_height_mm=c.dome_height_mm,
            max_diameter_mm=c.max_diameter_mm, ar=c.ar, dnr=c.dnr,
            parent_artery_mm=c.parent_artery_mm, neck_source=c.neck_source,
            neck_tilt_deg=c.neck_tilt_deg, region=c.region,
            laterality=c.laterality, aneurysm_type=c.aneurysm_type,
        ),
        multiclip   = None if selection.multiclip is None else MultiClipConstructOut(
            n_clips=selection.multiclip.n_clips,
            jaws_mm=list(selection.multiclip.jaws_mm),
            required_mm=round(selection.multiclip.required_mm, 2),
            covered_mm=round(selection.multiclip.covered_mm, 2),
            overlap_mm=selection.multiclip.overlap_mm,
            shape=selection.multiclip.shape,
            label=selection.multiclip.label,
            cautions=list(selection.multiclip.cautions),
        ),
        recommended = [_candidate_out(x) for x in selection.recommended],
        rejected    = [_candidate_out(x) for x in selection.rejected],
        manufacture = manufacture_out,
        custom_jaw  = None if selection.custom_jaw is None else CustomJawOut(
            series=selection.custom_jaw.series,
            shape=selection.custom_jaw.shape,
            angle_deg=selection.custom_jaw.angle_deg,
            window_mm=selection.custom_jaw.window_mm,
            resizable=selection.custom_jaw.resizable,
            jaw_mm=selection.custom_jaw.jaw_mm,
            nearest_drawn_mm=selection.custom_jaw.nearest_drawn_mm,
            label=selection.custom_jaw.label,
            reason=selection.custom_jaw.reason,
        ),
        caveats     = selection.caveats,
    )


@router.post(
    "/clips/manufacture/{session_id}",
    response_model=ManufactureSpecOut,
    summary="Generate the STL of the clip this case would need",
    description=(
        "Builds the specified clip as a solid and writes it to the session's exports "
        "as a binary STL, ready to send to a workshop or a printer.\n\n"
        "The geometry is an approximation of a machined clip: correct blade length, "
        "width, height, shape class and window calibre, but no fillets and no real "
        "spring. It is a specification to manufacture FROM, not a finished part."
    ),
)
@_de_una_en_una_por_sesion
def clip_manufacture_spec(
    session_id: str,
    case_id: int | None = Query(None, description="Clinical case, when the session is not yet saved"),
) -> ManufactureSpecOut:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    case = _build_case(session_id, case_id)
    if case.neck_mm <= 0:
        raise HTTPException(
            status_code=409,
            detail="No hay un cuello medido: marca el plano del cuello en Morfometría "
                   "antes de especificar un clip a medida.",
        )
    selection = select_clips(case)
    spec = selection.manufacture or derive_manufacture_spec(case, [])
    # The placed clip is a decision; the derived one is only advice. When the
    # session has placed a NAVARRO, the dossier describes THAT piece — this is
    # where a clip chosen on screen used to be replaced by a re-derived one.
    from services.clip_manufacture import perfect_from_id, placed_navarro_id

    perfect = None
    placed_id = placed_navarro_id(session_id)
    if placed_id:
        perfect = perfect_from_id(placed_id, spec)
    if perfect is None:
        perfect = resolve_perfect_clip(case, spec)
    # Lo que se describe es la pieza que se fabrica, no la que el selector
    # habría propuesto: con un NAVARRO colocado, la ficha titulaba «T2 Curvo,
    # mordaza 7 mm» y sus filas —forma, hoja, número de pieza— eran las del
    # recto de 8 mm del selector.
    spec = perfect.spec

    # Traceable and stable: the same case re-ordered keeps its number, and the
    # workshop's copy can be reconciled with ours by nothing else.
    part_no = f"PR-{session_id[:8].upper()}-{int(spec.blade_length_mm * 10):04d}"

    stl_url = None
    piece_views: dict = {}
    if perfect.can_manufacture:
        try:
            from services.clip_manufacture import build_manufacture_mesh
            from services.devices import write_stl
            from services.scene_render import render_clip_views

            mesh, _src, _exact = build_manufacture_mesh(perfect)
            exports = session_subdir(session_id, "exports")
            write_stl(mesh, exports / "clip_a_medida.stl")
            # The same solid that goes in the STL, so the pictures cannot show a
            # different part from the one being ordered.
            try:
                piece_views = render_clip_views(mesh)
            except Exception as exc:  # noqa: BLE001 — a dossier without pictures still works
                logger.warning("Clip views failed to render: %s", exc)
        except Exception as exc:  # noqa: BLE001
            logger.exception("Custom clip STL generation failed")
            raise HTTPException(status_code=500, detail=mensaje_error(f"No se pudo generar el STL del clip", exc))

    patient, case_label = _case_identity(session_id, case_id)
    reports = session_subdir(session_id, "reports")
    try:
        from services.clip_dossier import render_dossier
        from services.clip_manufacture import external_dossier, internal_dossier

        render_dossier(internal_dossier(perfect, case, part_no=part_no, patient=patient,
                                        case_label=case_label, session_id=session_id),
                       reports / "dossier_interno.pdf", images=piece_views)
        render_dossier(external_dossier(perfect, part_no=part_no),
                       reports / "dossier_taller.pdf", images=piece_views)
    except Exception as exc:  # noqa: BLE001
        logger.exception("Clip dossier generation failed")
        raise HTTPException(status_code=500, detail=mensaje_error(f"No se pudieron generar los dossiers", exc))

    # Cache-busted: the filenames are fixed per session, so a second spec would
    # otherwise be served from the browser's copy of the first.
    stamp = int(time.time() * 1000)
    if perfect.can_manufacture:
        stl_url = f"{export_url(session_id, 'clip_a_medida.stl')}?v={stamp}"
    logger.info("Clip manufacture package — session=%s part=%s source=%s",
                session_id, part_no, perfect.source)
    out = _spec_out(spec, stl_url=stl_url)
    out.part_no = part_no
    out.source = perfect.source
    out.piece_label = perfect.label
    out.fallback_reason = perfect.fallback_reason
    out.commercial_name = perfect.commercial_name
    out.dossier_internal_url = f"{report_url(session_id, 'dossier_interno.pdf')}?v={stamp}"
    out.dossier_workshop_url = f"{report_url(session_id, 'dossier_taller.pdf')}?v={stamp}"
    out.confidence_notes = list(out.confidence_notes) + perfect.notes
    return out


# ── NAVARRO™: build a clip at any jaw length ──────────────────────────────── #

@router.post(
    "/clips/navarro/{session_id}",
    response_model=CustomJawOut,
    summary="Build a NAVARRO™ clip at a given bend angle and jaw length",
    description=(
        "The NAVARRO clips are manufactured per case, so the jaw is not restricted "
        "to the six drawn sizes. This builds the geometry for any jaw length: a "
        "drawn size is returned as designed, anything else is produced by "
        "stretching the jaw of the nearest design ALONG ITS OWN AXIS. "
        "Only the jaw moves. The body and spring are left exactly as drawn, "
        "because a uniform scale would resize the spring too and its closing force "
        "would no longer be the family's. The taper profile is the same shape "
        "across every drawn size (measured to ~0.05 mm), so stretching the jaw "
        "reproduces the family's own design language rather than inventing one. "
        "The result is a faithful preview for display and collision testing - NOT "
        "the manufacturing master, which comes from the parametric CAD."
    ),
)
@_de_una_en_una_por_sesion
def build_navarro_clip(
    session_id: str,
    jaw_mm: float = Query(..., gt=0.5, le=40.0, description="Useful grip length (mm)"),
    angle_deg: float = Query(0.0, ge=0.0, le=90.0, description="Bend angle (0 = straight)"),
    shape: str = Query("", description="straight | curved | angled | fenestrated"),
    window_mm: float = Query(0.0, ge=0.0, le=12.0,
                             description="Inner window diameter, fenestrated only"),
) -> CustomJawOut:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    try:
        from services.navarro import build_jaw
        from services.devices import write_stl
        from services.segmentation import write_vtp
        # Without the shape this could only ever build a straight or an angled
        # clip: a fenestrated preview was unreachable, and asking for one came
        # back as a solid blade of the right length.
        mesh, src, exact = build_jaw(angle_deg, jaw_mm, shape=shape or None,
                                     window_mm=window_mm)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:  # noqa: BLE001
        logger.exception("NAVARRO build failed")
        raise HTTPException(status_code=422, detail=mensaje_error(f"No se pudo generar el clip", exc))

    meshes  = session_subdir(session_id, "meshes")
    exports = session_subdir(session_id, "exports")
    win = f"_w{window_mm:.0f}" if window_mm > 0 else ""
    stem = (f"navarro_{src.series.lower()}_{angle_deg:.0f}deg_{jaw_mm:.1f}mm{win}"
            .replace(".", "_"))
    try:
        write_vtp(mesh, meshes / f"{stem}.vtp")
        write_stl(mesh, exports / f"{stem}.stl")
    except Exception as exc:  # noqa: BLE001
        logger.exception("NAVARRO export failed")
        raise HTTPException(status_code=500, detail=mensaje_error(f"No se pudo guardar el clip", exc))

    stamp = int(time.time() * 1000)
    reason = (
        f"Talla dibujada de {src.jaw_mm} mm, tal cual."
        if exact else
        f"Mordaza estirada desde la talla dibujada de {src.jaw_mm} mm. "
        f"Vista previa para visualizar y comprobar colisiones; la pieza real sale "
        f"del CAD paramétrico."
    )
    logger.info("NAVARRO clip built — session=%s %s jaw=%.1f exact=%s",
                session_id, src.name, jaw_mm, exact)
    from services.navarro import clip_id as navarro_clip_id

    return CustomJawOut(
        # The DRAWN angle, not the requested one: the bend comes from the variant
        # on disk and is never synthesised, so the id has to name the mesh that
        # actually exists. `mesh_for_id` then rebuilds this exact piece.
        clip_id=navarro_clip_id(src.series, src.angle_deg, jaw_mm, window_mm),
        series=src.series,
        shape=src.shape,
        angle_deg=float(src.angle_deg),
        window_mm=float(src.window_mm),
        resizable=src.can_resize,
        jaw_mm=float(jaw_mm),
        nearest_drawn_mm=float(src.jaw_mm),
        label=f"NAVARRO™ {src.series} {src.shape_label}, mordaza {cifra(jaw_mm)} mm",
        reason=reason,
        mesh_url=f"{mesh_url(session_id, stem + '.vtp')}?v={stamp}",
        stl_url=f"{export_url(session_id, stem + '.stl')}?v={stamp}",
    )


# ── Clip application as motion ────────────────────────────────────────────── #

#: Cuántos clips caben en el vídeo del caso, cada uno con sus ficheros (MAX_CLIPS en el visor).
HUECOS_DEL_VIDEO = 4
#: Cuántos candidatos se comparan lado a lado (A y B), cada uno con sus ficheros.
HUECOS_DE_COMPARACION = 2

@router.post(
    "/clips/animation/{session_id}",
    response_model=ClipAnimationResult,
    summary="The pieces needed to show a clip being applied",
    description=(
        "Splits the chosen clip into the body and its two blades, and returns the "
        "hinge, the swing and the approach run, so the viewer can play the "
        "manoeuvre: down the corridor with the jaw open, astride the neck, then "
        "closed.\n\n"
        "The hinge and the opening axis are DERIVED from the mesh, so they hold "
        "for any clip. How far the jaw opens is ASSUMED from how commercial clips "
        "behave, because a closed STL records no mechanism; `mechanics_assumed` "
        "says so and the figures live in one place to be replaced.\n\n"
        "For rehearsal, not simulation: no tissue yields, no applier is modelled, "
        "and nothing here says the corridor can be reached with human hands."
    ),
)
@_de_una_en_una_por_sesion
def clip_animation(
    session_id: str,
    req: ClipPlanRequest,
    video_slot: Annotated[int | None, Query(
        ge=0, le=HUECOS_DEL_VIDEO - 1,
        description=(
            "Only for the case video: writes this clip's pieces and sac frames to "
            "their own files (`anim_v{slot}_…`), so the video's clips, requested one "
            "after another, do not overwrite each other nor the rehearsal panel's."
        ),
    )] = None,
    comparar_slot: Annotated[int | None, Query(
        ge=0, le=HUECOS_DE_COMPARACION - 1,
        description=(
            "Only for the side-by-side comparison: writes this clip's pieces and sac "
            "frames to their own files (`anim_c{slot}_…`), so neither the rehearsal "
            "panel nor the case video are overwritten. Not combinable with `video_slot`."
        ),
    )] = None,
) -> ClipAnimationResult:
    if video_slot is not None and comparar_slot is not None:
        raise HTTPException(status_code=422, detail="`video_slot` y `comparar_slot` no se combinan: elige un solo hueco.")
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    if not req.placements:
        raise HTTPException(status_code=422, detail="Indica el clip que se va a colocar.")
    _exigir_clips_conocidos(req.placements)

    pl = req.placements[0]
    meshes_dir = session_subdir(session_id, "meshes")
    index = _catalogue_index()
    spec = index.get(pl.clip_id)

    try:
        from services.clip_animation import (
            blade_swing_deg, default_approach, jaw_geometry, opening_is_specified,
            split_blades,
        )
        from services.segmentation import write_vtp

        local = _clip_geometry_for(pl.clip_id, meshes_dir)
        # Las piezas del catálogo cumplen el marco de diseño (hojas por X,
        # apertura en Y): leído de la malla, en las acodadas cortas y las
        # fenestradas abría las hojas fuera de su plano. Una importada
        # (`custom:N`) no lo garantiza y se mide.
        importada = pl.clip_id.startswith("custom:")
        hoja = spec.blade_length_mm if spec is not None else _jaw_from_id(pl.clip_id)
        body, blade_a, blade_b, geom = split_blades(
            local, marco_de_diseno=not importada, hoja_mm=None if importada else hoja)
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.exception("Clip animation build failed")
        raise HTTPException(status_code=422, detail=mensaje_error(f"No se pudo preparar la animación", exc))

    stamp = int(time.time() * 1000)
    # El panel del ensayo usa `anim_*`; cada clip del vídeo del caso, su hueco
    # (`anim_v0_*`…), porque el vídeo los pide todos antes de montar la escena.
    # La comparación lado a lado, el suyo (`anim_c0_*`, `anim_c1_*`).
    if comparar_slot is not None:
        pre = f"anim_c{comparar_slot}_"
    else:
        pre = "anim_" if video_slot is None else f"anim_v{video_slot}_"
    names = {}
    for tag, poly in (("body", body), ("blade_a", blade_a), ("blade_b", blade_b)):
        fn = f"{pre}{tag}.vtp"
        write_vtp(poly, meshes_dir / fn)
        names[tag] = f"{mesh_url(session_id, fn)}?v={stamp}"

    # A custom jaw is not in the catalogue index — that only holds the drawn
    # sizes — so the id is the only place its length is written down. Falling
    # through to the lever arm measured the hinge-to-tip distance instead, which
    # is a different number, and the rehearsal opened the wrong amount for
    # exactly the piece that is made to order.
    blade_mm = spec.blade_length_mm if spec is not None else _jaw_from_id(pl.clip_id) or geom["lever_mm"]
    swing = blade_swing_deg(geom, blade_mm)

    hinge = [0.0, 0.0, 0.0]
    hinge[geom["long_axis"]] = geom["hinge"]
    # The blades turn about the axis perpendicular to both the clip's length and
    # its opening direction.
    third = ({0, 1, 2} - {geom["long_axis"], geom["open_axis"]}).pop()
    axis = [0.0, 0.0, 0.0]
    axis[third] = 1.0

    normal = tuple(pl.normal) if pl.normal else (0.0, 0.0, 1.0)
    marked = req.trajectory_entry is not None and req.trajectory_target is not None
    if marked:
        entry = (req.trajectory_entry.x, req.trajectory_entry.y, req.trajectory_entry.z)
        target = (req.trajectory_target.x, req.trajectory_target.y, req.trajectory_target.z)
    else:
        entry, target = default_approach(
            (pl.position.x, pl.position.y, pl.position.z), normal,
            float(blade_mm) + 14.0,
        )

    # ── El saco estrechándose, como ilustración ───────────────────────── #
    #
    # Pedido así: solo la geometría, sin propiedades físicas ni mecánicas del
    # clip ni de su material. Los fotogramas se calculan aquí porque es donde
    # están las dos direcciones que hacen falta y que NO son un parámetro: la
    # dirección en la que se juntan las hojas y la de su longitud, ambas leídas
    # del propio clip y llevadas a su pose.
    sac_frames: list[str] = []
    sac_note = ""
    sac_name = read_state(session_id, "morpho.sac_vtp_name", "")
    sac_path = meshes_dir / (sac_name or "aneurysm_sac.vtp")
    if sac_path.exists():
        try:
            # `devices` se importa aquí dentro, como en el resto del fichero.
            # Faltaba, y como el fallo se traga abajo («un dibujo no hunde el
            # ensayo»), el saco constreñido NUNCA se calculaba en producción:
            # el ensayo salía sin deformación y el log solo decía
            # «Sac constriction frames skipped: name 'devices' is not defined».
            # Visto en el navegador con el caso real, no en las pruebas.
            from services import devices
            from services.clip_outcome import constrict_sac
            from services.segmentation import read_vtp as _read_vtp

            t_pose = devices.pose_transform(
                (pl.position.x, pl.position.y, pl.position.z), normal, pl.rotation_deg)
            m = t_pose.GetMatrix()

            def _dir(eje: int) -> tuple[float, float, float]:
                """Un eje local del clip, llevado al mundo (solo rotación)."""
                loc = [0.0, 0.0, 0.0]
                loc[eje] = 1.0
                return tuple(
                    sum(m.GetElement(r, c) * loc[c] for c in range(3)) for r in range(3)
                )

            saco = _read_vtp(sac_path)
            for k, t in enumerate((0.25, 0.5, 0.75, 1.0), start=1):
                deformado = constrict_sac(
                    saco, (pl.position.x, pl.position.y, pl.position.z),
                    _dir(geom["open_axis"]), _dir(geom["long_axis"]),
                    float(blade_mm), t,
                )
                fn = f"{pre}sac_{k}.vtp"
                write_vtp(deformado, meshes_dir / fn)
                sac_frames.append(f"{mesh_url(session_id, fn)}?v={stamp}")
            sac_note = (
                "Ilustración geométrica: el saco se lleva hacia el plano medio "
                "de las hojas dentro de la presa. No hay pared que ceda, no se "
                "conserva el volumen y no interviene ninguna propiedad del clip "
                "ni de su material."
            )
        except Exception as exc:  # noqa: BLE001 — un dibujo no hunde el ensayo
            logger.warning("Sac constriction frames skipped: %s", exc)

    camino = _recorrido_del_ensayo(session_id, local, geom, swing, pl, normal, entry, target, marked,
                                     hoja_mm=float(blade_mm))
    logger.info("Clip animation — session=%s clip=%s swing=%.1f marked_path=%s frames=%d "
                "path=%.1f mm checked=%s hits=%d", session_id, pl.clip_id, swing, marked,
                len(sac_frames), camino.largo_mm, camino.comprobado, len(camino.tramos))
    return ClipAnimationResult(
        body_url=names["body"], blade_a_url=names["blade_a"], blade_b_url=names["blade_b"],
        hinge=Position3D(x=hinge[0], y=hinge[1], z=hinge[2]),
        hinge_axis=axis,
        swing_deg=round(swing, 2),
        # The 10 mm ceiling is a stated figure, so a clip that reaches it is not
        # guessing. Only a short clip, which never gets there, still is.
        mechanics_assumed=not opening_is_specified(blade_mm),
        approach_entry=Position3D(x=entry[0], y=entry[1], z=entry[2]),
        approach_target=Position3D(x=target[0], y=target[1], z=target[2]),
        approach_is_default=not marked,
        position=pl.position,
        normal=list(normal),
        rotation_deg=pl.rotation_deg,
        clip_name=spec.name if spec is not None else pl.clip_id,
        sac_frames=sac_frames,
        sac_frames_note=sac_note,
        path=[Position3D(x=float(q[0]), y=float(q[1]), z=float(q[2])) for q in camino.puntos],
        path_length_mm=round(camino.largo_mm, 2),
        path_checked=camino.comprobado,
        path_hits=[ClipPathHit(from_mm=round(t.desde_mm, 1), to_mm=round(t.hasta_mm, 1))
                   for t in camino.tramos],
        path_note=camino.nota,
    )


@_dataclass(frozen=True)
class CaminoDelEnsayo:
    puntos: list
    largo_mm: float
    comprobado: bool
    tramos: list
    nota: str = ""


def _recorrido_del_ensayo(session_id: str, local, geom: dict, swing: float, pl, normal,
                          entry, target, marked: bool, hoja_mm: float | None = None) -> CaminoDelEnsayo:
    """Por dónde va el clip en el ensayo y si entra en algún vaso por el camino.

    El camino es el de `clip_choque.recorrido`. Se prueba cada milímetro con la
    mordaza abierta, como se ve: la misma pregunta que el plan (lo que entra en
    la luz de un vaso, fuera de la esfera del cuello). Sin malla de vasos o sin
    cuello medido el camino se da igual, sin comprobar, y se dice por qué.

    El último tramo, con las puntas por delante, saca al clip del eje del
    corredor. Con `hoja_mm` se prueba primero el más corto que sirve, el largo
    de la hoja, y solo si toca algo se usa el de siempre (el brazo entero).
    """
    import numpy as np

    from services import clip_choque as cc
    from services import devices
    from services.clip_fit import exclusion_radius
    from services.segmentation import read_vtp

    posicion = np.array([pl.position.x, pl.position.y, pl.position.z], dtype=float)
    pose = devices.pose_transform(tuple(posicion), tuple(normal), pl.rotation_deg)
    M = cc.matriz(pose)
    punta_local = np.zeros(3)
    punta_local[int(geom["long_axis"])] = float(geom["jaw_direction"])
    punta = M[:3, :3] @ punta_local
    avance = float(geom["lever_mm"]) + cc.MARGEN_DE_ENTRADA_MM
    puntos = cc.recorrido(entry, target, posicion, punta, avance, por_defecto=not marked)
    largo = float(sum(np.linalg.norm(b - a) for a, b in zip(puntos[:-1], puntos[1:])))

    def sin_comprobar(nota: str) -> CaminoDelEnsayo:
        return CaminoDelEnsayo(puntos, largo, False, [], nota)

    vaso_path = session_subdir(session_id, "meshes") / "vessel_tree.vtp"
    cuello_mm = _load_float(session_id, "morpho.neck_mm", 0.0)
    if not vaso_path.exists():
        return sin_comprobar("Sin malla de vasos no se puede comprobar el recorrido.")
    if cuello_mm <= 0.1:
        return sin_comprobar("Sin el cuello medido no se puede separar del resto de los vasos: "
                             "el recorrido no se ha comprobado.")
    cuello = (_load_float(session_id, "morpho.neck_origin_x", 0.0),
              _load_float(session_id, "morpho.neck_origin_y", 0.0),
              _load_float(session_id, "morpho.neck_origin_z", 0.0))
    try:
        nube = cc.abrir(cc.puntos_del_clip(local), geom, swing)
        alcance = float(np.linalg.norm(nube, axis=1).max()) + 1.0
        todos = np.vstack(puntos)
        rejilla = cc.VasosEnRejilla(read_vtp(vaso_path), todos.min(axis=0) - alcance,
                                    todos.max(axis=0) + alcance, cuello, exclusion_radius(cuello_mm))

        def choques(camino):
            golpes = []
            for mm, q in cc.muestras(camino):
                Mq = M.copy()
                Mq[:3, 3] = q
                golpes.append((mm, rejilla.contactos(cc.mover(nube, Mq))))
            return cc.tramos_con_choque(golpes)

        # El camino corto va dentro de la rejilla del largo: se aparta menos.
        if marked and hoja_mm and hoja_mm + cc.MARGEN_CORTO_MM < avance:
            corto = cc.recorrido(entry, target, posicion, punta, hoja_mm + cc.MARGEN_CORTO_MM, por_defecto=False)
            if not choques(corto):
                largo_corto = float(sum(np.linalg.norm(b - a) for a, b in zip(corto[:-1], corto[1:])))
                return CaminoDelEnsayo(corto, largo_corto, True, [])
        tramos = choques(puntos)
    except Exception as exc:  # noqa: BLE001 — el ensayo sale igual, sin comprobar
        logger.warning("Rehearsal path check failed: %s", exc)
        return sin_comprobar("No se pudo comprobar el recorrido contra los vasos.")
    return CaminoDelEnsayo(puntos, largo, True, tramos)


# ── El clip, girado hacia el corredor de abordaje ─────────────────────────── #

@router.post(
    "/clips/align",
    response_model=ClipAlignResult,
    summary="Giro que deja el mango del clip hacia la entrada del corredor",
    description=(
        "Calcula el giro alrededor de la normal que pone el mango del clip "
        "mirando a la entrada de la trayectoria de abordaje. Solo el giro: las "
        "hojas siguen en el plano del cuello y la pieza no cambia. Hacia dónde "
        "sale el mango se MIDE en la malla de la pieza, porque no es el mismo "
        "lado en todas las familias.\n\n"
        "`residual_deg` es lo que el giro no puede cerrar: el ángulo que queda "
        "entre el mango y el corredor. Si el corredor llega por la normal del "
        "cuello, o el mango de la pieza sale por ella, ningún giro lo orienta: "
        "`applicable` es false, `reason` dice por qué y `rotation_deg` es el "
        "que venía.\n\n"
        "No coloca ni guarda nada, y no comprueba que el aplicador quepa por "
        "el corredor."
    ),
)
def align_clip(req: ClipAlignRequest) -> ClipAlignResult:
    # `def` y sin el cerrojo de la sesión: es cálculo (leer la malla de la
    # pieza y cortarla) que no escribe nada, así que va al pool de hilos y no
    # hace cola detrás de un plan o de un ensayo de la misma sesión.
    if not session_exists(req.session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{req.session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    pl = req.placement
    _exigir_clips_conocidos([pl])

    from services.clip_alineacion import giro_hacia_entrada, mango_local, residual_con_giro

    def _como_estaba(motivo: str, **extra) -> ClipAlignResult:
        return ClipAlignResult(applicable=False, rotation_deg=pl.rotation_deg,
                               residual_deg=None, reason=motivo, **extra)

    try:
        # La misma malla que se coloca y se ensaya: el mango que se mide es el
        # de la pieza que se ve.
        local = _clip_geometry_for(pl.clip_id, session_subdir(req.session_id, "meshes"))
        mango = mango_local(local)
    except ValueError as exc:
        # Una pieza sin mango que medir no es un error del usuario ni del
        # servidor: es un «no aplica» más, y el clip se queda como estaba.
        logger.info("Clip align — session=%s clip=%s sin mango medible: %s",
                    req.session_id, pl.clip_id, exc)
        return _como_estaba(str(exc))

    r = giro_hacia_entrada(
        (pl.position.x, pl.position.y, pl.position.z),
        tuple(pl.normal) if pl.normal else (0.0, 0.0, 1.0),
        (req.trajectory_entry.x, req.trajectory_entry.y, req.trajectory_entry.z),
        mango, pl.rotation_deg,
    )
    logger.info("Clip align — session=%s clip=%s mango=(%.2f, %.2f, %.2f) aplica=%s giro=%.1f",
                req.session_id, pl.clip_id, *mango, r.aplica, r.giro_deg)
    if not r.aplica:
        return _como_estaba(r.motivo)
    ideal = _giro_api(r.giro_deg)
    posicion = (pl.position.x, pl.position.y, pl.position.z)
    normal = tuple(pl.normal) if pl.normal else (0.0, 0.0, 1.0)
    libre = _giro_sin_choque(req.session_id, local, posicion, normal, ideal)
    if libre.comprobado and libre.giro is None:
        return _como_estaba(MOTIVO_NINGUN_GIRO_LIBRE, ideal_rotation_deg=ideal,
                            collision_checked=True)
    giro = ideal if libre.giro is None else libre.giro
    residual = r.residual_deg if giro == ideal else residual_con_giro(
        posicion, normal, (req.trajectory_entry.x, req.trajectory_entry.y, req.trajectory_entry.z),
        mango, giro)
    return ClipAlignResult(
        applicable=True,
        rotation_deg=giro,
        residual_deg=round(residual, 1) if residual is not None else None,
        reason="",
        ideal_rotation_deg=ideal,
        collision_checked=libre.comprobado,
        avoided_collision=libre.comprobado and giro != ideal,
    )


# El panel añade «El clip queda como estaba» a cualquier «no aplica».
MOTIVO_NINGUN_GIRO_LIBRE = (
    "Con el clip en esta posición, ningún giro libra los vasos: la hoja entra en un "
    "vaso fuera del cuello")

#: Cada cuánto se prueba el giro, a un lado y otro del ideal.
_PASO_GIRO_DEG = 5.0


def _giro_api(grados: float) -> float:
    """A (−180, 180] y a centésimas: redondear −179,996 daría −180,00, fuera del rango."""
    g = round(-((-grados + 180.0) % 360.0 - 180.0), 2)
    return 180.0 if g <= -180.0 else g


@_dataclass(frozen=True)
class GiroLibre:
    #: El giro libre más cercano al ideal; None si ninguno libra o no se comprobó.
    giro: float | None
    comprobado: bool


def _giro_sin_choque(session_id: str, local, posicion, normal, ideal: float) -> GiroLibre:
    """El giro más cercano a `ideal` con el que el clip no entra en un vaso.

    La misma pregunta que el plan («Choque fuera del cuello»): lo que el clip mete
    en la luz de un vaso más allá de la tolerancia, fuera de la esfera del cuello.
    Se barre con la rejilla rápida (`clip_choque`) y el elegido se confirma con
    la prueba del plan, para que alinear y colocar no se contradigan. Sin malla
    de vasos o sin cuello medido no se puede separar el cuello: no se comprueba.
    """
    import numpy as np

    from services import clip_choque as cc
    from services import devices
    from services.clip_fit import exclusion_radius
    from services.segmentation import read_vtp

    vaso_path = session_subdir(session_id, "meshes") / "vessel_tree.vtp"
    cuello_mm = _load_float(session_id, "morpho.neck_mm", 0.0)
    if not vaso_path.exists() or cuello_mm <= 0.1:
        return GiroLibre(None, False)
    cuello = (_load_float(session_id, "morpho.neck_origin_x", 0.0),
              _load_float(session_id, "morpho.neck_origin_y", 0.0),
              _load_float(session_id, "morpho.neck_origin_z", 0.0))
    radio = exclusion_radius(cuello_mm)
    try:
        vaso = read_vtp(vaso_path)
        puntos = cc.puntos_del_clip(local)
        alcance = float(np.linalg.norm(puntos, axis=1).max()) + 1.0
        p = np.asarray(posicion, dtype=float)
        rejilla = cc.VasosEnRejilla(vaso, p - alcance, p + alcance, cuello, radio)
        pasos = int(180.0 // _PASO_GIRO_DEG)
        orden = [0.0] + [s * k * _PASO_GIRO_DEG for k in range(1, pasos + 1) for s in (+1, -1)]
        vistos: set[float] = set()
        for delta in orden:
            giro = _giro_api(ideal + delta)
            if giro in vistos:
                continue
            vistos.add(giro)
            t = devices.pose_transform(tuple(p), tuple(normal), giro)
            if rejilla.contactos(cc.mover(puntos, cc.matriz(t))) > 0:
                continue
            # Confirmado con la prueba del plan, que es la que verá el panel.
            if devices.vessel_overlap(vaso, devices.apply_transform(local, t), cuello, radio) == 0:
                return GiroLibre(giro, True)
    except Exception as exc:  # noqa: BLE001 — sin comprobar, se dice; no tumba la ruta
        logger.warning("Clip align collision sweep failed: %s", exc)
        return GiroLibre(None, False)
    return GiroLibre(None, True)


# ── Mapa de calor del clip: qué cubre y con qué presión ─────────────────────── #

@router.post(
    "/clips/field/{session_id}",
    response_model=ClipFieldResult,
    summary="Mapa de calor del clip (estimación geométrica)",
    description=(
        "Pinta el saco y el anillo de cuello según lo que cubren las hojas y la fuerza "
        "mínima de catálogo de cada clip frente a la ventana de fuerza del cuello (manda "
        "el peor clip). Los porcentajes son del disco del cuello. No modela pared ni deformación."
    ),
)
def clip_field(session_id: str, req: ClipPlanRequest) -> ClipFieldResult:
    # `def`, no `async def`: son ~300 ms de VTK y el visor lo pide al arrastrar el
    # clip; en el pool de hilos no bloquea el bucle de eventos.
    # Manda la sesión de la ruta; `req.session_id` se ignora (el modelo es el
    # mismo que el de /clips/plan y lo trae por compatibilidad).
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    if not req.placements:
        raise HTTPException(status_code=409, detail="No hay ningún clip colocado que evaluar.")
    _exigir_clips_conocidos(req.placements)
    import vtk
    from services import devices
    from services import clip_field as cf
    from services.segmentation import read_vtp

    meshes_dir = session_subdir(session_id, "meshes")
    sac_name = read_state(session_id, "morpho.sac_vtp_name", "") or "aneurysm_sac.vtp"
    sac_path = meshes_dir / sac_name
    if not sac_path.exists():
        raise HTTPException(status_code=409, detail=(
            "No hay un saco aislado sobre el que pintar. Marca el plano del cuello en "
            "Morfometría: sin el saco cerrado no se puede estimar la cobertura."))
    neck_mm = _load_float(session_id, "morpho.neck_mm", 0.0)
    if neck_mm <= 0.1:
        raise HTTPException(status_code=409, detail=(
            "No hay cuello medido: la ventana de fuerza depende de su anchura."))
    neck_origin = tuple(_load_float(session_id, f"morpho.neck_origin_{a}", 0.0) for a in "xyz")
    neck_axis = (
        _load_float(session_id, "morpho.axis_x", 0.0),
        _load_float(session_id, "morpho.axis_y", 0.0),
        _load_float(session_id, "morpho.axis_z", 1.0),
    )

    sac = read_vtp(sac_path)
    vessel_path = meshes_dir / "vessel_tree.vtp"
    # Sin árbol de vasos se pinta solo el saco: el anillo es contexto, no requisito.
    ring = (cf.vessel_ring(read_vtp(vessel_path), neck_origin, neck_axis, neck_mm)
            if vessel_path.exists() else vtk.vtkPolyData())
    mesh = cf.field_mesh(sac, ring)
    pts = cf.points_of(mesh)

    index = _catalogue_index()
    per_clip: list = []
    forces: list[float] = []
    criteria: list[ClipCriterion] = []
    names: list[str] = []
    band_min, provisional, sin_ficha = False, False, False
    # La fuerza objetivo del (primer) clip con ficha y su banda: la tarjeta la
    # escribe igual que Fabricación y el pedido (F1-202).
    fuerza: dict | None = None
    for pl in req.placements:
        local = _clip_geometry_for(pl.clip_id, meshes_dir)
        t = devices.pose_transform(
            (pl.position.x, pl.position.y, pl.position.z),
            tuple(pl.normal) if pl.normal else (0.0, 0.0, 1.0), pl.rotation_deg)
        world = devices.apply_transform(local, t)
        spec = index.get(pl.clip_id)
        if spec is None and pl.clip_id.startswith("navarro:"):
            # Una mordaza estirada no está en el catálogo (solo las tallas
            # dibujadas), pero es una pieza de la familia con su ficha.
            from services.navarro import spec_for_id
            spec = spec_for_id(pl.clip_id)
        if spec is None:
            sin_ficha = True
            # Sin ficha: la hoja se mide en la malla LOCAL (la caja de mundo de un clip
            # girado no mide su largo); sin fuerza no hay presión.
            b = local.GetBounds()
            length = max(b[1] - b[0], b[3] - b[2], b[5] - b[4])
            frame = cf.blade_frame(world, length_mm=length, blade_width_mm=0.5, blade_height_mm=1.4,
                                   neck_mm=neck_mm, neck_axis=neck_axis, pose=t)
            names.append(_custom_clip_name(session_id, pl.clip_id)
                         if pl.clip_id.startswith("custom:") else pl.clip_id)
            forces.append(0.0)
        else:
            frame = cf.blade_frame(world, length_mm=spec.blade_length_mm, blade_width_mm=spec.blade_width_mm,
                                   blade_height_mm=spec.blade_height_mm, neck_mm=neck_mm,
                                   neck_axis=neck_axis, pose=t)
            # La fuerza es el mínimo de la banda: la presión estimada es una cota
            # inferior, nunca una promesa de cierre.
            lo, hi = spec.force_band
            forces.append(float(lo))
            band_min = band_min or hi > lo
            provisional = provisional or spec.force_provisional
            if fuerza is None and spec.force_provisional:
                from services.navarro import force_statement
                fuerza = force_statement(spec.closing_force_g)
            names.append(spec.name)
            # Los criterios son los del primer clip CON ficha: un importado delante no
            # debe dejar el veredicto sin criterios (y salir «ok» sin evaluar nada).
            if not criteria:
                criteria = _criteria_out(evaluate_clip(spec, _build_case(session_id, None)))
        per_clip.append(cf.classify(pts, frame, neck_origin=neck_origin, neck_axis=neck_axis, neck_mm=neck_mm))
    coverage = cf.combine_coverage(per_clip)
    # Cada clip se juzga con su propia fuerza frente a la ventana del cuello y manda
    # el peor: sumar las fuerzas de un tándem lo pintaba siempre de «exceso».
    loads = [cf.clip_load(mesh, cov, force_g=f, neck_mm=neck_mm) for cov, f in zip(per_clip, forces)]
    in_neck = cf.neck_disc(pts, neck_origin=neck_origin, neck_axis=neck_axis, neck_mm=neck_mm)
    s = cf.summarize(mesh, coverage, in_neck=in_neck, loads=loads, force_is_band_min=band_min,
                     force_provisional=provisional, neck_mm=neck_mm)
    vertex_verdicts, vertex_pressure = cf.vertex_loads(per_clip, loads)
    colors = cf.colorize(coverage, vertex_verdicts)
    force_total = sum(forces)
    # Escritura atómica: dos peticiones solapadas (arrastre con debounce) no deben
    # servir un .vtp a medio escribir ni mezclar el de otra.
    import os
    import uuid
    tmp_path = meshes_dir / f"clip_field.{uuid.uuid4().hex}.tmp.vtp"
    cf.write_field(mesh, coverage, vertex_pressure, colors, tmp_path)
    os.replace(tmp_path, meshes_dir / "clip_field.vtp")

    # Un clip que no toca el cuello («sin_contacto») no sirve: cuenta como fallo.
    crit_verdicts = {c.verdict for c in criteria}
    if ("fail" in crit_verdicts or s.pressure_verdict in ("insuficiente", "exceso", "sin_contacto")
            or s.covered_pct < 50):
        verdict = "fail"
    # «sin_fuerza» (pinza pero sin fuerza conocida) avisa: lo desconocido no es malo.
    elif ("warn" in crit_verdicts or s.pressure_verdict in ("aceptable", "sin_fuerza")
          or s.residual_pct > 10):
        verdict = "warn"
    else:
        verdict = "ok"
    # La nota no debe contradecir las cifras: con algún clip con ficha sí hay presión,
    # pero solo cuenta la fuerza de esos.
    if sin_ficha and force_total > 0:
        note = s.note + " Hay clips importados sin ficha: la presión solo cuenta la fuerza de los clips con ficha."
    elif sin_ficha:
        note = s.note + " Clip importado sin ficha: sin fuerza de catálogo, la presión no se puede estimar."
    else:
        note = s.note
    # Para el informe (F1-229), con la huella de ESTA colocación: el visor lo
    # pide también mientras se arrastra, y solo vale si coincide con la guardada.
    from services.device_state import save_clip_evaluation
    save_clip_evaluation(session_id, "field", {
        "verdict": verdict, "covered_pct": s.covered_pct, "residual_pct": s.residual_pct,
        "pressure_verdict": s.pressure_verdict,
    }, clips=[(pl.clip_id, [pl.position.x, pl.position.y, pl.position.z],
               float(pl.rotation_deg), list(pl.normal) if pl.normal else None)
              for pl in req.placements])
    return ClipFieldResult(
        field_mesh_url=f"{mesh_url(session_id, 'clip_field.vtp')}?v={int(time.time() * 1000)}",
        scalars={"coverage": "uint8", "pressure_g_mm2": "float32", "colors": "uint8x3"},
        summary=ClipFieldSummary(
            covered_pct=s.covered_pct, residual_pct=s.residual_pct, unreached_pct=s.unreached_pct,
            contact_area_mm2=s.contact_area_mm2, force_g=s.force_g, force_is_band_min=s.force_is_band_min,
            force_provisional=s.force_provisional, pressure_g_mm2=s.pressure_g_mm2,
            force_target_g=(fuerza["target_g"] if fuerza and len(req.placements) == 1 else 0.0),
            force_band_g=(list(fuerza["band_g"]) if fuerza and len(req.placements) == 1 else []),
            force_statement=(fuerza["text"] if fuerza else ""),
            window_g_mm2=list(s.window_g_mm2), pressure_verdict=s.pressure_verdict,
            force_window_g=list(s.force_window_g), neck_evaluated=s.neck_evaluated,
            clips=[ClipFieldClip(name=nm, force_g=ld.force_g, verdict=ld.verdict)
                   for nm, ld in zip(names, loads)],
            verdict=verdict,
            criteria=criteria, clip_name=" + ".join(names), note=note),
    )


# ── Cómo queda el aneurisma con el clip puesto ──────────────────────────────── #

def _caida_de(cid: str, meshes_dir) -> float:
    """Cuánto baja el canto inferior de la hoja desde el centro de la mordaza (mm).

    De la geometría real de las HOJAS, acotada por la ficha
    (services/luz_tras_clip.mordaza_de): la ficha de un NAVARRO dice 4,4 mm de
    alto, pero las hojas de la T1 recta bajan 1,18 mm (su cuerpo, 2,35) y las del
    T3 angulado, que sube al doblarse, 1,19. La colocación por defecto,
    la oclusión y la luz tras el clip usan esta misma cifra.
    """
    from services.luz_tras_clip import mordaza_de

    spec = _catalogue_index().get(cid)
    m = mordaza_de((0.0, 0.0, 0.0), (0.0, 0.0, 1.0), 0.0, _clip_geometry_for(cid, meshes_dir), 0.0,
                   largo_hoja_mm=float(getattr(spec, "blade_length_mm", 0.0) or 0.0),
                   alto_hoja_mm=float(getattr(spec, "blade_height_mm", 0.0) or 0.0))
    return max(0.0, -m.z_min)


@functools.lru_cache(maxsize=512)
def _caida_hoja_mm(clip_id: str) -> float:
    """`_caida_de` para los clips del catálogo, que no dependen de la sesión."""
    from pathlib import Path
    try:
        return _caida_de(clip_id, Path("."))
    except Exception as exc:  # noqa: BLE001 — sin geometría, sin subida
        logger.warning("Caída de la hoja sin calcular para %s: %s", clip_id, exc)
        return 0.0


def _canto_inferior_mm(session_id: str, clip: dict) -> float:
    """Cuánto baja el canto inferior de la hoja desde el centro de la mordaza (mm)."""
    cid = str(clip.get("clip_id", ""))
    if cid.startswith("custom:"):
        return _caida_de(cid, session_subdir(session_id, "meshes"))
    return _caida_hoja_mm(cid)


def _luz_tras_clip(session_id: str, colocados: list[dict], sac):
    """La luz que dejan los clips colocados en la arteria madre y en las ramas."""
    import numpy as np

    from services.branch_origins import thaw_scan
    from services.luz_tras_clip import (PERDIDA_MINIMA_PCT, LuzTrasClip, luz_de_la_madre, luz_de_las_ramas,
                                        mordaza_de, resumir, subida_para_liberar)
    from services.segmentation import read_vtp

    meshes_dir = session_subdir(session_id, "meshes")
    vaso_path = meshes_dir / "vessel_tree.vtp"
    if not vaso_path.exists():
        return None
    cuello_mm = _load_float(session_id, "morpho.neck_mm", 0.0)
    index = _catalogue_index()
    mordazas = []
    for c in colocados:
        cid = str(c.get("clip_id", ""))
        normal = c.get("normal") or [0.0, 0.0, 1.0]
        giro = float((c.get("orientation") or [0.0, 0.0, 0.0])[2])
        spec = index.get(cid)
        mordazas.append(mordaza_de(c.get("position", [0.0, 0.0, 0.0]), normal, giro,
                                   _clip_geometry_for(cid, meshes_dir), cuello_mm,
                                   float(getattr(spec, "fenestration_mm", 0.0) or 0.0),
                                   float(getattr(spec, "blade_length_mm", 0.0) or 0.0),
                                   float(getattr(spec, "blade_height_mm", 0.0) or 0.0)))
    # El plano del cuello separa aneurisma de arteria, sea cual sea la altura del clip.
    eje = np.array([_load_float(session_id, f"morpho.axis_{k}", 0.0) for k in "xyz"])
    origen = np.array([_load_float(session_id, f"morpho.neck_origin_{k}", float("nan")) for k in "xyz"])
    if np.all(np.isfinite(origen)) and np.linalg.norm(eje) > 1e-9:
        for z in mordazas:
            z.cuello_origen, z.cuello_normal = origen, eje / np.linalg.norm(eje)
    vaso = read_vtp(vaso_path)
    r = LuzTrasClip(apertura_mm=2.0 * max(z.medio_y for z in mordazas))
    linea = meshes_dir / "centerline_points.npz"
    if linea.exists():
        from services.ivus_virtual import en_lesion
        with np.load(linea) as d:
            pts = d["points"].astype(float)
        arco = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))])
        r.secciones = luz_de_la_madre(pts, arco, vaso, mordazas, en_lesion(pts, sac, vaso))
        if r.peor is not None and 100.0 - r.peor.libre_pct >= PERDIDA_MINIMA_PCT:
            r.subida_mm = subida_para_liberar(r.secciones, mordazas)
    else:
        r.sin_linea = True
    scan = thaw_scan(session_id)
    if scan is not None:
        r.ramas = luz_de_las_ramas(scan.origins, mordazas)
    r.resumen = resumir(r)
    return r


@router.get(
    "/clips/occlusion/{session_id}",
    response_model=OcclusionOut,
    summary="How much aneurysm is left once the placed clip closes",
    description=(
        "Splits the isolated sac at the level where the clip closes and measures "
        "both sides: what leaves the circulation and what stays connected to the "
        "parent artery — the remnant.\n\n"
        "This is the answerable half of «simulate the deformation». A wall "
        "deformation needs the wall's thickness, its mechanical properties and "
        "the intraluminal pressure; none is measurable here (the wall is "
        "0.05–0.5 mm and the voxel 0.32) and there is nothing to validate it "
        "against. What IS answerable, and is the clinical question, is how much "
        "aneurysm is left: complete occlusion, neck remnant, or residual "
        "aneurysm.\n\n"
        "Geometry, not mechanics. It does not model how the wall yields."
    ),
)
@_de_una_en_una_por_sesion
def clip_occlusion(session_id: str) -> OcclusionOut:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    from services.clip_outcome import occlusion_after_clip
    from services.segmentation import read_vtp, write_vtp

    meshes_dir = session_subdir(session_id, "meshes")
    sac_name = read_state(session_id, "morpho.sac_vtp_name", "")
    sac_path = meshes_dir / (sac_name or "aneurysm_sac.vtp")
    sac = read_vtp(sac_path) if sac_path.exists() else None

    eje = (
        _load_float(session_id, "morpho.axis_x", 0.0),
        _load_float(session_id, "morpho.axis_y", 0.0),
        _load_float(session_id, "morpho.axis_z", 1.0),
    )
    cuello = (
        _load_float(session_id, "morpho.neck_origin_x", 0.0),
        _load_float(session_id, "morpho.neck_origin_y", 0.0),
        _load_float(session_id, "morpho.neck_origin_z", 0.0),
    )

    from services.device_state import read_clips
    colocados = read_clips(session_id)
    if not colocados:
        raise HTTPException(
            status_code=409,
            detail=("No hay ningún clip colocado. Coloca uno en Dispositivos "
                    "para medir cómo queda el aneurisma."))

    # Con varios clips manda el MÁS PROXIMAL: es su línea de cierre la que
    # separa el saco de la arteria, y lo que quede por encima ya está excluido
    # por él. Con un montaje en fila es una aproximación del conjunto, y se dice.
    import numpy as _np
    n = _np.asarray(eje, dtype=float)
    n = n / (float(_np.linalg.norm(n)) or 1.0)
    origen_cuello = _np.asarray(cuello, dtype=float)

    def _altura(c) -> float:
        p = _np.asarray(c.get("position", [0.0, 0.0, 0.0]), dtype=float)
        return float(_np.dot(p - origen_cuello, n))

    proximal = min(colocados, key=_altura)
    # La línea de cierre es el canto inferior de la hoja, no el centro de la
    # mordaza: las hojas aplastan todo lo que abarcan de alto, y lo que queda
    # entre ese canto y el centro está pinzado, no comunicado. Cortar por el
    # centro contaba como muñón media hoja de saco aplastado: con el clip nuevo,
    # que nace media hoja encima del cuello, salía «aneurisma residual» donde la
    # luz tras el clip veía el cuello cerrado. Es el mismo canto que usa
    # services/luz_tras_clip.py.
    corte = _np.asarray(proximal.get("position", [0.0, 0.0, 0.0]), dtype=float)
    try:
        canto = _canto_inferior_mm(session_id, proximal)
        n_hoja = _np.asarray(proximal.get("normal") or n, dtype=float)
        n_hoja = n_hoja / (float(_np.linalg.norm(n_hoja)) or 1.0)
        corte = corte - n_hoja * canto
    except Exception as exc:  # noqa: BLE001 — sin geometría, el centro como antes
        logger.warning("Canto de la hoja sin calcular en %s: %s", session_id, exc)

    res = occlusion_after_clip(sac, tuple(corte), tuple(n),
                               neck_origin=cuello, neck_axis=tuple(n))

    # El muñón, para pintarlo: es lo único de esta medida que se ve.
    remnant_url = None
    if res.remnant_poly is not None and res.remnant_poly.GetNumberOfPoints() > 0:
        nombre = "aneurysm_remnant.vtp"
        write_vtp(res.remnant_poly, meshes_dir / nombre)
        remnant_url = f"{mesh_url(session_id, nombre)}?v={int(time.time() * 1000)}"

    avisos = list(res.cautions)
    if len(colocados) > 1:
        avisos.insert(0, (
            f"Hay {len(colocados)} clips colocados y la medida usa la línea de "
            f"cierre del más proximal. Para un montaje en fila es una "
            f"aproximación del conjunto."))

    # La otra mitad: cuánta luz queda en la arteria madre y en las ramas. Un
    # fallo aquí no puede quitar la medida de la oclusión.
    luz = None
    try:
        luz = _luz_tras_clip(session_id, colocados, sac)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Luz tras el clip sin medir en %s: %s", session_id, exc, exc_info=True)

    # El informe dice si el clip se comprobó (F1-229): se guarda con la huella
    # de los clips de ahora, y moverlos la invalida.
    from services.device_state import save_clip_evaluation
    save_clip_evaluation(session_id, "occlusion",
                         {"outcome": res.outcome, "summary": res.summary})
    # La luz depende del giro y de la inclinación: su huella es la pose entera.
    if luz is not None:
        save_clip_evaluation(session_id, "lumen", {"summary": luz.resumen})

    def _seccion(s):
        return ParentLumenSection(arc_mm=round(s.arc_mm, 2), area_mm2=round(s.area_mm2, 2),
                                  free_mm2=round(s.libre_mm2, 2), free_pct=round(s.libre_pct, 1))

    extra = {}
    if luz is not None:
        extra = dict(
            parent_measured=not luz.sin_linea and bool(luz.secciones),
            parent_sections=[_seccion(s) for s in luz.secciones],
            parent_worst=_seccion(luz.peor) if luz.peor else None,
            branch_lumen=[BranchLumenOut(
                index=b.index, position_mm=Position3D(x=b.posicion[0], y=b.posicion[1], z=b.posicion[2]),
                calibre_mm=round(b.calibre_mm, 2), distance_mm=round(b.distancia_mm, 2),
                free_pct=round(b.libre_pct, 1)) for b in luz.ramas],
            jaw_aperture_mm=round(luz.apertura_mm, 2),
            parent_raise_mm=(None if luz.subida_mm is None else round(luz.subida_mm, 2)),
            lumen_summary=luz.resumen,
        )

    return OcclusionOut(
        **extra,
        outcome=res.outcome,
        sac_volume_mm3=res.sac_volume_mm3,
        excluded_mm3=res.excluded_mm3,
        remnant_mm3=res.remnant_mm3,
        remnant_fraction_pct=round(res.remnant_fraction * 100, 1),
        remnant_width_mm=res.remnant_width_mm,
        summary=res.summary,
        cautions=avisos,
        remnant_mesh_url=remnant_url,
        clip_name=str(proximal.get("name", "")),
    )
