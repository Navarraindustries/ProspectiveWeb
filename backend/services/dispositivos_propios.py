"""Dispositivos endovasculares propios: la malla real del dispositivo, colocada
sobre la línea central con su zona densa frente al cuello.

Los dispositivos no están en git: cada uno es un `.json` con su descripción y
el `.stl` de su geometría, en una carpeta aparte (`DISPOSITIVOS_PROPIOS_ROOT`;
por defecto `dispositivos_propios`, junto a `backend`). Sin carpeta, o vacía,
no hay catálogo y no se ve nada.

El `.json`:

    {"nombre": "…", "stl": "fichero.stl", "eje": "y",
     "diametro_mm": 5.0, "largo_mm": 55.0, "zona_densa_mm": [20, 35],
     "hilos": 8, "hilo_mm": 0.10,
     "tramos": [{"desde": 0, "hasta": 20, "paso_mm": 10}, …]}

El STL va recto, con el tubo a lo largo de `eje` y en milímetros. `tramos`
describe la trenza (cuánto avanza un hilo en una vuelta en cada tramo): de ahí
salen la cobertura de metal y cuánto se alargaría comprimido.

Qué NO hace: el dispositivo se dibuja a su diámetro nominal, sin comprimirlo.
En una arteria más estrecha una trenza se alarga; aquí se calcula cuánto, pero
no se dibuja. Ni roce, ni aposición, ni flujo.
"""
from __future__ import annotations

import json
import logging
import math
import os
import re
import threading
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import vtk
from vtk.util.numpy_support import numpy_to_vtk, vtk_to_numpy

from services.numero import cifra

logger = logging.getLogger(__name__)

VARIABLE = "DISPOSITIVOS_PROPIOS_ROOT"
#: Triángulos con los que se sirve: el STL de una trenza trae cientos de miles
#: (hilos de 0,1 mm muy finamente teselados) y el visor ya pinta el árbol entero.
TRIANGULOS_MAX = 150_000
#: Menos que esto respecto al nominal es una arteria más estrecha que el dispositivo.
HOLGURA = 0.9
#: Lo más lejos que puede quedar la línea central del cuello.
CUELLO_MAX_MM = 6.0
_ID = re.compile(r"[^a-z0-9_-]+")


@dataclass(frozen=True)
class Tramo:
    desde: float
    hasta: float
    paso_mm: float


@dataclass(frozen=True)
class Dispositivo:
    id: str
    nombre: str
    stl: Path
    eje: int
    diametro_mm: float
    largo_mm: float
    zona_densa_mm: tuple[float, float]
    hilos: int
    hilo_mm: float
    tramos: tuple[Tramo, ...]

    @property
    def centro_denso_mm(self) -> float:
        return (self.zona_densa_mm[0] + self.zona_densa_mm[1]) / 2.0

    def cobertura(self, tramo: Tramo) -> float:
        """Fracción de la pared cubierta por metal, con el dispositivo a su diámetro nominal.

        Dos familias de hilos (la mitad en cada sentido); en cada una, la
        distancia entre hilos vecinos medida en perpendicular a ellos."""
        a = math.atan(tramo.paso_mm / (math.pi * self.diametro_mm))
        hueco = tramo.paso_mm / (self.hilos / 2) * math.cos(a)
        f = min(1.0, self.hilo_mm / hueco)
        return 1.0 - (1.0 - f) ** 2

    def largo_comprimido(self, diametro_mm: float) -> float:
        """Largo si se comprime a `diametro_mm` sin que los hilos se estiren:
        cada tramo conserva sus vueltas y el largo de hilo."""
        total = 0.0
        for t in self.tramos:
            vueltas = (t.hasta - t.desde) / t.paso_mm
            hilo = vueltas * math.hypot(math.pi * self.diametro_mm, t.paso_mm)
            vuelta = vueltas * math.pi * min(diametro_mm, self.diametro_mm)
            total += math.sqrt(max(hilo * hilo - vuelta * vuelta, 0.0))
        return total


def raiz() -> Path:
    return Path(os.environ.get(VARIABLE, "") or (Path(__file__).resolve().parents[2] / "dispositivos_propios"))


def _leer(f: Path) -> Dispositivo:
    d = json.loads(f.read_text(encoding="utf-8"))
    tramos = tuple(Tramo(float(t["desde"]), float(t["hasta"]), float(t["paso_mm"])) for t in d["tramos"])
    disp = Dispositivo(
        id=_ID.sub("-", f.stem.lower()).strip("-") or "dispositivo", nombre=str(d["nombre"]),
        stl=f.with_name(str(d["stl"])), eje="xyz".index(str(d.get("eje", "y")).lower()),
        diametro_mm=float(d["diametro_mm"]), largo_mm=float(d["largo_mm"]),
        zona_densa_mm=(float(d["zona_densa_mm"][0]), float(d["zona_densa_mm"][1])),
        hilos=int(d["hilos"]), hilo_mm=float(d["hilo_mm"]), tramos=tramos,
    )
    if not disp.stl.is_file():
        raise ValueError(f"falta {disp.stl.name}")
    if not (0 <= disp.zona_densa_mm[0] < disp.zona_densa_mm[1] <= disp.largo_mm):
        raise ValueError("la zona densa no cae dentro del dispositivo")
    if not tramos or any(t.paso_mm <= 0 or t.hasta <= t.desde for t in tramos) or disp.hilos < 2:
        raise ValueError("la trenza no está bien descrita")
    return disp


def listar() -> list[Dispositivo]:
    try:
        ficheros = sorted(raiz().glob("*.json"))
    except OSError:
        return []
    out = []
    for f in ficheros:
        try:
            out.append(_leer(f))
        except Exception as exc:  # noqa: BLE001 — uno mal descrito no tumba el catálogo
            logger.warning("Own device %s skipped: %s", f.name, exc)
    return out


def buscar(ident: str) -> Dispositivo | None:
    return next((d for d in listar() if d.id == ident), None)


_MALLAS: dict[tuple[Path, int], tuple[np.ndarray, np.ndarray]] = {}
_GUARDA = threading.Lock()


def malla_local(d: Dispositivo) -> tuple[np.ndarray, np.ndarray]:
    """(puntos, triángulos) en el marco del dispositivo: x, y en la sección, z a
    lo largo, de 0 (extremo proximal) a `largo_mm`. Aligerada y en memoria."""
    clave = (d.stl, d.stl.stat().st_mtime_ns)
    with _GUARDA:
        if clave in _MALLAS:
            return _MALLAS[clave]
        r = vtk.vtkSTLReader()
        r.SetFileName(str(d.stl))
        r.Update()
        poly = r.GetOutput()
        n = poly.GetNumberOfPolys()
        if n > TRIANGULOS_MAX:
            dec = vtk.vtkQuadricDecimation()
            dec.SetInputData(poly)
            dec.SetTargetReduction(1.0 - TRIANGULOS_MAX / n)
            dec.Update()
            poly = dec.GetOutput()
        p = vtk_to_numpy(poly.GetPoints().GetData()).astype(np.float64)
        caras = vtk_to_numpy(poly.GetPolys().GetConnectivityArray()).reshape(-1, 3).astype(np.int64)
        otros = [k for k in range(3) if k != d.eje]
        local = np.column_stack([p[:, otros[0]], p[:, otros[1]], p[:, d.eje]])
        local[:, :2] -= (local[:, :2].min(axis=0) + local[:, :2].max(axis=0)) / 2.0
        local[:, 2] -= local[:, 2].min()
        _MALLAS.clear()
        _MALLAS[clave] = (local, caras)
        return local, caras


def _marcos(pts: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    from services.stent_deployment import _transport_frames
    return _transport_frames(pts)


def _arco(p: np.ndarray) -> np.ndarray:
    return np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))])


@dataclass
class Colocado:
    poly: vtk.vtkPolyData
    desde_mm: float                 # en la línea central
    hasta_mm: float
    cuello_mm: float                # donde cae el cuello en la línea central
    diametro_proximal_mm: float     # Ø de la arteria en cada tramo del dispositivo
    diametro_denso_mm: float
    diametro_distal_mm: float
    avisos: list[str]


def _diametro(s: np.ndarray, radios: np.ndarray, a: float, b: float) -> float:
    m = (s >= a) & (s <= b)
    return 2.0 * float(np.median(radios[m] if m.any() else radios))


def colocar(d: Dispositivo, puntos: np.ndarray, radios: np.ndarray, cuello: np.ndarray,
            desplazamiento_mm: float = 0.0) -> Colocado:
    """El dispositivo sobre la línea central, con el centro de su zona densa en
    el punto de la línea más cercano al cuello (más `desplazamiento_mm`, hacia
    el final de la línea si es positivo)."""
    pts = np.asarray(puntos, float)
    radios = np.asarray(radios, float)
    s = _arco(pts)
    i = int(np.argmin(np.linalg.norm(pts - cuello, axis=1)))
    lejos = float(np.linalg.norm(pts[i] - cuello))
    # El cuello medido está en el plano del cuello, que en una bifurcación queda a
    # unos milímetros del eje de la arteria: hasta CUELLO_MAX_MM (o tres radios) vale.
    if lejos > max(3.0 * float(radios[i]), CUELLO_MAX_MM):
        raise ValueError(f"La línea central pasa a {cifra(lejos)} mm del cuello: trázala por la arteria que lleva el "
                         "aneurisma, de antes a después del cuello.")
    s_cuello = float(s[i])
    desde = s_cuello + desplazamiento_mm - d.centro_denso_mm
    # Si la línea se queda corta por un lado, se corre lo justo, mientras la zona
    # densa siga delante del cuello (con 1 mm de margen).
    ajuste = -desde if desde < 0 else min(0.0, s[-1] - (desde + d.largo_mm))
    margen = (d.zona_densa_mm[1] - d.zona_densa_mm[0]) / 2.0 - 1.0
    if ajuste and abs(desplazamiento_mm + ajuste) <= margen and 0 <= desde + ajuste and desde + ajuste + d.largo_mm <= s[-1] + 1e-6:
        desde += ajuste
    else:
        ajuste = 0.0
    hasta = desde + d.largo_mm
    if desde < -1e-6 or hasta > s[-1] + 1e-6:
        falta = max(-desde, hasta - s[-1])
        lado = "proximal (antes del cuello)" if desde < 0 else "distal (después del cuello)"
        raise ValueError(f"La línea central es corta por el lado {lado}: faltan {cifra(falta)} mm para que quepan los "
                         f"{cifra(d.largo_mm)} mm del dispositivo. Extrae una línea más larga.")

    local, caras = malla_local(d)
    T, N, B = _marcos(pts)
    z = desde + local[:, 2]
    j = np.clip(np.searchsorted(s, z) , 1, len(s) - 1)
    f = ((z - s[j - 1]) / np.maximum(s[j] - s[j - 1], 1e-9))[:, None]
    centro = pts[j - 1] + f * (pts[j] - pts[j - 1])

    def mezcla(v):
        w = v[j - 1] + f * (v[j] - v[j - 1])
        return w / np.maximum(np.linalg.norm(w, axis=1, keepdims=True), 1e-9)
    mundo = centro + local[:, :1] * mezcla(N) + local[:, 1:2] * mezcla(B)

    poly = vtk.vtkPolyData()
    vp = vtk.vtkPoints()
    vp.SetData(numpy_to_vtk(np.ascontiguousarray(mundo, dtype=np.float32), deep=True))
    poly.SetPoints(vp)
    celdas = vtk.vtkCellArray()
    celdas.SetData(3, numpy_to_vtk(caras.ravel().astype(np.int64), deep=True, array_type=vtk.VTK_ID_TYPE))
    poly.SetPolys(celdas)

    a, b = d.zona_densa_mm
    # Redondeadas aquí: los avisos y las cifras del panel dicen lo mismo.
    prox = round(_diametro(s, radios, desde, desde + a), 1)
    densa = round(_diametro(s, radios, desde + a, desde + b), 1)
    dist = round(_diametro(s, radios, desde + b, hasta), 1)
    avisos: list[str] = []
    if ajuste:
        avisos.append(f"La línea central no daba para centrarlo: está corrido {cifra(abs(ajuste), 1)} mm hacia "
                      f"{'el final' if ajuste > 0 else 'el principio'} de la línea; la zona densa sigue delante del cuello.")
    estrecho = min(prox, dist)
    if estrecho < HOLGURA * d.diametro_mm:
        avisos.append(
            f"La arteria mide {cifra(prox, 1)} mm antes del cuello y {cifra(dist, 1)} mm después; el dispositivo, "
            f"{cifra(d.diametro_mm, 1)}. Comprimido a {cifra(estrecho, 1)} mm se alargaría hasta unos "
            f"{cifra(d.largo_comprimido(estrecho), 0)} mm (de {cifra(d.largo_mm, 0)}). Lo dibujado es el dispositivo sin comprimir.")
    if max(prox, dist) > d.diametro_mm:
        avisos.append(f"La arteria es más ancha que el dispositivo ({cifra(max(prox, dist), 1)} frente a "
                      f"{cifra(d.diametro_mm, 1)} mm): no apoyaría en la pared.")
    return Colocado(poly, round(desde, 2), round(hasta, 2), round(s_cuello, 2),
                    round(prox, 2), round(densa, 2), round(dist, 2), avisos)
