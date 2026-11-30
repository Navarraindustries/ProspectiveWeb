"""DICOM loading service — SimpleITK + pydicom, zero Qt dependencies.

Adapted from prospective/dicom/loader.py + series.py.
All logic preserved: multi-file series, Enhanced multi-frame fallback,
2D-projection detection, spacing extraction from SharedFunctionalGroupsSequence.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from services.numero import cifra

logger = logging.getLogger(__name__)

# Modalities treated as projections (2D angiography)
_XA_MODALITIES = {"XA", "RF", "DX", "CR", "DR"}


# ── Result dataclass ───────────────────────────────────────────────────────── #

@dataclass
class DicomLoadResult:
    """Everything produced by loading one DICOM series."""
    volume:             np.ndarray                  # (z, y, x) float32 HU
    spacing:            tuple[float, float, float]  # (sz, sy, sx) mm
    origin:             tuple[float, float, float]
    modality:           str
    series_uid:         str
    series_description: str
    patient_name:       str
    patient_id:         str
    study_date:         str
    window_center:      float
    window_width:       float
    n_slices:           int
    is_projection:      bool
    projection_warning: str | None
    # Cosenos de dirección de los ejes i, j, k en LPS (9 valores, fila mayor),
    # tal como los da SimpleITK. La identidad cuando el DICOM no los trae.
    direction:          tuple[float, ...] = (1, 0, 0, 0, 1, 0, 0, 0, 1)
    # Si el DICOM traía ImageOrientationPatient (clásico) o
    # PlaneOrientationSequence (Enhanced). Sin ellos la dirección es asumida y
    # el visor lo tiene que decir: un 3DRA XA típico no los trae.
    orientation_known:  bool = False

    @property
    def size_mb(self) -> float:
        """Estimated RAM footprint of the volume array (MB)."""
        return float(self.volume.nbytes) / 1e6


# ── Public API ─────────────────────────────────────────────────────────────── #

#: Resultado del último escaneo de cada carpeta, con la huella de sus ficheros.
#: Cambiar de serie volvía a leer las cabeceras del estudio entero —medio
#: minuto con 1,3 GB— para contestar lo mismo que al abrirlo.
_SCAN_CACHE: dict[str, tuple[tuple, list[dict]]] = {}
_SCAN_CACHE_MAX = 8


def _dir_fingerprint(dicom_dir: Path) -> tuple:
    """Cuántos ficheros, cuánto pesan y el más reciente: si no cambia, el
    escaneo tampoco."""
    n = size = newest = 0
    for f in dicom_dir.rglob("*"):
        if f.is_file():
            st = f.stat()
            n += 1
            size += st.st_size
            newest = max(newest, st.st_mtime_ns)
    return n, size, newest


def scan_series(dicom_dir: Path) -> list[dict]:
    """`_scan_series` con memoria: la misma carpeta sin tocar no se relee."""
    import copy
    key = str(Path(dicom_dir).resolve())
    huella = _dir_fingerprint(Path(dicom_dir))
    hit = _SCAN_CACHE.get(key)
    if hit is not None and hit[0] == huella:
        return copy.deepcopy(hit[1])
    result = _scan_series(dicom_dir)
    if len(_SCAN_CACHE) >= _SCAN_CACHE_MAX:
        _SCAN_CACHE.pop(next(iter(_SCAN_CACHE)))
    _SCAN_CACHE[key] = (huella, copy.deepcopy(result))
    return result


def _scan_series(dicom_dir: Path) -> list[dict]:
    """Scan *dicom_dir* and return lightweight metadata for every series found.

    No volume is loaded — only DICOM headers are read.

    Returns
    -------
    list of dicts with keys:
        series_uid, n_files, description, modality, n_slices,
        spacing_x, spacing_y, spacing_z, window_center, window_width
    """
    import SimpleITK as sitk

    reader = sitk.ImageSeriesReader()
    series_ids = reader.GetGDCMSeriesIDs(str(dicom_dir))

    results: list[dict] = []
    for sid in series_ids:
        file_names = reader.GetGDCMSeriesFileNames(str(dicom_dir), sid)
        if not file_names:
            continue
        try:
            meta = _extract_metadata(Path(file_names[0]), len(file_names))
            # Prefer the real inter-slice spacing over the single-header estimate
            # so the upload preview matches the volume that gets segmented.
            z_real, aviso = geometria_de_la_serie(list(file_names))
            if z_real is not None:
                meta["spacing_z"] = z_real
            meta["geometry_warning"] = aviso
            results.append({"series_uid": sid, "n_files": len(file_names), **meta})
        except Exception as exc:
            logger.warning("Metadata read failed for series %s: %s", sid, exc)

    # Fallback: no GDCM series IDs but .dcm files exist
    if not results:
        dcm_files = sorted(dicom_dir.glob("*.dcm"))
        if dcm_files:
            try:
                meta = _extract_metadata(dcm_files[0], len(dcm_files))
                z_real = _z_spacing_from_positions([str(p) for p in dcm_files])
                if z_real is not None:
                    meta["spacing_z"] = z_real
                results.append({"series_uid": "unknown", "n_files": len(dcm_files), **meta})
            except Exception as exc:
                logger.warning("Fallback metadata read failed: %s", exc)

    # Sort: real 3D volumes first (more slices = more useful for planning)
    results.sort(key=lambda r: int(r.get("n_slices", 0)), reverse=True)
    return results


def _series_file_names(series_uid: str, dicom_dir: Path) -> list[str]:
    """Ficheros de la serie en el orden en que SimpleITK apila los cortes.

    Compartido por load_series y direction_from_headers: la dirección derivada
    solo de cabeceras tiene que corresponder al mismo orden de cortes con que
    se construyó el volumen cacheado.
    """
    import SimpleITK as sitk

    reader = sitk.ImageSeriesReader()
    file_names: list[str] = []
    if not dicom_dir.is_dir():
        return file_names

    # Primary: resolve by exact UID
    if series_uid and series_uid != "unknown":
        file_names = list(reader.GetGDCMSeriesFileNames(str(dicom_dir), series_uid))

    # Fallback 1: first series found in directory
    if not file_names:
        all_ids = reader.GetGDCMSeriesIDs(str(dicom_dir))
        if all_ids:
            file_names = list(reader.GetGDCMSeriesFileNames(str(dicom_dir), all_ids[0]))
            logger.info("Falling back to first series found: %s", all_ids[0])

    # Fallback 2: all .dcm files in directory
    if not file_names:
        file_names = sorted(str(p) for p in dicom_dir.glob("*.dcm"))
        logger.info("Falling back to all .dcm files (%d)", len(file_names))

    return file_names


def load_series(series_uid: str, dicom_dir: Path) -> DicomLoadResult:
    """Load a DICOM series by Series Instance UID from *dicom_dir*.

    Uses SimpleITK ImageSeriesReader for robust multi-file sorting.
    Falls back to scanning all .dcm files if the UID cannot be resolved.

    Parameters
    ----------
    series_uid : DICOM Series Instance UID (from scan_series output)
    dicom_dir  : path to the session's dicom/ sub-directory

    Returns
    -------
    DicomLoadResult with the volume array and all metadata
    """
    import SimpleITK as sitk

    reader = sitk.ImageSeriesReader()
    file_names = _series_file_names(series_uid, dicom_dir)
    if not file_names:
        raise FileNotFoundError(
            f"No DICOM files found for series '{series_uid}' in {dicom_dir}"
        )

    # Single file → read directly with sitk.ReadImage so multi-frame files
    # (Enhanced XA / Enhanced CT-MR) load every frame as a 3-D volume.
    # ImageSeriesReader treats one file as one slice and would drop the frames.
    # Mirrors DICOMLoader._read_single_file in the desktop app.
    if len(file_names) == 1:
        logger.info("Single-file load (multi-frame aware): %s", file_names[0])
        image = sitk.ReadImage(file_names[0])
        return _image_to_result(image, Path(file_names[0]), series_uid)

    reader.SetFileNames(file_names)
    reader.MetaDataDictionaryArrayUpdateOn()
    reader.LoadPrivateTagsOn()
    image = reader.Execute()

    return _image_to_result(image, Path(file_names[0]), series_uid)


# ── Internal helpers ───────────────────────────────────────────────────────── #

def _image_to_result(
    image:      "sitk.Image",
    ref_file:   Path,
    series_uid: str,
) -> DicomLoadResult:
    """Convert a loaded SimpleITK image to DicomLoadResult."""
    import SimpleITK as sitk

    array = sitk.GetArrayFromImage(image).astype(np.float32)

    # Normalise dimensionality to 3-D (z, y, x)
    while array.ndim > 3 and array.shape[0] == 1:
        array = array[0]
    if array.ndim > 3:
        logger.warning("Volume has %d dims — taking first 3-D sub-volume", array.ndim)
        array = array[0]
    if array.ndim == 2:
        array = array[np.newaxis, ...]   # 2-D → 1 × y × x

    # Spacing: SimpleITK gives (sx, sy, sz) in mm
    raw_sp = image.GetSpacing()
    sx = float(raw_sp[0]) if len(raw_sp) > 0 else 1.0
    sy = float(raw_sp[1]) if len(raw_sp) > 1 else 1.0
    sz = float(raw_sp[2]) if len(raw_sp) > 2 else 1.0

    raw_or = image.GetOrigin()
    origin = (
        float(raw_or[0]) if len(raw_or) > 0 else 0.0,
        float(raw_or[1]) if len(raw_or) > 1 else 0.0,
        float(raw_or[2]) if len(raw_or) > 2 else 0.0,
    )

    meta = _extract_metadata(ref_file, array.shape[0])

    # Override pixel spacing from SimpleITK (more reliable after multi-file sort)
    meta["spacing_x"] = sx
    meta["spacing_y"] = sy
    meta["spacing_z"] = sz

    # Projection detection (desktop: slices < 10 OR sz > 4 × in-plane; la
    # proporción, solo fuera de TC y RM: ver proporcion_de_proyeccion)
    n_slices  = array.shape[0]
    in_plane  = min(sx, sy)
    is_proj   = n_slices < 10 or proporcion_de_proyeccion(str(meta.get("modality", "")), sz, in_plane)
    proj_warn = None
    if is_proj:
        if n_slices < 10:
            proj_warn = (
                f"Serie 2D o cuasi-2D ({n_slices} cortes). "
                "La segmentación 3D no es significativa."
            )
        else:
            proj_warn = (
                f"Espaciado Z ({cifra(sz, 2)} mm) >> espaciado en plano ({cifra(in_plane, 2)} mm). "
                "Probable proyección 2D — la segmentación 3D dará resultados incorrectos."
            )

    logger.info(
        "Loaded series %s: shape=%s spacing=(%.3f,%.3f,%.3f) modality=%s proj=%s",
        series_uid, array.shape, sz, sy, sx, meta["modality"], is_proj,
    )

    is_3d = image.GetDimension() == 3
    direction = tuple(float(v) for v in image.GetDirection()) if is_3d else (1, 0, 0, 0, 1, 0, 0, 0, 1)
    # orientation_known exige AMBAS cosas: que el DICOM traiga los tags Y que
    # SimpleITK haya leído una dirección 3D real de la imagen. Sin la segunda
    # condición, un DICOM 2D con ImageOrientationPatient publicaría la matriz
    # identidad (el fallback de arriba) como si fuera la orientación real.
    known = is_3d and _orientation_known(ref_file)

    return DicomLoadResult(
        volume=array,
        spacing=(sz, sy, sx),   # (z, y, x) matches volume axes
        origin=origin,
        modality=meta["modality"],
        series_uid=series_uid,
        series_description=meta["series_description"],
        patient_name=meta["patient_name"],
        patient_id=meta["patient_id"],
        study_date=meta["study_date"],
        window_center=meta["window_center"],
        window_width=meta["window_width"],
        n_slices=n_slices,
        is_projection=is_proj,
        projection_warning=proj_warn,
        direction=direction,
        orientation_known=known,
    )


def proporcion_de_proyeccion(modality: str, sz: float, in_plane: float) -> bool:
    """Paso entre cortes de más de 4 veces el píxel: en una angiografía es un
    cine o capturas (el paso es el de por defecto, 1 mm, con píxel de 0,2). En
    TC y RM es una pila de cortes gruesos —una angio-TC de 2 mm con píxel de
    0,39 se marcaba «proyección 2D»—: es un volumen, y lo que tiene de malo lo
    dice la calidad del estudio."""
    if str(modality).upper() in ("CT", "MR"):
        return False
    return in_plane > 0 and sz > 4.0 * in_plane


def _z_spacing_from_positions(file_names: "list[str]") -> "float | None":
    return geometria_de_la_serie(file_names)[0]


def aviso_de_geometria(proj: "list[float]", inclinacion_deg: float) -> "str | None":
    """Qué tiene de raro la pila de cortes (posiciones ya proyectadas sobre la
    normal y ordenadas). SimpleITK la monta igual con un corte ausente, dos
    posiciones repetidas o el gantry inclinado, y las medidas en z salen
    escaladas sin que nada lo diga."""
    import numpy as np
    if len(proj) < 3:
        return None
    d = np.diff(np.asarray(proj, dtype=float))
    avisos: list[str] = []
    repetidas = int(np.sum(d < 0.01))
    if repetidas:
        avisos.append(f"{repetidas} corte(s) con la posición repetida")
    utiles = d[d >= 0.01]
    if utiles.size:
        mediana = float(np.median(utiles))
        huecos = utiles[utiles > 1.5 * mediana]
        if huecos.size:
            avisos.append(f"falta(n) corte(s): hueco de {float(huecos.max()):.2f} mm donde lo normal es "
                          f"{mediana:.2f} mm")
        elif float(utiles.max() - utiles.min()) > 0.1 * mediana:
            avisos.append(f"espaciado irregular entre cortes ({float(utiles.min()):.2f} a "
                          f"{float(utiles.max()):.2f} mm)")
    if inclinacion_deg > 1.0:
        avisos.append(f"gantry inclinado {inclinacion_deg:.1f}°")
    if not avisos:
        return None
    return ("Geometría de la serie: " + "; ".join(avisos)
            + ". Las medidas a lo largo de los cortes pueden salir escaladas.")


def geometria_de_la_serie(file_names: "list[str]") -> "tuple[float | None, str | None]":
    """Real inter-slice spacing, computed the way SimpleITK does when it builds
    the volume: project every slice's ImagePositionPatient onto the slice normal,
    sort, and take the *average* spacing (span / (n − 1)).

    Reading SliceThickness from a single header (as the upload preview did) is
    misleading — for overlapped/gapped acquisitions the slice *thickness* differs
    from the slice *spacing* — and the first-pair delta is wrong for series whose
    file order is not spatial (rotational XA) or whose sampling is non-uniform
    (case 9 reports 0.36 mm thickness, 5.07 mm first-pair delta, 0.85 mm real).

    Reads only two DICOM tags per file (no pixel data). Bounded to keep upload
    latency low on very large series: above the cap we skip the correction and
    fall back to the header estimate.
    """
    import numpy as np
    import pydicom

    n = len(file_names)
    if n < 2 or n > 4000:
        return None, None

    positions: list["np.ndarray"] = []
    normal = None
    try:
        for fn in file_names:
            ds = pydicom.dcmread(
                fn, stop_before_pixels=True,
                specific_tags=["ImagePositionPatient", "ImageOrientationPatient"],
            )
            ipp = getattr(ds, "ImagePositionPatient", None)
            if ipp is None:
                return None, None
            positions.append(np.asarray([float(x) for x in ipp], dtype=float))
            if normal is None:
                iop = getattr(ds, "ImageOrientationPatient", None)
                if iop is not None and len(iop) >= 6:
                    row = np.asarray([float(x) for x in iop[:3]], dtype=float)
                    col = np.asarray([float(x) for x in iop[3:6]], dtype=float)
                    normal = np.cross(row, col)
    except Exception:
        return None, None

    if normal is None or float(np.linalg.norm(normal)) < 1e-6:
        return None, None
    normal = normal / float(np.linalg.norm(normal))
    orden = sorted(positions, key=lambda p: float(np.dot(p, normal)))
    proj = [float(np.dot(p, normal)) for p in orden]
    span = proj[-1] - proj[0]
    # Inclinación: el paso de un corte al siguiente no va por la normal.
    paso = orden[-1] - orden[0]
    inclinacion = 0.0
    if float(np.linalg.norm(paso)) > 1e-3:
        coseno = abs(float(np.dot(paso / np.linalg.norm(paso), normal)))
        inclinacion = float(np.degrees(np.arccos(min(1.0, coseno))))
    espaciado = span / (len(proj) - 1) if span > 1e-3 else None
    return espaciado, aviso_de_geometria(proj, inclinacion)


def direction_from_headers(dicom_dir: Path, series_id: str) -> "tuple[list[float] | None, bool]":
    """Dirección de la serie (9 floats, como sitk.Image.GetDirection) y si es
    conocida, leyendo solo cabeceras: sin cargar píxeles.

    Para cachés de volumen anteriores a la orientación, cuyo _volume_meta.json
    no la guardaba. Reproduce lo que haría load_series:
    - un único fichero 3-D (multi-frame): la dirección de ReadImageInformation;
    - una serie clásica: ImageOrientationPatient del primer fichero (cosenos de
      fila y columna) y, como tercer eje, su producto vectorial con el signo
      que va del primer al último fichero en el orden en que se apilan.
    Sin ficheros, sin etiquetas o con una imagen 2-D devuelve (None, False).
    """
    import pydicom
    import SimpleITK as sitk

    try:
        files = _series_file_names(series_id, dicom_dir)
    except Exception:  # noqa: BLE001 — la orientación es informativa
        return None, False
    if not files:
        return None, False
    ref = Path(files[0])
    if not _orientation_known(ref):
        return None, False

    if len(files) == 1:
        try:
            r = sitk.ImageFileReader()
            r.SetFileName(str(ref))
            r.ReadImageInformation()
        except Exception:  # noqa: BLE001
            return None, False
        if r.GetDimension() != 3:
            return None, False
        return [float(v) for v in r.GetDirection()], True

    try:
        first = pydicom.dcmread(str(ref), stop_before_pixels=True,
                                specific_tags=["ImageOrientationPatient", "ImagePositionPatient"])
        last = pydicom.dcmread(files[-1], stop_before_pixels=True,
                               specific_tags=["ImagePositionPatient"])
        iop = [float(x) for x in first.ImageOrientationPatient]
        p0 = np.asarray([float(x) for x in first.ImagePositionPatient], dtype=float)
        p1 = np.asarray([float(x) for x in last.ImagePositionPatient], dtype=float)
    except Exception:  # noqa: BLE001 — sin IOP/IPP legibles no se inventa nada
        return None, False
    if len(iop) < 6:
        return None, False
    row = np.asarray(iop[:3], dtype=float)
    col = np.asarray(iop[3:6], dtype=float)
    normal = np.cross(row, col)
    norm = float(np.linalg.norm(normal))
    if norm < 1e-6:
        return None, False
    normal /= norm
    if float(np.dot(p1 - p0, normal)) < 0:
        normal = -normal
    # Fila i de la matriz = componente i de cada eje (x=fila, y=columna, z=corte),
    # el mismo orden plano que sitk.Image.GetDirection().
    d = np.column_stack([row, col, normal])
    return [float(v) for v in d.reshape(-1)], True


def _orientation_known(ref_file: Path) -> bool:
    """Whether the file carries any patient-orientation tag."""
    try:
        import pydicom
        ds = pydicom.dcmread(str(ref_file), stop_before_pixels=True)
    except Exception:  # noqa: BLE001 — la orientación es informativa
        return False
    if ds.get("ImageOrientationPatient") is not None:
        return True
    for seq_name in ("SharedFunctionalGroupsSequence", "PerFrameFunctionalGroupsSequence"):
        seq = ds.get(seq_name)
        if seq:
            for item in seq[:1]:
                if item.get("PlaneOrientationSequence") is not None:
                    return True
    return False


def _first(read, *tags: str) -> str:
    """El primer valor no vacío de *tags* (orden de preferencia)."""
    for tag in tags:
        v = read(tag)
        if v:
            return v
    return ""


def _iso_date(raw: str) -> str:
    """DICOM DA «YYYYMMDD» → «YYYY-MM-DD»; vacío si no es una fecha.

    F1-127: dos adquisiciones del mismo protocolo solo se distinguen por la
    fecha y la hora; en crudo («20260714») nadie las lee de un vistazo."""
    d = raw.strip().replace("-", "").replace(".", "")
    if len(d) >= 8 and d[:8].isdigit():
        return f"{d[:4]}-{d[4:6]}-{d[6:8]}"
    return ""


def _iso_time(raw: str) -> str:
    """DICOM TM «HHMMSS.frac» → «HH:MM»; vacío si no es una hora."""
    t = raw.strip().replace(":", "")
    if len(t) >= 4 and t[:4].isdigit():
        return f"{t[:2]}:{t[2:4]}"
    return ""


def _extract_metadata(dcm_path: Path, n_slices: int) -> dict:
    """Read DICOM tags from *dcm_path* using pydicom.

    Handles both classic DICOM (top-level spacing tags) and Enhanced multi-frame
    formats (spacing inside SharedFunctionalGroupsSequence).
    """
    import pydicom

    _defaults = dict(
        patient_name="",
        patient_id="",
        study_date="",
        study_description="",
        series_description="",
        acquisition_date="",
        acquisition_time="",
        modality="CT",
        spacing_x=1.0,
        spacing_y=1.0,
        spacing_z=1.0,
        window_center=40.0,
        window_width=400.0,
        n_slices=n_slices,
    )

    try:
        ds = pydicom.dcmread(str(dcm_path), stop_before_pixels=True)
    except Exception as exc:
        logger.warning("pydicom read failed %s: %s", dcm_path, exc)
        return _defaults

    def _str(tag: str, default: str = "") -> str:
        try:
            v = getattr(ds, tag, None)
            return str(v).strip() if v is not None else default
        except Exception:
            return default

    def _float(tag: str, default: float = 0.0) -> float:
        try:
            v = getattr(ds, tag, None)
            if v is None:
                return default
            if hasattr(v, "__iter__") and not isinstance(v, str):
                return float(v[0])
            return float(v)
        except Exception:
            return default

    # ── Pixel spacing & slice thickness ───────────────────────────────────── #
    raw_ps = getattr(ds, "PixelSpacing", None)
    raw_st = getattr(ds, "SliceThickness", None)

    sy, sx = 1.0, 1.0
    sz     = 1.0

    if raw_ps is not None:
        try:
            sy, sx = float(raw_ps[0]), float(raw_ps[1])
        except (TypeError, ValueError, IndexError):
            pass          # etiqueta ausente o mal formada: se queda el valor por defecto

    if raw_st is not None:
        try:
            sz = float(raw_st)
        except (TypeError, ValueError, IndexError):
            pass          # etiqueta ausente o mal formada: se queda el valor por defecto

    # SpacingBetweenSlices is the inter-slice *distance* (what we want for z),
    # whereas SliceThickness is the slice *thickness* — they differ on overlapped
    # or gapped acquisitions. Prefer it when present. For multi-file series this
    # is later overridden by the exact ImagePositionPatient delta in scan_series;
    # this mainly helps single-file multi-frame studies with no position deltas.
    raw_sbs = getattr(ds, "SpacingBetweenSlices", None)
    if raw_sbs is not None:
        try:
            sz = float(raw_sbs)
        except (TypeError, ValueError, IndexError):
            pass          # etiqueta ausente o mal formada: se queda el valor por defecto

    # Enhanced multi-frame fallback (Enhanced XA, Enhanced CT/MR)
    if raw_ps is None or raw_st is None or raw_sbs is None:
        try:
            pms = ds.SharedFunctionalGroupsSequence[0].PixelMeasuresSequence[0]
            if raw_ps is None:
                ps2 = getattr(pms, "PixelSpacing", None)
                if ps2 is not None:
                    sy, sx = float(ps2[0]), float(ps2[1])
            # Prefer SpacingBetweenSlices, then SliceThickness, from the
            # per-frame measures for enhanced multi-frame objects.
            sbs2 = getattr(pms, "SpacingBetweenSlices", None)
            st2  = getattr(pms, "SliceThickness", None)
            if sbs2 is not None:
                sz = float(sbs2)
            elif raw_st is None and st2 is not None:
                sz = float(st2)
        except Exception:  # noqa: BLE001 — pydicom falla de muchas formas con secuencias rotas
            pass          # se queda el espaciado ya leído de las etiquetas raíz

    # Multi-frame files (Enhanced XA/CT/MR): one .dcm holds the whole volume.
    # The real slice count is NumberOfFrames, not the file count — the desktop
    # app gets this for free by loading pixels (volume.shape[0]); here we only
    # read headers, so honour the tag explicitly.
    try:
        n_frames = int(getattr(ds, "NumberOfFrames", 1) or 1)
    except Exception:
        n_frames = 1
    if n_frames > 1:
        n_slices = max(n_slices, n_frames) if n_slices > 1 else n_frames

    # Para la calidad del estudio (services.calidad_estudio): el grosor de
    # corte aparte del paso, y lo que dice qué clase de imagen es y de qué equipo.
    grosor = 0.0
    for fuente in (raw_st, None):
        try:
            if fuente is None:
                fuente = ds.SharedFunctionalGroupsSequence[0].PixelMeasuresSequence[0].SliceThickness
            grosor = float(fuente)
            break
        except Exception:  # noqa: BLE001 — etiqueta ausente o secuencia rota
            continue

    def _multi(tag: str) -> str:
        """Un valor múltiple de DICOM («ORIGINAL\\PRIMARY\\AXIAL») como texto."""
        try:
            v = getattr(ds, tag, None)
        except Exception:  # noqa: BLE001
            return ""
        if v is None:
            return ""
        if hasattr(v, "__iter__") and not isinstance(v, (str, bytes)):
            return "\\".join(str(x).strip() for x in v)
        return str(v).strip()

    return dict(
        patient_name=       _str("PatientName"),
        patient_id=         _str("PatientID"),
        study_date=         _str("StudyDate"),
        study_description=  _str("StudyDescription"),
        series_description= _str("SeriesDescription"),
        acquisition_date=   _iso_date(_first(_str, "AcquisitionDate", "SeriesDate", "ContentDate", "StudyDate")),
        acquisition_time=   _iso_time(_first(_str, "AcquisitionTime", "SeriesTime", "ContentTime")),
        modality=           _str("Modality", "CT"),
        spacing_x=          sx,
        spacing_y=          sy,
        spacing_z=          sz,
        window_center=      _float("WindowCenter", 40.0),
        window_width=       _float("WindowWidth", 400.0),
        n_slices=           n_slices,
        slice_thickness=    grosor,
        image_type=         _multi("ImageType"),
        sop_class_uid=      _str("SOPClassUID"),
        convolution_kernel= _multi("ConvolutionKernel"),
        magnetic_field_strength=_float("MagneticFieldStrength", 0.0),
        manufacturer=       _str("Manufacturer"),
        model=              _str("ManufacturerModelName"),
    )
