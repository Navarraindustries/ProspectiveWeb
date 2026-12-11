# -*- coding: utf-8 -*-
"""Tres criterios independientes, y un consenso entre ellos.

Por qué hacía falta
-------------------
El detector de `aneurysm_detector.py` busca **curvatura**: regiones de la
superficie que se abomban. Sobre case 3 devolvía cinco candidatos y los cinco
caían en la chapa de la parte inferior de la malla —bordes dentados, que dan
curvatura alta— mientras que la lesión que el usuario confirma, en el tronco,
no salía en ninguno.

Medido sobre esa malla: la lesión es **el punto de mayor calibre de todo el
árbol** (radio 2,33 mm contra una mediana de 0,57). No destaca por curvatura;
destaca por grosor. Un solo criterio no podía encontrarla.

Los tres canales
----------------
- **curvatura** — el detector de siempre, tal cual. Encuentra cúpulas.
- **calibre** — radio local por marcha de normales sobre la transformada de
  distancia, la misma máquina que `branch_origins`. Encuentra bultos gruesos.
- **cociente** — calibre local dividido por el del anillo de 6 a 14 mm
  alrededor. Encuentra lo que es gordo *para su vecindario*, que es como se
  distingue un saco de una arteria que simplemente es ancha.

Cómo se ordena, y por qué así
-----------------------------
Con **un solo punto anotado** no se pueden ajustar pesos: cualquier fórmula que
inventase estaría afinada a un caso. Así que el orden es por reglas declaradas
y sin aritmética inventada:

0. los sitios de **borde** (una región de curvatura que toca una cara de la
   caja de la malla) van detrás de todos los demás — ver `region_on_border`;
1. **mejor puesto** que el candidato consigue en cualquier canal, ascendente;
2. a igualdad, **cuántos canales** lo encuentran, descendente;
3. a igualdad, la **suma de puestos**, ascendente;
4. a igualdad total, el **orden de los canales**: curvatura, calibre, cociente
   (el canal más prioritario que lo encuentra). Es el orden en que `consensus`
   los añade, así que no cambia nada: lo hace explícito. Y decide casos reales:
   en la malla de umbral de Case 3 la lesión (calibre 1.º) empata en todo con
   el 1.º de curvatura y va 3.ª por esta regla.

Ordenar por «mejor puesto» y no por acuerdo es deliberado. Esto es una lista
corta para que un clínico la recorra, así que importa más no perder la lesión
que acertar la primera: en case 3 la lesión confirmada la encuentra **un solo
canal**, y un consenso que premiara el acuerdo la habría enterrado.

Ordenar por mejor puesto es, además, una **cuota por canal**: todo sitio que
es 1.º o 2.º de algún canal va por delante de cualquiera que no lo sea, así que
los dos primeros de cada canal entran siempre en la lista (con 5 plazas y tres
canales, todos menos a lo sumo un 2.º). Task 11 bis midió las alternativas
sobre Case 3 —malla tubular nativa con «solo el árbol», la completa, y la de
umbral de 12 800 vértices— con la curvatura ya sobre la copia de 80 000:

- mejor puesto (esta regla): lesión 3.ª, 2.ª y 3.ª;
- acuerdo primero (≥ 2 canales delante): 5.ª, 2.ª y 6.ª — en la tubular la
  lesión la apoya un solo canal (curvatura 2.º) y en la de umbral otro
  (calibre 1.º), y por delante se cuelan acuerdos de puestos 3 a 6;
- veto de sitios planos de calibre/cociente (relación λ3/λ2 de la vecindad,
  radios de 4 a 8 mm): ningún umbral separa la placa que va 1.ª de la lesión,
  que en la malla de umbral da valores dentro del mismo rango.

Qué NO se promete
-----------------
Que el primero sea el bueno. Hay un punto anotado, no un conjunto de
validación. Lo que estos tres canales cambian es que la lesión **entra** en la
lista, que antes no entraba.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field

import numpy as np
import vtk
from scipy import ndimage, spatial

from services.aneurysm_detector import (AneurysmCandidate, AneurysmDetector,
                                       DetectionResult)
from services.branch_origins import _fit_voxel_size, _rasterise
from services.mesh_components import MIN_TREE_EXTENT_MM, describe_components

logger = logging.getLogger(__name__)

# ── Parámetros de los canales geométricos ─────────────────────────────────── #

#: Vóxel de la rasterización. Medido: 0.4 mm resuelve un vaso de 1 mm de
#: diámetro sin disparar la memoria en una malla de 12 000 vértices.
VOXEL_MM: float = 0.4

#: Hasta dónde se marcha hacia dentro buscando el eje. Un saco de 20 mm de
#: diámetro ya es gigante, así que 12 mm de radio sobra.
MARCH_MM: float = 12.0

#: El anillo con el que se compara el calibre local. Dentro de 6 mm todavía es
#: el propio bulto; más allá de 14 mm ya es otra parte del árbol.
RING_INNER_MM: float = 6.0
RING_OUTER_MM: float = 14.0

#: Separación mínima entre dos picos del mismo canal. Por debajo son el mismo
#: sitio contado dos veces.
PEAK_SEP_MM: float = 10.0

#: Distancia a la que dos canales se consideran de acuerdo sobre un sitio.
AGREE_MM: float = 8.0

#: Cuántos picos pide cada canal geométrico antes de fusionar.
PEAKS_PER_CHANNEL: int = 6

#: Distancia a una cara de la caja de la malla por debajo de la cual una región
#: de curvatura es de borde. Por qué 1 mm y no un vóxel: la tapa que deja el
#: relleno de un vóxel donde un vaso sale del volumen quedó, en Case 3, a
#: 0,36 mm de la cara z (vóxel de 0,32 mm), porque el preset XA suaviza su
#: copia antes de buscar; las regiones interiores de Case 3 quedaron a ≥ 6 mm
#: de toda cara, así que 1 mm separa las dos cosas con margen.
BORDER_TOL_MM: float = 1.0

#: El 4.º desempate de `order_hits`: el canal más prioritario que encuentra el sitio.
_CHANNEL_ORDER = {"curvatura": 0, "calibre": 1, "cociente": 2, "saco": 3}

#: Por encima de esto los canales geométricos no se ejecutan. En una malla de
#: 79 000 vértices tardaban 52 s; `routers.detect` les pasa una copia decimada
#: por debajo de este tope cuando la malla es mayor (angio-TC).
MAX_VERTS_GEOMETRIC: int = 40_000

CH_CURVATURE = "curvatura"
CH_CALIBRE = "calibre"
CH_RATIO = "cociente"
#: Canal de «saco pequeño» (29-10): no vota. Sus puestos no entran en `best_rank`
#: ni cuentan como familia; solo sirven para la cuota (`_apply_small_sac_quota`).
CH_SACO = "saco"


@dataclass
class ConsensusHit:
    """Un sitio propuesto, con lo que cada canal opina de él."""

    position: tuple[float, float, float]
    #: Canal → puesto (1 = el mejor de ese canal).
    ranks: dict[str, int] = field(default_factory=dict)
    radius_mm: float = 0.0
    ratio: float = 0.0
    #: El candidato del detector de curvatura, si algún canal fue ese.
    candidate: AneurysmCandidate | None = None
    #: La región de curvatura toca una cara de la caja de la malla: la tapa de
    #: un vaso cortado por el borde del volumen, no anatomía.
    on_border: bool = False

    @property
    def channels(self) -> list[str]:
        return sorted(self.ranks)

    @property
    def voting_ranks(self) -> dict[str, int]:
        """Los puestos que ordenan: todos menos el canal de saco, que no vota."""
        return {ch: r for ch, r in self.ranks.items() if ch != CH_SACO}

    @property
    def best_rank(self) -> int:
        v = self.voting_ranks
        return min(v.values()) if v else 10_000

    @property
    def rank_sum(self) -> int:
        v = self.voting_ranks
        return sum(v.values()) if v else 10_000


def local_calibre(poly: vtk.vtkPolyData,
                  voxel_mm: float = VOXEL_MM) -> tuple[np.ndarray, np.ndarray]:
    """Radio local de cada vértice, en mm.

    Rasteriza la malla, saca la transformada de distancia y para cada vértice
    marcha hacia dentro siguiendo su normal, quedándose con la mayor distancia
    al borde que encuentra. Se prueban las dos direcciones porque la normal
    puede salir orientada hacia fuera: la que sale al vacío lee cero y no
    aporta.
    """
    vs = _fit_voxel_size(poly, voxel_mm)
    mask, origin = _rasterise(poly, vs)
    edt = ndimage.distance_transform_edt(mask, sampling=(vs, vs, vs))
    shape = np.array(edt.shape) - 1

    nf = vtk.vtkPolyDataNormals()
    nf.SetInputData(poly)
    nf.ComputePointNormalsOn()
    nf.SplittingOff()
    nf.AutoOrientNormalsOn()
    nf.Update()
    out = nf.GetOutput()

    n = out.GetNumberOfPoints()
    pts = np.asarray([out.GetPoint(i) for i in range(n)])
    arr = out.GetPointData().GetNormals()
    nrm = np.asarray([arr.GetTuple3(i) for i in range(n)])

    best = np.zeros(n)
    steps = max(1, int(round(MARCH_MM / vs)))
    for sign in (-1.0, 1.0):
        alive = np.ones(n, dtype=bool)
        for k in range(1, steps + 1):
            if not alive.any():
                break
            probe = pts + sign * nrm * (k * vs)
            idx = np.clip(np.round((probe - origin) / vs).astype(int), 0, shape)
            sample = edt[idx[:, 0], idx[:, 1], idx[:, 2]]
            alive &= sample > 0.0
            np.maximum(best, np.where(alive, sample, 0.0), out=best)
    return pts, best


def calibre_ratio(pts: np.ndarray, radius: np.ndarray,
                  floor: float = 0.0) -> np.ndarray:
    """Calibre local dividido por el del anillo que lo rodea.

    Una arteria ancha es ancha también a su alrededor, así que da ~1. Un saco
    sobresale de su vecindario y da más.

    Solo se calcula para los vértices que superan `floor`: los finos no van a
    ser candidatos y consultar el árbol k-d para todos multiplicaba el tiempo
    por diez sin cambiar el resultado.
    """
    tree = spatial.cKDTree(pts)
    out = np.ones(len(pts))
    interesantes = np.where(radius >= floor)[0]
    if interesantes.size == 0:
        return out
    outer = tree.query_ball_point(pts[interesantes], RING_OUTER_MM)
    inner = tree.query_ball_point(pts[interesantes], RING_INNER_MM)
    for k, i in enumerate(interesantes):
        ring = np.setdiff1d(np.asarray(outer[k]), np.asarray(inner[k]))
        if ring.size < 20:
            continue
        base = float(np.median(radius[ring]))
        if base > 0.05:
            out[i] = radius[i] / base
    return out


def _peaks(pts: np.ndarray, value: np.ndarray, radius: np.ndarray,
           min_radius: float, n: int = PEAKS_PER_CHANNEL) -> list[int]:
    """Los `n` máximos de `value`, separados entre sí y con calibre mínimo."""
    chosen: list[int] = []
    for i in np.argsort(-value):
        if radius[i] < min_radius:
            continue
        if all(float(np.linalg.norm(pts[i] - pts[j])) > PEAK_SEP_MM
               for j in chosen):
            chosen.append(int(i))
        if len(chosen) >= n:
            break
    return chosen


def consensus(poly: vtk.vtkPolyData, detector: AneurysmDetector,
              top: int = 5, *,
              geometric_poly: vtk.vtkPolyData | None = None,
              curvature_result: "DetectionResult | None" = None,
              tree_poly: vtk.vtkPolyData | None = None,
              geometric_cache: dict | None = None) -> list[ConsensusHit]:
    """Los `top` sitios mejor puntuados por el consenso de los tres canales.

    La curvatura se busca sobre `poly`. Calibre y cociente, sobre
    `geometric_poly` si se da (y si no, sobre la misma `poly`): los canales
    geométricos se apagan por encima de 40 000 vértices, mientras que la
    curvatura necesita más resolución —sobre la malla tubular de Case 3
    decimada a 40 000 perdía la región de la lesión; `routers.detect` le pasa
    una copia de hasta 80 000—. Sus sitios son
    coordenadas de mundo, así que se fusionan igual vengan de una malla o de
    la otra.

    `curvature_result`, si se da, es `detector.detect(poly)` ya calculado:
    quien necesita también los diagnósticos no tiene por qué pagar la
    curvatura dos veces.

    `tree_poly`, si se da, es la malla COMPLETA sobre la que se decide si hay
    algo que medir (una pieza mayor de al menos 20 mm). Sin ella se decide
    sobre `geometric_poly`, y una copia decimada a 40 000 vértices de una
    malla grande se fragmenta (Zenodo 026): la pieza mayor de la copia no es
    la de la malla entera.

    `geometric_cache`, si se da, guarda los picos de calibre y cociente la
    primera vez y los reutiliza después: la segunda escala de curvatura
    (`routers.detect._detect_hits`) repite el consenso con otra copia de
    curvatura pero la MISMA copia de calibre, y estos canales son la mitad del
    tiempo de la detección.
    """
    hits: list[ConsensusHit] = []
    geo = poly if geometric_poly is None else geometric_poly

    # ── Canal 1: curvatura ────────────────────────────────────────────── #
    det = curvature_result if curvature_result is not None else detector.detect(poly)
    bounds = poly.GetBounds()
    # Las tapas de borde se numeran DETRÁS de las demás. Van al final de la
    # lista de todos modos, pero si conservaban su puesto le quitaban el 1.º
    # a una cúpula real: en la malla tubular de Case 3 la tapa de z ≈ 2 mm era
    # la 1.ª de curvatura y la lesión, 2.ª de su canal, perdía contra el 1.º
    # de calibre y salía en segundo lugar.
    borde = [region_on_border(c.poly_data, bounds) for c in det.candidates]
    orden = sorted(range(len(det.candidates)), key=lambda k: borde[k])
    for rank, k in enumerate(orden, start=1):
        c = det.candidates[k]
        hits.append(ConsensusHit(position=tuple(float(v) for v in c.centroid),
                                 ranks={CH_CURVATURE: rank}, candidate=c,
                                 on_border=borde[k]))

    # ── Canal de saco pequeño (no vota: ver `_apply_small_sac_quota`) ─── #
    for rank, c in enumerate(det.small_sacs, start=1):
        pt = np.asarray(c.centroid, dtype=float)
        best, best_d = None, None
        for h in hits:
            d = float(np.linalg.norm(pt - np.asarray(h.position)))
            if d <= AGREE_MM and (best is None or d < best_d):
                best, best_d = h, d
        if best is not None:
            best.ranks[CH_SACO] = min(rank, best.ranks.get(CH_SACO, rank))
        else:
            hits.append(ConsensusHit(position=tuple(float(v) for v in c.centroid),
                                     ranks={CH_SACO: rank}, candidate=c,
                                     on_border=region_on_border(c.poly_data, bounds)))

    # ── Canales 2 y 3: calibre y cociente ─────────────────────────────── #
    #
    # Hasta 2026-10-19 solo corrían si la malla pasaba la prueba de árbol de
    # `mesh_components` (≤ 100 cm³ y ≤ 3 mm): en angio-TC con el cráneo dentro
    # de la máscara, «lo más grueso» eran 12,6 mm de radio de cráneo. Con el
    # hueso fuera de la máscara (paso 2 del plan Zenodo) ya no: en los 132
    # estudios de Zenodo que no pasan la prueba, encenderlos subió las lesiones
    # entre los 5 de 5 a 13 (de 73) y bajó el hueso en controles de 112 a 79
    # candidatos de 415, a un 35 % más de tiempo. Lo que sigue apagándolos es
    # el tamaño de la copia y una pieza mayor demasiado pequeña.
    if geometric_cache is not None and "peaks" in geometric_cache:
        if geometric_cache.get("error"):
            det.geometric_error = geometric_cache["error"]
        for args in geometric_cache["peaks"]:
            _merge(hits, *args)
    elif _geometric_channels_apply(geo, tree_poly):
        peaks: list[tuple] = []
        try:
            pts, rad = local_calibre(geo)
        except Exception as exc:  # noqa: BLE001 — sin calibre queda la curvatura
            logger.warning("Canal de calibre no disponible: %s", exc)
            det.geometric_error = f"{type(exc).__name__}: {exc}"
            pts = rad = None

        if pts is not None and len(pts):
            # El suelo de calibre es RELATIVO al árbol: uno de carótida es más
            # grueso que uno de vertebral, y un umbral en mm favorecería a uno.
            floor = max(0.8, float(np.percentile(rad, 90)))
            ratio = calibre_ratio(pts, rad, floor)
            for channel, value in ((CH_CALIBRE, rad), (CH_RATIO, ratio)):
                for rank, i in enumerate(_peaks(pts, value, rad, floor), start=1):
                    peaks.append((tuple(float(v) for v in pts[i]), channel, rank,
                                  float(rad[i]), float(ratio[i])))
        for args in peaks:
            _merge(hits, *args)
        if geometric_cache is not None:
            geometric_cache["peaks"] = peaks
            geometric_cache["error"] = getattr(det, "geometric_error", "") or ""
    elif geometric_cache is not None:
        geometric_cache["peaks"] = []

    ordered = order_hits(hits)
    if getattr(detector, "small_sac_channel", False):
        ordered = _apply_small_sac_quota(ordered, int(getattr(detector, "small_sac_quota", 0)))
    return ordered[:top]


def _apply_small_sac_quota(ordered: list[ConsensusHit], quota: int) -> list[ConsensusHit]:
    """Si entre los `quota` primeros no hay ningún sitio del canal de saco pequeño,
    el mejor de ellos pasa al puesto `quota` (los de detrás bajan uno).

    Es una cuota, no un voto: el canal ordena por forma (esfericidad × pgf) sacos
    de ≤ 3,5 mm de radio que el orden por área del canal de curvatura deja en los
    puestos 11–40 o fuera del tope. Medido sobre los 172 de Zenodo (29-10): con
    puestos propios o como familia reparte (quita primeros puestos a 105, 108,
    126, 154); como cuota del 5.º, entre 5 63 → 65 y entre 10 70 → 74 sin bajar
    ninguna banda, a cambio de cuatro lesiones que pasan del 5.º al 6.º.
    """
    if quota <= 0:
        return ordered
    k = next((i for i, h in enumerate(ordered) if CH_SACO in h.ranks), None)
    if k is None or k < quota:
        return ordered
    out = list(ordered)
    out.insert(quota - 1, out.pop(k))
    return out


def promote_coarse(fine: list[ConsensusHit], coarse: list[ConsensusHit], *,
                   min_diameter_mm: float, top: int) -> list[ConsensusHit]:
    """La lista fina con los sacos grandes de la gruesa delante.

    Los `top` primeros de `coarse` que miden al menos `min_diameter_mm` van al
    principio, en su orden. Si la lista fina tiene un sitio a ≤ `AGREE_MM`, va
    ESE sitio (su región es la de la copia fina, la que se pinta); si no, el
    de la gruesa. Detrás, la lista fina en su orden, sin los sitios que ya
    están delante (a ≤ `AGREE_MM` de uno de ellos).

    Por qué: la curvatura sobre una copia de arista fija y gruesa (0,71 mm)
    pone 1.º los sacos grandes, que en la copia fina salen partidos en varias
    regiones y suelen quedar 2.º tras un trozo de vaso; pero pierde sacos
    pequeños. Medido en los 172 de Zenodo (04-11, ver el preset de TC).
    """
    def near(h: ConsensusHit, lst: list[ConsensusHit]) -> ConsensusHit | None:
        p = np.asarray(h.position)
        for g in lst:
            if float(np.linalg.norm(p - np.asarray(g.position))) <= AGREE_MM:
                return g
        return None

    out: list[ConsensusHit] = []
    for c in coarse[:max(0, top)]:
        if hit_diameter_mm(c) < min_diameter_mm:
            continue
        h = near(c, fine) or c
        if near(h, out) is None:
            out.append(h)
    if not out:
        return list(fine)
    for h in fine:
        if near(h, out) is None:
            out.append(h)
    return out


#: Radio mínimo con el que dos sitios de topes distintos son el mismo: el
#: mismo suelo que usa el banco para decir que un sitio acierta una lesión
#: (`scripts/bench_detector.py`, `MIN_MATCH_MM`).
CAP_MERGE_MIN_MM: float = 5.0


def combine_caps(lists: list[list[ConsensusHit]], absent: int) -> list[ConsensusHit]:
    """Una lista de las listas que dan varios topes de la copia de curvatura.

    Cada sitio de cada lista se junta con el sitio más cercano ya visto de
    OTRA lista si está a ≤ max(su radio, el del otro), con radio
    max(`CAP_MERGE_MIN_MM`, diámetro). Cada lista aporta como mucho un sitio
    a cada grupo. Un grupo se ordena por la MEDIANA de sus puestos (puesto
    `absent` en las listas donde no sale) y, a igualdad, por su mejor puesto.
    Representa al grupo el sitio de su mejor puesto: es el que se pinta y se
    mide.

    Por qué la mediana y no la media: con tres topes, la mediana es lo que
    dicen dos de ellos, y un tope que pierde la región (puesto `absent`) no
    hunde al sitio. Simulado sobre los registros de cinco topes de los 172 de
    Zenodo (07-11): entre los 5, de 62–72 con un tope a 64–69 con la mediana
    de tres (61–68 con la media).
    """
    groups: list[dict] = []
    for i, lst in enumerate(lists):
        for rank, h in enumerate(lst, start=1):
            r = max(CAP_MERGE_MIN_MM, hit_diameter_mm(h))
            p = np.asarray(h.position, dtype=float)
            best, best_d = None, float("inf")
            for g in groups:
                if i in g["ranks"]:
                    continue
                d = float(np.linalg.norm(p - g["pos"]))
                if d <= max(r, g["radius"]) and d < best_d:
                    best, best_d = g, d
            if best is None:
                groups.append({"pos": p, "radius": r, "hit": h, "ranks": {i: rank}})
                continue
            others = min(best["ranks"].values())
            best["ranks"][i] = rank
            if rank < others:
                best["pos"], best["radius"], best["hit"] = p, r, h
    n = len(lists)

    def key(g: dict) -> tuple[float, int]:
        rs = [g["ranks"].get(i, absent) for i in range(n)]
        return float(np.median(rs)), min(rs)

    return [g["hit"] for g in sorted(groups, key=key)]


def order_hits(hits: list[ConsensusHit]) -> list[ConsensusHit]:
    """El orden de la lista corta: borde al final; mejor puesto; más canales;
    menor suma; y el orden de los canales.

    Es una cuota por canal y no un premio al acuerdo: ver «Cómo se ordena» en
    el docstring del módulo, con las cifras de Case 3 que lo decidieron.

    Los sitios de borde van al final, pero se quedan en la lista: las tapas
    que el relleno de un vóxel pone donde un vaso sale del volumen son
    artefactos del borde del volumen, no anatomía, y su anillo tiene mucha
    curvatura. En Case 3 (malla tubular, «solo el árbol») la tapa de z ≈ 2 mm
    era el 1.º de curvatura y dejaba la lesión 3.ª.

    Salvedad: «borde» se mide contra la caja de la MALLA, que solo coincide
    con el borde del volumen en las caras por donde sale algún vaso (dos de
    seis en Case 3: y mínima y z mínima). En las demás la caja es anatomía, y
    una cúpula real en el extremo del árbol en esa cara iría al final de la
    lista (nunca fuera de ella). El arreglo exacto es pasar la extensión del
    volumen a `routers.detect._detect_hits`; es un cambio de interfaz y queda
    pendiente.

    El acuerdo se cuenta por FAMILIAS de criterio, no por canales: calibre y
    cociente son la misma medida (el cociente es el calibre dividido por el
    de su anillo), así que un sitio que es el más grueso suele ser también el
    de mayor cociente. Contados como dos votos, el grosor valía el doble que
    la forma en cada desempate. En la malla tubular de Case 3 eso ponía por
    delante de la lesión (1.ª de curvatura) un tronco grueso de la base (1.º
    de calibre y 1.º de cociente).
    """
    return sorted(hits, key=lambda h: (
        h.on_border, h.best_rank, -len(_family_ranks(h)), sum(_family_ranks(h).values()),
        min((_CHANNEL_ORDER.get(c, len(_CHANNEL_ORDER)) for c in h.ranks),
            default=len(_CHANNEL_ORDER))))


#: Qué mide cada canal. Dos canales de la misma familia no son dos opiniones.
_FAMILY = {CH_CURVATURE: "forma", CH_CALIBRE: "grosor", CH_RATIO: "grosor", CH_SACO: "saco"}


def _family_ranks(hit: ConsensusHit) -> dict[str, int]:
    """Familia → mejor puesto que el sitio consigue en alguno de sus canales.

    El canal de saco pequeño no cuenta como familia salvo que sea el único:
    fundido con un sitio de solo calibre le daba una segunda familia y ese sitio
    adelantaba a la lesión (29-10: 126 y 154 perdían el primer puesto).
    """
    out: dict[str, int] = {}
    ranks = hit.voting_ranks or hit.ranks
    for ch, rank in ranks.items():
        fam = _FAMILY.get(ch, ch)
        out[fam] = min(rank, out.get(fam, rank))
    return out


def region_on_border(region: vtk.vtkPolyData, mesh_bounds,
                     tol_mm: float = BORDER_TOL_MM) -> bool:
    """¿Toca la caja de la región una cara de la caja de la malla?

    En cualquier eje y en cualquiera de las dos caras, a menos de `tol_mm`.
    Con el relleno de un vóxel de `mask_to_surface`, una cara de la caja de la
    malla es borde del volumen SOLO si por ella sale algún vaso (en Case 3,
    dos de seis); allí tocarla es estar en la tapa de un vaso cortado. En las
    otras caras la caja es anatomía y una cúpula real en el extremo del árbol
    también la toca: se degradaría al final de la lista, nunca se quitaría.
    Lo exacto sería comparar con la extensión del volumen, pasándola a
    `routers.detect._detect_hits` (cambio de interfaz, pendiente).
    """
    if region is None or region.GetNumberOfPoints() == 0:
        return False
    rb = region.GetBounds()
    return any(rb[2 * k] - mesh_bounds[2 * k] <= tol_mm
               or mesh_bounds[2 * k + 1] - rb[2 * k + 1] <= tol_mm
               for k in range(3))


def _geometric_channels_apply(poly: vtk.vtkPolyData,
                              tree_poly: vtk.vtkPolyData | None = None) -> bool:
    """¿Tiene sentido medir calibre en esta malla?

    Dos motivos para que no: que sea enorme (en 79 000 vértices tardaba casi
    un minuto) o que su pieza mayor sea demasiado pequeña para ser un vaso
    (menos de `MIN_TREE_EXTENT_MM` de diagonal). El tamaño se mira en `poly`
    (donde correrá el calibre); la pieza mayor, en `tree_poly`, la malla
    completa, porque la copia decimada se fragmenta (ver consensus).

    El volumen y el espesor de la pieza mayor (la prueba de árbol de
    `mesh_components`, que sigue mandando en «quedarse con el árbol») ya no
    apagan los canales: medido en los 132 estudios de Zenodo que no la pasan,
    con el hueso fuera de la máscara, calibre y cociente encuentran los sacos
    grandes que la curvatura no ve y no añaden hueso (ver `consensus`).
    """
    n = poly.GetNumberOfPoints()
    if n == 0 or n > MAX_VERTS_GEOMETRIC:
        logger.info("Canales geométricos omitidos: %d vértices", n)
        return False
    comps = describe_components(poly if tree_poly is None else tree_poly)
    if not comps:
        return False
    if comps[0].extent_mm < MIN_TREE_EXTENT_MM:
        logger.info("Canales geométricos omitidos: la pieza mayor mide %.0f mm",
                    comps[0].extent_mm)
        return False
    return True


def _merge(hits: list[ConsensusHit], position, channel: str, rank: int,
           radius_mm: float, ratio: float) -> None:
    """Suma un pico a un sitio ya propuesto, o lo añade como sitio nuevo."""
    p = np.asarray(position)
    for h in hits:
        if float(np.linalg.norm(p - np.asarray(h.position))) <= AGREE_MM:
            # Un canal no vota dos veces el mismo sitio: se queda su mejor puesto.
            h.ranks[channel] = min(rank, h.ranks.get(channel, rank))
            h.radius_mm = max(h.radius_mm, radius_mm)
            h.ratio = max(h.ratio, ratio)
            return
    hits.append(ConsensusHit(position=position, ranks={channel: rank},
                             radius_mm=radius_mm, ratio=ratio))


#: Qué es lo que se pinta de azul en el visor.
PATCH_REGION = "region"     # la región que el canal de curvatura detectó
PATCH_LOCATOR = "locator"   # una bola alrededor del punto: dice DÓNDE, no QUÉ


def hit_patch(poly: vtk.vtkPolyData,
              hit: ConsensusHit) -> tuple[vtk.vtkPolyData, str]:
    """Lo que se dibuja para este sitio, y qué significa.

    Hay dos cosas distintas y conviene no confundirlas:

    - **region** — el canal de curvatura detecta una REGIÓN de superficie, y
      eso es lo que se pinta. El azul es entonces lo que el detector marcó.
    - **locator** — los canales geométricos proponen un PUNTO. Para poder
      pintarlo se recorta una bola a su alrededor, así que el azul enseña
      **dónde mirar, no qué parte es la lesión**: incluye pared de vaso
      alrededor.

    Se intentó delimitar el bulto de verdad creciendo por calibre desde el
    punto mientras superase el del vaso vecino. **No funciona**: el tronco es
    genuinamente grueso, así que la región se derrama por él — medido sobre
    case 3, 31 mm de extensión para una lesión de unos 5. Separar saco de
    arteria gruesa necesita el cuello, que es justo lo que el usuario marca a
    mano en Morfometría.

    En ninguno de los dos casos esto altera la morfometría: sobre un parche
    abierto `MorphometricAnalyzer` devuelve `reliable=False` y anula volumen,
    cuello e índices. La medida sale del plano de cuello marcado, que vuelve a
    aislar el saco desde el VOLUMEN.
    """
    if hit.candidate is not None:
        return region_on_mesh(poly, hit.candidate.poly_data), PATCH_REGION

    return pared_alrededor(poly, hit.position, max(3.0, hit.radius_mm * 1.8)), PATCH_LOCATOR


def pared_alrededor(poly: vtk.vtkPolyData, centro, radio_mm: float) -> vtk.vtkPolyData:
    """El trozo de la malla que queda a menos de `radio_mm` de un punto (vacío si no hay)."""
    sphere = vtk.vtkSphere()
    sphere.SetCenter(*centro)
    sphere.SetRadius(radio_mm)
    clip = vtk.vtkClipPolyData()
    clip.SetInputData(poly)
    clip.SetClipFunction(sphere)
    clip.InsideOutOn()
    clip.Update()
    cl = vtk.vtkCleanPolyData()
    cl.SetInputConnection(clip.GetOutputPort())
    cl.Update()
    return cl.GetOutput()


#: Hasta dónde se busca, en la malla que se ve, el vértice que corresponde a
#: uno de la región. La copia suavizada queda a 0,12 mm por dentro (mediana,
#: p10 0,18 en la lesión de Case 3) y sus vértices distan ~0,4 mm entre sí.
REGION_TRANSFER_MM: float = 0.6


def region_on_mesh(poly: vtk.vtkPolyData,
                   region: vtk.vtkPolyData,
                   tol_mm: float = REGION_TRANSFER_MM) -> vtk.vtkPolyData:
    """La región de curvatura, pero hecha de triángulos de la malla que se ve.

    El detector busca sobre una copia decimada que el preset XA además suaviza
    25 pasadas, y el suavizado encoge la superficie. Pintar la región tal cual
    la dejaba por DENTRO de la malla del visor: medido en la lesión de Case 3
    (malla tubular), el 86 % de sus puntos quedaba a 0,12 mm bajo la
    superficie, así que se veían retazos azules y el candidato parecía menor
    que los localizadores, que sí se recortan de la malla real.

    Se quedan los triángulos de `poly` cuyos tres vértices están a menos de
    `tol_mm` de algún punto de la región. Si no queda ninguno —una región que
    no viene de esta malla—, se devuelve la región original.

    Lo que pinta sigue siendo el casquete MÁS curvado, no el saco entero. Se
    probó a crecerlo por la malla mientras fuera más convexa que un vaso del
    radio de la cúpula (0,6/r): la lesión de Case 3 apenas ganaba (202 → 269
    vértices, con un hueco en medio) y tres de los cuatro falsos positivos se
    hinchaban a 9–14 mm tragándose ramas finas vecinas. Delimitar el saco es
    el cuello que se marca en Morfometría.
    """
    if region is None or region.GetNumberOfPoints() == 0 or poly.GetNumberOfPoints() == 0:
        return region
    from vtkmodules.util.numpy_support import vtk_to_numpy

    rpts = vtk_to_numpy(region.GetPoints().GetData()).astype(float)
    mpts = vtk_to_numpy(poly.GetPoints().GetData()).astype(float)
    # Solo se consulta la caja de la región, holgada: la malla entera son
    # cien mil vértices y la región un par de cientos.
    lo, hi = rpts.min(0) - tol_mm, rpts.max(0) + tol_mm
    cerca = np.all((mpts >= lo) & (mpts <= hi), axis=1)
    marca = np.zeros(len(mpts), dtype=np.uint8)
    if cerca.any():
        d, _ = spatial.cKDTree(rpts).query(mpts[cerca], distance_upper_bound=tol_mm)
        marca[np.where(cerca)[0][np.isfinite(d)]] = 1
    fuera = _cells_with_all_points(poly, marca)
    return region if fuera is None else fuera


def _cells_with_all_points(poly: vtk.vtkPolyData, marca: np.ndarray) -> vtk.vtkPolyData | None:
    """Los triángulos de `poly` cuyos tres vértices están marcados, o None."""
    from vtkmodules.util.numpy_support import numpy_to_vtk

    if not marca.any():
        return None
    arr = numpy_to_vtk(marca.astype(np.uint8), deep=True)
    arr.SetName("_region")
    copia = vtk.vtkPolyData()
    copia.ShallowCopy(poly)
    copia.GetPointData().AddArray(arr)
    copia.GetPointData().SetActiveScalars("_region")
    thr = vtk.vtkThreshold()
    thr.SetInputData(copia)
    thr.SetInputArrayToProcess(0, 0, 0, vtk.vtkDataObject.FIELD_ASSOCIATION_POINTS, "_region")
    thr.SetLowerThreshold(0.5)
    thr.SetUpperThreshold(1.5)
    thr.SetThresholdFunction(vtk.vtkThreshold.THRESHOLD_BETWEEN)
    thr.AllScalarsOn()
    geo = vtk.vtkGeometryFilter()
    geo.SetInputConnection(thr.GetOutputPort())
    cl = vtk.vtkCleanPolyData()
    cl.SetInputConnection(geo.GetOutputPort())
    cl.Update()
    out = cl.GetOutput()
    if out.GetNumberOfCells() == 0:
        return None
    out.GetPointData().RemoveArray("_region")
    return out


def hit_diameter_mm(hit: ConsensusHit) -> float:
    """Diámetro estimado del sitio, venga del canal que venga."""
    if hit.candidate is not None:
        return float(hit.candidate.diameter_mm)
    return float(hit.radius_mm * 2.0)


def hit_confidence(hit: ConsensusHit) -> float:
    """Una cifra para la barra de la pantalla, declarada como lo que es.

    No es una probabilidad y no está calibrada contra nada: es el puesto
    convertido en [0, 1] y subido un poco cuando más de un canal coincide.
    Sirve para ordenar visualmente, y la pantalla dice que no es más que eso.

    La MISMA fórmula para todos. Antes un sitio que solo veía la curvatura
    enseñaba la puntuación cruda del detector (0,3–0,6 en XA), y uno de
    calibre su puesto convertido (el 1.º daba 1,0): dos escalas en la misma
    barra. En Case 3 la lesión, 1.ª de su canal, salía con 0,45 al lado de
    falsos positivos con 0,69 y 1,0. El acuerdo suma por familia, como en
    `order_hits`.
    """
    # Un sitio que solo ve el canal de saco no vota: su barra sale de su puesto en
    # ese canal contado desde la cuota (el 1.º del canal vale como un 5.º).
    rank = hit.best_rank if hit.voting_ranks else hit.ranks.get(CH_SACO, 10_000) + 4
    base = 1.0 / (1.0 + 0.45 * (rank - 1))
    acuerdo = 0.10 * (len(_family_ranks(hit)) - 1)
    if hit.on_border:
        # Una tapa de borde va al final de la lista: que la barra no diga otra cosa.
        base *= 0.5
    return float(min(1.0, base + acuerdo))
