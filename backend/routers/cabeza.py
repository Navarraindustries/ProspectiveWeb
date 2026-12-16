"""Piel y hueso de la TC, como contexto translúcido del visor 3D.

GET /api/head/{session_id}   las dos mallas (se calculan la primera vez que se piden)

Las cuentas son las de `services/cabeza.py`; aquí se juntan con el volumen de la
sesión y se guardan en su carpeta de mallas (`head_skin.vtp`, `head_bone.vtp`).
No entran en el plan ni en el informe y no dejan bloque en la auditoría: son
algo que se mira, no algo que se decide.

Solo hay en TC. Sin TC, sin volumen o sin nada que sacar se responde con
`available=false` y el motivo, nunca con un error.
"""
from __future__ import annotations

import json
import logging
from pathlib import Path

from fastapi import APIRouter, HTTPException

from models.cabeza import HeadSurfacesOut
from services import cabeza as calculo
from services.errores import mensaje_error
from services.segmentation import write_vtp
from services.sessions import (
    cerrojo_de_sesion,
    mesh_url,
    read_state,
    session_exists,
    session_subdir,
    write_states,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/head", tags=["head"])

PIEL = "head_skin.vtp"
HUESO = "head_bone.vtp"
#: Lo que salió del último cálculo: qué mallas hay y el motivo de la que falte.
#: Es lo que dice que los ficheros son de este volumen. Sin esta clave no se
#: reutilizan, aunque estén en disco: en Windows una malla que el navegador
#: está descargando no se deja borrar, y se quedaría la del volumen anterior.
ESTADO_KEY = "head.surfaces_json"

MOTIVO_CAMBIO = "El volumen cambió mientras se calculaban la piel y el hueso: vuelve a pedirlos"

# Calcular tarda unos segundos y va bajo el cerrojo «cabeza» de la sesión: dos
# peticiones a la vez calculan una sola vez. Dentro se pide el del volumen.
#
# Cambiar de serie o preprocesar tira las mallas desde otra ruta, que NO puede
# esperar a ese cerrojo: preprocesar llega con el del volumen cogido, y el
# cálculo pide el del volumen con el suyo cogido (el mismo cruce que explica
# `routers/puerto.py`). Por eso `olvidar_superficies` solo coge el cerrojo corto
# `_HOJA`, bajo el que se escribe y se borra y nunca se pide otro, y sube la
# generación de la sesión. Un cálculo que empezó con otra generación no guarda
# nada: sus mallas serían del volumen de antes.
_RECURSO = "cabeza"
_HOJA = "cabeza.estado"
_GENERACION: dict[str, int] = {}


def _comprobar(session_id: str) -> None:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")


def _sin(motivo: str) -> HeadSurfacesOut:
    return HeadSurfacesOut(available=False, reason=motivo, skin_url=None, bone_url=None)


def _url(session_id: str, ruta: Path) -> str:
    # La malla cambia con el volumen y el nombre no: sin la marca el navegador
    # podría pintar la que tiene guardada.
    return f"{mesh_url(session_id, ruta.name)}?v={int(ruta.stat().st_mtime * 1000)}"


def _guardado(session_id: str) -> HeadSurfacesOut | None:
    """Lo que ya se calculó para este volumen, o None si hay que calcular."""
    with cerrojo_de_sesion(session_id, _HOJA):
        crudo = read_state(session_id, ESTADO_KEY, "")
        if not crudo:
            return None
        try:
            hecho = json.loads(crudo)
            hay_piel, hay_hueso = bool(hecho["skin"]), bool(hecho["bone"])
            motivo = str(hecho["reason"])
            # Una piel sacada con otro desenfoque (o de antes de guardarlo, con
            # 3 mm) se rehace: menos desenfocada dejaba reconocer la cara.
            if hay_piel and hecho.get("skin_blur_mm") != calculo.DESENFOQUE_PIEL_MM:
                return None
        except (ValueError, KeyError, TypeError, AttributeError):
            return None
        meshes = session_subdir(session_id, "meshes")
        piel, hueso = meshes / PIEL, meshes / HUESO
        if (hay_piel and not piel.is_file()) or (hay_hueso and not hueso.is_file()):
            return None
        return HeadSurfacesOut(
            available=hay_piel or hay_hueso, reason=motivo,
            skin_url=_url(session_id, piel) if hay_piel else None,
            bone_url=_url(session_id, hueso) if hay_hueso else None,
        )


def _muestras(session_id: str) -> tuple[calculo.Muestras | None, str, str]:
    """(las copias gruesas del volumen, su modalidad, por qué no las hay).

    Bajo el cerrojo del volumen y sin sacar de aquí el memmap de la caché: con
    él abierto, preprocesar o cambiar de serie no pueden reemplazar el fichero
    (Windows), y el cálculo que sigue tarda segundos. Reducirlo es lo único que
    lee del volumen.
    """
    from services.mpr import _get_volume, ensure_volume_cached
    with cerrojo_de_sesion(session_id, "volumen"):
        try:
            meta = ensure_volume_cached(session_id)
            volumen = _get_volume(session_id)
            sz, sy, sx = (float(s) for s in meta["spacing"])     # el meta lo trae como (z, y, x)
        except Exception as exc:  # noqa: BLE001 — sin volumen se dice, no se falla
            logger.info("Volume not available for the head surfaces: %s", exc)
            return None, "", calculo.MOTIVO_SIN_VOLUMEN
        muestras = calculo.muestrear(volumen, (sx, sy, sz))
    return (muestras, str(meta.get("modality", "") or ""),
            "" if muestras is not None else calculo.MOTIVO_VOLUMEN_INVALIDO)


def _quitar(ruta: Path) -> None:
    ruta.unlink(missing_ok=True)


def olvidar_superficies(session_id: str) -> list[str]:
    """Tira la piel y el hueso (el volumen cambió). Devuelve los ficheros borrados.

    No coge el cerrojo del cálculo (ver arriba): quien esté calculando se entera
    por la generación y no guarda lo suyo.
    """
    borrados: list[str] = []
    with cerrojo_de_sesion(session_id, _HOJA):
        # La generación y la clave antes de borrar: si un fichero no se deja
        # borrar, lo que queda en disco ya no cuenta como calculado.
        _GENERACION[session_id] = _GENERACION.get(session_id, 0) + 1
        write_states(session_id, {ESTADO_KEY: ""})
        meshes = session_subdir(session_id, "meshes")
        for nombre in (PIEL, HUESO):
            ruta = meshes / nombre
            try:
                if ruta.is_file():
                    _quitar(ruta)
                    borrados.append(nombre)
            except OSError as exc:
                logger.warning("No se pudo borrar %s: %s", nombre, exc)
    return borrados


def _guardar(session_id: str, generacion: int, superficies: calculo.SuperficiesCabeza) -> HeadSurfacesOut:
    with cerrojo_de_sesion(session_id, _HOJA):
        if _GENERACION.get(session_id, 0) != generacion:
            return _sin(MOTIVO_CAMBIO)
        meshes = session_subdir(session_id, "meshes")
        for malla, nombre in ((superficies.piel, PIEL), (superficies.hueso, HUESO)):
            if malla is not None:
                write_vtp(malla, meshes / nombre)
                continue
            try:
                _quitar(meshes / nombre)
            except OSError as exc:   # una vieja que no se deja borrar: la clave ya no la nombra
                logger.warning("No se pudo borrar %s: %s", nombre, exc)
        # La clave al final: es la que da por buenos los ficheros.
        write_states(session_id, {ESTADO_KEY: json.dumps({
            "skin": superficies.piel is not None, "bone": superficies.hueso is not None,
            "reason": superficies.motivo, "skin_blur_mm": calculo.DESENFOQUE_PIEL_MM,
        })})
    guardado = _guardado(session_id)
    return guardado if guardado is not None else _sin(MOTIVO_CAMBIO)


@router.get("/{session_id}", response_model=HeadSurfacesOut,
            summary="Piel y hueso de la TC para el visor 3D")
def get_head(session_id: str) -> HeadSurfacesOut:
    _comprobar(session_id)
    modalidad = read_state(session_id, "dicom.modality", "")
    if modalidad and not calculo.con_cabeza(modalidad):
        return _sin(calculo.MOTIVO_NO_TC)      # sin cargar el volumen para decirlo

    with cerrojo_de_sesion(session_id, _RECURSO):
        guardado = _guardado(session_id)
        if guardado is not None:
            return guardado
        with cerrojo_de_sesion(session_id, _HOJA):
            generacion = _GENERACION.get(session_id, 0)
        try:
            muestras, modalidad_del_volumen, motivo = _muestras(session_id)
            if muestras is None:
                return _sin(motivo)
            if not calculo.con_cabeza(modalidad or modalidad_del_volumen):
                return _sin(calculo.MOTIVO_NO_TC)
            superficies = calculo.superficies_de_muestras(muestras, modalidad or modalidad_del_volumen)
            return _guardar(session_id, generacion, superficies)
        except Exception as exc:
            logger.exception("Head surfaces failed")
            raise HTTPException(status_code=500, detail=mensaje_error(
                "No se pudieron calcular la piel y el hueso", exc))
