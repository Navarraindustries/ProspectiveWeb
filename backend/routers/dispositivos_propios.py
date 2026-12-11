"""Dispositivos endovasculares propios (services/dispositivos_propios.py)."""
from __future__ import annotations

import asyncio
import time

import numpy as np
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from services import dispositivos_propios as dp
from services.errores import mensaje_error
from services.segmentation import write_vtp
from services.sessions import mesh_url, session_exists, session_subdir

router = APIRouter(prefix="/api", tags=["dispositivos-propios"])

MALLA = "propio.vtp"
DATOS = "propio.json"


class TramoOut(BaseModel):
    desde_mm: float
    hasta_mm: float
    paso_mm: float = Field(..., description="How far a wire advances in one turn")
    cobertura_pct: float = Field(..., description="Metal coverage at nominal diameter")


class DispositivoPropioOut(BaseModel):
    id: str
    nombre: str
    diametro_mm: float
    largo_mm: float
    zona_densa_mm: list[float]
    hilos: int
    hilo_mm: float
    tramos: list[TramoOut]


class ColocarRequest(BaseModel):
    id: str = Field(..., min_length=1, max_length=80)
    desplazamiento_mm: float = Field(0.0, ge=-30, le=30, description="Moves the dense zone along the centreline (+ = towards its end)")


class ColocadoOut(BaseModel):
    id: str
    nombre: str
    url: str
    desplazamiento_mm: float
    desde_mm: float = Field(..., description="Where it starts on the centreline")
    hasta_mm: float
    cuello_mm: float = Field(..., description="Where the neck falls on the centreline")
    diametro_proximal_mm: float = Field(..., description="Artery diameter under each part of the device")
    diametro_denso_mm: float
    diametro_distal_mm: float
    avisos: list[str]


def _out(d: dp.Dispositivo) -> DispositivoPropioOut:
    return DispositivoPropioOut(
        id=d.id, nombre=d.nombre, diametro_mm=d.diametro_mm, largo_mm=d.largo_mm, zona_densa_mm=list(d.zona_densa_mm),
        hilos=d.hilos, hilo_mm=d.hilo_mm,
        tramos=[TramoOut(desde_mm=t.desde, hasta_mm=t.hasta, paso_mm=t.paso_mm, cobertura_pct=round(100 * d.cobertura(t), 1))
                for t in d.tramos])


@router.get("/dispositivos-propios", response_model=list[DispositivoPropioOut],
            summary="Own devices available on this server (empty when there is none)")
async def listar() -> list[DispositivoPropioOut]:
    return [_out(d) for d in await asyncio.to_thread(dp.listar)]


def _carpeta(session_id: str):
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    return session_subdir(session_id, "meshes")


def _colocar(session_id: str, meshes, req: ColocarRequest) -> ColocadoOut:
    from routers.control_arterias import _cuello
    d = dp.buscar(req.id)
    if d is None:
        raise LookupError(req.id)
    linea = meshes / "centerline_points.npz"
    if not linea.exists():
        raise ValueError("Primero la línea central: «Flow diverter en tres clics» o la línea de Morfometría, de antes a después del cuello.")
    with np.load(linea) as z:
        puntos, radios = z["points"], z["radii"]
    cuello, _, _ = _cuello(session_id, meshes)
    c = dp.colocar(d, puntos, radios, np.asarray(cuello, float), req.desplazamiento_mm)
    write_vtp(c.poly, meshes / MALLA)
    out = ColocadoOut(
        id=d.id, nombre=d.nombre, url=f"{mesh_url(session_id, MALLA)}?v={int(time.time() * 1000)}",
        desplazamiento_mm=req.desplazamiento_mm, desde_mm=c.desde_mm, hasta_mm=c.hasta_mm, cuello_mm=c.cuello_mm,
        diametro_proximal_mm=c.diametro_proximal_mm, diametro_denso_mm=c.diametro_denso_mm,
        diametro_distal_mm=c.diametro_distal_mm, avisos=c.avisos)
    (meshes / DATOS).write_text(out.model_dump_json(), encoding="utf-8")
    return out


@router.post("/dispositivos-propios/{session_id}", response_model=ColocadoOut,
             summary="Place an own device on the centreline, dense zone in front of the neck",
             description="Draws the device's real mesh, at nominal size, bent along the centreline (meshes/propio.vtp). "
                         "Not part of the plan or the report.")
async def colocar(session_id: str, req: ColocarRequest) -> ColocadoOut:
    meshes = _carpeta(session_id)
    try:
        return await asyncio.to_thread(_colocar, session_id, meshes, req)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="Ese dispositivo no está en este servidor.") from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=mensaje_error("No se pudo colocar el dispositivo", exc))


@router.get("/dispositivos-propios/{session_id}", response_model=ColocadoOut | None,
            summary="The own device placed in this session, if any")
async def leer(session_id: str) -> ColocadoOut | None:
    meshes = _carpeta(session_id)
    if not (meshes / DATOS).exists() or not (meshes / MALLA).exists():
        return None
    try:
        return ColocadoOut.model_validate_json((meshes / DATOS).read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None


@router.delete("/dispositivos-propios/{session_id}", status_code=204, summary="Remove the placed own device")
async def quitar(session_id: str) -> None:
    meshes = _carpeta(session_id)
    for n in (MALLA, DATOS):
        (meshes / n).unlink(missing_ok=True)
