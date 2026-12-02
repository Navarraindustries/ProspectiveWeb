"""Puerto tubular: un cilindro recto con tres puntos sobre un mismo eje.

- A: la entrada, donde el cilindro toca el cráneo.
- B: el centro de la boca, el punto al que apunta el cilindro.
- C: el acople, sobre el eje y hacia fuera de A (opcional), a una distancia
  A→C dada. Si hay acople, el cilindro empieza en C; si no, en A.

El eje va de A a B. Todo en milímetros, en el marco de la aplicación (x
columna, y fila, z corte; índice × espaciado, origen 0). Este módulo solo hace
las cuentas: de los vasos solo usa el calibre por rayo (`mapa_calibre`).
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
import vtk
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from vtk.util.numpy_support import numpy_to_vtk, numpy_to_vtkIdTypeArray, vtk_to_numpy

Punto = tuple[float, float, float]

# Rangos admitidos (mm).
DIAMETRO_INTERIOR_MM = (5.0, 30.0)
PARED_MM = (0.3, 3.0)
DISTANCIA_ACOPLE_MM = (0.0, 80.0)
PROFUNDIDAD_MINIMA_MM = 1.0


@dataclass(frozen=True)
class PlanPuerto:
    a: Punto                                   # entrada
    b: Punto                                   # centro de la boca
    distancia_acople_mm: float | None = None   # A→C sobre el eje, hacia fuera
    origen_acople: str = "manual"              # "manual" | "hueso"
    diametro_interior_mm: float = 13.5
    pared_mm: float = 1.0


@dataclass(frozen=True)
class MedidasPuerto:
    profundidad_mm: float                 # |B − A|
    acople_a_boca_mm: float | None        # profundidad + distancia; None sin acople
    diametro_exterior_mm: float           # interior + 2 × pared
    eje: Punto                            # unitario, de A a B
    c: Punto | None                       # A − eje × distancia
    inicio: Punto                         # C si hay acople, A si no


class PlanInvalido(ValueError):
    """El plan no se puede medir: puntos casi coincidentes o valores fuera de rango."""


def _comprobar_rango(nombre: str, valor: float, rango: tuple[float, float]) -> None:
    minimo, maximo = rango
    if not (minimo <= valor <= maximo):
        raise PlanInvalido(
            f"{nombre} debe estar entre {minimo:g} y {maximo:g} mm (recibido {valor:g})."
        )


def medir(plan: PlanPuerto) -> MedidasPuerto:
    _comprobar_rango("El diámetro interior", plan.diametro_interior_mm, DIAMETRO_INTERIOR_MM)
    _comprobar_rango("La pared", plan.pared_mm, PARED_MM)
    if plan.distancia_acople_mm is not None:
        _comprobar_rango("La distancia al acople", plan.distancia_acople_mm, DISTANCIA_ACOPLE_MM)

    vector = tuple(float(b) - float(a) for a, b in zip(plan.a, plan.b))
    profundidad = math.sqrt(sum(v * v for v in vector))
    if profundidad < PROFUNDIDAD_MINIMA_MM:
        raise PlanInvalido(
            f"La entrada y la boca están a {profundidad:.2f} mm: hace falta al menos "
            f"{PROFUNDIDAD_MINIMA_MM:g} mm para fijar el eje."
        )
    eje: Punto = tuple(v / profundidad for v in vector)  # type: ignore[assignment]

    distancia = plan.distancia_acople_mm
    if distancia is None:
        c = None
        inicio: Punto = tuple(float(v) for v in plan.a)  # type: ignore[assignment]
        acople_a_boca = None
    else:
        c = tuple(float(a) - e * distancia for a, e in zip(plan.a, eje))  # type: ignore[assignment]
        inicio = c
        acople_a_boca = profundidad + distancia

    return MedidasPuerto(
        profundidad_mm=profundidad,
        acople_a_boca_mm=acople_a_boca,
        diametro_exterior_mm=plan.diametro_interior_mm + 2 * plan.pared_mm,
        eje=eje,
        c=c,
        inicio=inicio,
    )


# --- Distancia a los vasos -------------------------------------------------

PERCENTIL_RESOLUCION = 95.0


@dataclass(frozen=True)
class VasoAtravesado:
    profundidad_mm: float      # desde A; negativa entre C y A
    calibre_mm: float | None   # mediana del calibre por rayo en sus vértices
    vertices: int


@dataclass(frozen=True)
class ResultadoVasos:
    evaluado: bool
    motivo: str = ""                         # por qué no, si no se evaluó
    separacion_min_mm: float | None = None   # negativa = intersección
    punto: Punto | None = None               # vértice de la malla donde ocurre
    profundidad_mm: float | None = None      # de ese punto sobre el eje, desde A
    estado: str = ""                         # "interseccion" | "contacto" | "separacion"
    resolucion_malla_mm: float | None = None # percentil 95 de las aristas
    atravesados: tuple[VasoAtravesado, ...] = ()


def distancia_al_cilindro(puntos: np.ndarray, inicio, fin, radio_mm: float) -> np.ndarray:
    """Distancia con signo de cada punto (n, 3) al cilindro macizo de eje
    inicio→fin y radio `radio_mm` (tapas planas): negativa dentro."""
    inicio = np.asarray(inicio, dtype=np.float64)
    eje = np.asarray(fin, dtype=np.float64) - inicio
    largo = float(np.linalg.norm(eje))
    eje = eje / largo
    rel = np.asarray(puntos, dtype=np.float64) - inicio
    t = rel @ eje
    rho = np.linalg.norm(rel - np.outer(t, eje), axis=1)
    dx = rho - radio_mm                       # radial: >0 fuera del lateral
    dy = np.abs(t - largo / 2.0) - largo / 2.0  # axial: >0 más allá de una tapa
    fuera = np.hypot(np.maximum(dx, 0.0), np.maximum(dy, 0.0))
    dentro = np.minimum(np.maximum(dx, dy), 0.0)
    return fuera + dentro


def _triangulos(malla: vtk.vtkPolyData) -> np.ndarray:
    return vtk_to_numpy(malla.GetPolys().GetConnectivityArray()).reshape(-1, 3).astype(np.int64)


def _aristas(tris: np.ndarray, n: int) -> np.ndarray:
    ar = np.sort(np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]]), axis=1)
    codigo = np.unique(ar[:, 0] * n + ar[:, 1])
    return np.column_stack([codigo // n, codigo % n])


def evaluar_vasos(malla: vtk.vtkPolyData | None, plan: PlanPuerto) -> ResultadoVasos:
    """Separación mínima entre el cilindro del puerto y la malla de vasos, y los
    vasos que lo atraviesan.

    Las dos cosas salen del mismo vector de distancias: un vaso está en la lista
    si y solo si alguno de sus vértices tiene distancia < 0, que es lo que hace
    negativa la separación. Así no pueden contradecirse.

    El calibre por rayo se calcula solo sobre el trozo de malla que toca a los
    vértices de dentro (medido sobre una malla de 450 000 vértices: 28 s con la
    malla entera, 2 s con el trozo).
    """
    if malla is None or malla.GetNumberOfPoints() == 0 or malla.GetNumberOfPolys() == 0:
        return ResultadoVasos(evaluado=False, motivo="sin segmentación de vasos")

    medidas = medir(plan)
    inicio = np.asarray(medidas.inicio, dtype=np.float64)
    fin = np.asarray(plan.b, dtype=np.float64)
    eje = np.asarray(medidas.eje, dtype=np.float64)
    radio = medidas.diametro_exterior_mm / 2.0

    pts = vtk_to_numpy(malla.GetPoints().GetData()).astype(np.float64)
    tris = _triangulos(malla)
    aristas = _aristas(tris, len(pts))
    largos = np.linalg.norm(pts[aristas[:, 0]] - pts[aristas[:, 1]], axis=1)
    resolucion = float(np.percentile(largos, PERCENTIL_RESOLUCION))

    dist = distancia_al_cilindro(pts, inicio, fin, radio)
    # Profundidad desde A: la proyección sobre el eje, con A como origen.
    prof = (pts - np.asarray(plan.a, dtype=np.float64)) @ eje

    k = int(np.argmin(dist))
    minima = float(dist[k])
    if minima < -resolucion:
        estado = "interseccion"
    elif minima <= resolucion:
        estado = "contacto"
    else:
        estado = "separacion"

    return ResultadoVasos(
        evaluado=True,
        separacion_min_mm=minima,
        punto=tuple(float(v) for v in pts[k]),  # type: ignore[arg-type]
        profundidad_mm=float(prof[k]),
        estado=estado,
        resolucion_malla_mm=resolucion,
        atravesados=_atravesados(malla, pts, tris, aristas, dist, prof, inicio, eje),
    )


def _atravesados(malla, pts, tris, aristas, dist, prof, inicio, eje) -> tuple[VasoAtravesado, ...]:
    dentro = dist < 0.0
    if not dentro.any():
        return ()
    ambos = dentro[aristas[:, 0]] & dentro[aristas[:, 1]]
    n = len(pts)
    grafo = coo_matrix(
        (np.ones(int(ambos.sum())), (aristas[ambos, 0], aristas[ambos, 1])), shape=(n, n))
    _, etiqueta = connected_components(grafo, directed=False)

    # El calibre se mide solo en el trozo de malla que toca a los vértices de
    # dentro (con su primer anillo de triángulos, para que sus normales sean las
    # de la malla entera): medirlo en 450 000 vértices tardaba casi 30 s.
    # Import tardío: arrastra la segmentación entera y solo hace falta aquí.
    from services.mapa_calibre import _orientacion, diametro_por_rayo
    tocan = dentro[tris].any(axis=1)
    usados, tris_trozo = np.unique(tris[tocan], return_inverse=True)
    trozo = vtk.vtkPolyData()
    trozo_pts = vtk.vtkPoints()
    trozo_pts.SetData(numpy_to_vtk(np.ascontiguousarray(pts[usados]), deep=True))
    trozo.SetPoints(trozo_pts)
    celdas = vtk.vtkCellArray()
    celdas.SetData(
        numpy_to_vtkIdTypeArray(np.arange(0, 3 * tocan.sum() + 1, 3, dtype=np.int64), deep=True),
        numpy_to_vtkIdTypeArray(tris_trozo.astype(np.int64).ravel(), deep=True))
    trozo.SetPolys(celdas)
    calibre_trozo = diametro_por_rayo(malla, trozo, _orientacion(malla))
    calibre = np.full(n, np.nan)
    calibre[usados] = calibre_trozo

    idx = np.flatnonzero(dentro)
    ejes = pts[idx] - inicio
    rho = np.linalg.norm(ejes - np.outer(ejes @ eje, eje), axis=1)
    grupos = []
    for g in np.unique(etiqueta[idx]):
        miembros = idx[etiqueta[idx] == g]
        cerca = miembros[int(np.argmin(rho[etiqueta[idx] == g]))]
        valores = calibre[miembros]
        valores = valores[np.isfinite(valores)]
        grupos.append(VasoAtravesado(
            profundidad_mm=float(prof[cerca]),
            calibre_mm=float(np.median(valores)) if len(valores) else None,
            vertices=int(len(miembros)),
        ))
    return tuple(sorted(grupos, key=lambda v: v.profundidad_mm))
