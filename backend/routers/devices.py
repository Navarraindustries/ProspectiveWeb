"""Clearing placed devices (clips / coils / stents).

The planners write both a mesh the 3D viewer draws and a session-state record
the PDF report and the DICOM SR read back. Until this router existed there was
no way to take a device off again: trying a second clip left the first one in
the report, and switching from a clip to a stent produced a plan describing
both. Removing a device therefore has to delete the mesh AND the state record —
either one left behind is a plan that disagrees with itself.
"""
from __future__ import annotations

import logging
import time

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from services.access import require_session
from services.auth_service import get_current_user
from services.database import get_db
from services.db_models import User

from models.clips import PlacedClipState, PlacedClipsState
from models.plan import DeviceClearResult, DeviceStrategyState
from services.device_state import (
    DEVICE_KINDS, clear_device, read_clips, read_coils, read_placed_clips, read_stent,
    save_placed_clips,
)
from services.resumen_dispositivos import resumen_dispositivos
from services.sessions import (mesh_url, read_state, session_exists, session_subdir,
                               write_state)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["devices"])


#: F1-188: la estrategia marcada como la del equipo. No la borra «Limpiar»:
#: limpiar es probar otra colocación, no cambiar de estrategia.
STRATEGY_KEY = "devices.strategy"
_STRATEGIES = ("clips", "coils", "stent", "stent_cl", "web")


def stored_strategy(session_id: str) -> str | None:
    value = read_state(session_id, STRATEGY_KEY, "")
    return value if value in _STRATEGIES else None


def _counts(session_id: str) -> dict[str, int]:
    """Cuántos hay de cada familia. El stent es uno, recto o de línea central."""
    stent = read_stent(session_id)
    cl = stent.get("kind") == "centerline" if stent else False
    return {"clips": len(read_clips(session_id)), "coils": len(read_coils(session_id)),
            "stent": int(bool(stent) and not cl), "stent_cl": int(cl)}


def _placed(session_id: str) -> list[str]:
    """Which device kinds currently hold a plan for this session."""
    out: list[str] = []
    if read_clips(session_id):
        out.append("clips")
    if read_coils(session_id):
        out.append("coils")
    if read_stent(session_id):
        out.append("stent")
    return out


def _mesh_urls(session_id: str, kinds: list[str]) -> dict[str, str]:
    """Cache-busted URL of each still-placed family's mesh, when the file exists."""
    meshes_dir = session_subdir(session_id, "meshes")
    stamp = int(time.time() * 1000)
    urls: dict[str, str] = {}
    for kind in kinds:
        for name in DEVICE_KINDS[kind][1]:
            if (meshes_dir / name).exists():
                urls[kind] = f"{mesh_url(session_id, name)}?v={stamp}"
                break
    return urls


def _placed_clips_from_report(session_id: str) -> PlacedClipsState | None:
    """La lista editable rehecha desde `devices.clips` (posición y giro; la
    inclinación no se guardaba y queda a 0). None si no hay clips con sitio."""
    clips: list[PlacedClipState] = []
    for i, c in enumerate(read_clips(session_id)):
        pos = c.get("position") if isinstance(c, dict) else None
        if not (isinstance(pos, list) and len(pos) == 3
                and all(isinstance(v, (int, float)) for v in pos)):
            continue
        ori = c.get("orientation") or [0.0, 0.0, 0.0]
        clip_id = str(c.get("clip_id") or c.get("name") or "")
        if not clip_id:
            continue
        clips.append(PlacedClipState(
            key=i, clip_id=clip_id, name=str(c.get("name") or clip_id),
            position=[float(v) for v in pos],
            rotation_deg=float(ori[2]) if len(ori) > 2 else 0.0,
        ))
    return PlacedClipsState(clips=clips, plan=None) if clips else None


def stored_placed_clips(session_id: str) -> PlacedClipsState | None:
    """La lista editable de clips guardada, con la URL de la malla de ESTA sesión.

    La verificación guardada lleva la URL de la sesión en la que se colocó;
    tras reanudar, la sesión viva tiene otro id y el fichero se copió a ella.
    """
    raw = read_placed_clips(session_id)
    if raw is None:
        # F1b-5: un guardado con clips colocados antes de F1a trae lo que
        # imprime el informe (`devices.clips`) pero no la lista editable, y
        # reanudar decía «Todavía no hay ningún clip» con el clip en el PDF.
        # La lista se rehace desde ahí, sin verificación: «Colocar y
        # verificar» la vuelve a dar.
        return _placed_clips_from_report(session_id)
    try:
        state = PlacedClipsState.model_validate(raw)
    except ValueError:
        logger.warning("Lista de clips guardada ilegible en %s", session_id)
        return None
    if state.plan is not None:
        url = _mesh_urls(session_id, ["clips"]).get("clips")
        if url is None:
            # Sin malla de clips la verificación no describe nada en pantalla.
            state.plan = None
        else:
            state.plan.clips_mesh_url = url
    return state


@router.put(
    "/devices/{session_id}/placed-clips",
    response_model=PlacedClipsState,
    summary="Store the editable list of placed clips",
    description=(
        "Stores the clip list as the devices panel edits it (pose and tilt of "
        "each clip) together with the verification of its last placement. The "
        "panel sends it after each successful placement. GET /devices and a "
        "session restore return it, so a resumed session gets editable clips "
        "back instead of bare meshes."
    ),
)
def put_placed_clips(
    session_id: str,
    req: PlacedClipsState,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> PlacedClipsState:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    # Es el trabajo de una sesión ligada a un paciente: solo quien lo ve.
    require_session(db, current_user, session_id)
    save_placed_clips(session_id, req.model_dump(mode="json"))
    return req


@router.get(
    "/devices/{session_id}",
    response_model=DeviceClearResult,
    summary="Which devices are currently placed",
    description=(
        "Lists the device kinds with a saved plan in this session. The devices "
        "panel uses it to enable its «Limpiar» actions after a session is resumed, "
        "when the browser has no memory of what was placed."
    ),
)
async def list_placed_devices(session_id: str) -> DeviceClearResult:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    remaining = _placed(session_id)
    return DeviceClearResult(
        cleared=[], remaining=remaining, meshes_removed=0,
        mesh_urls=_mesh_urls(session_id, remaining),
        placed_clips=stored_placed_clips(session_id),
        strategy=stored_strategy(session_id),
        placed_counts=_counts(session_id),
        summary=resumen_dispositivos(session_id),
    )


@router.put(
    "/devices/{session_id}/strategy",
    response_model=DeviceStrategyState,
    summary="Mark a device family as the team's strategy",
    description=(
        "Marks which device family (clips, coils, stent, stent_cl, web) is the "
        "strategy the team chose. GET /devices and a session restore return it, "
        "and the report lists that family under «Plan elegido» and the others "
        "as evaluated alternatives. `null` removes the mark. Clearing devices "
        "does not touch it."
    ),
)
def put_device_strategy(
    session_id: str,
    req: DeviceStrategyState,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> DeviceStrategyState:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    require_session(db, current_user, session_id)
    write_state(session_id, STRATEGY_KEY, req.strategy or "")
    return DeviceStrategyState(strategy=stored_strategy(session_id))


@router.delete(
    "/devices/{session_id}",
    response_model=DeviceClearResult,
    summary="Remove placed devices from the plan",
    description=(
        "Deletes the placed device meshes and the state records that feed the PDF "
        "report and the DICOM SR, so another device can be planned on a clean "
        "scene. `kind` clears one family (`clips`, `coils` or `stent` — the latter "
        "covers both the straight catalogue stent and the centreline-guided one); "
        "omit it to clear every device.\n\n"
        "Idempotent: clearing a device that was never placed succeeds and reports "
        "nothing removed."
    ),
)
def clear_devices_endpoint(
    session_id: str,
    current_user: Annotated[User | None, Depends(get_current_user)],
    kind: str | None = Query(
        None,
        description="Device family to clear: 'clips', 'coils' or 'stent'. Omit for all.",
    ),
) -> DeviceClearResult:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    if kind is not None and kind not in DEVICE_KINDS:
        raise HTTPException(
            status_code=422,
            detail=f"Tipo de dispositivo desconocido: '{kind}'. Usa {sorted(DEVICE_KINDS)}.",
        )

    kinds = [kind] if kind else list(DEVICE_KINDS)
    had = [k for k in _placed(session_id) if k in kinds]
    meshes_dir = session_subdir(session_id, "meshes")
    removed = 0

    for k in kinds:
        clear_device(session_id, k)
        for name in DEVICE_KINDS[k][1]:
            path = meshes_dir / name
            if path.exists():
                try:
                    path.unlink()
                    removed += 1
                except OSError as exc:  # noqa: BLE001 — state is already cleared
                    logger.warning("Could not delete %s for %s: %s", name, session_id, exc)

    logger.info("Cleared devices %s for session=%s (%d mesh file(s))", kinds, session_id, removed)
    # Colocar deja bloque y quitar también (UNI-177): un clip desaparecido del
    # plan se buscó en la cadena y no había nada. Limpiar lo que no estaba no
    # cambia el plan y no deja bloque.
    if had:
        from services.audit import ACT_DEVICE_CLEARED, audit_append
        audit_append(ACT_DEVICE_CLEARED, {"session_id": session_id, "kinds": kinds, "had": had,
                                          "meshes_removed": removed},
                     username=getattr(current_user, "username", "") or "")
    remaining = _placed(session_id)
    return DeviceClearResult(
        cleared=kinds, remaining=remaining, meshes_removed=removed,
        mesh_urls=_mesh_urls(session_id, remaining),
    )
