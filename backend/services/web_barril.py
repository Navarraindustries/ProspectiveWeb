"""La pieza 3D del WEB elegido y su talla guardada en la sesión.

El WEB real es un cesto de malla en forma de barril. Aquí se dibuja como un
elipsoide truncado con la base apoyada en el plano del cuello y el eje en la
normal: ilustrativo, no es el modelo del fabricante.
"""
from __future__ import annotations

import json

import numpy as np
import vtk
from vtkmodules.util.numpy_support import numpy_to_vtk

from services.numero import cifra_corta
from services.sessions import read_state, write_state

#: Clave de sesión con la talla elegida, como JSON {shape, width_mm, height_mm}.
CLAVE_ELEGIDO = "web.elegido"
#: Nombre del fichero de la pieza en `meshes/`.
NOMBRE_MALLA = "web_elegido.vtp"
#: Clave de sesión con el plano del cuello sobre el que se dibujó la pieza
#: ("" si no había plano): si el guardado cambia, la pieza se rehace.
CLAVE_PLANO_PIEZA = "web.elegido_plano"
#: Semieje del elipsoide a lo largo del eje, en múltiplos del alto: > 0,5 para
#: que los extremos queden truncados (más estrechos que el ecuador).
_SEMIEJE_AXIAL = 0.75
_ANILLOS = 13


def etiqueta_web(forma: str, ancho_mm: float, alto_mm: float) -> str:
    """«WEB SL 7 × 4 mm», con la coma decimal de las medidas."""
    return f"WEB {forma} {cifra_corta(ancho_mm)} × {cifra_corta(alto_mm)} mm"


def leer_elegido(session_id: str) -> dict | None:
    """La talla elegida de la sesión, o None si no hay o está ilegible."""
    crudo = read_state(session_id, CLAVE_ELEGIDO, "")
    if not crudo:
        return None
    try:
        d = json.loads(crudo)
        return {"shape": str(d["shape"]), "width_mm": float(d["width_mm"]),
                "height_mm": float(d["height_mm"])}
    except (ValueError, KeyError, TypeError):
        return None


def guardar_elegido(session_id: str, forma: str, ancho_mm: float, alto_mm: float) -> None:
    write_state(session_id, CLAVE_ELEGIDO, json.dumps(
        {"shape": forma, "width_mm": ancho_mm, "height_mm": alto_mm}))


def olvidar_elegido(session_id: str) -> None:
    write_state(session_id, CLAVE_ELEGIDO, "")
    write_state(session_id, CLAVE_PLANO_PIEZA, "")


def firma_plano(origen, normal) -> str:
    """El plano del cuello como texto comparable (al micrómetro); "" sin plano."""
    if origen is None or normal is None:
        return ""
    return json.dumps([round(float(v), 3) for v in (*origen, *normal)])


def barril_web(origen: np.ndarray, normal: np.ndarray, ancho_mm: float,
               alto_mm: float, n_lados: int = 48) -> vtk.vtkPolyData:
    """Elipsoide truncado, cerrado: ancho `ancho_mm` en el ecuador, de la base
    (en `origen`) a `alto_mm` a lo largo de `normal`."""
    origen = np.asarray(origen, dtype=float)
    eje = np.asarray(normal, dtype=float)
    eje = eje / np.linalg.norm(eje)
    ayuda = np.array([1.0, 0, 0]) if abs(eje[0]) < 0.9 else np.array([0.0, 1, 0])
    u = np.cross(eje, ayuda); u /= np.linalg.norm(u)
    v = np.cross(eje, u)

    a, c = ancho_mm / 2.0, _SEMIEJE_AXIAL * alto_mm
    t = np.linspace(0.0, alto_mm, _ANILLOS)
    radios = a * np.sqrt(np.clip(1.0 - ((t - alto_mm / 2.0) / c) ** 2, 0.0, None))
    ang = np.linspace(0.0, 2 * np.pi, n_lados, endpoint=False)
    circulo = np.outer(np.cos(ang), u) + np.outer(np.sin(ang), v)

    pts = [origen + eje * h + r * circulo for h, r in zip(t, radios)]
    pts.append((origen)[None, :])                      # centro de la base
    pts.append((origen + eje * alto_mm)[None, :])      # centro de la tapa
    puntos = np.vstack(pts)
    base_c, tapa_c = _ANILLOS * n_lados, _ANILLOS * n_lados + 1

    celdas = vtk.vtkCellArray()

    def tri(p, q, r):
        celdas.InsertNextCell(3)
        for i in (p, q, r):
            celdas.InsertCellPoint(int(i))

    for k in range(_ANILLOS - 1):
        for j in range(n_lados):
            j2 = (j + 1) % n_lados
            a0, a1 = k * n_lados + j, k * n_lados + j2
            b0, b1 = (k + 1) * n_lados + j, (k + 1) * n_lados + j2
            tri(a0, a1, b1); tri(a0, b1, b0)
    for j in range(n_lados):
        j2 = (j + 1) % n_lados
        tri(base_c, j2, j)                                             # hacia −eje
        tri(tapa_c, (_ANILLOS - 1) * n_lados + j, (_ANILLOS - 1) * n_lados + j2)

    poly = vtk.vtkPolyData()
    vp = vtk.vtkPoints()
    vp.SetData(numpy_to_vtk(puntos, deep=True))
    poly.SetPoints(vp)
    poly.SetPolys(celdas)
    return poly
