"""El tumor marcado: un DICOM SEG llevado a la serie cargada, y la parte que capta contraste.

Para planificar un puerto sobre un glioma hace falta el tumor en el mismo sitio
que todo lo demás. Las mallas de la sesión están en mm desde el primer vóxel de
la serie cargada (x = columna, y = fila, z = corte; origen 0, sin girar: ver
services/segmentation.py). Un DICOM SEG trae su propia rejilla —en ReMIND, una
caja recortada alrededor del tumor, con su origen y una orientación que no es
exactamente la de la serie—, así que se REMUESTREA sobre la serie con vecino más
próximo: cada vóxel de la serie toma la etiqueta del vóxel del SEG que cae en
su sitio, en coordenadas del paciente. SimpleITK lee el SEG con su geometría
(posición, orientación y espaciado de los fotogramas). Comprobado sobre ReMIND:
los cuatro tumores dan, al decimal, el volumen de su tabla clínica.

**La parte que capta contraste** es la que en la T1 con contraste brilla más que
el tejido que la rodea: dentro del tumor o a `ZONA_MM` de él, por encima de
`FACTOR_REALCE` veces la mediana del tejido entre `ANILLO_MM` del tumor (sin aire
ni líquido). Es la que la luz azul de la fluorescencia tiende a encender en un
glioma de alto grado, pero NO es la fluorescencia: el 5-ALA a menudo se extiende
más allá del realce, y en los de bajo grado apenas brilla. Medido en ReMIND: un
glioblastoma, 12,6 de 17,3 cc; una metástasis, 2,4 de 4,3; un oligodendroglioma
de grado 2, 0,5 de 19,3.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import vtk
from scipy import ndimage
from vtk.util.numpy_support import numpy_to_vtk

logger = logging.getLogger(__name__)

#: Hasta dónde fuera del tumor marcado se busca realce: la marca a menudo corta
#: el anillo que capta justo por su borde.
ZONA_MM = 2.0
#: El tejido de referencia: entre estas distancias del tumor, ni pegado a él
#: (sería su propio realce) ni tan lejos que sea otra cosa.
ANILLO_MM = (8.0, 15.0)
FACTOR_REALCE = 1.5
#: Trozos sueltos que captan por debajo de esto no se pintan (ruido, un vaso).
REALCE_MIN_CC = 0.05
#: Desenfoque antes de la isosuperficie: sin él la malla sale en escalones de vóxel.
SUAVIZADO_MM = 0.8


class TumorNoValido(ValueError):
    """El fichero no es un DICOM SEG que caiga sobre la serie cargada."""


@dataclass
class Tumor:
    mascara: np.ndarray                  # (z, y, x) bool, en la rejilla de la serie
    realce: np.ndarray                   # (z, y, x) bool
    espaciado_zyx: tuple[float, float, float]
    volumen_cc: float
    realce_cc: float
    centro_mm: tuple[float, float, float]   # en el marco de las mallas (x, y, z)
    avisos: list[str] = field(default_factory=list)


def leer_seg(ruta: Path):
    """El SEG como imagen de SimpleITK, con su geometría. TumorNoValido si no lo es."""
    import pydicom
    import SimpleITK as sitk

    try:
        ds = pydicom.dcmread(str(ruta), stop_before_pixels=True)
    except Exception as exc:  # noqa: BLE001
        raise TumorNoValido("El fichero no es un DICOM.") from exc
    if str(getattr(ds, "Modality", "")).upper() != "SEG":
        raise TumorNoValido(
            f"El fichero es un DICOM de modalidad «{getattr(ds, 'Modality', '?')}», no una segmentación (SEG).")
    try:
        return sitk.ReadImage(str(ruta)), ds
    except Exception as exc:  # noqa: BLE001
        raise TumorNoValido("No se pudo leer la segmentación del fichero.") from exc


def series_de_referencia(ds) -> set[str]:
    """Las series a las que dice referirse el SEG."""
    return {str(s.SeriesInstanceUID) for s in getattr(ds, "ReferencedSeriesSequence", [])
            if getattr(s, "SeriesInstanceUID", None)}


def mascara_en_la_serie(seg, fuente) -> np.ndarray:
    """La segmentación sobre la rejilla de `fuente`, (z, y, x) bool.

    Todos los segmentos juntos: el tumor es lo que el SEG marque.
    """
    import SimpleITK as sitk

    remuestreada = sitk.Resample(seg, fuente, sitk.Transform(), sitk.sitkNearestNeighbor, 0)
    return sitk.GetArrayFromImage(remuestreada) > 0


def _caja(mascara: np.ndarray, margen: tuple[int, int, int]):
    idx = np.argwhere(mascara)
    lo = np.maximum(idx.min(0) - margen, 0)
    hi = np.minimum(idx.max(0) + 1 + np.asarray(margen), mascara.shape)
    return tuple(slice(int(a), int(b)) for a, b in zip(lo, hi))


def parte_que_capta(volumen: np.ndarray, mascara: np.ndarray,
                    espaciado_zyx: tuple[float, float, float]) -> np.ndarray:
    """Lo que brilla en la T1 con contraste dentro del tumor o junto a él (ver el módulo)."""
    salida = np.zeros_like(mascara)
    if not mascara.any():
        return salida
    margen = tuple(int(np.ceil((ANILLO_MM[1] + 2) / e)) for e in espaciado_zyx)
    sl = _caja(mascara, margen)
    m, v = mascara[sl], volumen[sl].astype(np.float32)
    # Distancias en una caja alrededor del tumor: sobre el volumen entero, las
    # dilataciones esféricas de 15 mm tardaban minutos en una serie de 0,5 mm.
    d = ndimage.distance_transform_edt(~m, sampling=espaciado_zyx)
    anillo = (d >= ANILLO_MM[0]) & (d <= ANILLO_MM[1]) & (v >= np.percentile(volumen, 50))
    if anillo.sum() < 50:
        return salida
    referencia = float(np.median(v[anillo]))
    capta = (d <= ZONA_MM) & (v > FACTOR_REALCE * referencia)
    etiquetas, n = ndimage.label(capta)
    if n:
        voxel_cc = float(np.prod(espaciado_zyx)) / 1000.0
        tam = ndimage.sum(capta, etiquetas, index=np.arange(1, n + 1)) * voxel_cc
        capta = np.isin(etiquetas, np.nonzero(tam >= REALCE_MIN_CC)[0] + 1)
    salida[sl] = capta
    return salida


def analizar(seg, fuente) -> Tumor:
    """El tumor del SEG sobre la serie `fuente` (imagen de SimpleITK) y lo que capta."""
    import SimpleITK as sitk

    mascara = mascara_en_la_serie(seg, fuente)
    if not mascara.any():
        raise TumorNoValido(
            "La segmentación no cae sobre la serie cargada: es de otra serie u otro paciente.")
    sx, sy, sz = (float(v) for v in fuente.GetSpacing())
    espaciado = (sz, sy, sx)
    volumen = sitk.GetArrayFromImage(fuente)
    realce = parte_que_capta(volumen, mascara, espaciado)
    voxel_cc = sx * sy * sz / 1000.0
    cz, cy, cx = (float(v) for v in np.argwhere(mascara).mean(0))
    return Tumor(
        mascara=mascara, realce=realce, espaciado_zyx=espaciado,
        volumen_cc=float(mascara.sum()) * voxel_cc, realce_cc=float(realce.sum()) * voxel_cc,
        centro_mm=(cx * sx, cy * sy, cz * sz),
    )


def malla(mascara: np.ndarray, espaciado_zyx: tuple[float, float, float],
          suavizado_mm: float = SUAVIZADO_MM, max_triangulos: int | None = None) -> vtk.vtkPolyData | None:
    """Superficie de la máscara en el marco de las mallas (mm desde el vóxel 0), con normales.

    `max_triangulos` la reduce (el cerebro entero son cientos de miles): se pinta
    translúcida junto a todo lo demás, como la piel de la cabeza."""
    from services.segmentation import _smooth_surface, _with_normals

    if not mascara.any():
        return None
    margen = (2, 2, 2)
    sl = _caja(mascara, margen)
    sub = mascara[sl].astype(np.float32)
    sub = np.pad(sub, 1)                       # cerrada: el tumor no sale del volumen
    sigma = [suavizado_mm / e for e in espaciado_zyx]
    campo = ndimage.gaussian_filter(sub, sigma)
    z, y, x = campo.shape
    sz, sy, sx = espaciado_zyx
    imagen = vtk.vtkImageData()
    imagen.SetDimensions(x, y, z)
    imagen.SetSpacing(sx, sy, sz)
    # El −1 deshace el relleno de un vóxel alrededor.
    imagen.SetOrigin((sl[2].start - 1) * sx, (sl[1].start - 1) * sy, (sl[0].start - 1) * sz)
    imagen.GetPointData().SetScalars(numpy_to_vtk(np.ascontiguousarray(campo).ravel(), deep=True))
    mc = vtk.vtkMarchingCubes()
    mc.SetInputData(imagen)
    mc.SetValue(0, 0.5)
    mc.ComputeScalarsOff()
    mc.ComputeNormalsOff()
    mc.ComputeGradientsOff()
    mc.Update()
    salida = mc.GetOutput()
    if salida.GetNumberOfPolys() == 0:
        return None
    salida = _smooth_surface(salida, 15, 0.1)
    if max_triangulos is not None and salida.GetNumberOfPolys() > max_triangulos:
        from services.segmentation import _decimate_surface
        salida = _decimate_surface(salida, 1.0 - max_triangulos / salida.GetNumberOfPolys())
    return _with_normals(salida)
