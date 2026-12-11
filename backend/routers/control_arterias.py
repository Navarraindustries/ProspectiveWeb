"""Orden de control de las arterias (services/control_arterias.py)."""
from __future__ import annotations

import asyncio
import math
from pathlib import Path

import numpy as np
from fastapi import APIRouter, HTTPException

from models.control_arterias import ArteriaOut, ControlArteriasRequest, ControlArteriasResult
from models.detection import Position3D
from services.errores import mensaje_error
from services.segmentation import read_vtp
from services.sessions import read_state, session_exists, session_subdir

router = APIRouter(prefix="/api", tags=["control-arterias"])

_FICHERO = "control_arterias.json"
_LINEAS = "control_arterias.npz"


def _carpeta(session_id: str) -> Path:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    return session_subdir(session_id, "meshes")


def _numero(session_id: str, clave: str) -> float:
    try:
        return float(read_state(session_id, clave, "") or "nan")
    except ValueError:
        return float("nan")


def _cuello(session_id: str, meshes: Path):
    """(punto, medido, saco cerrado o None). Sin cuello medido, el centro de la lesión."""
    saco_f = meshes / (read_state(session_id, "morpho.sac_vtp_name", "") or "aneurysm_sac.vtp")
    p = tuple(_numero(session_id, f"morpho.neck_origin_{k}") for k in "xyz")
    if not any(math.isnan(v) for v in p):
        return p, True, (read_vtp(saco_f) if saco_f.exists() else None)
    from routers.centerline import _lesion_mesh
    # Sin candidato elegido, `_lesion_mesh` da el primero de la lista: aquí no
    # vale, las arterias se trazarían hasta otro sitio.
    elegido = read_state(session_id, "detect.selected_candidate", "")
    lesion = _lesion_mesh(session_id, meshes) if elegido else None
    if lesion is None or not lesion.exists():
        raise ValueError("Marca antes el aneurisma: elige el candidato en Detección o mide el cuello en Morfometría.")
    return tuple(float(v) for v in read_vtp(lesion).GetCenter()), False, None


def _leer_lineas(f: Path, marca: str) -> dict:
    """Las líneas ya trazadas, si son de esta malla y de este cuello."""
    if not f.exists():
        return {}
    try:
        with np.load(f, allow_pickle=False) as z:
            if str(z["marca"]) != marca:
                return {}
            return {tuple(float(v) for v in z[f"c{i}"]): (z[f"p{i}"], z[f"r{i}"]) for i in range(int(z["n"]))}
    except Exception:  # noqa: BLE001 — un fichero dañado es como no tenerlo
        return {}


def _trazar(session_id: str, meshes: Path, req: ControlArteriasRequest) -> ControlArteriasResult:
    from services.control_arterias import trazar
    malla_f = meshes / "vessel_tree.vtp"
    cuello, medido, saco = _cuello(session_id, meshes)
    marca = f"{malla_f.stat().st_mtime_ns}|{cuello}"
    lineas = _leer_lineas(meshes / _LINEAS, marca)
    clics = [(a.id, (a.clic.x, a.clic.y, a.clic.z), a.cierre_mm) for a in req.arterias]
    hechas = trazar(read_vtp(malla_f), cuello, clics, saco, lineas) if clics else []
    vivos = {c[1] for c in clics}
    lineas = {k: v for k, v in lineas.items() if k in vivos}
    datos: dict = {"marca": np.array(marca), "n": np.array(len(lineas))}
    for i, (c, (p, r)) in enumerate(lineas.items()):
        datos |= {f"c{i}": np.array(c), f"p{i}": p, f"r{i}": r}
    np.savez(meshes / _LINEAS, **datos)
    out = ControlArteriasResult(
        cuello=Position3D(x=cuello[0], y=cuello[1], z=cuello[2]), cuello_medido=medido,
        arterias=[ArteriaOut(
            id=m.id, papel=m.papel, nombre=m.nombre.strip(), clic=m.clic,
            puntos=[[round(float(v), 3) for v in p] for p in a.puntos],
            radios=[round(float(v), 3) for v in a.radios],
            largo_mm=round(a.largo_mm, 2), cierre_mm=round(a.cierre_mm, 2), diametro_mm=round(a.diametro_mm, 2),
            une_a=a.une_a, une_mm=round(a.une_mm, 2), avisos=a.avisos,
        ) for m, a in zip(req.arterias, hechas)])
    (meshes / _FICHERO).write_text(out.model_dump_json(), encoding="utf-8")
    return out


@router.put(
    "/control-arterias/{session_id}",
    response_model=ControlArteriasResult,
    summary="Trace the arteries marked around the aneurysm, in closing order",
    description=(
        "One centreline per marked artery, from the neck outwards (the measured sac is kept out of the mask). "
        "A line that runs into one already traced is cut there and says where it joins it. Replaces the saved "
        "list (meshes/control_arterias.json). Geometry only: no pressures or flow rates."
    ),
)
async def guardar_control_arterias(session_id: str, req: ControlArteriasRequest) -> ControlArteriasResult:
    meshes = _carpeta(session_id)
    if not (meshes / "vessel_tree.vtp").exists():
        raise HTTPException(status_code=409, detail="No hay malla vascular. Ejecuta la segmentación primero.")
    try:
        return await asyncio.to_thread(_trazar, session_id, meshes, req)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=mensaje_error("No se pudo trazar la arteria", exc))


@router.get(
    "/control-arterias/{session_id}",
    response_model=ControlArteriasResult | None,
    summary="The arteries saved for this session, if any",
)
async def leer_control_arterias(session_id: str) -> ControlArteriasResult | None:
    f = _carpeta(session_id) / _FICHERO
    if not f.exists():
        return None
    try:
        return ControlArteriasResult.model_validate_json(f.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 — un fichero dañado es como no haber marcado nada
        return None
