"""Choque del clip con los vasos, para probar muchas poses seguidas.

`devices.vessel_overlap` es la prueba del plan: rasteriza vaso y clip en una
rejilla y cuenta lo que el clip mete en el vaso más allá de `PENETRATION_TOL_MM`,
fuera de la esfera del cuello. Hacerla para cada giro de «Alinear con el
abordaje» o para cada milímetro del recorrido del ensayo rasterizaría el árbol
de vasos decenas de veces. Aquí se rasteriza una vez, en una rejilla que cubre
todo lo que se va a probar, y el clip se lleva como nube de puntos (los centros
de los vóxeles de su interior) que se mueve con una matriz: cada pose cuesta una
multiplicación y una consulta.

Es la misma pregunta con la rejilla un poco más gruesa (`VOXEL_MM`): sirve para
barrer. Lo que se va a decir del clip colocado se confirma con la prueba del
plan, para que el panel no diga «Libre» aquí y «Choca» allí.

Qué no es
---------
No modela el aplicador ni el tejido: solo dice si el sólido del clip, en esa
pose y con la mordaza como se dibuja, entra en la luz de un vaso segmentado.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
import vtk

from services.devices import PENETRATION_TOL_MM, _bola

#: Paso de la rejilla del barrido, en mm. La prueba del plan usa 0,2; con 0,3 la
#: rejilla de un recorrido de 80 mm cabe en memoria y la erosión por la
#: tolerancia (0,35 mm) sigue siendo de un vóxel.
VOXEL_MM: float = 0.3


def _rejilla(poly, lo: np.ndarray, voxel: float, forma_xyz: np.ndarray) -> np.ndarray:
    from services.sac_isolation import _mesh_mask_on_grid

    return _mesh_mask_on_grid(poly, tuple(float(v) for v in lo), (voxel,) * 3,
                              (int(forma_xyz[2]), int(forma_xyz[1]), int(forma_xyz[0])))


def puntos_del_clip(local: vtk.vtkPolyData, voxel: float = VOXEL_MM) -> np.ndarray:
    """Centros de los vóxeles dentro del clip cerrado, en su marco local (N × 3)."""
    b = np.asarray(local.GetBounds(), dtype=float)
    lo = np.array([b[0], b[2], b[4]]) - voxel
    hi = np.array([b[1], b[3], b[5]]) + voxel
    forma = np.ceil((hi - lo) / voxel).astype(int) + 1
    m = _rejilla(local, lo, voxel, forma)
    z, y, x = np.nonzero(m)
    return lo + np.column_stack([x, y, z]) * voxel


def _giro(eje: np.ndarray, grados: float) -> np.ndarray:
    """Matriz de giro (Rodrigues), positivo según la mano derecha: la de `mat4.rotate`."""
    k = eje / np.linalg.norm(eje)
    a = math.radians(grados)
    K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    return np.eye(3) + math.sin(a) * K + (1 - math.cos(a)) * (K @ K)


def abrir(puntos: np.ndarray, geom: dict, giro_deg: float) -> np.ndarray:
    """La nube con la mordaza abierta como la pinta el ensayo.

    Lo que está más allá de la bisagra, del lado de la mordaza, son las hojas; la
    de +eje de apertura gira `+giro_deg` y la otra `−giro_deg` alrededor del eje
    perpendicular a la pieza y a la apertura, por la bisagra (`ClipRehearsal`,
    `bladeMatrix`). El cuerpo no se mueve.
    """
    largo, apertura = int(geom["long_axis"]), int(geom["open_axis"])
    tercero = ({0, 1, 2} - {largo, apertura}).pop()
    bisagra = np.zeros(3)
    bisagra[largo] = float(geom["hinge"])
    eje = np.zeros(3)
    eje[tercero] = 1.0
    hojas = (puntos[:, largo] - float(geom["hinge"])) * int(geom["jaw_direction"]) > 0
    salida = puntos.copy()
    for signo, lado in ((+1, puntos[:, apertura] > 0), (-1, puntos[:, apertura] < 0)):
        sel = hojas & lado
        if sel.any():
            R = _giro(eje, signo * giro_deg)
            salida[sel] = (puntos[sel] - bisagra) @ R.T + bisagra
    return salida


def matriz(transform: vtk.vtkTransform) -> np.ndarray:
    m = transform.GetMatrix()
    return np.array([[m.GetElement(i, j) for j in range(4)] for i in range(4)])


def mover(puntos: np.ndarray, M: np.ndarray) -> np.ndarray:
    return puntos @ M[:3, :3].T + M[:3, 3]


class VasosEnRejilla:
    """La luz de los vasos, menos la esfera del cuello, en una rejilla fija.

    Lo que está a menos de `tol_mm` de la pared no cuenta (rozar no es entrar),
    igual que en `devices.vessel_overlap`.
    """

    def __init__(self, vaso: vtk.vtkPolyData, lo, hi, centro_excluido=None,
                 radio_excluido_mm: float = 0.0, voxel: float = VOXEL_MM,
                 tol_mm: float = PENETRATION_TOL_MM):
        from scipy import ndimage as ndi

        self.voxel = float(voxel)
        self.lo = np.asarray(lo, dtype=float) - voxel
        hi = np.asarray(hi, dtype=float) + voxel
        self.forma = np.ceil((hi - self.lo) / voxel).astype(int) + 1        # x, y, z
        m = _rejilla(vaso, self.lo, self.voxel, self.forma)
        if tol_mm > 0 and m.any() and tol_mm / voxel >= 1.0:
            m = ndi.binary_erosion(m, structure=_bola(tol_mm / voxel))
        if centro_excluido is not None and radio_excluido_mm > 0:
            c = np.asarray(centro_excluido, dtype=float)
            zz, yy, xx = np.ogrid[0:m.shape[0], 0:m.shape[1], 0:m.shape[2]]
            d2 = ((self.lo[0] + xx * voxel - c[0]) ** 2 + (self.lo[1] + yy * voxel - c[1]) ** 2
                  + (self.lo[2] + zz * voxel - c[2]) ** 2)
            m &= d2 > radio_excluido_mm ** 2
        self.m = m

    def contactos(self, puntos_mundo: np.ndarray) -> int:
        """Puntos del clip que caen dentro de la luz de un vaso."""
        idx = np.rint((puntos_mundo - self.lo) / self.voxel).astype(int)
        dentro = np.all((idx >= 0) & (idx < self.forma), axis=1)
        idx = idx[dentro]
        if len(idx) == 0:
            return 0
        return int(self.m[idx[:, 2], idx[:, 1], idx[:, 0]].sum())


# ── El recorrido del ensayo ────────────────────────────────────────────────── #

#: Lo que se recorre con las puntas por delante antes de quedar en su sitio, por
#: encima del brazo de la mordaza: que las hojas abiertas pasen el cuello entero.
MARGEN_DE_ENTRADA_MM: float = 2.0
#: Lo mismo por encima de la hoja sola: la entrada corta, si no toca nada.
MARGEN_CORTO_MM: float = 1.0
#: Tramos más cortos que esto no se cuentan: no se verían y no cambian el camino.
_TRAMO_MIN_MM: float = 0.5
#: Cada cuánto se prueba el clip a lo largo del recorrido.
PASO_MM: float = 1.0


def _pie(entrada: np.ndarray, diana: np.ndarray, p: np.ndarray) -> np.ndarray:
    """El punto del segmento entrada → diana más cercano a `p` (acotado)."""
    eje = diana - entrada
    l2 = float(eje @ eje)
    if l2 <= 1e-12:
        return entrada.copy()
    t = float((p - entrada) @ eje) / l2
    return entrada + eje * min(1.0, max(0.0, t))


def recorrido(entrada, diana, posicion, punta, avance_mm: float, por_defecto: bool) -> list[np.ndarray]:
    """Los puntos por los que pasa el clip, en orden.

    Con el corredor por defecto, recta de la entrada al clip. Con uno marcado:
    por el eje del corredor hasta la altura del punto de entrada final, de ahí
    a ese punto, y los últimos `avance_mm` con las puntas por delante, como se
    aplica un clip: las hojas abiertas pasan a horcajadas del cuello. Antes el
    último tramo iba de lado desde el eje, y con el clip girado hacia la
    entrada la hoja barría la arteria madre.
    """
    e, d, p = (np.asarray(v, dtype=float) for v in (entrada, diana, posicion))
    if por_defecto:
        puntos = [e, p]
    else:
        u = np.asarray(punta, dtype=float)
        u = u / np.linalg.norm(u)
        antes = p - u * float(avance_mm)
        puntos = [e, _pie(e, d, antes), antes, p]
    limpios = [puntos[0]]
    for q in puntos[1:]:
        if np.linalg.norm(q - limpios[-1]) >= _TRAMO_MIN_MM:
            limpios.append(q)
    if np.linalg.norm(limpios[-1] - p) > 1e-9:
        limpios[-1] = p          # termina siempre donde el plan pone el clip
    return limpios


def muestras(puntos: list[np.ndarray], paso: float = PASO_MM) -> list[tuple[float, np.ndarray]]:
    """(milímetros desde el inicio, punto) cada `paso` a lo largo del recorrido, con el final."""
    salida: list[tuple[float, np.ndarray]] = []
    andado = 0.0
    for a, b in zip(puntos[:-1], puntos[1:]):
        largo = float(np.linalg.norm(b - a))
        n = max(1, int(math.ceil(largo / paso)))
        for k in range(n):
            salida.append((andado + largo * k / n, a + (b - a) * (k / n)))
        andado += largo
    salida.append((andado, puntos[-1].copy()))
    return salida


@dataclass(frozen=True)
class Tramo:
    desde_mm: float
    hasta_mm: float
    contactos: int


#: Un hueco sin contacto más corto que esto no separa dos cruces: es el mismo
#: vaso visto a través de una ventana del clip. El cuerpo de la T1 de resorte
#: doble tiene huecos entre las espiras en su plano medio, y un vaso que lo
#: atraviesa salía como tres choques de 2 mm de separación en vez de uno.
HUECO_QUE_NO_SEPARA_MM: float = 3.0


def tramos_con_choque(golpes: list[tuple[float, int]], paso: float = PASO_MM) -> list[Tramo]:
    """Junta las muestras con contacto en tramos seguidos (mm desde el inicio)."""
    tramos: list[Tramo] = []
    junta = max(paso * 1.5, HUECO_QUE_NO_SEPARA_MM)
    for mm, n in golpes:
        if n <= 0:
            continue
        if tramos and mm - tramos[-1].hasta_mm <= junta:
            t = tramos[-1]
            tramos[-1] = Tramo(t.desde_mm, mm, max(t.contactos, n))
        else:
            tramos.append(Tramo(mm, mm, n))
    return tramos
