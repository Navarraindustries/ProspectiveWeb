"""Piel y hueso de una TC: dos mallas gruesas para ver por dónde pasa lo demás.

El visor las pinta translúcidas detrás de los vasos. Son contexto: no entran en
ninguna medida, ni en el plan, ni en el informe. Por eso salen a resolución
gruesa y con dos reglas cortas. El único valor elegido mirando una imagen es
`CORTICAL_HU`, y junto a él está lo que se midió:

- **Piel**: lo que no es aire (`head_mask.HEAD_HU`), la pieza mayor tras la
  apertura que ya separa el soporte de cabeza del escáner (`head_mask.OPEN_MM`),
  con los huecos de cada corte rellenos (senos, vía aérea: se quiere la cara de
  fuera, no las cavidades). Sin la envolvente convexa de `head_mask`: aquella
  decide qué es vaso; esta se enseña, y una cabeza convexa no parece una cabeza.
- **Hueso**: lo que llega a `puerto.HUESO_HU` en la media del bloque y además
  tiene dentro algún vóxel de hueso cortical (`CORTICAL_HU`), la pieza mayor.
  El contraste comparte intensidad con el hueso y solo lo segundo los separa;
  si el cráneo del paciente no llega a ese valor se vuelve al umbral solo, y
  entonces una arteria que toca la base viene con él. No es una segmentación
  de hueso.

Coordenadas: las de la malla de vasos y del puerto tubular (x columna, y fila,
z corte; índice × espaciado, origen 0).

El volumen puede ser el memmap de la caché (500 cortes de 512² son 500 MB): de
él solo se sacan dos copias reducidas por bloques, leyendo por tandas de cortes
(`muestrear`). Todo lo demás trabaja sobre esas copias.
"""
from __future__ import annotations

import logging
import math
from dataclasses import dataclass

import numpy as np
import vtk
from scipy import ndimage
from vtk.util.numpy_support import numpy_to_vtk

from services.head_mask import HEAD_HU, OPEN_MM
from services.puerto import HUESO_HU
from services.segmentation import _decimate_surface, _smooth_surface, _with_normals

logger = logging.getLogger(__name__)

MOTIVO_NO_TC = "Solo en TC: esta imagen no contiene piel ni cráneo"
#: En RM la piel sí se distingue (la grasa del cuero cabelludo brilla en T1) y el
#: hueso no: es oscuro, como el aire. Se da la piel y se dice.
MOTIVO_RM_SIN_HUESO = "En RM solo la piel: el hueso es oscuro como el aire y no se distingue"
#: Umbral de la piel en RM, como fracción del percentil 99,5 de la imagen: el
#: aire de una RM son unas decenas; el tejido, cientos. Medido en las T1 con
#: contraste de ReMIND: el contorno de la cabeza sale entero entre 0,08 y 0,2.
PIEL_RM_FRACCION = 0.12
MOTIVO_SIN_VOLUMEN = "No hay volumen cargado"
MOTIVO_VOLUMEN_INVALIDO = "El volumen no es una pila de cortes con un espaciado válido"
MOTIVO_SIN_PIEL = "No se encontró la piel: la imagen no llega al borde de la cabeza"
MOTIVO_SIN_HUESO = "No se encontró hueso en la imagen"
MOTIVO_NADA = "No se encontró piel ni hueso en esta imagen"

#: Vóxel al que se saca cada superficie. La piel es la cara del paciente: gruesa
#: y suavizada a propósito. El hueso, algo más fino para que se lea la base.
PIEL_MM = 3.0
HUESO_MM = 2.0
#: Tope por malla: el visor las pinta translúcidas (sin descartar caras) junto
#: a una malla de vasos que ya puede traer 700 000 triángulos.
MAX_TRIANGULOS = 120_000

#: Lo que separa el hueso del contraste: que en el bloque haya algún vóxel, a la
#: resolución de la imagen, tan denso como el hueso cortical.
#:
#: Medido el 03-12-2026 sobre una angio-TC de cabeza y cuello (621 cortes de
#: 512², vóxel de 0,39 × 0,39 × 0,45 mm, contraste denso: dentro de la máscara
#: de vasos de la sesión el percentil 99 son 654 HU y el 99,9, 840). Con solo
#: la media ≥ 300 HU la pieza mayor (606 cm³) traía las carótidas, los troncos
#: del cuello y el 34 % de los vasos segmentados (27 cm³). Subir el umbral de
#: la media los suelta, pero se lleva el hueso fino, que en un bloque de 2 mm
#: es media con lo de al lado: a 500 HU queda el 5,3 % de los vasos; a 600, el
#: 1,1 % con la escama temporal y la mandíbula hechas una rejilla; a 700 ya no
#: hay mandíbula. Pedir el pico no depende del grosor de la lámina: a 1000 HU
#: queda el 2,2 % de los vasos (lo que comparte bloque con el hueso de la base)
#: y un cráneo de 291 cm³ con la mandíbula entera; a 900, el 4,1 %; a 1100, el
#: 1,0 %; a 1200 el cráneo de este paciente ya se parte (144 cm³).
CORTICAL_HU = 1000.0
#: Hay cráneos que no llegan (ver `head_mask.SHELL_MM`: máximos de 650 HU). Si
#: la pieza con pico cortical es menos que esta parte de la que da el umbral
#: solo, es que el hueso de este paciente no es así de denso: se usa la otra.
FRACCION_CORTICAL_MINIMA = 0.25

#: Suavizado de la piel: desenfoque de la máscara antes de sacar la superficie,
#: y luego el filtro de la malla (iteraciones, banda). El desenfoque es lo que
#: deja leer la forma de la cabeza y no los rasgos: con 3 mm (un vóxel grueso)
#: se reconocía a la persona en una captura. Más vóxel en vez de más
#: desenfoque abollaba la cabeza y tapaba el borde de un volumen cortado. Si
#: cambia, las mallas guardadas con otro se rehacen (`routers/cabeza.py`
#: guarda el que se usó).
DESENFOQUE_PIEL_MM = 5.0
SUAVIZADO_PIEL = (20, 0.05)
SUAVIZADO_HUESO = (15, 0.1)


@dataclass(frozen=True)
class Muestra:
    """El volumen reducido por bloques: la media de cada bloque, y dónde cae en mm."""
    valores: np.ndarray                             # (z, y, x), float32
    espaciado_zyx: tuple[float, float, float]       # del vóxel grueso
    origen_xyz: tuple[float, float, float]          # centro del primer bloque
    pico: np.ndarray | None = None                  # el máximo de cada bloque, si se pidió


@dataclass(frozen=True)
class Muestras:
    piel: Muestra
    hueso: Muestra


@dataclass(frozen=True)
class SuperficiesCabeza:
    piel: vtk.vtkPolyData | None
    hueso: vtk.vtkPolyData | None
    motivo: str = ""        # por qué falta alguna; vacío si están las dos


def es_tc(modalidad: str | None) -> bool:
    return (modalidad or "").upper().startswith("CT")


def es_rm(modalidad: str | None) -> bool:
    return (modalidad or "").upper().startswith("MR")


def con_cabeza(modalidad: str | None) -> bool:
    """¿Se puede sacar la cabeza de esta imagen? TC (piel y hueso) o RM (piel)."""
    return es_tc(modalidad) or es_rm(modalidad)


def _reducir(volumen: np.ndarray, espaciado_zyx: tuple[float, float, float],
             objetivo_mm: float, *, con_pico: bool = False) -> Muestra:
    """Media por bloques hasta un vóxel de unos `objetivo_mm`.

    La media y no un vóxel de cada tantos: es lo que mediría una TC más gruesa.
    Una lámina de hueso más fina que el bloque sigue por encima del umbral y una
    arteria fina llena de contraste deja de estarlo. Se lee tanda a tanda para
    no traer a memoria más que los cortes de un bloque.
    """
    pasos = tuple(min(n, max(1, round(objetivo_mm / s)))
                  for s, n in zip(espaciado_zyx, volumen.shape))
    kz, ky, kx = pasos
    nz, ny, nx = (n // k for n, k in zip(volumen.shape, pasos))
    valores = np.empty((nz, ny, nx), dtype=np.float32)
    pico = np.empty((nz, ny, nx), dtype=np.float32) if con_pico else None
    for i in range(nz):
        tanda = np.asarray(volumen[i * kz:(i + 1) * kz, :ny * ky, :nx * kx], dtype=np.float32)
        bloques = tanda.reshape(kz, ny, ky, nx, kx)
        valores[i] = bloques.mean(axis=(0, 2, 4))
        if pico is not None:
            pico[i] = bloques.max(axis=(0, 2, 4))
    # Un valor no finito (un volumen preprocesado que se torció) pasaría a las
    # coordenadas de la malla al interpolar: se trata como aire.
    for reducido in (valores, pico):
        if reducido is not None:
            np.nan_to_num(reducido, copy=False, nan=-1000.0, posinf=-1000.0, neginf=-1000.0)
    sz, sy, sx = espaciado_zyx
    return Muestra(
        valores=valores,
        espaciado_zyx=(sz * kz, sy * ky, sx * kx),
        origen_xyz=((kx - 1) / 2 * sx, (ky - 1) / 2 * sy, (kz - 1) / 2 * sz),
        pico=pico,
    )


def muestrear(volumen: np.ndarray | None, espaciado_xyz) -> Muestras | None:
    """Las dos copias gruesas de un volumen (z, y, x); `espaciado_xyz` en mm.

    None si no hay volumen o no es una pila de cortes con espaciado válido.
    Es lo único que lee del volumen: quien lo llama puede soltarlo al volver.
    """
    if volumen is None or getattr(volumen, "ndim", 0) != 3 or 0 in volumen.shape:
        return None
    try:
        sx, sy, sz = (float(s) for s in espaciado_xyz)
    except (TypeError, ValueError):
        return None
    if not all(math.isfinite(s) and s > 0 for s in (sx, sy, sz)):
        return None
    zyx = (sz, sy, sx)
    return Muestras(piel=_reducir(volumen, zyx, PIEL_MM),
                    hueso=_reducir(volumen, zyx, HUESO_MM, con_pico=True))


def _pieza_mayor(mascara: np.ndarray) -> np.ndarray | None:
    etiquetas, n = ndimage.label(mascara)
    if n == 0:
        return None
    tamanos = np.bincount(etiquetas.ravel())[1:]
    return etiquetas == (int(np.argmax(tamanos)) + 1)


def _limitar(malla: vtk.vtkPolyData) -> vtk.vtkPolyData:
    """La malla con `MAX_TRIANGULOS` como mucho."""
    for _ in range(3):
        n = malla.GetNumberOfPolys()
        if n <= MAX_TRIANGULOS:
            return malla
        # Un poco por debajo del tope: la decimación para cuando llega a la
        # reducción pedida, no cuando baja de ella.
        malla = _decimate_surface(malla, 1.0 - 0.97 * MAX_TRIANGULOS / n)
    if malla.GetNumberOfPolys() > MAX_TRIANGULOS:
        logger.warning("Superficie de la cabeza con %d triángulos: la decimación no llegó al tope de %d",
                       malla.GetNumberOfPolys(), MAX_TRIANGULOS)
    return malla


def _superficie(campo: np.ndarray, valor: float, muestra: Muestra,
                suavizado: tuple[int, float]) -> vtk.vtkPolyData | None:
    """La isosuperficie de `campo` (z, y, x) en mm, suavizada y con normales.

    El campo no se rodea de vacío: donde la cabeza sale del volumen la malla
    queda abierta. Una tapa plana ahí sería una superficie que no existe.
    """
    if min(campo.shape) < 2:
        return None
    z, y, x = campo.shape
    sz, sy, sx = muestra.espaciado_zyx
    imagen = vtk.vtkImageData()
    imagen.SetDimensions(x, y, z)
    imagen.SetSpacing(sx, sy, sz)
    imagen.SetOrigin(*muestra.origen_xyz)
    imagen.GetPointData().SetScalars(
        numpy_to_vtk(np.ascontiguousarray(campo, dtype=np.float32).ravel(), deep=True))
    mc = vtk.vtkMarchingCubes()
    mc.SetInputData(imagen)
    mc.SetValue(0, valor)
    # Sin escalares: el visor pintaría el valor del umbral en vez del color de la capa.
    mc.ComputeScalarsOff()
    mc.ComputeNormalsOff()
    mc.ComputeGradientsOff()
    mc.Update()
    malla = mc.GetOutput()
    if malla.GetNumberOfPolys() == 0:
        return None
    malla = _limitar(_smooth_surface(malla, *suavizado))
    return _with_normals(malla)


def _piel(muestra: Muestra, umbral: float = HEAD_HU) -> vtk.vtkPolyData | None:
    tejido = muestra.valores > umbral
    radio = [max(1, round(OPEN_MM / e)) for e in muestra.espaciado_zyx]
    abierta = ndimage.binary_opening(
        tejido, structure=np.ones(tuple(2 * r + 1 for r in radio), dtype=bool))
    cabeza = _pieza_mayor(abierta)
    if cabeza is None:
        return None
    for k in range(cabeza.shape[0]):
        cabeza[k] = ndimage.binary_fill_holes(cabeza[k])
    sigma = [DESENFOQUE_PIEL_MM / e for e in muestra.espaciado_zyx]
    campo = ndimage.gaussian_filter(cabeza.astype(np.float32), sigma, mode="nearest")
    return _superficie(campo, 0.5, muestra, SUAVIZADO_PIEL)


def _hueso(muestra: Muestra) -> vtk.vtkPolyData | None:
    denso = muestra.valores >= HUESO_HU
    pieza = _pieza_mayor(denso)
    if pieza is None:
        return None
    if muestra.pico is not None:
        cortical = _pieza_mayor(denso & (muestra.pico >= CORTICAL_HU))
        if cortical is not None and cortical.sum() >= FRACCION_CORTICAL_MINIMA * pieza.sum():
            pieza = cortical
    # La superficie sale del propio campo de intensidades (queda entre vóxeles,
    # donde la media cruza el umbral), no de la máscara. Lo demás que llega al
    # umbral (otras piezas, el contraste pegado al hueso) se deja en tejido
    # blando para que no salga.
    campo = muestra.valores.copy()
    campo[denso & ~pieza] = 0.0
    return _superficie(campo, HUESO_HU, muestra, SUAVIZADO_HUESO)


def superficies_de_muestras(muestras: Muestras, modalidad: str | None = "CT") -> SuperficiesCabeza:
    if es_rm(modalidad):
        valores = muestras.piel.valores
        umbral = PIEL_RM_FRACCION * float(np.percentile(valores, 99.5))
        piel = _piel(muestras.piel, umbral) if umbral > 0 else None
        return SuperficiesCabeza(piel=piel, hueso=None,
                                 motivo=MOTIVO_RM_SIN_HUESO if piel is not None else MOTIVO_SIN_PIEL)
    piel = _piel(muestras.piel)
    hueso = _hueso(muestras.hueso)
    if piel is None and hueso is None:
        motivo = MOTIVO_NADA
    elif piel is None:
        motivo = MOTIVO_SIN_PIEL
    elif hueso is None:
        motivo = MOTIVO_SIN_HUESO
    else:
        motivo = ""
    return SuperficiesCabeza(piel=piel, hueso=hueso, motivo=motivo)


def superficies_cabeza(volumen: np.ndarray | None, espaciado_xyz,
                       modalidad: str | None) -> SuperficiesCabeza:
    """Piel y hueso de un volumen (z, y, x) de TC; `espaciado_xyz` en mm.

    Sin TC, sin volumen o sin nada que sacar no hay malla y `motivo` dice por qué.
    """
    if not con_cabeza(modalidad):
        return SuperficiesCabeza(None, None, MOTIVO_NO_TC)
    if volumen is None:
        return SuperficiesCabeza(None, None, MOTIVO_SIN_VOLUMEN)
    muestras = muestrear(volumen, espaciado_xyz)
    if muestras is None:
        return SuperficiesCabeza(None, None, MOTIVO_VOLUMEN_INVALIDO)
    return superficies_de_muestras(muestras, modalidad)
