"""Modelos del puerto tubular: el catálogo y la malla de cada uno.

GET /api/port/models                    los modelos de la carpeta, con sus medidas
GET /api/port/models/{model_id}/mesh    la malla en el marco canónico (VTP con normales)

Las cuentas y el marco canónico son los de `services/puerto_modelos.py`. No hay
sesión: el catálogo es el mismo para todos, y lo ve cualquier usuario que haya
entrado. El modelo elegido y su giro se guardan con el plan, en
`routers/puerto.py`.

Este router se incluye en `main.py` ANTES que el del puerto: `/api/port/models`
también casa con `/api/port/{session_id}`, y gana la ruta que se registró
primero.

`model_id` solo se compara con los ids del catálogo; nunca se compone una ruta
de disco con lo que llega.
"""
from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response

from models.puerto import PortModelOut
from services import puerto_modelos
from services.errores import mensaje_error
from services.puerto_modelos import ModeloNoEncontrado, ModeloNoValido, ModeloPuerto

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/port/models", tags=["port"])


def _salida(m: ModeloPuerto) -> PortModelOut:
    return PortModelOut(
        id=m.id, name=m.nombre,
        lumen_mm=list(m.luz_mm) if m.luz_mm is not None else None,
        tube_length_mm=m.largo_tubo_mm,
        tip_outer_mm=list(m.punta_exterior_mm) if m.punta_exterior_mm is not None else None,
        total_length_mm=m.largo_total_mm,
        measured_tube_length_mm=m.largo_tubo_medido_mm,
        triangles=m.triangulos, valid=m.valido, reason=m.motivo,
        # El id no cambia si se sustituye el fichero; la marca sí, y sin ella el
        # navegador podría pintar la malla que tiene guardada.
        mesh_url=f"{router.prefix}/{m.id}/mesh?v={m.version}" if m.valido else None,
    )


@router.get("", response_model=list[PortModelOut], summary="Modelos del puerto tubular")
def list_models() -> list[PortModelOut]:
    return [_salida(m) for m in puerto_modelos.listar()]


@router.get("/{model_id}/mesh", summary="Malla de un modelo del puerto tubular (VTP)",
            response_class=Response,
            responses={200: {"content": {"application/xml": {}}},
                       404: {"description": "No hay un modelo con ese id"},
                       409: {"description": "El fichero no cumple la convención"}})
def get_model_mesh(model_id: str) -> Response:
    try:
        datos = puerto_modelos.malla_vtp(model_id)
    except ModeloNoEncontrado:
        raise HTTPException(status_code=404, detail="No hay un modelo del puerto con ese identificador.") from None
    except ModeloNoValido as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Port model mesh failed")
        raise HTTPException(status_code=500, detail=mensaje_error("No se pudo preparar la malla del modelo", exc)) from exc
    return Response(content=datos, media_type="application/xml",
                    headers={"X-Content-Type-Options": "nosniff"})
