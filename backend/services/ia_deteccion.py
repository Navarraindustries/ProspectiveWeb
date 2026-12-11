"""Buscar aneurismas con la IA (nnU-Net sobre angio-TC), junto al detector geométrico.

El modelo tarda unos 40 min por estudio en CPU y vive en un Python aparte (torch
no entra en el del servidor), así que corre como subproceso (`ml/ia_sesion.py`)
y lo que encuentra se guarda por serie DICOM, en coordenadas del paciente (LPS,
mm). Aquí se lanza, se sigue y se cancela ese cálculo, y cada resultado se sitúa
en la sesión: en qué punto cae, qué pared del vaso se pinta y con qué candidato
geométrico coincide.

Sin las variables PROSPECTIVE_IA_* la función no existe (los pesos son de uso no
comercial y no van en git). Con un resultado ya guardado basta con eso: no hacen
falta ni el modelo ni su Python.
"""
from __future__ import annotations

import atexit
import hashlib
import json
import logging
import math
import os
import re
import signal
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import vtk
from vtkmodules.util.numpy_support import vtk_to_numpy

from models.detection import Position3D
from models.ia import IaAvance, IaCandidato, IaDeteccion
from services import atomic
from services.aneurysm_consensus import pared_alrededor
from services.cabeza import es_tc
from services.segmentation import read_vtp, write_vtp
from services.sessions import (
    cerrojo_de_sesion,
    mesh_url,
    read_state,
    session_dir,
    session_subdir,
    write_state,
)

logger = logging.getLogger(__name__)

_BACKEND = Path(__file__).resolve().parents[1]
LANZADOR = _BACKEND.parent / "ml" / "ia_sesion.py"
RESULTADOS_POR_DEFECTO = _BACKEND / "data" / "ia_resultados"

VERSION = 1
#: El mismo nombre que escribe `ml/ia_sesion.py`, para lo que se importa de un CSV.
MODELO = "nnU-Net ResEnc M · pliegue 1"

#: Una marca de la IA y un candidato geométrico son el mismo sitio hasta aquí.
COINCIDE_MM = 5.0
#: Una marca por fuera del vaso, pero a esto o menos de su pared, sigue siendo suya.
CERCA_DEL_VASO_MM = 5.0
#: Hasta dónde se pinta la pared: este radio alrededor de la marca o, si la pared
#: queda más lejos (la IA marca una bola de unos 8 mm en medio del saco, sea del
#: tamaño que sea), hasta este margen más allá del punto más cercano.
ZONA_MM, ZONA_MARGEN_MM = 5.5, 2.5
#: Se pintan también los trozos sueltos con al menos esta parte de las celdas del
#: más cercano a la marca; los menores son ramas vecinas que pasan por ahí.
ZONA_TROZO = 1 / 5
#: Rayos con que se mira si una marca está dentro del vaso. Impar: deciden por mayoría.
_RAYOS = 15

MALLA = "vessel_tree.vtp"
ZONAS_KEY = "ia.zonas_json"
MARCO_KEY = "ia.marco_json"

SIN_CONFIGURAR = "La detección con IA no está configurada en este servidor"
SIN_RESULTADO = "Este estudio no tiene resultado de la IA y este servidor no puede calcularlo"
SIN_SERIE = "El DICOM no trae identificador de serie: la IA no puede guardar su resultado"
NO_ES_TC = "La IA solo lee angio-TC, y este estudio no lo es"
SIN_MARCO = ("Hay resultado de la IA, pero no se puede situar en la imagen: faltan los DICOM de la sesión. "
             "Vuelve a cargar el estudio")
SIN_MALLA = "Segmenta el estudio para ver sobre el vaso lo que marcó la IA"
OCUPADO = "La IA está leyendo otro estudio. Espera a que termine: va de uno en uno"
#: Los códigos de salida de `ml/ia_sesion.py` que tienen algo que decir.
MOTIVOS = {
    3: "La IA no pudo leer los DICOM de esta serie",
    4: "Al equipo no le quedaba memoria libre para la IA: cierra programas y vuelve a intentarlo",
}
INTERRUMPIDO = "El cálculo de la IA se interrumpió. Vuelve a intentarlo y, si se repite, avisa al administrador"


class NoSePuede(Exception):
    """No se puede calcular este estudio (el mensaje es para la pantalla)."""


class Ocupado(Exception):
    """Ya se está calculando otro estudio."""


# ── Configuración ────────────────────────────────────────────────────────── #

def carpeta_resultados() -> Path:
    return Path(os.environ.get("PROSPECTIVE_IA_RESULTADOS") or RESULTADOS_POR_DEFECTO)


def _programa() -> tuple[Path, Path] | None:
    """(el Python de la IA, la carpeta del modelo), si con ellos se puede calcular."""
    python, modelo = os.environ.get("PROSPECTIVE_IA_PYTHON"), os.environ.get("PROSPECTIVE_IA_MODELO")
    if not python or not modelo:
        return None
    necesarios = [Path(python), LANZADOR,
                  *(Path(modelo) / f for f in ("plans.json", "dataset.json", "fold_1/checkpoint_final.pth"))]
    return (Path(python), Path(modelo)) if all(f.is_file() for f in necesarios) else None


def _configurada() -> bool:
    return (_programa() is not None or bool(os.environ.get("PROSPECTIVE_IA_RESULTADOS"))
            or RESULTADOS_POR_DEFECTO.is_dir())


# ── El resultado guardado ────────────────────────────────────────────────── #

#: Por debajo de este volumen una marca no se enseña (en el fichero sigue). El
#: corte se fijó en el primer pliegue del entrenamiento y se midió en el segundo
#: sin reajustarlo: las falsas alarmas por estudio sano bajan de 0,83 a 0,47 y se
#: pierden 4 lesiones de 203.
VOLUMEN_MINIMO_MM3 = 50.0


@dataclass(frozen=True)
class Marca:
    lps_mm: tuple[float, float, float]
    volumen_mm3: float
    confianza: float


@dataclass(frozen=True)
class Resultado:
    candidatos: tuple[Marca, ...]         # de más a menos confianza y, a igualdad, de mayor a menor
    modelo: str | None
    calculado_el: str | None
    segundos: float | None


def serie_valida(serie: str) -> bool:
    """Un UID de DICOM: números y puntos. Da nombre a un fichero, y «unknown» (un
    DICOM sin serie) mezclaría los resultados de pacientes distintos."""
    return len(serie) <= 64 and re.fullmatch(r"[0-9]+(\.[0-9]+)+", serie) is not None


def _finito(v: object) -> float:
    x = float(v)  # type: ignore[arg-type]
    if not math.isfinite(x):
        raise ValueError("número no finito")
    return x


def _interpretar(datos: object, serie: str) -> Resultado:
    """El JSON de un resultado, comprobado. ValueError, TypeError o KeyError si no vale.

    Con un solo candidato malo no vale ninguno: enseñar los demás sería decir
    que la IA solo vio esos."""
    if not isinstance(datos, dict) or datos["version"] != VERSION or datos["series_uid"] != serie:
        raise ValueError("versión o serie")
    marcas = []
    for c in datos["candidatos"]:
        x, y, z = (_finito(v) for v in c["lps_mm"])
        m = Marca((x, y, z), _finito(c["volumen_mm3"]), _finito(c["confianza"]))
        if not 0.0 <= m.confianza <= 1.0 or m.volumen_mm3 < 0.0:
            raise ValueError("confianza o volumen")
        marcas.append(m)
    marcas.sort(key=lambda m: (-m.confianza, -m.volumen_mm3))
    segundos = datos.get("segundos")
    return Resultado(tuple(m for m in marcas if m.volumen_mm3 >= VOLUMEN_MINIMO_MM3), str(datos.get("modelo") or "") or None,
                     str(datos.get("calculado_el") or "") or None,
                     None if segundos is None else _finito(segundos))


def leer_resultado(ruta: Path, serie: str) -> Resultado | None:
    """El resultado guardado, o None si no lo hay o no se puede leer."""
    try:
        # utf-8-sig: un fichero retocado a mano en Windows trae marca de bytes.
        return _interpretar(json.loads(ruta.read_text(encoding="utf-8-sig")), serie)
    except FileNotFoundError:
        return None
    except (OSError, ValueError, TypeError, KeyError) as exc:
        logger.warning("Resultado de IA ilegible, se da por no calculado (%s)", type(exc).__name__)
        return None


def resultado_de_la_serie(serie: str) -> Resultado | None:
    return leer_resultado(carpeta_resultados() / f"{serie}.json", serie) if serie_valida(serie) else None


def guardar_resultado(carpeta: Path, serie: str, datos: dict) -> Path:
    """Escribe `<serie>.json` de golpe. ValueError si los datos no forman un resultado."""
    if not serie_valida(serie):
        raise ValueError("el identificador de la serie no es un UID de DICOM")
    _interpretar(datos, serie)
    carpeta.mkdir(parents=True, exist_ok=True)
    destino = carpeta / f"{serie}.json"
    temporal = carpeta / f".{uuid.uuid4().hex}.tmp"
    temporal.write_text(json.dumps(datos, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    atomic.replace(temporal, destino)
    return destino


# ── Del paciente a la sesión ─────────────────────────────────────────────── #

@dataclass(frozen=True)
class Marco:
    """Dónde está el volumen de la sesión en el paciente (LPS, mm)."""

    origen: np.ndarray                    # el centro del vóxel [0, 0, 0]
    direccion: np.ndarray                 # 3 × 3; cada columna, un eje del volumen (x, y, z)

    def a_sesion(self, lps_mm) -> np.ndarray:
        """Las mallas y los candidatos están en índice × espaciado desde el origen del volumen."""
        return self.direccion.T @ (np.asarray(lps_mm, dtype=float) - self.origen)


def _marco(origen, direccion) -> Marco | None:
    try:
        o, d = np.array(origen, dtype=float).reshape(3), np.array(direccion, dtype=float).reshape(3, 3)
    except (ValueError, TypeError):
        return None
    if not (np.isfinite(o).all() and np.isfinite(d).all()) or abs(abs(np.linalg.det(d)) - 1.0) > 0.01:
        return None
    return Marco(o, d)


def _marco_del_volumen(session_id: str, serie: str) -> Marco | None:
    """El de la caché del volumen (`services/mpr.py`), si lo trae de verdad."""
    try:
        meta = json.loads((session_subdir(session_id, "meshes") / "_volume_meta.json").read_text())
    except (OSError, ValueError):
        return None
    if not isinstance(meta, dict) or meta.get("series_id", serie) != serie or not meta.get("orientation_known"):
        return None
    origen = meta.get("origin_mm")
    # Las cachés de antes de guardar el origen se rellenan con ceros: no es un
    # dato, y usarlo movería las marcas decenas de centímetros.
    if not origen or not any(origen):
        return None
    return _marco(origen, meta.get("direction"))


def _marco_guardado(session_id: str, serie: str) -> Marco | None:
    try:
        d = json.loads(read_state(session_id, MARCO_KEY, "") or "{}")
        return _marco(d["origen"], d["direccion"]) if d["serie"] == serie else None
    except (ValueError, KeyError, TypeError):
        return None


def _marco_de_los_dicom(session_id: str, serie: str) -> Marco | None:
    """El que sale de los DICOM de la sesión, con la misma regla que el volumen.

    SimpleITK saca el origen y los ejes del primer y el último corte de la serie
    en el orden en que los apila (el de `load_series`, no el de los nombres). Se
    le dan solo esos dos: el resultado es el mismo sin leer los demás."""
    import SimpleITK as sitk

    from services.dicom_loader import _series_file_names
    try:
        ficheros = _series_file_names(serie, session_dir(session_id) / "dicom")
        if not ficheros:
            return None
        if len(ficheros) == 1:            # un solo fichero con todos los cortes
            imagen = sitk.ImageFileReader()
            imagen.SetFileName(ficheros[0])
            imagen.ReadImageInformation()
        else:
            lector = sitk.ImageSeriesReader()
            lector.SetFileNames([ficheros[0], ficheros[-1]])
            imagen = lector.Execute()
    except Exception as exc:  # noqa: BLE001 — sin DICOM legible no hay marco
        logger.warning("Sesión %s: no se pudo leer la geometría de la serie (%s)", session_id, type(exc).__name__)
        return None
    return _marco(imagen.GetOrigin(), imagen.GetDirection()) if imagen.GetDimension() == 3 else None


def marco_de_la_sesion(session_id: str, serie: str) -> Marco | None:
    marco = _marco_del_volumen(session_id, serie) or _marco_guardado(session_id, serie)
    if marco is None:
        marco = _marco_de_los_dicom(session_id, serie)
        if marco is not None:
            # Con la serie: al cambiar a otra, este marco deja de valer solo.
            write_state(session_id, MARCO_KEY, json.dumps({
                "serie": serie, "origen": marco.origen.tolist(),
                "direccion": marco.direccion.reshape(-1).tolist()}))
    return marco


# ── La zona que se pinta ─────────────────────────────────────────────────── #

class _Vaso:
    """La malla del vaso, para situar marcas en ella."""

    def __init__(self, poly: vtk.vtkPolyData) -> None:
        self.poly = poly
        self._celdas = vtk.vtkStaticCellLocator()
        self._celdas.SetDataSet(poly)
        self._celdas.BuildLocator()

    def distancia(self, p: np.ndarray) -> float:
        """A la pared más cercana (mm), por dentro o por fuera."""
        d2 = vtk.reference(0.0)
        self._celdas.FindClosestPoint(p.tolist(), [0.0] * 3, vtk.reference(0), vtk.reference(0), d2)
        return math.sqrt(float(d2))

    def dentro(self, p: np.ndarray) -> bool:
        """Un rayo desde dentro cruza la pared un número impar de veces.

        Es lo que hace vtkSelectEnclosedPoints, pero ese exige una malla cerrada y
        las recortadas no lo son: por mayoría de rayos en todas las direcciones
        vale también para ellas, y ni un agujero ni un rayo que da justo en una
        arista (y se cuenta dos veces) cambian el resultado."""
        lejos = 2.0 * self.poly.GetLength() + self.distancia(p) + 1.0
        impares = 0
        for k in range(_RAYOS):           # repartidos por la esfera (espiral de Fibonacci)
            z = 1.0 - 2.0 * (k + 0.5) / _RAYOS
            r, a = math.sqrt(1.0 - z * z), k * math.pi * (3.0 - math.sqrt(5.0))
            fin = p + lejos * np.array([r * math.cos(a), r * math.sin(a), z])
            cruces = vtk.vtkPoints()
            self._celdas.IntersectWithLine(p.tolist(), fin.tolist(), 1e-6, cruces, vtk.vtkIdList())
            impares += cruces.GetNumberOfPoints() % 2
        return impares > _RAYOS / 2

    def zona(self, p: np.ndarray) -> vtk.vtkPolyData | None:
        """La pared que se pinta para una marca, o None si la marca no es de este vaso."""
        d_min = self.distancia(p)
        if d_min > CERCA_DEL_VASO_MM and not self.dentro(p):
            return None
        pared = _sin_vecinos(pared_alrededor(self.poly, p, max(ZONA_MM, d_min + ZONA_MARGEN_MM)), p)
        return pared if pared.GetNumberOfPolys() else None


def _sin_vecinos(pared: vtk.vtkPolyData, p: np.ndarray) -> vtk.vtkPolyData:
    """El trozo más cercano a la marca y los que no son mucho menores (`ZONA_TROZO`)."""
    trozos = vtk.vtkPolyDataConnectivityFilter()
    trozos.SetInputData(pared)
    trozos.SetExtractionModeToAllRegions()
    trozos.ColorRegionsOn()
    trozos.Update()
    n = trozos.GetNumberOfExtractedRegions()
    if n < 2:
        return pared
    celdas = [trozos.GetRegionSizes().GetValue(i) for i in range(n)]
    puntos = vtk_to_numpy(trozos.GetOutput().GetPoints().GetData())
    cual = vtk_to_numpy(trozos.GetOutput().GetPointData().GetArray("RegionId"))
    cercano = int(cual[np.linalg.norm(puntos - p, axis=1).argmin()])
    trozos.ColorRegionsOff()              # sin el número de trozo: el visor lo pintaría como color
    trozos.SetExtractionModeToSpecifiedRegions()
    for i, c in enumerate(celdas):
        if c >= ZONA_TROZO * celdas[cercano]:
            trozos.AddSpecifiedRegion(i)
    limpia = vtk.vtkCleanPolyData()       # fuera los puntos de los trozos que se quitaron
    limpia.SetInputConnection(trozos.GetOutputPort())
    limpia.Update()
    return limpia.GetOutput()


def _zonas(session_id: str, centros: list[np.ndarray]) -> list[str] | None:
    """El fichero de la pared del vaso de cada marca («» si no está en un vaso), o
    None si no hay malla. Se rehacen solo si cambian la malla, las marcas o la regla.
    """
    meshes = session_subdir(session_id, "meshes")
    malla = meshes / MALLA
    try:
        st = malla.stat()
    except OSError:
        return None
    regla = [CERCA_DEL_VASO_MM, ZONA_MM, ZONA_MARGEN_MM, ZONA_TROZO, _RAYOS]
    firma = hashlib.sha256(json.dumps(
        [st.st_mtime_ns, st.st_size, [c.round(3).tolist() for c in centros], regla]).encode()).hexdigest()
    try:
        hecho = json.loads(read_state(session_id, ZONAS_KEY, "") or "{}")
        if hecho.get("firma") == firma and all((meshes / n).is_file() for n in hecho["zonas"] if n):
            return hecho["zonas"]
    except (ValueError, KeyError, TypeError, AttributeError):
        pass                              # estado a medias: se rehace

    poly = read_vtp(malla)
    if poly.GetNumberOfPoints() == 0:
        return None
    for vieja in meshes.glob("ia_cand_*.vtp"):
        try:
            vieja.unlink()
        except OSError as exc:            # abierta en el navegador: la lista ya no la nombra
            logger.warning("No se pudo borrar %s: %s", vieja.name, type(exc).__name__)
    vaso = _Vaso(poly)
    zonas: list[str] = []
    for i, centro in enumerate(centros, start=1):
        pared = vaso.zona(centro)
        nombre = "" if pared is None else f"ia_cand_{i:03d}.vtp"
        if pared is not None:
            write_vtp(pared, meshes / nombre)
        zonas.append(nombre)
    write_state(session_id, ZONAS_KEY, json.dumps({"firma": firma, "zonas": zonas}))
    return zonas


def _url(session_id: str, nombre: str) -> str:
    # El nombre se repite cuando la malla cambia: sin la marca, el navegador
    # podría pintar la que tiene guardada (igual que en routers/cabeza.py).
    ruta = session_subdir(session_id, "meshes") / nombre
    try:
        return f"{mesh_url(session_id, nombre)}?v={int(ruta.stat().st_mtime * 1000)}"
    except OSError:                       # la malla acaba de cambiar y se borró con ella
        return ""


# ── Coincidencia con el detector geométrico ──────────────────────────────── #

def _geometricos(session_id: str) -> dict[str, np.ndarray]:
    """Los candidatos geométricos aceptados de ahora: id → centro."""
    try:
        n = int(read_state(session_id, "detect.n_candidates", "0") or 0)
    except ValueError:
        return {}
    centros: dict[str, np.ndarray] = {}
    for i in range(1, n + 1):
        try:
            centros[f"cand-{i:03d}"] = np.array(
                [float(read_state(session_id, f"detect.cand_{i:03d}.centroid_{e}", "")) for e in "xyz"])
        except ValueError:
            continue
    return centros


def _coincidencias(centros: list[np.ndarray], geometricos: dict[str, np.ndarray]) -> dict[int, tuple[str, float]]:
    """Qué marca (índice) es qué candidato, y a qué distancia. Uno a uno: de menor a mayor distancia."""
    pares = sorted((float(np.linalg.norm(c - g)), i, cid)
                   for i, c in enumerate(centros) for cid, g in geometricos.items())
    salida: dict[int, tuple[str, float]] = {}
    usados: set[str] = set()
    for d, i, cid in pares:
        if d <= COINCIDE_MM + 1e-6 and i not in salida and cid not in usados:
            salida[i] = (cid, d)
            usados.add(cid)
    return salida


# ── Situación de una sesión ──────────────────────────────────────────────── #

def _serie(session_id: str) -> str:
    return read_state(session_id, "dicom.series_id", "") or ""


def _listo(session_id: str, serie: str, resultado: Resultado) -> IaDeteccion:
    comun = {"calculado_el": resultado.calculado_el, "segundos": resultado.segundos, "modelo": resultado.modelo}
    # Dos peticiones a la vez escribirían las mismas zonas.
    with cerrojo_de_sesion(session_id, "ia"):
        marco = marco_de_la_sesion(session_id, serie)
        if marco is None:
            return IaDeteccion(estado="error", motivo=SIN_MARCO, **comun)
        centros = [marco.a_sesion(m.lps_mm) for m in resultado.candidatos]
        zonas = _zonas(session_id, centros)
        urls = [_url(session_id, n) if n else "" for n in zonas or [""] * len(centros)]
    coincide = _coincidencias(centros, _geometricos(session_id))
    candidatos = []
    for i, (marca, centro, url) in enumerate(zip(resultado.candidatos, centros, urls)):
        con, distancia = coincide.get(i, (None, None))
        candidatos.append(IaCandidato(
            id=f"ia-{i + 1:03d}", center_mm=Position3D(x=centro[0], y=centro[1], z=centro[2]),
            volumen_mm3=marca.volumen_mm3, confianza=marca.confianza, mesh_url=url, en_vaso=bool(url),
            coincide_con=con, distancia_mm=None if distancia is None else round(distancia, 2)))
    return IaDeteccion(estado="listo", candidatos=candidatos,
                       motivo=SIN_MALLA if candidatos and zonas is None else None, **comun)


def estado_ia(session_id: str) -> IaDeteccion:
    """Cómo está la IA en esta sesión y, si hay resultado, sus candidatos ya situados en ella."""
    serie = _serie(session_id)
    if not _configurada():
        return IaDeteccion(estado="no_disponible", motivo=SIN_CONFIGURAR)
    if not es_tc(read_state(session_id, "dicom.modality", "")):
        return IaDeteccion(estado="no_aplica", motivo=NO_ES_TC)
    if not serie_valida(serie):
        return IaDeteccion(estado="no_disponible", motivo=SIN_SERIE)
    # El trabajo antes que el resultado: se guarda ANTES de darlo por acabado,
    # así que entre los dos no hay un hueco en el que parezca sin calcular.
    with _GUARDA:
        trabajo, fallo = _TRABAJO, _ERRORES.get(serie)
    if trabajo is not None and trabajo.serie == serie:
        return IaDeteccion(estado="en_curso", avance=trabajo.avance())
    resultado = resultado_de_la_serie(serie)
    if resultado is not None:
        return _listo(session_id, serie, resultado)
    if _programa() is None:
        return IaDeteccion(estado="no_disponible", motivo=SIN_RESULTADO)
    if fallo:
        return IaDeteccion(estado="error", motivo=fallo)
    return IaDeteccion(estado="sin_calcular", motivo=OCUPADO if trabajo is not None else None)


# ── El cálculo de fondo ──────────────────────────────────────────────────── #

@dataclass
class _Trabajo:
    """El cálculo en marcha. Es de la SERIE, no de la sesión: guardar y reanudar
    da otro id de sesión al mismo estudio, y tiene que seguir viéndolo."""

    session_id: str
    serie: str
    cancelado: bool = False
    proceso: subprocess.Popen | None = None
    hilo: threading.Thread | None = None
    #: (bloques hechos, bloques en total, cuándo se supo): el primer aviso y el último.
    primero: tuple[int, int, float] | None = None
    ultimo: tuple[int, int, float] | None = None

    def apuntar(self, linea: str) -> None:
        """Una línea de la salida del programa; las que no son de avance no cuentan."""
        try:
            d = json.loads(linea)
            hecho, total = int(d["hecho"]), int(d["total"])
        except (ValueError, TypeError, KeyError):
            return
        if 0 <= hecho <= total and total > 0:
            self.ultimo = (hecho, total, time.monotonic())
            self.primero = self.primero or self.ultimo

    def avance(self) -> IaAvance | None:
        if self.primero is None or self.ultimo is None:
            return None
        (h0, _, t0), (hecho, total, t) = self.primero, self.ultimo
        quedan = (t - t0) / (hecho - h0) * (total - hecho) if hecho > h0 else None
        return IaAvance(hecho=hecho, total=total, quedan_s=quedan)


#: De uno en uno en todo el servidor: el modelo pide unos 5 GB de memoria. Hay un
#: solo proceso (services/single_process.py), así que basta con esto.
_GUARDA = threading.Lock()
_TRABAJO: _Trabajo | None = None
_ERRORES: dict[str, str] = {}             # serie → por qué falló la última vez


def iniciar(session_id: str) -> IaDeteccion:
    """Empieza el cálculo, o dice cómo está si no hay nada que empezar."""
    global _TRABAJO
    actual = estado_ia(session_id)
    if actual.estado in ("no_disponible", "no_aplica"):
        raise NoSePuede(actual.motivo)
    serie = _serie(session_id)
    if actual.estado in ("listo", "en_curso") or resultado_de_la_serie(serie) is not None:
        return actual
    programa = _programa()
    if programa is None:
        raise NoSePuede(SIN_RESULTADO)
    with _GUARDA:
        if _TRABAJO is not None and _TRABAJO.serie != serie:
            raise Ocupado(OCUPADO)
        if _TRABAJO is None:
            trabajo = _Trabajo(session_id, serie)
            trabajo.hilo = threading.Thread(target=_correr, args=(trabajo, *programa),
                                            name="ia-deteccion", daemon=True)
            _ERRORES.pop(serie, None)
            _TRABAJO = trabajo
            trabajo.hilo.start()
            logger.info("Sesión %s: empieza la detección con IA", session_id)
    return estado_ia(session_id)


def _correr(trabajo: _Trabajo, python: Path, modelo: Path) -> None:
    global _TRABAJO
    motivo: str | None = INTERRUMPIDO
    try:
        motivo = _calcular(trabajo, python, modelo)
    except Exception as exc:  # noqa: BLE001 — el hilo no puede morir dejando el trabajo en marcha
        # Solo el tipo: el texto lleva rutas, y un DICOM puede llamarse como el paciente.
        logger.error("Sesión %s: la detección con IA falló (%s)", trabajo.session_id, type(exc).__name__)
    finally:
        with _GUARDA:
            _TRABAJO = None
            if motivo and not trabajo.cancelado:
                _ERRORES[trabajo.serie] = motivo


def _calcular(trabajo: _Trabajo, python: Path, modelo: Path) -> str | None:
    """Corre el programa hasta el final. Devuelve por qué falló, o None si fue bien o se canceló."""
    carpeta = carpeta_resultados()
    carpeta.mkdir(parents=True, exist_ok=True)
    salida = carpeta / f".{uuid.uuid4().hex}.parcial"
    orden = [str(python), "-I", "-X", "utf8", "-u", str(LANZADOR),
             "--dicom", str(session_dir(trabajo.session_id) / "dicom"), "--modelo", str(modelo),
             "--salida", str(salida), "--serie", trabajo.serie]
    # En su propio grupo, para poder matarlo con lo que cuelgue de él (_matar).
    suelto = ({"creationflags": subprocess.CREATE_NO_WINDOW} if sys.platform == "win32"
              else {"start_new_session": True})
    try:
        # Los errores a un fichero: por una tubería que nadie lee se pararía al llenarla.
        with tempfile.TemporaryFile() as errores:
            with _GUARDA:
                if trabajo.cancelado:
                    return None
                proceso = trabajo.proceso = subprocess.Popen(
                    orden, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=errores,
                    encoding="utf-8", errors="replace", **suelto)
            with proceso.stdout:
                for linea in proceso.stdout:
                    trabajo.apuntar(linea)
            codigo = proceso.wait()
            if trabajo.cancelado:
                logger.info("Sesión %s: detección con IA cancelada", trabajo.session_id)
                return None
            if codigo != 0:
                logger.error("Sesión %s: la detección con IA acabó con código %s (%s)",
                             trabajo.session_id, codigo, _tipo_de_error(errores))
                return MOTIVOS.get(codigo, INTERRUMPIDO)
        if leer_resultado(salida, trabajo.serie) is None:
            logger.error("Sesión %s: la detección con IA acabó sin dejar un resultado", trabajo.session_id)
            return INTERRUMPIDO
        guardar_resultado(carpeta, trabajo.serie, json.loads(salida.read_text(encoding="utf-8-sig")))
        logger.info("Sesión %s: detección con IA terminada", trabajo.session_id)
        return None
    finally:
        salida.unlink(missing_ok=True)


def _tipo_de_error(errores) -> str:
    """El nombre de la excepción con que acabó el programa, para el registro. Sin su
    texto, que lleva rutas."""
    errores.seek(0, os.SEEK_END)
    errores.seek(max(0, errores.tell() - 4096))
    nombres = re.findall(r"^([\w.]*(?:Error|Exception|Agotada|Excluida))\b",
                         errores.read().decode("utf-8", "replace"), re.MULTILINE)
    return nombres[-1] if nombres else "sin detalle"


def _matar(proceso: subprocess.Popen) -> None:
    """El programa y lo que cuelgue de él: el python de un entorno virtual de
    Windows es un lanzador, y el que calcula es su hijo."""
    if proceso.poll() is not None:
        return
    try:
        if sys.platform == "win32":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proceso.pid)], check=False, timeout=15,
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           creationflags=subprocess.CREATE_NO_WINDOW)
        else:
            os.killpg(proceso.pid, signal.SIGKILL)
    except (OSError, subprocess.SubprocessError) as exc:
        logger.warning("No se pudo parar la IA con lo que cuelga de ella (%s)", type(exc).__name__)
    if proceso.poll() is None:
        proceso.kill()


def _cancelar(trabajo: _Trabajo) -> None:
    with _GUARDA:
        trabajo.cancelado = True
        proceso = trabajo.proceso
    if proceso is not None:
        _matar(proceso)
    if trabajo.hilo is not None:
        trabajo.hilo.join(timeout=15)     # que la respuesta ya diga que no hay nada en marcha


def cancelar(session_id: str) -> IaDeteccion:
    """Para el cálculo de la serie de esta sesión, si lo hay. El de otro estudio no se toca."""
    trabajo = _TRABAJO
    if trabajo is not None and trabajo.serie == _serie(session_id):
        _cancelar(trabajo)
    return estado_ia(session_id)


def parar_todo() -> None:
    """Al apagar el servidor: que no quede el modelo corriendo solo, y otro al volver a arrancar."""
    trabajo = _TRABAJO
    if trabajo is not None:
        _cancelar(trabajo)


atexit.register(parar_todo)
