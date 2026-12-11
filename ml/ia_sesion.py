"""Corre el detector de aneurismas sobre una serie DICOM, para el servidor (`backend/services/ia_deteccion.py`).

    python -I -X utf8 -u ml/ia_sesion.py --dicom CARPETA --modelo CARPETA --salida RESULTADO.json --serie UID

Es un lanzador: lo que lee, predice y saca los candidatos es `detector_ia_zenodo.py`.
Mientras predice escribe una línea por bloque en la salida, `{"hecho": 12, "total": 150}`,
y al final deja en `--salida` el resultado de la serie (candidatos en LPS, mm).

Acaba con 3 si no pudo leer la serie y con 4 si faltó memoria: el servidor lo dice así.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import traceback
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

# Con `-I` Python no mira la carpeta del programa.
sys.path.insert(0, str(Path(__file__).resolve().parent))

import detector_ia_zenodo as detector

PLIEGUE = 1
MODELO = f"nnU-Net ResEnc M · pliegue {PLIEGUE}"
NO_SE_LEE, SIN_MEMORIA = 3, 4
#: GB libres por debajo de los que se para: los mismos que al medir los estudios de Zenodo.
MEMORIA_MINIMA_GB = 1.5


def _hilos() -> int:
    import psutil

    return psutil.cpu_count(logical=False) or 4


def decir_avance(predictor) -> None:
    """Una línea por bloque. El total se sabe al trocear el volumen, justo antes del primero."""
    trocear, predecir = predictor._internal_get_sliding_window_slicers, predictor._internal_maybe_mirror_and_predict
    cuenta = {"hecho": 0, "total": 0}

    def decir() -> None:
        print(json.dumps(cuenta), flush=True)

    def trocear_y_decir(*args, **kw):
        bloques = trocear(*args, **kw)
        cuenta["total"] = len(bloques)
        decir()
        return bloques

    def predecir_y_decir(*args, **kw):
        y = predecir(*args, **kw)
        cuenta["hecho"] += 1
        decir()
        return y

    predictor._internal_get_sliding_window_slicers = trocear_y_decir
    predictor._internal_maybe_mirror_and_predict = predecir_y_decir


def resultado(serie: str, marcas: list[dict], segundos: float) -> dict:
    """El resultado como lo guarda el servidor: de más a menos confianza y, a igualdad, de mayor a menor."""
    candidatos = [{"lps_mm": [m["x_mm"], m["y_mm"], m["z_mm"]], "volumen_mm3": m["volumen_mm3"],
                   "confianza": m["prob_max"]} for m in marcas]
    candidatos.sort(key=lambda c: (-c["confianza"], -c["volumen_mm3"]))
    return {"version": 1, "series_uid": serie, "modelo": MODELO,
            "calculado_el": datetime.now().isoformat(timespec="seconds"), "segundos": round(segundos, 1),
            "candidatos": candidatos}


def _es_de_memoria(e: Exception) -> bool:
    # torch no tiene un error propio para esto: es un RuntimeError que lo dice en el texto.
    return isinstance(e, (MemoryError, detector.MemoriaAgotada)) or "not enough memory" in str(e)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dicom", type=Path, required=True, help="carpeta de los .dcm; puede traer varias series")
    ap.add_argument("--modelo", type=Path, required=True)
    ap.add_argument("--salida", type=Path, required=True)
    ap.add_argument("--serie", required=True, help="SeriesInstanceUID de la serie que se lee")
    args = ap.parse_args(argv)

    t = time.perf_counter()
    try:
        img, _ = detector.leer_estudio(args.dicom, args.serie)
    except Exception as e:
        traceback.print_exc()
        return SIN_MEMORIA if _es_de_memoria(e) else NO_SE_LEE
    try:
        detector.sin_dormir_ni_estorbar()
        # `medir` apaga la barra de progreso de nnU-Net: aquí el avance son las líneas.
        predictor, _ = detector.cargar(SimpleNamespace(
            modelo=args.modelo, hilos=_hilos(), espejo=False, pliegue=PLIEGUE,
            memoria_minima=MEMORIA_MINIMA_GB, medir=True))
        decir_avance(predictor)
        dif = detector.predecir(predictor, img)
        datos = resultado(args.serie, detector.candidatos(dif, img), time.perf_counter() - t)
    except Exception as e:
        traceback.print_exc()
        return SIN_MEMORIA if _es_de_memoria(e) else 1
    temporal = args.salida.with_name(args.salida.name + ".tmp")
    temporal.write_text(json.dumps(datos, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    os.replace(temporal, args.salida)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
