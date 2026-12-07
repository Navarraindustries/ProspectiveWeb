"""Coil embolization router."""
from __future__ import annotations

import logging
import math

import numpy as np

from fastapi import APIRouter, Depends, HTTPException
from typing import Annotated

from sqlalchemy.orm import Session

from services.access import require_session
from services.auth_service import get_current_user
from services.audit import audit_device
from services.database import get_db
from services.db_models import User

from models import (
    CoilConstructResult, CoilConstructStep,
    CoilLibraryItem, CoilPlanRequest, CoilPlanResult,
    CoilPreviewRequest, CoilPreviewResult,
)
from services.coils    import (
    catalogue_to_api, coils_for_aneurysm, estimate_coil_count, COIL_CATALOGUE,
    packing_assessment, project_packing, suggest_construct, _slug,
    PACKING_AIM, PACKING_MIN, PACKING_MAX,
)
from services.sessions import read_state, session_exists, session_subdir, mesh_url
from services.errores import mensaje_error

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["coils"])


def _load_float(session_id: str, key: str, default: float) -> float:
    try:
        raw = read_state(session_id, key, "")
        return float(raw) if raw else default
    except (ValueError, Exception):
        return default


@router.get(
    "/coils",
    response_model=list[CoilLibraryItem],
    summary="Get coil device library",
    description=(
        "Returns the endovascular coil library: Stryker Target, Penumbra Coil 400, "
        "MicroVention MicroPlex and Medtronic Axium, each size checked against its "
        "maker's size chart. Each entry includes loop diameter, length and coil type "
        "(framing/filling/finishing)."
    ),
)
async def get_coil_library() -> list[CoilLibraryItem]:
    return [CoilLibraryItem(**item) for item in catalogue_to_api()]


@router.get(
    "/coils/recommendations/{session_id}",
    response_model=CoilConstructResult,
    summary="Suggest a coil construct for the measured sac",
    description=(
        "Filters the catalogue by the measured dome diameter and proposes a "
        "framing → filling → finishing sequence sized to reach the planning "
        "target. Without morphometry it returns `feasible: false` rather than "
        "guessing a reference sac.\n\n"
        "This is the catalogue narrowed by published sizing rules, not a "
        "prescription: the operator chooses."
    ),
)
async def get_coil_recommendations(
    session_id: str,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> CoilConstructResult:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    # La propuesta lleva las medidas del saco de esa sesión: un profesional que no
    # ve al paciente tampoco ve sus medidas por la puerta del montaje.
    require_session(db, current_user, session_id)

    dome_mm = _load_float(session_id, "morpho.max_diameter_mm", 0.0)
    volume  = _load_float(session_id, "morpho.volume_mm3", 0.0)
    # F1-203: el cuello es el primer dato del montaje; con él se dice si hará
    # falta adyuvante, con la misma regla que el perfil endovascular.
    neck_mm = _load_float(session_id, "morpho.neck_mm", 0.0)
    dnr     = _load_float(session_id, "morpho.dnr", 0.0)
    c = suggest_construct(dome_mm, volume, neck_mm=neck_mm, dnr=dnr)

    return CoilConstructResult(
        steps=[
            CoilConstructStep(
                coil_id=_slug(s.spec.name),
                name=s.spec.name,
                manufacturer=s.spec.manufacturer,
                diameter_mm=s.spec.diameter_mm,
                length_cm=s.spec.length_cm,
                role=s.role,
                count=s.count,
                rationale=s.rationale,
            )
            for s in c.steps
        ],
        dome_mm=round(c.dome_mm, 2),
        volume_mm3=round(c.volume_mm3, 2),
        projected_packing=c.projected_packing,
        feasible=c.feasible,
        note=c.note,
        neck_mm=round(c.neck_mm, 2),
        wide_neck=c.wide_neck,
    )


@router.post(
    "/coils/{session_id}/construct/preview",
    response_model=CoilPreviewResult,
    summary="Projected packing of an edited coil montage",
    description=(
        "Takes the montage rows as the operator edited them (model and count "
        "per row) and returns the packing they would reach in the measured sac, "
        "read through the same rule as POST /coils/plan. Nothing is placed or "
        "persisted: it lets the montage card follow every edit before "
        "«Colocar el montaje»."
    ),
)
def preview_coil_construct(
    session_id: str, req: CoilPreviewRequest,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> CoilPreviewResult:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    # La proyección se calcula sobre el volumen medido de esa sesión: leerla es
    # leer datos de su paciente, así que pide la misma propiedad que guardar.
    require_session(db, current_user, session_id)

    id_to_spec = {_slug(c.name): c for c in COIL_CATALOGUE}
    desconocidos = [r.coil_id for r in req.rows if r.coil_id not in id_to_spec]
    if desconocidos:
        # Un id que no está en el catálogo no tiene volumen de hilo: sumarlo como
        # cero bajaría la proyección sin decir por qué.
        raise HTTPException(
            status_code=422,
            detail=f"Modelo de coil desconocido: {', '.join(desconocidos)}",
        )

    volume = _load_float(session_id, "morpho.volume_mm3", 0.0)
    packing, n = project_packing(
        [(id_to_spec[r.coil_id], r.count) for r in req.rows], volume,
    )
    a = packing_assessment(packing, n, volume_known=volume > 0)
    return CoilPreviewResult(
        projected_packing=packing,
        n_coils=n,
        packing_min=PACKING_MIN,
        meets_minimum=a.meets_minimum,
        durability=a.durability,
        warning=a.warning,
    )


@router.post(
    "/coils/plan",
    response_model=CoilPlanResult,
    summary="Compute coil embolization plan",
    description=(
        "Accepts a list of coil placements and measures the resulting packing "
        "density from the catalogue wire volumes and the sac volume recorded by "
        "morphometry.\n\n"
        "Returns that measurement and what it supports saying. It deliberately "
        "does NOT return an occlusion percentage: the Raymond-Roy grade is read "
        "off the post-procedure angiogram, and no published curve maps packing "
        "density onto it. "
        f"Warning below {PACKING_MIN * 100:.0f}%; planning aims at "
        f"{PACKING_AIM * 100:.0f}% (Sluzewski et al., AJNR 2004)."
    ),
)
def plan_coils(
    req: CoilPlanRequest,
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> CoilPlanResult:
    if not session_exists(req.session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{req.session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    # Un coil que no está en el catálogo contaba 0 de hilo y se guardaba en el
    # plan igual: la densidad salía baja y el informe listaba un coil sin datos.
    conocidos = {_slug(c.name) for c in COIL_CATALOGUE}
    desconocidos = sorted({pl.coil_id for pl in req.placements if pl.coil_id not in conocidos})
    if desconocidos:
        raise HTTPException(
            status_code=422,
            detail=f"Coil(s) que no están en el catálogo: {', '.join(desconocidos)}.",
        )

    # Load aneurysm volume from session morphometry (written after morpho computation)
    aneurysm_vol = _load_float(req.session_id, "morpho.volume_mm3", 0.0)

    total_wire_vol = 0.0
    if aneurysm_vol > 0 and req.placements:
        # Compute actual packing density from coil wire volumes
        # Match placed coil IDs back to catalogue entries for wire_volume_mm3
        id_to_spec = {_slug(c.name): c for c in COIL_CATALOGUE}

        for placement in req.placements:
            spec = id_to_spec.get(placement.coil_id)
            if spec:
                total_wire_vol += spec.wire_volume_mm3

        packing = total_wire_vol / aneurysm_vol if aneurysm_vol > 0 else 0.0
        packing = min(packing, PACKING_MAX)
    else:
        # Sin volumen del saco no hay divisor, así que no hay densidad. Antes
        # aquí se rellenaba con 0.08 por coil: un número inventado en el sitio
        # de uno medido. Ver `packing_assessment`.
        packing = 0.0

    assessment = packing_assessment(
        packing, len(req.placements), volume_known=aneurysm_vol > 0,
    )

    # ── Build the coil mass inside the real sac ──────────────────────────── #
    # Antes: cinco esferas de tamaño arbitrario centradas en el ORIGEN DEL
    # CUELLO, así que la maraña quedaba a caballo del cuello en vez de dentro
    # del saco, y su tamaño no significaba nada. Desde el aislamiento de saco
    # (Tier 2) existe `aneurysm_sac.vtp`, que es el cuerpo medido: la masa se
    # dibuja ahí dentro y con el volumen de hilo real, de modo que lo que se ve
    # lleno se corresponde con la densidad que dice la tarjeta.
    coils_url = ""
    try:
        import time
        from services import devices
        from services.segmentation import read_vtp, write_vtp

        meshes_dir = session_subdir(req.session_id, "meshes")
        sac_name = read_state(req.session_id, "morpho.sac_vtp_name", "")
        sac_path = meshes_dir / sac_name if sac_name else None

        world = None
        if sac_path is not None and sac_path.exists() and total_wire_vol > 0:
            sac = read_vtp(sac_path)
            # Plano del cuello para el orden de aparición (del domo al cuello):
            # origen y eje neck→domo de la morfometría. Sin plano medido, nada.
            claves = [f"morpho.neck_origin_{k}" for k in "xyz"] + [f"morpho.axis_{k}" for k in "xyz"]
            con_plano = all(read_state(req.session_id, c, "") != "" for c in claves)
            origen = np.array([_load_float(req.session_id, c, 0.0) for c in claves[:3]])
            eje = np.array([_load_float(req.session_id, c, 0.0) for c in claves[3:]])
            con_plano = con_plano and float(np.linalg.norm(eje)) > 1e-6
            world, _placed = devices.coil_mass_in_sac(
                sac, total_wire_vol,
                origen_cuello=origen if con_plano else None,
                normal_cuello=eje if con_plano else None,
            )
            if world.GetNumberOfPoints() == 0:
                world = None

        if world is None:
            # Sin saco aislado no hay dónde meterlos, así que se cae al proxy de
            # siempre. Pero ya no en el origen del CUELLO, que dejaba la maraña
            # a caballo de él: el centro del saco está a media altura del domo
            # sobre el cuello, siguiendo el eje que mide la morfometría.
            sac_r = ((3.0 * aneurysm_vol) / (4.0 * math.pi)) ** (1.0 / 3.0) if aneurysm_vol > 0 else 3.0
            half_dome = _load_float(req.session_id, "morpho.dome_height_mm", 0.0) / 2.0
            centre = tuple(
                _load_float(req.session_id, f"morpho.neck_origin_{k}", 0.0)
                + half_dome * _load_float(req.session_id, f"morpho.axis_{k}", 0.0)
                for k in ("x", "y", "z")
            )
            local = devices.make_coil_bundle(sac_r * 2.0, n=max(3, len(req.placements)))
            t = devices.pose_transform(centre, (0.0, 0.0, 1.0), 0.0)
            world = devices.apply_transform(local, t)

        write_vtp(world, meshes_dir / "coils_placed.vtp")
        coils_url = f"{mesh_url(req.session_id, 'coils_placed.vtp')}?v={int(time.time() * 1000)}"
    except Exception as exc:
        # Antes se seguía con una dirección de ejemplo que no existe y los coils
        # se guardaban igual.
        logger.exception("Coil mesh generation failed")
        raise HTTPException(
            status_code=500,
            detail=mensaje_error("No se pudo generar la malla de los coils; no se han guardado", exc),
        ) from exc

    # ── Persist placed coils for the report / session restore ────────────── #
    # Use the API catalogue (JSON-safe: coil_type already a plain string) keyed
    # by its id, which equals the slug the frontend sends as coil_id.
    _id_to_api = {item["id"]: item for item in catalogue_to_api()}
    from services.device_state import save_coils
    save_coils(req.session_id, [
        {
            "index": i + 1,
            "name": _id_to_api.get(pl.coil_id, {}).get("name", pl.coil_id),
            "position": [pl.position.x, pl.position.y, pl.position.z],
            "coil_type": _id_to_api.get(pl.coil_id, {}).get("coil_type", ""),
            "diameter_mm": _id_to_api.get(pl.coil_id, {}).get("diameter_mm", 0.0),
            "length_cm": _id_to_api.get(pl.coil_id, {}).get("length_cm", 0.0),
            "manufacturer": _id_to_api.get(pl.coil_id, {}).get("manufacturer", ""),
        }
        for i, pl in enumerate(req.placements)
    ])

    audit_device("coils", req.session_id, current_user, {
        "coils": [pl.coil_id for pl in req.placements],
        "packing_density": round(packing, 3),
    })
    return CoilPlanResult(
        coils_mesh_url=coils_url,
        total_packing_density=round(packing, 3),
        packing_min=PACKING_MIN,
        meets_minimum=assessment.meets_minimum,
        durability=assessment.durability,
        sources=assessment.sources,
        warning=assessment.warning,
    )
