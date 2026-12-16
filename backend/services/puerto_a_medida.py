"""El puerto a medida de un glioma: dónde va la boca, qué sección y cuánto tubo.

La regla (Santiago, 15-12-2026):

- **Largo:** de la entrada A hasta la superficie del tumor que mira al tubo, sobre
  el eje que se marcó: la boca B queda APOYADA en el tumor, sin entrar en él.
  El eje va de A hacia el B que se hubiera marcado o, sin B, hacia el centro del
  tumor; la boca es el primer punto donde ese eje toca el tumor.
- **Sección:** la más pequeña de las dibujadas cuya luz abarque el ancho del tumor
  visto desde el tubo (su sombra sobre el plano perpendicular al eje, medida en
  sus dos direcciones principales). Si ninguna lo abarca, la mayor, y se dice.
- **Giro:** el lado mayor del óvalo, a lo largo del lado mayor de esa sombra.

La pieza se fabrica a medida: se estira SOLO el tubo del modelo dibujado de esa
sección (`puerto_modelos.pieza_estirada`), como la mordaza de los clips Navarro.
La sección no se inventa: cambiarla tocaría el cabezal y los canales, y eso
pide el CAD del diseñador.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np
import vtk
from vtk.util.numpy_support import vtk_to_numpy

from services.numero import cifra


class SinTumor(ValueError):
    """No hay tumor sobre el que medir, o el eje no lo toca."""


@dataclass
class Propuesta:
    b: tuple[float, float, float]
    profundidad_mm: float
    ancho_tumor_mm: tuple[float, float]           # (mayor, menor) visto desde el tubo
    model_id: str | None
    seccion_mm: tuple[float, float] | None        # luz (mayor, menor) de la elegida
    giro_deg: float
    abarca: bool
    avisos: list[str] = field(default_factory=list)


def _unit(v) -> np.ndarray:
    v = np.asarray(v, dtype=float)
    n = float(np.linalg.norm(v))
    if n < 1e-9:
        raise SinTumor("La entrada está encima del objetivo: no hay eje.")
    return v / n


def primer_contacto(tumor: vtk.vtkPolyData, a, direccion) -> np.ndarray | None:
    """El primer punto donde la recta desde A en esa dirección toca el tumor."""
    arbol = vtk.vtkOBBTree()
    arbol.SetDataSet(tumor)
    arbol.BuildLocator()
    a = np.asarray(a, dtype=float)
    lejos = a + np.asarray(direccion) * 1000.0
    puntos = vtk.vtkPoints()
    if arbol.IntersectWithLine(a.tolist(), lejos.tolist(), puntos, None) == 0 or puntos.GetNumberOfPoints() == 0:
        return None
    cortes = np.array([puntos.GetPoint(i) for i in range(puntos.GetNumberOfPoints())])
    return cortes[np.argmin(np.linalg.norm(cortes - a, axis=1))]


def sombra(tumor: vtk.vtkPolyData, eje) -> tuple[float, float, np.ndarray]:
    """Ancho mayor y menor del tumor visto a lo largo del eje, y la dirección del mayor."""
    p = vtk_to_numpy(tumor.GetPoints().GetData()).astype(np.float64)
    eje = _unit(eje)
    plano = p - np.outer(p @ eje, eje)
    plano -= plano.mean(0)
    # Dos direcciones del plano y, en ellas, las principales de la sombra.
    _, _, vt = np.linalg.svd(plano, full_matrices=False)
    mayor = vt[0] - (vt[0] @ eje) * eje
    mayor /= np.linalg.norm(mayor)
    menor = np.cross(eje, mayor)
    a = plano @ mayor
    b = plano @ menor
    return float(np.ptp(a)), float(np.ptp(b)), mayor


def giro_para(b, a, direccion_mayor) -> float:
    """El giro (grados) que deja el +X del modelo a lo largo de `direccion_mayor`.

    Misma convención que el visor (matrizDelModelo / devices.pose_transform):
    origen en B, +Z hacia A, giro alrededor de ese eje desde el +X alineado.
    """
    from services.devices import pose_transform

    normal = np.asarray(a, float) - np.asarray(b, float)
    n = _unit(normal)
    x0 = np.array(pose_transform(tuple(b), tuple(normal), 0.0).TransformVector(1.0, 0.0, 0.0))
    u = np.asarray(direccion_mayor, float)
    u = u - (u @ n) * n
    u /= np.linalg.norm(u)
    angulo = math.degrees(math.atan2(float(np.cross(x0, u) @ n), float(x0 @ u)))
    # El óvalo es simétrico: medio giro es el mismo puerto. En [0, 180), al
    # grado: es lo que se ajusta a mano en el panel, y más precisión no la da
    # la sombra de un tumor marcado a vóxel.
    return float(round(angulo) % 180)


def proponer(a, b_marcado, tumor: vtk.vtkPolyData, centro_tumor, modelos) -> Propuesta:
    """La boca, la sección y el giro para este tumor (ver el módulo).

    `modelos`: los del catálogo (puerto_modelos.ModeloPuerto); solo cuentan los
    válidos con la luz en el nombre.
    """
    if tumor is None or tumor.GetNumberOfPoints() == 0:
        raise SinTumor("Carga antes el tumor marcado.")
    a = np.asarray(a, dtype=float)
    objetivo = np.asarray(b_marcado if b_marcado is not None else centro_tumor, dtype=float)
    eje = _unit(objetivo - a)
    boca = primer_contacto(tumor, a, eje)
    avisos: list[str] = []
    if boca is None and b_marcado is not None:
        # El B marcado no apunta al tumor: se apunta a su centro y se dice.
        eje = _unit(np.asarray(centro_tumor, float) - a)
        boca = primer_contacto(tumor, a, eje)
        avisos.append("El eje marcado no tocaba el tumor: se ha apuntado a su centro.")
    if boca is None:
        raise SinTumor("El eje desde la entrada no llega a tocar el tumor.")
    profundidad = float(np.linalg.norm(boca - a))
    mayor, menor, direccion = sombra(tumor, eje)

    secciones = sorted({m.luz_mm for m in modelos if m.valido and m.luz_mm},
                       key=lambda s: s[0] * s[1])
    elegida = next((s for s in secciones if s[0] >= mayor and s[1] >= menor), None)
    abarca = elegida is not None
    if elegida is None and secciones:
        elegida = secciones[-1]
        avisos.append(
            f"Visto desde el tubo, el tumor mide {cifra(mayor)} × {cifra(menor)} mm: más que la luz de la "
            f"sección mayor ({cifra(elegida[0])} × {cifra(elegida[1])} mm). Para resecarlo entero habrá "
            "que mover el puerto.")
    modelo_id = None
    if elegida is not None:
        # De esa sección, el dibujado de tubo más parecido: es el que se estira.
        candidatos = [m for m in modelos if m.valido and m.luz_mm == elegida and m.largo_tubo_medido_mm]
        if candidatos:
            modelo_id = min(candidatos, key=lambda m: abs(m.largo_tubo_medido_mm - profundidad)).id
    else:
        avisos.append("No hay modelos del puerto en el servidor: sin sección ni pieza a medida.")
    return Propuesta(
        b=tuple(float(v) for v in boca), profundidad_mm=profundidad,
        ancho_tumor_mm=(mayor, menor), model_id=modelo_id, seccion_mm=elegida,
        giro_deg=giro_para(boca, a, direccion), abarca=abarca, avisos=avisos,
    )
