"""Orden de control de las arterias: qué arterias llegan al aneurisma, cuáles
salen de él y dónde se pondría un clip temporal en cada una.

Por qué marcadas a mano
-----------------------
La malla de una angio-TC trae pegados venas, senos y hueso: en los casos de
prueba (Zenodo 013 y 032) todo el árbol es UNA sola pieza, con cientos de
bifurcaciones y decenas de lazos. Preguntarle al árbol entero «qué se apaga si
cierro aquí» daría siempre «nada»: la sangre «volvería» por una vena pegada.
Quien mira la anatomía sabe qué es arteria; con un clic en cada una, el resto
se puede trazar.

Cómo
----
1. De cada clic, una línea central hasta el cuello (services/centerline), con
   el saco fuera de la máscara para que no ataje por él.
2. Si por el camino la línea se mete en una arteria ya trazada, se corta ahí y
   se anota dónde se une: cerrar por delante de esa unión la deja sin sangre, y
   cerrar por detrás, no.
3. El sitio del clip se propone cerca del cuello, en la arteria.

Qué se apaga al cerrar cada una lo decide el visor (`flujoArterias.ts`) sobre
este grafo: es solo geometría, no hay presiones ni caudales.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import vtk
from scipy.spatial import cKDTree

from services.centerline import extract_centerline
from services.distancia_malla import DistanciaFirmada
from services.numero import cifra

Punto = tuple[float, float, float]

#: Vóxel de la línea central (mm): más fino que el de siempre (0,8) porque las
#: ramas que salen junto al cuello miden 1-2 mm.
_VOXEL_MM = 0.5
#: Una línea va por dentro de otra cuando está a menos de esto × su radio.
_JUNTAS = 0.6
#: Uniones a menos de esto del cuello cuentan como el cuello.
_UNION_EN_CUELLO_MM = 2.0
#: Sitio propuesto para el clip: a esta distancia del cuello, si cabe.
_CIERRE_MM = 6.0
#: Lo que se deja libre en cada extremo para el clip.
_HOLGURA_MM = 2.0
#: Menos que esto no es una arteria marcada, es un clic en el cuello.
_LARGO_MIN_MM = 4.0
#: Avisos: un vaso que se ensancha más de esto, o más fino que esto.
_ENSANCHA = 1.8
_FINO_MM = 0.4


@dataclass
class Arteria:
    id: str
    puntos: np.ndarray                 # (n, 3) mm, del cuello (o la unión) hacia fuera
    radios: np.ndarray                 # (n,) mm
    s: np.ndarray                      # (n,) mm desde el primer punto
    cierre_mm: float                   # sitio del clip, en mm desde el primer punto
    une_a: str | None = None           # arteria en la que desemboca; None = el cuello
    une_mm: float = 0.0                # a qué distancia del inicio de esa arteria
    avisos: list[str] = field(default_factory=list)

    @property
    def largo_mm(self) -> float:
        return float(self.s[-1])

    @property
    def diametro_mm(self) -> float:
        """Ø donde iría el clip: mediana de ±2 mm."""
        cerca = np.abs(self.s - self.cierre_mm) <= 2.0
        return 2.0 * float(np.median(self.radios[cerca] if cerca.any() else self.radios))


def _arco(p: np.ndarray) -> np.ndarray:
    return np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))])


def cierre_propuesto(largo_mm: float) -> float:
    """Cerca del cuello, pero con sitio para el clip a los dos lados."""
    return float(np.clip(_CIERRE_MM, min(_HOLGURA_MM, largo_mm / 2), max(largo_mm - _HOLGURA_MM, largo_mm / 2)))


def _hasta_el_cuello(malla: vtk.vtkPolyData, clic: Punto, cuello: Punto,
                     saco: vtk.vtkPolyData | None) -> tuple[np.ndarray, np.ndarray]:
    """La línea del cuello al clic, en ese orden."""
    linea = None
    if saco is not None and saco.GetNumberOfCells():
        try:
            linea = extract_centerline(malla, clic, cuello, voxel_size_mm=_VOXEL_MM, excluir=saco)
        except ValueError:
            linea = None                   # sin el saco no hay camino: se traza con él
    if linea is None:
        try:
            linea = extract_centerline(malla, clic, cuello, voxel_size_mm=_VOXEL_MM)
        except ValueError as exc:
            raise ValueError("Desde ahí no hay camino por dentro del vaso hasta el aneurisma. Márcala más cerca "
                             "del cuello, o comprueba que esa arteria llega hasta él.") from exc
    return np.asarray(linea.points, float)[::-1], np.asarray(linea.radii, float)[::-1]


def _union(puntos: np.ndarray, hechas: list[Arteria]) -> tuple[int, str, float] | None:
    """Dónde se separa esta línea (del cuello hacia fuera) de las ya trazadas:
    (primer índice que ya es solo suyo, id de la otra, mm de la otra)."""
    mejor: tuple[int, str, float] | None = None
    for otra in hechas:
        d, j = cKDTree(otra.puntos).query(puntos)
        dentro = d < _JUNTAS * np.maximum(otra.radios[j], 0.5)
        # La otra puede empezar en una unión y no en el cuello: se busca el
        # ÚLTIMO punto común, no el primero que se separa.
        comunes = np.flatnonzero(dentro)
        if len(comunes) == 0:
            continue
        k = int(comunes[-1])
        if mejor is None or k > mejor[0]:
            mejor = (k, otra.id, float(otra.s[j[k]]))
    return mejor


def _avisos(a: Arteria, saco: DistanciaFirmada | None) -> list[str]:
    out: list[str] = []
    if saco is not None:
        dentro = np.array([saco.EvaluateFunction(*p) < -0.3 for p in a.puntos])
        if (dentro & (a.s > 3.0)).any():
            out.append("El camino cruza el aneurisma: puede que eso no sea una arteria que llegue a él. Compruébala en los cortes.")
    base = float(np.median(a.radios[a.s <= 6.0])) if (a.s <= 6.0).any() else float(np.median(a.radios))
    if float(a.radios.max()) > _ENSANCHA * max(base, 0.5):
        out.append(f"Se ensancha hasta {cifra(2 * float(a.radios.max()), 1)} mm: puede ser una vena, un seno o hueso pegado. Compruébala en los cortes.")
    fuera = a.radios[(a.s > 1.0) & (a.s < a.largo_mm - 1.0)]
    if len(fuera) and 2 * float(fuera.min()) < 2 * _FINO_MM:
        out.append(f"En un punto mide solo {cifra(2 * float(fuera.min()), 1)} mm: con tan poco calibre el TAC puede estar uniendo dos vasos distintos.")
    return out


def trazar(malla: vtk.vtkPolyData, cuello: Punto, clics: list[tuple[str, Punto, float | None]],
           saco: vtk.vtkPolyData | None = None,
           lineas: dict[Punto, tuple[np.ndarray, np.ndarray]] | None = None) -> list[Arteria]:
    """`clics`: (id, punto, sitio del clip o None) por orden. `lineas` guarda
    las ya trazadas, por clic, para no repetirlas al añadir otra arteria."""
    lineas = {} if lineas is None else lineas
    cerrado = saco if saco is not None and saco.GetNumberOfCells() else None
    d_saco = DistanciaFirmada(cerrado) if cerrado is not None else None
    hechas: list[Arteria] = []
    for ident, clic, cierre in clics:
        if clic not in lineas:
            lineas[clic] = _hasta_el_cuello(malla, clic, cuello, cerrado)
        puntos, radios = lineas[clic]
        une_a, une_mm = None, 0.0
        u = _union(puntos, hechas)
        if u is not None and u[2] >= _UNION_EN_CUELLO_MM:
            k, une_a, une_mm = u
            puntos, radios = puntos[k:], radios[k:]
        s = _arco(puntos)
        if s[-1] < _LARGO_MIN_MM:
            raise ValueError(
                "Esa arteria ya está marcada: marca otra, o una rama más lejos de la unión." if une_a else
                f"El clic está demasiado cerca del aneurisma ({cifra(float(s[-1]), 1)} mm): márcala más lejos, siguiendo la arteria.")
        sitio = cierre_propuesto(float(s[-1])) if cierre is None else float(np.clip(cierre, 0.5, s[-1] - 0.5))
        a = Arteria(ident, puntos, radios, s, sitio, une_a, une_mm)
        a.avisos = _avisos(a, d_saco)
        hechas.append(a)
    return hechas
