"""El giro que deja el mango del clip mirando a la entrada del corredor.

La pose de un clip es posición + normal + giro alrededor de la normal
(`devices.pose_transform`). El giro de partida deja la mordaza paralela a la
arteria madre y nada miraba la trayectoria de abordaje: el clip podía quedar
con el mango de espaldas al cirujano, y en el ensayo bajaba «de lado» por el
corredor. Aquí se calcula el giro que pone el mango hacia la entrada, sin tocar
nada más: las hojas siguen en el plano del cuello.

Lo que se mide y lo que se da por hecho
---------------------------------------
**Se mide en la malla** hacia dónde sale el mango (`mango_local`), porque las
dos familias lo tienen en lados opuestos —las sintéticas tienen la bisagra en
−X, la familia a medida lleva cuerpo y mango por +X y, acodada, lo levanta
hacia +Z— y una tabla por tipo se queda vieja en cuanto se dibuja una pieza
nueva.

**Se da por hecho** el marco de la pieza, que es el mismo contrato del que ya
depende la colocación: origen en el centro de la mordaza, +Z la normal de la
hoja y +Y el eje de apertura. Una pieza importada por el usuario
(`custom:N`) no lo garantiza —se centra en su caja y se deja como venga—, así
que para ella el resultado vale lo que valga su orientación.

Por qué no sale de `clip_animation.jaw_geometry`
------------------------------------------------
Esa función toma como eje largo la mayor extensión de la malla, y en una pieza
acodada de mordaza corta el mango le gana a la mordaza: en las acodadas a 90°
de 7 y 10 mm y en la de 75° de 7 mm da el eje largo en Z y la «bisagra» en la
punta del mango (medido el 03-12-2026). Tampoco distingue el lado de la bisagra
en una sintética: sus dos extremos tienen el mismo pasillo entre hojas y gana el
primero que mira. Para decidir a qué lado gira el clip hace falta otra medida.

Qué no es
---------
No comprueba que el aplicador quepa por el corredor ni inclina el clip: el
ángulo que el giro no puede cerrar se devuelve tal cual (`residual_deg`).
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

Vec3 = tuple[float, float, float]

#: Seno de 10°. Con menos sombra que esta sobre el plano del cuello, una
#: dirección está tan pegada a la normal que su sombra no señala a ningún sitio
#: fiable: un grado de error al marcar la entrada movería el giro decenas.
_MIN_EN_PLANO = math.sin(math.radians(10.0))

MOTIVO_CORREDOR = "El corredor llega por el eje del cuello: cualquier giro vale"
MOTIVO_MANGO = "El mango de esta pieza sale por la normal: el giro no lo orienta"
MOTIVO_SIN_ENTRADA = "La entrada del corredor coincide con el clip: no marca ninguna dirección"
MOTIVO_DATOS = "La pose del clip o la entrada no son números válidos"

#: Un puente (lo que une las dos hojas) cuenta como mango dibujado si es al
#: menos el doble de largo que de ancho y se aleja de la mordaza. Medido: el
#: cuerpo de la familia a medida da 4,7; la barra de bisagra de una sintética,
#: entre 1,3 y 2,2 (y la de 2,2 es más alta que ancha: no se aleja).
_ESBELTEZ_DE_MANGO = 2.0
#: Si el centro del puente queda a menos de esta fracción de la diagonal de la
#: pieza del centro de la mordaza, no hay un lado «más lejos» que otro.
_MIN_DISTANCIA_REL = 0.10


@dataclass(frozen=True)
class Alineacion:
    aplica: bool
    #: El giro pedido, en (−180, 180]. Si no aplica, el que venía.
    giro_deg: float
    #: Ángulo entre el mango ya girado y la dirección a la entrada. None si no aplica.
    residual_deg: float | None
    motivo: str = ""


# ── Hacia dónde sale el mango ─────────────────────────────────────────────── #

def _corte_por_el_plano_medio(malla) -> tuple[np.ndarray, np.ndarray]:
    """Los segmentos (inicio, fin) del corte de la pieza por y = 0, en (x, z).

    Por ese plano solo pasa lo que une una hoja con la otra: la bisagra y, si
    está dibujado, el cuerpo con el mango. Se corta la superficie en vez de
    contar vértices cerca del plano porque una caja de ocho vértices no tiene
    ninguno ahí aunque lo cruce entera.
    """
    import vtk
    from vtkmodules.util.numpy_support import vtk_to_numpy

    vacio = np.zeros((0, 2)), np.zeros((0, 2))
    triangulos = vtk.vtkTriangleFilter()
    triangulos.SetInputData(malla)
    plano = vtk.vtkPlane()
    plano.SetOrigin(0.0, 0.0, 0.0)
    plano.SetNormal(0.0, 1.0, 0.0)
    corte = vtk.vtkCutter()
    corte.SetInputConnection(triangulos.GetOutputPort())
    corte.SetCutFunction(plano)
    corte.Update()
    salida = corte.GetOutput()
    if salida.GetNumberOfPoints() == 0 or salida.GetNumberOfLines() == 0:
        return vacio
    puntos = vtk_to_numpy(salida.GetPoints().GetData()).astype(float)[:, [0, 2]]
    pares: list[tuple[int, int]] = []
    ids = vtk.vtkIdList()
    lineas = salida.GetLines()
    lineas.InitTraversal()
    while lineas.GetNextCell(ids):
        pares.extend((ids.GetId(k), ids.GetId(k + 1)) for k in range(ids.GetNumberOfIds() - 1))
    if not pares:
        return vacio
    indices = np.asarray(pares)
    return puntos[indices[:, 0]], puntos[indices[:, 1]]


def mango_local(malla) -> Vec3:
    """Dirección unitaria del mango en el marco de la pieza, medida en su malla.

    El mango queda al otro lado de la bisagra respecto a la mordaza, y la
    mordaza está centrada en el origen. Lo que une las dos hojas (el puente) se
    saca cortando por el plano medio de la apertura:

    - si el puente es alargado y se aleja de la mordaza, es un mango dibujado y
      la dirección es su eje (así una pieza acodada da su acodadura, no la
      recta que va del cuello a la mitad del cuerpo);
    - si es compacto (solo una barra de bisagra, como en las sintéticas, que no
      modelan el mango), lo único que dice es de qué lado queda: la dirección
      va del centro de la mordaza a la bisagra.

    ValueError si las hojas no se unen o no hay un lado que distinguir.
    """
    if malla is None or malla.GetNumberOfPoints() == 0:
        raise ValueError("La malla de esta pieza está vacía: no hay mango que medir")
    inicio, fin = _corte_por_el_plano_medio(malla)
    tramo = fin - inicio
    largo = np.linalg.norm(tramo, axis=1) if len(tramo) else np.zeros(0)
    total = float(largo.sum())
    if total < 1e-6:
        raise ValueError(
            "Las hojas de esta pieza no se unen en su plano medio: no se puede medir hacia dónde sale el mango")

    peso = largo / total
    medio = (inicio + fin) / 2.0
    centro = (medio * peso[:, None]).sum(axis=0)

    caja = malla.GetBounds()
    diagonal = math.sqrt(sum((caja[2 * k + 1] - caja[2 * k]) ** 2 for k in range(3)))
    distancia = float(np.linalg.norm(centro))
    if distancia < _MIN_DISTANCIA_REL * diagonal:
        raise ValueError(
            "La unión de las hojas queda en el centro de la pieza: no se distingue de qué lado sale el mango")

    # Segundo momento del contorno, exacto: cada tramo aporta el de su punto
    # medio y el suyo propio a lo largo. Solo con los puntos medios, el
    # rectángulo de cuatro lados de una barra de bisagra saldría deformado.
    d = medio - centro
    momento = (d * peso[:, None]).T @ d
    momento += ((tramo * (peso / 12.0)[:, None]).T @ tramo)
    valores, vectores = np.linalg.eigh(momento)
    eje = vectores[:, 1]
    esbeltez = math.sqrt(valores[1] / max(valores[0], 1e-12))
    a_lo_largo = np.concatenate([inicio @ eje, fin @ eje])
    extension = float(a_lo_largo.max() - a_lo_largo.min())
    avance = float(centro @ eje)

    if esbeltez >= _ESBELTEZ_DE_MANGO and abs(avance) >= extension / 4.0:
        direccion = eje if avance > 0 else -eje
    else:
        direccion = centro / distancia
    return (float(direccion[0]), 0.0, float(direccion[1]))


# ── El giro ───────────────────────────────────────────────────────────────── #

def _envolver(grados: float) -> float:
    """A (−180, 180]: media vuelta es +180, que es lo que admite el giro de la pose."""
    return -((-grados + 180.0) % 360.0 - 180.0)


def giro_hacia_entrada(posicion: Vec3, normal: Vec3, entrada: Vec3, mango: Vec3,
                       giro_actual_deg: float) -> Alineacion:
    """El giro que deja la sombra del mango sobre la de la entrada, en el plano del cuello.

    La pose es la de `devices.pose_transform`: traslación · rotación mínima de
    +Z a la normal · giro en Z. Como el giro va el primero, en el marco ya
    alineado con la normal solo cambia el acimut del mango: basta comparar ahí
    el acimut del mango con el de `entrada − posicion`.
    """
    from services.devices import pose_transform

    def no(motivo: str) -> Alineacion:
        return Alineacion(False, float(giro_actual_deg), None, motivo)

    try:
        p, n, e, m = (np.asarray(v, dtype=float) for v in (posicion, normal, entrada, mango))
    except (TypeError, ValueError):
        return no(MOTIVO_DATOS)
    if any(v.shape != (3,) or not np.all(np.isfinite(v)) for v in (p, n, e, m)):
        return no(MOTIVO_DATOS)

    hacia = e - p
    largo_hacia, largo_mango = float(np.linalg.norm(hacia)), float(np.linalg.norm(m))
    if largo_hacia < 1e-6:
        return no(MOTIVO_SIN_ENTRADA)
    if largo_mango < 1e-9:
        return no(MOTIVO_MANGO)
    m = m / largo_mango

    # La alineación con la normal se le pide a la propia pose en vez de
    # repetirla aquí: la normal antiparalela y la de longitud cero tienen cada
    # una su salida, y una copia que se desviara giraría el clip a otro sitio.
    matriz = pose_transform((0.0, 0.0, 0.0), tuple(n), 0.0).GetMatrix()
    alinear = np.array([[matriz.GetElement(f, c) for c in range(3)] for f in range(3)])
    hacia_local = alinear.T @ (hacia / largo_hacia)

    if math.hypot(hacia_local[0], hacia_local[1]) < _MIN_EN_PLANO:
        return no(MOTIVO_CORREDOR)
    if math.hypot(m[0], m[1]) < _MIN_EN_PLANO:
        return no(MOTIVO_MANGO)

    giro = _envolver(math.degrees(
        math.atan2(hacia_local[1], hacia_local[0]) - math.atan2(m[1], m[0])))
    g = math.radians(giro)
    girado = np.array([m[0] * math.cos(g) - m[1] * math.sin(g),
                       m[0] * math.sin(g) + m[1] * math.cos(g),
                       m[2]])
    residual = math.degrees(math.acos(float(np.clip(girado @ hacia_local, -1.0, 1.0))))
    return Alineacion(True, giro, residual, "")


def residual_con_giro(posicion: Vec3, normal: Vec3, entrada: Vec3, mango: Vec3,
                      giro_deg: float) -> float | None:
    """El ángulo entre el mango y la entrada con un giro dado (el `residual` de arriba).

    Para cuando el giro que se aplica no es el que pone el mango hacia la entrada
    —el ideal metía la hoja en un vaso— y hay que decir cuánto queda sin cerrar.
    """
    from services.devices import pose_transform

    p, n, e, m = (np.asarray(v, dtype=float) for v in (posicion, normal, entrada, mango))
    hacia = e - p
    if float(np.linalg.norm(hacia)) < 1e-6 or float(np.linalg.norm(m)) < 1e-9:
        return None
    matriz = pose_transform((0.0, 0.0, 0.0), tuple(n), float(giro_deg)).GetMatrix()
    R = np.array([[matriz.GetElement(f, c) for c in range(3)] for f in range(3)])
    mundo = R @ (m / np.linalg.norm(m))
    return math.degrees(math.acos(float(np.clip(mundo @ (hacia / np.linalg.norm(hacia)), -1.0, 1.0))))
