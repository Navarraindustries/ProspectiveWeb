"""Corre nuestro detector nnU-Net de aneurismas sobre estudios DICOM de Zenodo y saca sus candidatos.

    python ml/detector_ia_zenodo.py --estudios "Archivos DICOM/Studies" --modelo CARPETA_DEL_ENTRENADOR
        --salida CARPETA [--anotaciones "Archivos DICOM/Annotations"] [--ids 001 002] [--medir]
        [--resumen] [--espejo] [--hilos N]

`--modelo` es la carpeta que contiene `fold_N/checkpoint_final.pth`, `plans.json` y
`dataset.json`. Los pesos no van en git: están entrenados con RSNA (uso no comercial) y
solo sirven para investigación.

Cada estudio se prepara igual que los de entrenamiento (`ml/rsna_a_nnunet.py`): HU en
int16 entre -1024 y 3071, orientación LPS y recorte a la cabeza (180 mm desde el vértex
y la caja del cuerpo en el plano). nnU-Net remuestrea y normaliza por su cuenta.

En `--salida` quedan:

    candidatos.csv   una fila por candidato (componente conexa con probabilidad > 0,5): centro en
                     coordenadas del paciente (LPS, mm), volumen y probabilidad máxima. Un estudio
                     sin candidatos deja una fila con `cand` = 0, para saber que se hizo.
    mapas/<id>.npz   los vóxeles con probabilidad > 0,05: permiten probar otros umbrales y
                     filtros sin volver a predecir.
    fallos.csv       los estudios que no se pudieron leer o predecir, y por qué.
    resumen.json     con `--anotaciones`: lesiones encontradas y falsas alarmas.

Volver a lanzarlo continúa donde se quedó. Los estudios van en un orden barajado fijo, así
lo hecho hasta un momento dado es una muestra de todos y no solo los primeros números.

`--medir` predice unos pocos bloques del primer estudio y dice cuánto tardarán todos.

Con nnU-Net la salida es el máximo de dos mapas (fondo y aneurisma) remuestreados con
interpolación lineal. Aquí se remuestrea solo su diferencia: el signo da la misma
segmentación, la sigmoide da la probabilidad y cuesta la mitad de memoria.

Sin `--espejo` la predicción no promedia las 8 versiones reflejadas del volumen (es
unas 8 veces más rápida); la validación del entrenamiento sí las promediaba.
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import random
import sys
import time
from pathlib import Path

import numpy as np

AQUI = Path(__file__).resolve().parent
sys.path.insert(0, str(AQUI))

ALTO_MM = 180.0
HU_MIN, HU_MAX = -1024, 3071
PROB_MAPA = 0.05  # lo que se guarda en mapas/
MAX_VOXELES_MAPA = 5_000_000
CAMPOS = ["estudio", "cand", "x_mm", "y_mm", "z_mm", "volumen_mm3", "prob_max",
          "cortes", "forma_zyx", "espaciado_xyz", "segundos", "memoria_pico_mb"]
FILTROS_MM3 = (0, 50, 100)


class MemoriaAgotada(RuntimeError):
    pass


class MedidaHecha(Exception):
    pass


# ── Leer y predecir ──────────────────────────────────────────────────────────

def leer_estudio(carpeta: Path, serie: str | None = None):
    """Volumen DICOM → imagen SimpleITK en HU (int16), LPS, recortada a la cabeza.

    Sin `serie`, la de más cortes de la carpeta."""
    import SimpleITK as sitk
    from rsna_a_nnunet import recorte_cabeza

    lector = sitk.ImageSeriesReader()
    series = lector.GetGDCMSeriesIDs(str(carpeta))
    if not series:
        raise ValueError(f"sin serie DICOM en {carpeta}")
    if serie is not None:
        if serie not in series:
            raise ValueError("la serie pedida no está en la carpeta")
        series = (serie,)
    nombres = max((lector.GetGDCMSeriesFileNames(str(carpeta), s) for s in series), key=len)
    lector.SetFileNames(nombres)
    img = lector.Execute()  # aplica RescaleSlope/Intercept: ya en HU
    img = sitk.DICOMOrient(img, "LPS")
    arr = np.clip(sitk.GetArrayFromImage(img), HU_MIN, HU_MAX).astype(np.int16)
    z0, z1, y0, y1, x0, x1 = recorte_cabeza(arr, img.GetSpacing(), ALTO_MM)
    recorte = sitk.GetImageFromArray(arr[z0:z1, y0:y1, x0:x1])
    recorte.SetSpacing(img.GetSpacing())
    recorte.SetDirection(img.GetDirection())
    recorte.SetOrigin(img.TransformIndexToPhysicalPoint((int(x0), int(y0), int(z0))))
    return recorte, len(nombres)


def preparar(predictor, arr: np.ndarray, espaciado_zyx: list[float]):
    """El preprocesado de nnU-Net (el de `predict_single_npy_array`): tensor y propiedades."""
    from nnunetv2.inference.data_iterators import PreprocessAdapterFromNpy

    ppa = PreprocessAdapterFromNpy([arr], [None], [{"spacing": espaciado_zyx}], [None], predictor.plans_manager,
                                   predictor.dataset_json, predictor.configuration_manager,
                                   num_threads_in_multithreaded=1, verbose=False)
    caso = next(ppa)
    return caso["data"], caso["data_properties"]


def al_original(diferencia: np.ndarray, props: dict, predictor) -> np.ndarray:
    """Diferencia de logits (aneurisma − fondo) de la rejilla de nnU-Net → la del recorte de entrada."""
    cm, pm = predictor.configuration_manager, predictor.plans_manager
    if list(pm.transpose_forward) != [0, 1, 2]:
        raise NotImplementedError("el modelo transpone los ejes y aquí no se deshace")
    dif = np.asarray(cm.resampling_fn_probabilities(diferencia[None].astype(np.float32),
                                                    props["shape_after_cropping_and_before_resampling"],
                                                    cm.spacing, props["spacing"]), dtype=np.float32)[0]
    entero = np.full(props["shape_before_cropping"], -50.0, dtype=np.float32)
    entero[tuple(slice(a, b) for a, b in props["bbox_used_for_cropping"])] = dif
    return entero


def predecir(predictor, img) -> np.ndarray:
    """Diferencia de logits por vóxel del recorte; > 0 es aneurisma."""
    import SimpleITK as sitk

    arr = sitk.GetArrayFromImage(img).astype(np.float32)[None]
    sx, sy, sz = img.GetSpacing()
    datos, props = preparar(predictor, arr, [sz, sy, sx])
    del arr
    logits = predictor.predict_logits_from_preprocessed_data(datos).float().numpy()
    dif = logits[1] - logits[0]
    del logits, datos
    return al_original(dif, props, predictor)


def sigmoide(x):
    return 1.0 / (1.0 + np.exp(-np.asarray(x, dtype=np.float64)))


def candidatos(dif: np.ndarray, img) -> list[dict]:
    """Componentes conexas de `dif > 0` → centro LPS (mm), volumen (mm³) y probabilidad máxima."""
    from scipy import ndimage

    etiquetas, n = ndimage.label(dif > 0)
    if n == 0:
        return []
    vox_mm3 = float(np.prod(img.GetSpacing()))
    zyx = np.nonzero(etiquetas)
    de = etiquetas[zyx] - 1
    cuentas = np.bincount(de, minlength=n)
    centros = np.stack([np.bincount(de, weights=eje, minlength=n) / cuentas for eje in zyx], axis=1)
    maximos = np.full(n, -np.inf)
    np.maximum.at(maximos, de, dif[zyx])
    salida = []
    for (cz, cy, cx), c, m in zip(centros, cuentas, maximos):
        x, y, z = img.TransformContinuousIndexToPhysicalPoint((float(cx), float(cy), float(cz)))
        salida.append({"x_mm": round(x, 3), "y_mm": round(y, 3), "z_mm": round(z, 3),
                       "volumen_mm3": round(float(c) * vox_mm3, 2), "prob_max": round(float(sigmoide(m)), 4)})
    salida.sort(key=lambda d: -d["volumen_mm3"])
    return salida


def guardar_mapa(ruta: Path, dif: np.ndarray, img) -> None:
    p = PROB_MAPA
    mascara = dif > np.log(p / (1 - p))
    while mascara.sum() > MAX_VOXELES_MAPA:
        p += 0.1
        mascara = dif > np.log(p / (1 - p))
    ruta.parent.mkdir(parents=True, exist_ok=True)
    temporal = ruta.with_suffix(".tmp.npz")
    np.savez_compressed(temporal, zyx=np.argwhere(mascara).astype(np.uint16),
                        prob=sigmoide(dif[mascara]).astype(np.float16), umbral=p, forma=dif.shape,
                        espaciado=img.GetSpacing(), origen=img.GetOrigin(), direccion=img.GetDirection())
    temporal.replace(ruta)


# ── Vigilar el equipo ────────────────────────────────────────────────────────

def memoria_pico_mb() -> float:
    import psutil

    info = psutil.Process().memory_info()
    return getattr(info, "peak_wset", info.rss) / 2**20


def vigilar(predictor, minimo_gb: float) -> dict:
    """Antes de cada bloque comprueba la memoria libre. Con `estado["medir"]` = N, para a los N bloques."""
    import psutil

    original = predictor._internal_maybe_mirror_and_predict
    estado = {"minimo_gb": float("inf"), "medir": 0, "tiempos": []}

    def con_vigilancia(x):
        libre = psutil.virtual_memory().available / 2**30
        estado["minimo_gb"] = min(estado["minimo_gb"], libre)
        if libre < minimo_gb:
            raise MemoriaAgotada(f"quedan {libre:.1f} GB de memoria libres (mínimo {minimo_gb} GB)")
        t = time.perf_counter()
        y = original(x)
        estado["tiempos"].append(time.perf_counter() - t)
        if estado["medir"] and len(estado["tiempos"]) >= estado["medir"]:
            raise MedidaHecha
        return y

    predictor._internal_maybe_mirror_and_predict = con_vigilancia
    return estado


def sin_dormir_ni_estorbar() -> None:
    """Que Windows no se suspenda mientras corre, y que el equipo se pueda seguir usando."""
    if sys.platform != "win32":
        return
    import ctypes

    import psutil

    ES_CONTINUOUS, ES_SYSTEM_REQUIRED = 0x80000000, 0x00000001
    ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)
    psutil.Process().nice(psutil.BELOW_NORMAL_PRIORITY_CLASS)


def duracion(segundos: float) -> str:
    h = segundos / 3600
    if h < 1:
        return f"{segundos / 60:.0f} min"
    return f"{h:.1f} h" if h < 36 else f"{h / 24:.1f} días"


# ── Resumen ──────────────────────────────────────────────────────────────────

def lesiones_de(estudio: str, anotaciones: Path) -> list[tuple[str, np.ndarray, float]]:
    from referencia_dkfz import centro_stl

    rutas = sorted(anotaciones.glob(f"an_{estudio}.stl")) + sorted(anotaciones.glob(f"an_{estudio}_*.stl"))
    return [(r.stem, *centro_stl(r)) for r in rutas]


def resumir(filas: list[dict], anotaciones: Path) -> dict:
    """Lesiones encontradas y falsas alarmas, con la regla del banco geométrico y varios cortes de tamaño."""
    por_estudio: dict[str, list[dict]] = {}
    for f in filas:
        cs = por_estudio.setdefault(f["estudio"], [])
        if int(f["cand"]) > 0:
            cs.append(f)
    lesiones = {e: lesiones_de(e, anotaciones) for e in por_estudio}
    sanos = [e for e, ls in lesiones.items() if not ls]
    out = {"estudios": len(por_estudio), "con_aneurisma": len(por_estudio) - len(sanos), "sanos": len(sanos),
           "lesiones": sum(map(len, lesiones.values())),
           "regla": "acierto si el centro del candidato queda a ≤ máx(5 mm, radio de la lesión + 2 mm) del centro",
           "por_filtro_mm3": {}}
    for minimo in FILTROS_MM3:
        halladas = falsas = limpios = falsas_sanos = 0
        for e, cs in por_estudio.items():
            puntos = [np.array([float(c["x_mm"]), float(c["y_mm"]), float(c["z_mm"])])
                      for c in cs if float(c["volumen_mm3"]) >= minimo]
            toca = [[np.linalg.norm(p - c) <= max(5.0, r + 2.0) for _, c, r in lesiones[e]] for p in puntos]
            halladas += sum(any(t[j] for t in toca) for j in range(len(lesiones[e])))
            n_falsas = sum(not any(t) for t in toca)
            falsas += n_falsas
            if not lesiones[e]:
                falsas_sanos += n_falsas
                limpios += n_falsas == 0
        out["por_filtro_mm3"][str(minimo)] = {
            "lesiones_halladas": halladas,
            "sensibilidad": round(halladas / out["lesiones"], 3) if out["lesiones"] else None,
            "falsas_por_estudio": round(falsas / len(por_estudio), 2) if por_estudio else None,
            "falsas_por_sano": round(falsas_sanos / len(sanos), 2) if sanos else None,
            "sanos_sin_marcas": limpios}
    return out


def mostrar_resumen(salida: Path, anotaciones: Path) -> None:
    with (salida / "candidatos.csv").open(newline="", encoding="utf-8") as f:
        r = resumir(list(csv.DictReader(f)), anotaciones)
    (salida / "resumen.json").write_text(json.dumps(r, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\nEstudios hechos: {r['estudios']} ({r['con_aneurisma']} con aneurisma, {r['sanos']} sanos). "
          f"Lesiones: {r['lesiones']}")
    for minimo, d in r["por_filtro_mm3"].items():
        nombre = "todas las marcas" if minimo == "0" else f"marcas de {minimo} mm3 o más"
        print(f"  {nombre}: {d['lesiones_halladas']} lesiones encontradas, {d['falsas_por_estudio']} falsas por "
              f"estudio, {d['sanos_sin_marcas']} sanos sin ninguna marca", flush=True)


# ── Programa ─────────────────────────────────────────────────────────────────

def cargar(args):
    for var in ("nnUNet_raw", "nnUNet_preprocessed", "nnUNet_results"):
        os.environ.setdefault(var, str(args.modelo))
    os.environ.setdefault("nnUNet_def_n_proc", str(args.hilos))  # nnU-Net limita a esto los hilos de torch
    import torch
    from nnunetv2.inference.predict_from_raw_data import nnUNetPredictor

    torch.set_num_threads(args.hilos)
    predictor = nnUNetPredictor(tile_step_size=0.5, use_gaussian=True, use_mirroring=args.espejo,
                                perform_everything_on_device=False, device=torch.device("cpu"),
                                verbose=False, allow_tqdm=not args.medir)
    predictor.initialize_from_trained_model_folder(str(args.modelo), (args.pliegue,),
                                                   checkpoint_name="checkpoint_final.pth")
    return predictor, vigilar(predictor, args.memoria_minima)


def medir(predictor, estado, carpeta: Path, n_estudios: int, hilos: int) -> float:
    """Segundos previstos por estudio, a partir de unos pocos bloques del primero."""
    t = time.perf_counter()
    img, _ = leer_estudio(carpeta)
    import SimpleITK as sitk

    arr = sitk.GetArrayFromImage(img).astype(np.float32)[None]
    sx, sy, sz = img.GetSpacing()
    datos, _ = preparar(predictor, arr, [sz, sy, sx])
    fuera = time.perf_counter() - t
    bloques = len(predictor._internal_get_sliding_window_slicers(
        [max(a, b) for a, b in zip(datos.shape[1:], predictor.configuration_manager.patch_size)]))
    estado["medir"] = 8
    try:
        predictor.predict_logits_from_preprocessed_data(datos)
    except MedidaHecha:
        pass
    por_bloque = float(np.median(estado["tiempos"][2:]))
    total = fuera * 2 + por_bloque * bloques  # leer y preparar; deshacer el remuestreo cuesta otro tanto
    print(f"\nEste equipo: {por_bloque:.1f} s por bloque con {hilos} hilos, {bloques} bloques por estudio.\n"
          f"Un estudio: unos {total / 60:.0f} min.   Los {n_estudios}: unos {duracion(total * n_estudios)}.\n"
          f"Memoria libre mínima durante la prueba: {estado['minimo_gb']:.1f} GB.", flush=True)
    return total


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--estudios", type=Path, help="carpeta con una subcarpeta de .dcm por estudio")
    ap.add_argument("--ids", nargs="+", help="por defecto, todos")
    ap.add_argument("--modelo", type=Path)
    ap.add_argument("--pliegue", type=int, default=1)
    ap.add_argument("--salida", type=Path, required=True)
    ap.add_argument("--anotaciones", type=Path, help="carpeta con an_<id>[_n].stl")
    ap.add_argument("--espejo", action="store_true", help="promediar las versiones reflejadas (más lento)")
    ap.add_argument("--hilos", type=int, help="por defecto, los núcleos físicos")
    ap.add_argument("--memoria-minima", type=float, default=1.5, help="GB libres por debajo de los que se para")
    ap.add_argument("--medir", action="store_true", help="solo estimar cuánto tardará")
    ap.add_argument("--resumen", action="store_true", help="solo rehacer el resumen de lo ya hecho")
    args = ap.parse_args(argv)

    args.salida.mkdir(parents=True, exist_ok=True)
    if args.resumen:
        mostrar_resumen(args.salida, args.anotaciones)
        return 0

    import psutil

    args.hilos = args.hilos or psutil.cpu_count(logical=False) or 4
    ids = args.ids or sorted(d.name for d in args.estudios.iterdir() if d.is_dir())
    if not args.ids:
        random.Random(7).shuffle(ids)
    sin_dormir_ni_estorbar()
    print("Cargando el modelo...", flush=True)
    predictor, estado = cargar(args)
    if args.medir:
        medir(predictor, estado, args.estudios / ids[0], len(ids), args.hilos)
        return 0

    ruta = args.salida / "candidatos.csv"
    hechos: set[str] = set()
    if ruta.exists():
        with ruta.open(newline="", encoding="utf-8") as f:
            hechos = {r["estudio"] for r in csv.DictReader(f)}
    pendientes = [e for e in ids if e not in hechos]
    print(f"{len(ids)} estudios: {len(ids) - len(pendientes)} ya hechos, {len(pendientes)} pendientes. "
          f"{args.hilos} hilos.", flush=True)
    tiempos, fallos = [], 0
    with ruta.open("a", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=CAMPOS)
        if not hechos:
            w.writeheader()
            f.flush()
        for k, estudio in enumerate(pendientes, 1):
            t = time.perf_counter()
            print(f"\n[{k}/{len(pendientes)}] Estudio {estudio}  ({time.strftime('%d-%m %H:%M')})", flush=True)
            try:
                img, n_cortes = leer_estudio(args.estudios / estudio)
                dif = predecir(predictor, img)
                cands = candidatos(dif, img)
                guardar_mapa(args.salida / "mapas" / f"{estudio}.npz", dif, img)
                forma = dif.shape
                del dif
            except MemoriaAgotada as e:
                print(f"\nParado: {e}. Cierra programas y vuelve a lanzarlo: sigue desde este estudio.", flush=True)
                return 2
            except Exception as e:  # un estudio malo no para los demás
                fallos += 1
                print(f"  FALLÓ: {type(e).__name__}: {e}", flush=True)
                with (args.salida / "fallos.csv").open("a", newline="", encoding="utf-8") as g:
                    csv.writer(g).writerow([time.strftime("%Y-%m-%d %H:%M"), estudio, type(e).__name__, e])
                continue
            segundos = time.perf_counter() - t
            tiempos.append(segundos)
            comun = {"estudio": estudio, "cortes": n_cortes, "forma_zyx": "x".join(map(str, forma)),
                     "espaciado_xyz": "x".join(f"{s:.3f}" for s in img.GetSpacing()),
                     "segundos": round(segundos, 1), "memoria_pico_mb": round(memoria_pico_mb())}
            w.writerows([{**comun, "cand": i, **c} for i, c in enumerate(cands, 1)] or [{**comun, "cand": 0}])
            f.flush()
            queda = float(np.mean(tiempos)) * (len(pendientes) - k)
            print(f"  {len(cands)} candidatos en {segundos / 60:.1f} min. Quedan {len(pendientes) - k} estudios, "
                  f"unos {duracion(queda)}. (memoria: pico {comun['memoria_pico_mb'] / 1024:.1f} GB)", flush=True)
    print(f"\nTERMINADO. {len(tiempos)} estudios hechos ahora, {fallos} fallidos.", flush=True)
    if args.anotaciones:
        mostrar_resumen(args.salida, args.anotaciones)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
