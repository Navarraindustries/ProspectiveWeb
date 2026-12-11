"""Stent planning router."""
from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException
from typing import Annotated

from services.auth_service import get_current_user
from services.audit import audit_device
from services.db_models import User

from models import PlanRequest, PlanResult, StentLibraryItem
from models.plan import WebChoice, WebChoiceRequest, WebPreviewOut, WebPreviewRequest, WebSizingResult
from services.endovascular import stent_bridging
from services.sessions import read_state, session_exists, session_subdir, mesh_url, write_state
from services.errores import mensaje_error

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["planning"])


def _load_float(session_id: str, key: str, default: float) -> float:
    try:
        raw = read_state(session_id, key, "")
        return float(raw) if raw else default
    except (ValueError, Exception):
        return default

# Realistic stent library (subset)
_STENT_LIBRARY: list[StentLibraryItem] = [
    StentLibraryItem(
        id="pipeline-flex-3.75-25",
        name="Pipeline Flex",
        manufacturer="Medtronic",
        min_diameter_mm=2.5,
        max_diameter_mm=5.0,
        available_lengths_mm=[10, 14, 16, 18, 20, 25, 30, 35],
        # De 2,50 a 5,00 en pasos de 0,25 (familia Pipeline, Medtronic). No
        # todas las longitudes existen en todos los diámetros.
        available_diameters_mm=[2.5, 2.75, 3.0, 3.25, 3.5, 3.75, 4.0, 4.25, 4.5, 4.75, 5.0],
        type="flow_diverter",
    ),
    StentLibraryItem(
        id="surpass-streamline-4.0-25",
        name="Surpass Streamline",
        manufacturer="Stryker",
        min_diameter_mm=2.0,
        max_diameter_mm=5.0,
        available_lengths_mm=[12, 15, 20, 25, 30, 40],
        type="flow_diverter",
    ),
    StentLibraryItem(
        id="enterprise2-4.5-22",
        name="Enterprise 2",
        manufacturer="Codman",
        min_diameter_mm=3.0,
        max_diameter_mm=4.5,
        available_lengths_mm=[14, 22, 28, 37, 44],
        type="coil_assist",
    ),
    StentLibraryItem(
        id="leo-plus-4.0-25",
        name="Leo Plus",
        manufacturer="Balt",
        min_diameter_mm=2.5,
        max_diameter_mm=5.5,
        available_lengths_mm=[12, 18, 25, 35, 50],
        type="neck_bridge",
    ),
]


@router.get(
    "/stents",
    response_model=list[StentLibraryItem],
    summary="Get stent device library",
    description="Returns all available stent models with their size specifications.",
)
async def get_stent_library() -> list[StentLibraryItem]:
    return _STENT_LIBRARY


@router.post(
    "/plan",
    response_model=PlanResult,
    summary="Compute stent deployment plan",
    description=(
        "Places the selected stent at the aneurysm neck and checks whether it "
        "can bridge that neck. Returns the deployed mesh URL, how much of the "
        "neck plus its landing zones the device spans, and what this planner "
        "does not compute."
    ),
)
def compute_plan(
    req: PlanRequest,
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> PlanResult:
    if not session_exists(req.session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{req.session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    import time
    from services import devices
    from services.segmentation import write_vtp

    p = req.stent
    device = next((s for s in _STENT_LIBRARY if s.id == p.stent_id), None)

    # ── Fit check (real, from the device envelope + neck geometry) ───────── #
    # The sizing itself lives in services/endovascular.py, next to the rest of
    # the endovascular knowledge; see the comment there for what this used to
    # compute and why it was wrong.
    neck_mm = _load_float(req.session_id, "morpho.neck_mm", 0.0)
    # El diámetro de la arteria portadora es la referencia real de dimensionado.
    # `morpho.parent_artery_mm` se calcula desde la migración (services/
    # parent_artery.py, cortando la malla por debajo del cuello) y aquí no lo
    # leía nadie, así que el planificador comparaba contra el CUELLO.
    parent_mm = _load_float(req.session_id, "morpho.parent_artery_mm", 0.0)
    fit = stent_bridging(
        neck_mm=neck_mm,
        length_mm=p.length_mm,
        diameter_mm=p.diameter_mm,
        min_diameter_mm=getattr(device, "min_diameter_mm", 0.0),
        max_diameter_mm=getattr(device, "max_diameter_mm", 0.0),
        parent_artery_mm=parent_mm,
    )
    warnings = list(fit.warnings)
    coverage = fit.coverage_pct
    neck_covered = fit.neck_covered_mm
    deployed = fit.deployed

    # ── Build the device geometry ────────────────────────────────────────── #
    # Cuando hay línea central, el dispositivo la SIGUE. Antes esta pestaña
    # dibujaba siempre un cilindro recto perpendicular al eje del cuello, que
    # en una arteria curva atraviesa la pared; y el transporte paralelo que lo
    # resuelve ya estaba escrito en services/stent_deployment.py, usado sólo
    # por la pestaña «Stent CL». Dos geometrías para el mismo dispositivo.
    stent_url = ""
    follows_centerline = False
    meshes_dir = session_subdir(req.session_id, "meshes")
    points_path = meshes_dir / "centerline_points.npz"
    try:
        world = None
        if points_path.exists():
            try:
                import numpy as np
                from services.stent_deployment import (
                    arc_window_around, deploy_stent_on_centerline,
                )
                data = np.load(points_path)
                s0, s1 = arc_window_around(
                    data["points"],
                    (p.position.x, p.position.y, p.position.z),
                    p.length_mm,
                )
                cl = deploy_stent_on_centerline(
                    data["points"], data["radii"],
                    stent_diameter_mm=p.diameter_mm,
                    start_arc_mm=s0, end_arc_mm=s1,
                )
                world = cl.stent_poly_data
                follows_centerline = True
            except Exception as exc:   # noqa: BLE001 — se cae al tubo recto
                logger.warning("Centreline stent failed, falling back: %s", exc)
                world = None

        if world is None:
            axis = (
                _load_float(req.session_id, "morpho.axis_x", 0.0),
                _load_float(req.session_id, "morpho.axis_y", 0.0),
                _load_float(req.session_id, "morpho.axis_z", 1.0),
            )
            # Flow diverter runs along the parent artery ≈ perpendicular to neck→dome.
            stent_dir = devices.perpendicular(axis)
            local = devices.make_stent(p.diameter_mm, p.length_mm)
            t = devices.pose_transform(
                (p.position.x, p.position.y, p.position.z), stent_dir, p.rotation_deg
            )
            world = devices.apply_transform(local, t)

        write_vtp(world, meshes_dir / "stent_deployed.vtp")
        stent_url = f"{mesh_url(req.session_id, 'stent_deployed.vtp')}?v={int(time.time() * 1000)}"
        # La cobertura sale de la longitud y el diámetro, se ponga donde se
        # ponga: un stent lejos del cuello también daba su porcentaje.
        neck_origin = tuple(_load_float(req.session_id, f"morpho.neck_origin_{k}", 0.0) for k in "xyz")
        if neck_mm > 0.1 and any(neck_origin) and not devices.pasa_por_el_cuello(world, neck_origin, neck_mm):
            coverage, neck_covered = 0.0, 0.0
            warnings.append("El dispositivo no pasa por el cuello del aneurisma: no lo cubre. "
                            "Muévelo sobre la arteria madre, a la altura del cuello.")
    except Exception as exc:
        # Antes se seguía con una dirección de ejemplo que no existe y el stent
        # se guardaba igual: el informe lo daba por desplegado sin malla.
        logger.exception("Stent mesh generation failed")
        raise HTTPException(
            status_code=500,
            detail=mensaje_error("No se pudo generar la malla del stent; el dispositivo no se ha guardado", exc),
        ) from exc

    if follows_centerline:
        fit.notes.append(
            "El dispositivo sigue la línea central extraída, así que respeta la "
            "curvatura real de la arteria."
        )
    else:
        fit.notes.append(
            "Sin línea central, el dispositivo se dibuja como un tubo recto: en "
            "una arteria curva es una aproximación grosera. Extrae la línea "
            "central para que siga el vaso."
        )

    # ── Persist the deployed stent for the report / session restore ──────── #
    from services.device_state import save_stent
    save_stent(req.session_id, {
        "name": getattr(device, "name", p.stent_id),
        "manufacturer": getattr(device, "manufacturer", ""),
        "diameter_mm": p.diameter_mm,
        "length_mm": p.length_mm,
        "coverage_pct": coverage,
        # `kind` dice QUÉ MAGNITUD lleva `coverage_pct`, no qué forma tiene la
        # malla: sigue siendo el planificador de cuello aunque ahora la
        # geometría siga la línea central. El informe lo lee así.
        "kind": "straight",
        "sizing": fit.sizing,
        "parent_artery_mm": fit.parent_artery_mm,
        "follows_centerline": follows_centerline,
    })

    audit_device("stent", req.session_id, current_user, {
        "stent": p.stent_id, "diameter_mm": p.diameter_mm, "length_mm": p.length_mm,
        "deployed": bool(deployed),
    })
    return PlanResult(
        stent_mesh_url=stent_url,
        coverage_pct=coverage,
        neck_diameter_covered_mm=round(neck_covered, 2),
        required_length_mm=fit.required_length_mm,
        deployed=deployed,
        sizing=fit.sizing,
        parent_artery_mm=fit.parent_artery_mm,
        follows_centerline=follows_centerline,
        notes=fit.notes,
        sources=fit.sources,
        warning=" ".join(warnings) if warnings else None,
    )


# ── POST /web-sizing/{session_id} ─────────────────────────────────────────── #

def _run_web_sizing(session_id: str):
    from dataclasses import asdict
    from routers.detect import _read_saved_neck_plane
    from services.segmentation import read_vtp
    from services.web_sizing import SacDims, measure_sac, size_web
    from vtkmodules.util.numpy_support import vtk_to_numpy

    neck_mm = _load_float(session_id, "morpho.neck_mm", 0.0)
    max_d = _load_float(session_id, "morpho.max_diameter_mm", 0.0)
    if max_d <= 0:
        raise ValueError("Falta la morfometría.")
    sac_name = read_state(session_id, "morpho.sac_vtp_name", "")
    sac_path = session_subdir(session_id, "meshes") / sac_name if sac_name else None
    plane = _read_saved_neck_plane(session_id)
    if sac_path is not None and sac_path.exists() and plane is not None:
        poly = read_vtp(sac_path)
        pts = vtk_to_numpy(poly.GetPoints().GetData())
        o = plane.origin
        dims = measure_sac(pts, (o.x, o.y, o.z), plane.normal)
    else:
        # Sin cuello marcado no hay saco aislado: las cifras de la morfometría,
        # y se dice que son orientativas.
        h = _load_float(session_id, "morpho.dome_height_mm", 0.0)
        dims = SacDims(width_mm=max_d, width_max_mm=max_d, width_min_mm=max_d,
                       height_mm=h, source="morpho")
    # F1-210: la indicación es de bifurcación, y la localización ya está elegida.
    r = size_web(dims, neck_mm, _load_float(session_id, "morpho.volume_mm3", 0.0),
                 dnr=_load_float(session_id, "morpho.dnr", 0.0),
                 site=read_state(session_id, "clinical.site", "") or "")
    return asdict(r)


@router.post(
    "/web-sizing/{session_id}",
    response_model=WebSizingResult,
    summary="Dimensionar un WEB (Woven EndoBridge) con el saco aislado",
    description=(
        "Anchura media y altura del saco respecto al plano del cuello, y las "
        "medidas SL y SLS del catálogo que cumplen la regla +1/−1. Dice si el "
        "aneurisma cae en la indicación aprobada y el cociente de volúmenes, "
        "sin decidir con él. Ver services/web_sizing.py."
    ),
)
async def web_sizing(session_id: str) -> WebSizingResult:
    import asyncio
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    try:
        d = await asyncio.to_thread(_run_web_sizing, session_id)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    # Puede rehacer la pieza (plano o saco nuevos): fuera del bucle de eventos.
    return WebSizingResult(**d, chosen=await asyncio.to_thread(_web_elegido, session_id))


# ── WEB elegido para el plan ──────────────────────────────────────────────── #

def _web_elegido(session_id: str) -> WebChoice | None:
    """La talla guardada con su pieza 3D, o None si no se eligió ninguna.

    La pieza se rehace si no está al día: el plano del cuello guardado ya no es
    aquel sobre el que se dibujó, o el saco es más reciente que ella (decide de
    qué lado del plano va). Sin plano, la pieza se borra.
    """
    from services.web_barril import NOMBRE_MALLA, etiqueta_web, leer_elegido
    e = leer_elegido(session_id)
    if e is None:
        return None
    ruta = session_subdir(session_id, "meshes") / NOMBRE_MALLA
    if not _pieza_web_al_dia(session_id, ruta):
        _escribir_pieza_web(session_id, e["shape"], e["width_mm"], e["height_mm"])
    url = (f"{mesh_url(session_id, NOMBRE_MALLA)}?v={int(ruta.stat().st_mtime * 1000)}"
           if ruta.exists() else None)
    return WebChoice(shape=e["shape"], width_mm=e["width_mm"], height_mm=e["height_mm"],
                     label=etiqueta_web(e["shape"], e["width_mm"], e["height_mm"]),
                     mesh_url=url)


def _firma_plano_guardado(session_id: str) -> str:
    from routers.detect import _read_saved_neck_plane
    from services.web_barril import firma_plano
    plano = _read_saved_neck_plane(session_id)
    if plano is None:
        return ""
    o = plano.origin
    return firma_plano((o.x, o.y, o.z), plano.normal)


def _pieza_web_al_dia(session_id: str, ruta) -> bool:
    """¿La pieza (o su ausencia) responde al plano y al saco guardados?"""
    from services.web_barril import CLAVE_PLANO_PIEZA
    firma = _firma_plano_guardado(session_id)
    if firma != (read_state(session_id, CLAVE_PLANO_PIEZA, "") or ""):
        return False
    if not firma:
        return not ruta.exists()
    if not ruta.exists():
        return False
    sac_name = read_state(session_id, "morpho.sac_vtp_name", "")
    sac = session_subdir(session_id, "meshes") / sac_name if sac_name else None
    return sac is None or not sac.exists() or sac.stat().st_mtime <= ruta.stat().st_mtime


def _origen_y_normal_del_cuello(session_id: str):
    """(origen, normal) del plano del cuello guardado, con la normal hacia el saco; None sin plano."""
    import numpy as np
    from routers.detect import _read_saved_neck_plane

    plano = _read_saved_neck_plane(session_id)
    if plano is None:
        return None
    o = plano.origin
    origen = np.array([o.x, o.y, o.z])
    n = np.asarray(plano.normal, dtype=float)
    # La normal puede apuntar hacia dentro del saco o hacia fuera: el barril
    # va del lado del saco, como el semielipsoide con el que se mide.
    sac_name = read_state(session_id, "morpho.sac_vtp_name", "")
    sac = session_subdir(session_id, "meshes") / sac_name if sac_name else None
    if sac is not None and sac.exists():
        from services.segmentation import read_vtp
        from vtkmodules.util.numpy_support import vtk_to_numpy
        pts = vtk_to_numpy(read_vtp(sac).GetPoints().GetData())
        if float(np.mean((pts - origen) @ n)) < 0:
            n = -n
    return origen, n


def _escribir_pieza_web(session_id: str, forma: str, ancho: float, alto: float) -> None:
    """Dibuja el barril sobre el plano del cuello; sin plano no hay dónde apoyarlo."""
    from services.segmentation import write_vtp
    from services.web_barril import CLAVE_PLANO_PIEZA, NOMBRE_MALLA, barril_web

    ruta = session_subdir(session_id, "meshes") / NOMBRE_MALLA
    # Se apunta sobre qué plano se dibujó (o que no había): `_web_elegido` rehace la pieza si cambia.
    write_state(session_id, CLAVE_PLANO_PIEZA, _firma_plano_guardado(session_id))
    datos = _origen_y_normal_del_cuello(session_id)
    if datos is None:
        ruta.unlink(missing_ok=True)
        return
    write_vtp(barril_web(datos[0], datos[1], ancho, alto), ruta)


def _escribir_vista_previa_web(session_id: str, ancho: float, alto: float, slot: int) -> str | None:
    """Barril de la comparación en `web_cmp_{slot}.vtp`; no toca el estado ni la pieza del plan."""
    from services.segmentation import write_vtp
    from services.web_barril import barril_web

    ruta = session_subdir(session_id, "meshes") / f"web_cmp_{slot}.vtp"
    datos = _origen_y_normal_del_cuello(session_id)
    if datos is None:
        ruta.unlink(missing_ok=True)
        return None
    write_vtp(barril_web(datos[0], datos[1], ancho, alto), ruta)
    # La marca evita que el navegador pinte la pieza que tiene guardada con ese nombre.
    return f"{mesh_url(session_id, ruta.name)}?v={int(ruta.stat().st_mtime * 1000)}"


@router.put(
    "/web-sizing/{session_id}/elegido",
    response_model=WebChoice,
    summary="Elegir una talla de WEB «para el plan»",
    description=(
        "Guarda la talla (una del catálogo SL o SLS), dibuja su pieza 3D sobre "
        "el plano del cuello y la deja para el informe y el vídeo del caso. "
        "No cuenta como dispositivo colocado."
    ),
)
async def elegir_web(session_id: str, req: WebChoiceRequest) -> WebChoice:
    import asyncio
    from services.web_barril import guardar_elegido
    from services.web_sizing import CATALOGUE_SL, CATALOGUE_SLS
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    catalogo = CATALOGUE_SL if req.shape == "SL" else CATALOGUE_SLS
    if not any(abs(req.width_mm - w) < 1e-6 and abs(req.height_mm - h) < 1e-6 for w, h in catalogo):
        raise HTTPException(
            status_code=422,
            detail=f"La talla {req.width_mm:g} × {req.height_mm:g} mm no está en el catálogo WEB {req.shape}.")
    await asyncio.to_thread(_escribir_pieza_web, session_id, req.shape, req.width_mm, req.height_mm)
    guardar_elegido(session_id, req.shape, req.width_mm, req.height_mm)
    return await asyncio.to_thread(_web_elegido, session_id)


@router.post(
    "/web-sizing/{session_id}/vista-previa",
    response_model=WebPreviewOut,
    summary="Vista previa de una talla de WEB sin elegirla",
    description=(
        "Dibuja la pieza sobre el plano del cuello en `web_cmp_{slot}.vtp` y no toca "
        "el estado de la sesión ni la talla elegida. Sirve a la comparación de dispositivos."
    ),
)
async def vista_previa_web(session_id: str, req: WebPreviewRequest) -> WebPreviewOut:
    import asyncio
    from services.web_sizing import CATALOGUE_SL, CATALOGUE_SLS
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    catalogo = CATALOGUE_SL if req.shape == "SL" else CATALOGUE_SLS
    if not any(abs(req.width_mm - w) < 1e-6 and abs(req.height_mm - h) < 1e-6 for w, h in catalogo):
        raise HTTPException(
            status_code=422,
            detail=f"La talla {req.width_mm:g} × {req.height_mm:g} mm no está en el catálogo WEB {req.shape}.")
    url = await asyncio.to_thread(_escribir_vista_previa_web, session_id, req.width_mm, req.height_mm, req.slot)
    return WebPreviewOut(mesh_url=url, reason="" if url else "Sin plano del cuello")


@router.delete(
    "/web-sizing/{session_id}/elegido",
    status_code=204,
    summary="Quitar la talla de WEB elegida",
)
async def quitar_web(session_id: str) -> None:
    from services.web_barril import NOMBRE_MALLA, olvidar_elegido
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    olvidar_elegido(session_id)
    (session_subdir(session_id, "meshes") / NOMBRE_MALLA).unlink(missing_ok=True)
