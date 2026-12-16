"""Modelos del puerto tubular: la malla de la pieza, para verla en el 3D.

Los modelos son ficheros STL de una carpeta que no está en git
(`PUERTO_MODELOS_ROOT`; por defecto `modelos_puerto`, junto a `backend`). Sin
carpeta, o vacía, no hay catálogo y el puerto sigue siendo el cilindro genérico.

Convención del fichero: el eje del tubo es el eje Y, la punta está en la y
mínima y el cabezal arriba, el tubo está centrado en x = z = 0 y el eje mayor
del óvalo de la luz es X. Milímetros.

Marco canónico de la malla que se sirve: origen en el centro de la sección de
la punta, +Z a lo largo del tubo (de la punta hacia el cabezal) y +X el eje
mayor del óvalo; a derechas. Es (X, Y, Z) canónico = (X, −Z, Y) del fichero,
trasladado: un giro, no un espejo. Quien la pinta pone el origen en la boca (B)
y +Z hacia la entrada (A).

Un fichero que no cumple la convención se lista con el motivo y su malla no se
sirve: colocada con otro eje o descentrada, la pieza saldría donde no está.

Aquí no se mide nada del plan: la separación a los vasos sigue siendo la del
cilindro (`services/puerto.py`). El modelo se ensancha hacia el cabezal y eso
no entra en ninguna cuenta.
"""
from __future__ import annotations

import logging
import os
import re
import tempfile
import threading
import unicodedata
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import vtk
from vtk.util.numpy_support import numpy_to_vtk, vtk_to_numpy

from services.numero import cifra

logger = logging.getLogger(__name__)

VARIABLE = "PUERTO_MODELOS_ROOT"
EXTENSION = ".stl"
#: Los modelos conocidos pesan unos 3,5 MB. Más que esto no es una pieza de
#: este tamaño, y leerlo entero para saberlo costaría la memoria que no sobra.
MAX_BYTES = 32 * 1024 * 1024

#: Cada cuánto se corta el tubo para medirlo.
PASO_MM = 0.25
#: El borde de la punta es redondeado: en el primer milímetro y medio la pieza
#: aún se está abriendo y su anchura no dice nada. La sección de la punta se
#: mide a esta distancia, ya pasada la curva del borde.
PUNTA_REFERENCIA_MM = 2.0
#: Cuánto puede apartarse del eje del fichero el centro de esa sección.
TOLERANCIA_CENTRO_MM = 0.5
#: El cabezal empieza donde la anchura crece más que esto por milímetro de
#: avance. El tubo se abre despacio (hasta 1,4 mm por mm en los modelos
#: conocidos, cerca del cabezal) y el cabezal es un escalón (más de 6).
SALTO_MM_POR_MM = 4.0
LARGO_MINIMO_MM = 5.0
#: Más largo que esto no es un puerto: lo normal es que el fichero no esté en
#: milímetros, y cortarlo cada cuarto de milímetro no acabaría nunca.
LARGO_MAXIMO_MM = 400.0
#: Arista a partir de la cual dos caras no comparten normal: la pieza es
#: mecánica y sus cantos tienen que verse como cantos.
ANGULO_DE_CANTO = 40.0

_MEDIDAS_DEL_NOMBRE = re.compile(r"(?<!\d)(\d+)\s*[xX×]\s*(\d+)\s*[xX×]\s*(\d+)(?!\d)")
_FUERA_DEL_ID = re.compile(r"[^a-z0-9_-]+")
_LARGO_MAXIMO_ID = 80


@dataclass(frozen=True)
class ModeloPuerto:
    id: str
    nombre: str
    luz_mm: tuple[float, float] | None             # (mayor, menor), del nombre del fichero
    largo_tubo_mm: float | None                    # del nombre del fichero
    punta_exterior_mm: tuple[float, float] | None  # (mayor, menor), medida a PUNTA_REFERENCIA_MM
    largo_total_mm: float | None                   # de la punta al tope del cabezal
    largo_tubo_medido_mm: float | None             # de la punta a donde empieza el cabezal
    triangulos: int
    valido: bool
    motivo: str
    version: str                                   # cambia cuando cambia el fichero


class ModeloNoEncontrado(LookupError):
    """Ese id no está en el catálogo."""


class ModeloNoValido(ValueError):
    """El fichero está en la carpeta pero no cumple la convención; el mensaje es el motivo."""


@dataclass(frozen=True)
class _Medido:
    """Lo que sale de un fichero, sin el id (que depende de sus vecinos de carpeta)."""
    punta_exterior_mm: tuple[float, float] | None
    largo_total_mm: float | None
    largo_tubo_medido_mm: float | None
    triangulos: int
    motivo: str                                    # vacío si cumple la convención
    traslado: tuple[float, float, float]           # lo que se resta para llegar al marco canónico


_Firma = tuple[int, int]                           # (mtime en ns, tamaño)
_MEDIDOS: dict[Path, tuple[_Firma, _Medido]] = {}
_MALLAS: dict[Path, tuple[_Firma, bytes]] = {}
# Leer y medir un modelo tarda y ocupa memoria: de uno en uno, y dos peticiones
# a la vez por el mismo fichero lo leen una sola vez.
_GUARDA = threading.Lock()


def raiz() -> Path:
    """La carpeta de los modelos. Se mira en cada llamada, no al importar."""
    return Path(os.environ.get(VARIABLE, "")
                or (Path(__file__).resolve().parents[2] / "modelos_puerto"))


# --- Nombre e id -----------------------------------------------------------

def _id_de(nombre_sin_extension: str) -> str:
    sin_tildes = unicodedata.normalize("NFKD", nombre_sin_extension)
    sin_tildes = "".join(c for c in sin_tildes if not unicodedata.combining(c))
    limpio = _FUERA_DEL_ID.sub("-", sin_tildes.lower()).strip("-")[:_LARGO_MAXIMO_ID].strip("-")
    return limpio or "modelo"


def _del_nombre(nombre_sin_extension: str) -> tuple[str, tuple[float, float] | None, float | None]:
    """(nombre que se enseña, luz (mayor, menor), largo del tubo), los dos últimos si el nombre los trae."""
    m = _MEDIDAS_DEL_NOMBRE.search(nombre_sin_extension)
    if m is None:
        return nombre_sin_extension, None, None
    a, b, largo = (int(g) for g in m.groups())
    mayor, menor = max(a, b), min(a, b)
    return f"{mayor} × {menor} × {largo} mm", (float(mayor), float(menor)), float(largo)


# --- Lectura y medida ------------------------------------------------------

def _leer_stl(ruta: Path) -> vtk.vtkPolyData:
    lector = vtk.vtkSTLReader()
    lector.SetFileName(str(ruta))
    lector.Update()
    return lector.GetOutput()


def _triangulos(poly: vtk.vtkPolyData) -> np.ndarray:
    """(n, 3, 3): los tres vértices de cada triángulo, en las coordenadas del fichero."""
    if poly.GetNumberOfPoints() == 0 or poly.GetNumberOfPolys() == 0:
        return np.zeros((0, 3, 3))
    puntos = vtk_to_numpy(poly.GetPoints().GetData()).astype(np.float64)
    caras = vtk_to_numpy(poly.GetPolys().GetConnectivityArray())
    if len(caras) != 3 * poly.GetNumberOfPolys():
        return np.zeros((0, 3, 3))       # un STL solo trae triángulos
    return puntos[caras.reshape(-1, 3)]


def _a_los_ejes_canonicos(p: np.ndarray) -> np.ndarray:
    """(X, −Z, Y) del fichero: los ejes del marco canónico, aún sin trasladar."""
    return np.stack([p[..., 0], -p[..., 2], p[..., 1]], axis=-1)


def _seccion(tri: np.ndarray, z_min: np.ndarray, z_max: np.ndarray, z: float) -> np.ndarray:
    """Puntos (x, y) donde el plano de altura `z` corta las aristas de la malla."""
    t = tri[(z_min < z) & (z_max > z)]
    trozos = []
    for i, j in ((0, 1), (1, 2), (2, 0)):
        a, b = t[:, i], t[:, j]
        da, db = a[:, 2] - z, b[:, 2] - z
        cruza = da * db < 0
        f = da[cruza] / (da[cruza] - db[cruza])
        trozos.append(a[cruza, :2] + f[:, None] * (b[cruza, :2] - a[cruza, :2]))
    return np.vstack(trozos) if trozos else np.zeros((0, 2))


def _sin_medida(triangulos: int, motivo: str) -> _Medido:
    return _Medido(None, None, None, triangulos, motivo, (0.0, 0.0, 0.0))


def medir_modelo(tri_fichero: np.ndarray) -> _Medido:
    """Mide un modelo a partir de sus triángulos (n, 3, 3) en las coordenadas del fichero.

    Corta el tubo con planos perpendiculares al eje. La sección de la punta
    dice si el fichero cumple la convención (un anillo centrado en el eje, con
    el eje mayor en X) y da el ancho de la punta; el primer escalón de anchura
    dice dónde empieza el cabezal.
    """
    n = len(tri_fichero)
    if n == 0:
        return _sin_medida(0, "no se pudo leer como STL: no tiene triángulos")
    tri = _a_los_ejes_canonicos(tri_fichero)
    if not np.isfinite(tri).all():
        return _sin_medida(n, "el fichero trae coordenadas que no son números")
    punta_z = float(tri[..., 2].min())
    tri[..., 2] -= punta_z
    total = float(tri[..., 2].max())
    if not (LARGO_MINIMO_MM <= total <= LARGO_MAXIMO_MM):
        return _sin_medida(n, f"mide {cifra(total)} mm a lo largo del eje Y: no es un tubo en milímetros")
    z_min, z_max = tri[..., 2].min(axis=1), tri[..., 2].max(axis=1)

    # Los planos, un pelo por encima de la rejilla: una cara plana justo a una
    # altura redonda (el escalón del cabezal lo es) no se corta, se roza.
    pelo = 1e-4
    seccion = _seccion(tri, z_min, z_max, PUNTA_REFERENCIA_MM + pelo)
    if len(seccion) < 8:
        return _sin_medida(n, "no se reconoce una sección de tubo en la punta (la y mínima del fichero)")
    lo, hi = seccion.min(axis=0), seccion.max(axis=0)
    centro, ancho = (lo + hi) / 2.0, hi - lo
    desvio = float(np.hypot(*centro))
    if desvio > TOLERANCIA_CENTRO_MM:
        return _sin_medida(n, f"la punta no está centrada en el eje Y del fichero: está a {cifra(desvio)} mm")
    # Un tubo tiene pared por dentro: el punto de la sección más cercano al
    # centro es de la luz, y queda más cerca que la pared de fuera.
    radio_min = float(np.hypot(*(seccion - centro).T).min())
    if not (0.5 < radio_min < float(ancho.min()) / 2.0 - 0.05):
        return _sin_medida(n, "no se reconoce una sección de tubo en la punta: no es un anillo hueco")
    if ancho[1] > ancho[0] + 0.2:
        return _sin_medida(n, "el eje mayor del óvalo de la punta no es el eje X del fichero")

    largo_tubo = total
    anterior = ancho
    for z in np.arange(PUNTA_REFERENCIA_MM + PASO_MM, total, PASO_MM):
        corte = _seccion(tri, z_min, z_max, float(z) + pelo)
        if len(corte) < 3:
            largo_tubo = float(z) - PASO_MM
            break
        este = corte.max(axis=0) - corte.min(axis=0)
        if float((este - anterior).max()) > SALTO_MM_POR_MM * PASO_MM:
            largo_tubo = float(z)
            break
        anterior = este

    return _Medido(
        punta_exterior_mm=(round(float(ancho.max()), 2), round(float(ancho.min()), 2)),
        largo_total_mm=round(total, 2),
        largo_tubo_medido_mm=round(largo_tubo, 2),
        triangulos=n, motivo="",
        traslado=(float(centro[0]), float(centro[1]), punta_z),
    )


def _firma(ruta: Path) -> _Firma:
    datos = ruta.stat()
    return datos.st_mtime_ns, datos.st_size


def _medido(ruta: Path, firma: _Firma) -> _Medido:
    """La medida del fichero, de la memoria si no ha cambiado. Con `_GUARDA` cogida."""
    guardado = _MEDIDOS.get(ruta)
    if guardado is not None and guardado[0] == firma:
        return guardado[1]
    if firma[1] == 0:
        medido = _sin_medida(0, "el fichero está vacío")
    elif firma[1] > MAX_BYTES:
        medido = _sin_medida(0, f"el fichero pesa más de {MAX_BYTES // (1024 * 1024)} MB")
    else:
        try:
            medido = medir_modelo(_triangulos(_leer_stl(ruta)))
        except Exception as exc:  # noqa: BLE001 — un fichero malo no tumba el catálogo
            logger.warning("Port model unreadable (%s): %s", ruta.name, exc)
            medido = _sin_medida(0, "no se pudo leer el fichero")
    _MEDIDOS[ruta] = (firma, medido)
    _MALLAS.pop(ruta, None)
    logger.info("Port model measured — %s: %s", ruta.name,
                medido.motivo or f"tube {medido.largo_tubo_medido_mm} mm, total {medido.largo_total_mm} mm")
    return medido


def _catalogo() -> list[tuple[ModeloPuerto, Path, _Firma]]:
    """Los modelos de la carpeta, por nombre de fichero. Con `_GUARDA` cogida."""
    carpeta = raiz()
    try:
        rutas = sorted((p for p in carpeta.iterdir()
                        if p.suffix.lower() == EXTENSION and p.is_file()), key=lambda p: p.name.lower())
    except OSError:
        rutas = []                      # sin carpeta no hay catálogo, y no es un error
    salida: list[tuple[ModeloPuerto, Path, _Firma]] = []
    usados: set[str] = set()
    for ruta in rutas:
        try:
            firma = _firma(ruta)
        except OSError:
            continue                    # lo borraron mientras se listaba
        medido = _medido(ruta, firma)
        base = _id_de(ruta.stem)
        ident, n = base, 2
        while ident in usados:          # dos nombres que solo difieren en lo que el id no conserva
            ident, n = f"{base}-{n}", n + 1
        usados.add(ident)
        nombre, luz, largo = _del_nombre(ruta.stem)
        salida.append((ModeloPuerto(
            id=ident, nombre=nombre, luz_mm=luz, largo_tubo_mm=largo,
            punta_exterior_mm=medido.punta_exterior_mm, largo_total_mm=medido.largo_total_mm,
            largo_tubo_medido_mm=medido.largo_tubo_medido_mm, triangulos=medido.triangulos,
            valido=medido.motivo == "", motivo=medido.motivo,
            version=f"{firma[0]:x}-{firma[1]:x}",
        ), ruta, firma))
    # Lo que ya no está en la carpeta no se queda en memoria.
    vivas = {ruta for _, ruta, _ in salida}
    for cache in (_MEDIDOS, _MALLAS):
        for ruta in [r for r in cache if r not in vivas]:
            del cache[ruta]
    return salida


def listar() -> list[ModeloPuerto]:
    with _GUARDA:
        return [modelo for modelo, _, _ in _catalogo()]


def buscar(model_id: str) -> ModeloPuerto | None:
    """El modelo con ese id, o None. El id solo se compara con los del catálogo."""
    return next((m for m in listar() if m.id == model_id), None)


# --- La malla en el marco canónico -----------------------------------------

def _malla_canonica(ruta: Path, medido: _Medido, poly: vtk.vtkPolyData | None = None) -> bytes:
    from services.segmentation import write_vtp

    poly = _leer_stl(ruta) if poly is None else poly
    puntos = _a_los_ejes_canonicos(vtk_to_numpy(poly.GetPoints().GetData()).astype(np.float64))
    puntos -= np.asarray(medido.traslado)
    nuevos = vtk.vtkPoints()
    nuevos.SetData(numpy_to_vtk(np.ascontiguousarray(puntos, dtype=np.float32), deep=True))
    poly.SetPoints(nuevos)

    # El cambio de ejes es un giro: las caras conservan su sentido y basta con
    # el del fichero. No se reorientan (la pieza son varias cáscaras sueltas y
    # alguna puede no cerrar); los cantos sí se parten, o el sombreado los lima.
    normales = vtk.vtkPolyDataNormals()
    normales.SetInputData(poly)
    normales.ComputePointNormalsOn()
    normales.ComputeCellNormalsOff()
    normales.SplittingOn()
    normales.SetFeatureAngle(ANGULO_DE_CANTO)
    normales.ConsistencyOff()
    normales.AutoOrientNormalsOff()
    normales.Update()

    with tempfile.TemporaryDirectory(prefix="prospective_puerto_modelo_") as carpeta:
        destino = Path(carpeta) / "modelo.vtp"
        write_vtp(normales.GetOutput(), destino)
        return destino.read_bytes()


def malla_vtp(model_id: str) -> bytes:
    """La malla del modelo en el marco canónico, como fichero VTP con normales.

    `ModeloNoEncontrado` si el id no está en el catálogo, `ModeloNoValido` (con
    el motivo) si su fichero no cumple la convención.
    """
    with _GUARDA:
        encontrado = next(((m, r, f) for m, r, f in _catalogo() if m.id == model_id), None)
        if encontrado is None:
            raise ModeloNoEncontrado(model_id)
        modelo, ruta, firma = encontrado
        if not modelo.valido:
            raise ModeloNoValido(modelo.motivo)
        guardada = _MALLAS.get(ruta)
        if guardada is not None and guardada[0] == firma:
            return guardada[1]
        datos = _malla_canonica(ruta, _MEDIDOS[ruta][1])
        _MALLAS[ruta] = (firma, datos)
        return datos


# --- La pieza a medida -------------------------------------------------------

def estirar_tubo(desde_punta: np.ndarray, largo_tubo_mm: float, nuevo_mm: float) -> np.ndarray:
    """La coordenada a lo largo del tubo (desde la punta) tras estirar SOLO el tubo.

    Lo que está en el tubo se escala; el cabezal, más allá, se desplaza entero
    sin deformarse. Como la mordaza de los clips Navarro (navarro.resize_jaw):
    la sección y el cabezal son los del diseño.
    """
    k = nuevo_mm / largo_tubo_mm
    return np.where(desde_punta <= largo_tubo_mm, desde_punta * k, desde_punta + (nuevo_mm - largo_tubo_mm))


def pieza_estirada(model_id: str, largo_tubo_mm: float) -> tuple[bytes, bytes]:
    """(STL en la convención del fichero, VTP en el marco canónico) con el tubo a esa longitud.

    El STL es para el taller: mismos ejes y unidades que el del diseñador. El VTP
    es el que pinta el visor. Es una vista previa geométrica del diseño estirado,
    no el maestro de fabricación, que sale del CAD paramétrico.
    """
    if not (LARGO_MINIMO_MM <= largo_tubo_mm <= LARGO_MAXIMO_MM):
        raise ValueError(f"El tubo debe medir entre {LARGO_MINIMO_MM:.0f} y {LARGO_MAXIMO_MM:.0f} mm.")
    with _GUARDA:
        encontrado = next(((m, r, f) for m, r, f in _catalogo() if m.id == model_id), None)
        if encontrado is None:
            raise ModeloNoEncontrado(model_id)
        modelo, ruta, _firma_ = encontrado
        if not modelo.valido:
            raise ModeloNoValido(modelo.motivo)
        medido = _MEDIDOS[ruta][1]
    if not modelo.largo_tubo_medido_mm:
        raise ModeloNoValido("No se pudo medir el tubo de este modelo: no se puede estirar.")
    poly = _leer_stl(ruta)
    p = vtk_to_numpy(poly.GetPoints().GetData()).astype(np.float64)
    # En el fichero el tubo va por Y con la punta abajo; el canónico es (X, −Z, Y)
    # menos el traslado, así que la distancia a la punta es y − traslado_z.
    y0 = float(medido.traslado[2])
    p[:, 1] = y0 + estirar_tubo(p[:, 1] - y0, float(modelo.largo_tubo_medido_mm), float(largo_tubo_mm))
    puntos = vtk.vtkPoints()
    puntos.SetData(numpy_to_vtk(np.ascontiguousarray(p, dtype=np.float32), deep=True))
    poly.SetPoints(puntos)
    with tempfile.TemporaryDirectory(prefix="prospective_pieza_") as carpeta:
        destino = Path(carpeta) / "pieza.stl"
        escritor = vtk.vtkSTLWriter()
        escritor.SetFileName(str(destino))
        escritor.SetInputData(poly)
        escritor.SetFileTypeToBinary()
        escritor.Write()
        stl = destino.read_bytes()
    copia = vtk.vtkPolyData()
    copia.DeepCopy(poly)
    return stl, _malla_canonica(ruta, medido, copia)
