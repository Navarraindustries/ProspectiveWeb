"""El tumor marcado: se sube un DICOM SEG y se lleva a la serie cargada (services/tumor.py)."""
from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path

from fastapi import APIRouter, File, HTTPException, UploadFile

from models.detection import Position3D
from models.tumor import TumorOut
from services.errores import mensaje_error
from services.sessions import mesh_url, read_state, session_dir, session_exists, session_subdir

router = APIRouter(prefix="/api", tags=["tumor"])

MALLA = "tumor.vtp"
MALLA_REALCE = "tumor_realce.vtp"
FICHA = "tumor.json"
MALLA_CEREBRO = "cerebro.vtp"
ARCHIVOS = (MALLA, MALLA_REALCE, FICHA, MALLA_CEREBRO)
#: El cerebro entero, para pintarlo translúcido: tantos triángulos como la piel.
CEREBRO_MAX_TRIANGULOS = 120_000
CEREBRO_SUAVIZADO_MM = 1.5
_MAX_BYTES = 64 * 1024 * 1024


def _meshes(session_id: str) -> Path:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    return session_subdir(session_id, "meshes")


def _fuente(session_id: str):
    """La serie cargada como imagen de SimpleITK, en el mismo orden de cortes que el volumen."""
    import SimpleITK as sitk

    from services.dicom_loader import _series_file_names

    serie = read_state(session_id, "dicom.series_id", "") or ""
    ficheros = _series_file_names(serie, session_dir(session_id) / "dicom")
    if not ficheros:
        raise HTTPException(status_code=409, detail="Carga antes la serie de RM sobre la que está marcado el tumor.")
    if len(ficheros) == 1:
        return sitk.ReadImage(ficheros[0]), serie
    lector = sitk.ImageSeriesReader()
    lector.SetFileNames(ficheros)
    return lector.Execute(), serie


def _salida(session_id: str, ficha: dict) -> TumorOut:
    marca = int(ficha.get("t", 0))
    cerebro = session_subdir(session_id, "meshes") / MALLA_CEREBRO
    url_cerebro = (f"{mesh_url(session_id, MALLA_CEREBRO)}?v={cerebro.stat().st_mtime_ns // 1_000_000}"
                   if cerebro.exists() else None)
    return TumorOut(
        tumor_mesh_url=f"{mesh_url(session_id, MALLA)}?v={marca}",
        enhancing_mesh_url=f"{mesh_url(session_id, MALLA_REALCE)}?v={marca}" if ficha.get("realce") else None,
        volume_cc=ficha["volumen_cc"], enhancing_cc=ficha["realce_cc"],
        center=Position3D(**dict(zip("xyz", ficha["centro"]))),
        same_series=ficha["misma_serie"], source_name=ficha.get("nombre", ""), brain_mesh_url=url_cerebro,
        warnings=ficha.get("avisos", []),
    )


def _importar(session_id: str, crudo: bytes, nombre: str) -> TumorOut:
    from services import tumor as servicio
    from services.segmentation import write_vtp

    meshes = _meshes(session_id)
    temporal = meshes / "_tumor_subido.dcm"
    temporal.write_bytes(crudo)
    try:
        seg, cabecera = servicio.leer_seg(temporal)
        fuente, serie = _fuente(session_id)
        t = servicio.analizar(seg, fuente)
    finally:
        temporal.unlink(missing_ok=True)
    referencias = servicio.series_de_referencia(cabecera)
    misma = not referencias or serie in referencias
    avisos = list(t.avisos)
    if not misma:
        avisos.append("La segmentación dice ser de otra serie; cae sobre esta por su posición en el paciente. "
                      "Comprueba en los cortes que el tumor está donde debe.")
    if t.realce_cc < 0.05:
        avisos.append("Apenas hay parte que capte contraste: con luz azul este tumor casi no brillaría.")
    malla = servicio.malla(t.mascara, t.espaciado_zyx)
    if malla is None:
        raise servicio.TumorNoValido("La segmentación está vacía sobre esta serie.")
    write_vtp(malla, meshes / MALLA)
    realce = servicio.malla(t.realce, t.espaciado_zyx)
    if realce is not None:
        write_vtp(realce, meshes / MALLA_REALCE)
    else:
        (meshes / MALLA_REALCE).unlink(missing_ok=True)
    ficha = {"t": int(time.time() * 1000), "volumen_cc": round(t.volumen_cc, 2),
             "realce_cc": round(t.realce_cc, 2), "centro": list(t.centro_mm), "misma_serie": misma,
             "realce": realce is not None, "nombre": nombre, "avisos": avisos}
    (meshes / FICHA).write_text(json.dumps(ficha), encoding="utf-8")
    return _salida(session_id, ficha)


@router.post(
    "/tumor/{session_id}", response_model=TumorOut,
    summary="Load the marked tumour (DICOM SEG) onto the loaded series",
    description=("Resamples the segmentation onto the loaded series (nearest neighbour, in patient "
                 "coordinates), meshes it in the session's mesh frame, and estimates the part that "
                 "enhances on contrast T1. Replaces any tumour loaded before."),
)
async def subir_tumor(session_id: str, file: UploadFile = File(...)) -> TumorOut:
    from services.tumor import TumorNoValido

    _meshes(session_id)
    crudo = await file.read()
    if len(crudo) > _MAX_BYTES:
        raise HTTPException(status_code=413, detail="El archivo supera el límite de 64 MB.")
    try:
        return await asyncio.to_thread(_importar, session_id, crudo, file.filename or "")
    except HTTPException:
        raise
    except TumorNoValido as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=mensaje_error("No se pudo cargar el tumor", exc)) from exc


@router.get("/tumor/{session_id}", response_model=TumorOut | None,
            summary="The tumour loaded in this session, or null")
async def leer_tumor(session_id: str) -> TumorOut | None:
    meshes = _meshes(session_id)
    f = meshes / FICHA
    if not f.exists() or not (meshes / MALLA).exists():
        return None
    return _salida(session_id, json.loads(f.read_text(encoding="utf-8")))


@router.delete("/tumor/{session_id}", summary="Forget the loaded tumour")
async def quitar_tumor(session_id: str) -> dict:
    meshes = _meshes(session_id)
    for n in ARCHIVOS:
        (meshes / n).unlink(missing_ok=True)
    return {"ok": True}


def _importar_cerebro(session_id: str, crudo: bytes) -> TumorOut:
    from services import tumor as servicio
    from services.segmentation import write_vtp

    meshes = _meshes(session_id)
    ficha = meshes / FICHA
    if not ficha.exists():
        raise HTTPException(status_code=409, detail="Carga antes el tumor: el cerebro se pinta alrededor de él.")
    temporal = meshes / "_cerebro_subido.dcm"
    temporal.write_bytes(crudo)
    try:
        seg, _cabecera = servicio.leer_seg(temporal)
        fuente, _serie = _fuente(session_id)
        mascara = servicio.mascara_en_la_serie(seg, fuente)
    finally:
        temporal.unlink(missing_ok=True)
    if not mascara.any():
        raise servicio.TumorNoValido("La segmentación no cae sobre la serie cargada: es de otra serie u otro paciente.")
    sx, sy, sz = (float(v) for v in fuente.GetSpacing())
    poly = servicio.malla(mascara, (sz, sy, sx), CEREBRO_SUAVIZADO_MM, CEREBRO_MAX_TRIANGULOS)
    if poly is None:
        raise servicio.TumorNoValido("La segmentación del cerebro está vacía sobre esta serie.")
    write_vtp(poly, meshes / MALLA_CEREBRO)
    return _salida(session_id, json.loads(ficha.read_text(encoding="utf-8")))


@router.post("/tumor/{session_id}/cerebro", response_model=TumorOut,
             summary="Load the brain surface (DICOM SEG) as context around the tumour")
async def subir_cerebro(session_id: str, file: UploadFile = File(...)) -> TumorOut:
    from services.tumor import TumorNoValido

    _meshes(session_id)
    crudo = await file.read()
    if len(crudo) > _MAX_BYTES:
        raise HTTPException(status_code=413, detail="El archivo supera el límite de 64 MB.")
    try:
        return await asyncio.to_thread(_importar_cerebro, session_id, crudo)
    except HTTPException:
        raise
    except TumorNoValido as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=mensaje_error("No se pudo cargar el cerebro", exc)) from exc


@router.delete("/tumor/{session_id}/cerebro", summary="Forget the brain surface")
async def quitar_cerebro(session_id: str) -> dict:
    (_meshes(session_id) / MALLA_CEREBRO).unlink(missing_ok=True)
    return {"ok": True}
