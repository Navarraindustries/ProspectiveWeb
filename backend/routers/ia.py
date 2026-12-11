"""IA en la detección: un segundo detector, junto al geométrico (`routers/detect.py`).

GET    /api/detect/{session_id}/ia   cómo está y, si hay resultado, los candidatos
POST   /api/detect/{session_id}/ia   empieza a calcular (o devuelve lo que ya hay)
DELETE /api/detect/{session_id}/ia   cancela el cálculo

Las cuentas, en `services/ia_deteccion.py`. Las rutas son síncronas a propósito:
FastAPI las corre en su grupo de hilos, y leer una malla o un DICOM no para el
servidor.
"""
from __future__ import annotations

from typing import Callable

from fastapi import APIRouter, HTTPException

from models.ia import IaDeteccion
from services import ia_deteccion
from services.errores import mensaje_error
from services.sessions import session_exists

router = APIRouter(prefix="/api/detect", tags=["detection"])


def _responder(session_id: str, hacer: Callable[[str], IaDeteccion]) -> IaDeteccion:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    try:
        return hacer(session_id)
    except ia_deteccion.Ocupado as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ia_deteccion.NoSePuede as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=mensaje_error("La detección con IA falló", exc)) from exc


@router.get("/{session_id}/ia", response_model=IaDeteccion,
            summary="Candidatos de la IA y cómo va su cálculo")
def get_ia(session_id: str) -> IaDeteccion:
    return _responder(session_id, ia_deteccion.estado_ia)


@router.post("/{session_id}/ia", response_model=IaDeteccion,
             summary="Buscar aneurismas con la IA (trabajo de fondo)",
             description=(
                 "Empieza el cálculo, que tarda unos 40 minutos y va de uno en uno en todo el servidor. Si esta "
                 "serie ya tiene resultado o ya se está calculando, devuelve cómo está. 409 si se está calculando "
                 "otro estudio; 422 si no es TC o el servidor no puede calcularlo."
             ))
def post_ia(session_id: str) -> IaDeteccion:
    return _responder(session_id, ia_deteccion.iniciar)


@router.delete("/{session_id}/ia", response_model=IaDeteccion, summary="Cancelar el cálculo de la IA")
def delete_ia(session_id: str) -> IaDeteccion:
    return _responder(session_id, ia_deteccion.cancelar)
