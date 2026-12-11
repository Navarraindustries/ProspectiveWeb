"""Pasa a la aplicación lo que la IA encontró en los estudios de Zenodo.

    python scripts/importar_ia_zenodo.py --csv CARPETA/candidatos.csv --estudios "../Archivos DICOM/Studies"
        [--salida CARPETA]

El CSV es el de `ml/detector_ia_zenodo.py`, que corre fuera de la aplicación y
tarda días. Aquí se busca la serie DICOM de cada estudio (la de más cortes, la
que leyó el detector) y se escribe un resultado por serie en la carpeta de la
IA (`PROSPECTIVE_IA_RESULTADOS`): al abrir ese estudio en la aplicación ya sale.

Se puede lanzar cuantas veces haga falta, también con el CSV a medias: lo que ya
está igual no se toca. Acaba con 1 si algún estudio no se pudo importar.
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from services.ia_deteccion import MODELO, VERSION, carpeta_resultados, guardar_resultado  # noqa: E402


def serie_del_estudio(carpeta: Path) -> str:
    """El SeriesInstanceUID de la serie con más cortes."""
    import SimpleITK as sitk

    if not carpeta.is_dir():
        raise ValueError("no está su carpeta de DICOM")
    lector = sitk.ImageSeriesReader()
    series = lector.GetGDCMSeriesIDs(str(carpeta))
    if not series:
        raise ValueError("su carpeta no tiene ninguna serie DICOM")
    return max(series, key=lambda s: len(lector.GetGDCMSeriesFileNames(str(carpeta), s)))


def fecha_del_calculo(ruta_csv: Path, estudio: str) -> str:
    """Cuándo se calculó: la del mapa que el detector guarda al acabar cada estudio o, si no está, la del CSV."""
    mapa = ruta_csv.parent / "mapas" / f"{estudio}.npz"
    return datetime.fromtimestamp((mapa if mapa.is_file() else ruta_csv).stat().st_mtime).isoformat(timespec="seconds")


def resultado_de(serie: str, filas: list[dict], calculado_el: str) -> dict:
    """Las filas de un estudio como resultado guardado. `cand` = 0 es «hecho y sin candidatos»."""
    candidatos = [{"lps_mm": [float(f["x_mm"]), float(f["y_mm"]), float(f["z_mm"])],
                   "volumen_mm3": float(f["volumen_mm3"]), "confianza": float(f["prob_max"])}
                  for f in filas if int(f["cand"]) > 0]
    candidatos.sort(key=lambda c: (-c["confianza"], -c["volumen_mm3"]))
    return {"version": VERSION, "series_uid": serie, "modelo": MODELO, "calculado_el": calculado_el,
            "segundos": float(filas[0]["segundos"]), "candidatos": candidatos}


def ya_esta(ruta: Path, datos: dict) -> bool:
    """El resultado guardado dice lo mismo, sin contar la fecha: la del CSV cambia con cada estudio nuevo."""
    try:
        guardado = json.loads(ruta.read_text(encoding="utf-8-sig"))
        return {**guardado, "calculado_el": ""} == {**datos, "calculado_el": ""}
    except (OSError, ValueError, TypeError):
        return False


def importar(ruta_csv: Path, estudios: Path, salida: Path) -> int:
    """Escribe los resultados que falten. Devuelve cuántos estudios no se pudieron importar."""
    por_estudio: dict[str, list[dict]] = {}
    with ruta_csv.open(newline="", encoding="utf-8-sig") as f:
        for fila in csv.DictReader(f):
            por_estudio.setdefault(fila["estudio"], []).append(fila)
    escritos = fallos = 0
    for estudio, filas in por_estudio.items():
        try:
            serie = serie_del_estudio(estudios / estudio)
            datos = resultado_de(serie, filas, fecha_del_calculo(ruta_csv, estudio))
            if ya_esta(salida / f"{serie}.json", datos):
                print(f"{estudio}: ya estaba")
                continue
            guardar_resultado(salida, serie, datos)
        # TypeError: la última fila a medio escribir, si el detector sigue corriendo.
        except (ValueError, TypeError) as e:
            fallos += 1
            print(f"{estudio}: NO se importó ({e})")
            continue
        escritos += 1
        print(f"{estudio}: {len(datos['candidatos'])} candidatos")
    print(f"\n{len(por_estudio)} estudios: {escritos} importados, "
          f"{len(por_estudio) - escritos - fallos} ya estaban, {fallos} con fallo. En {salida}")
    return fallos


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--csv", type=Path, required=True, help="el candidatos.csv del detector")
    ap.add_argument("--estudios", type=Path, required=True, help="la carpeta Studies de Zenodo")
    ap.add_argument("--salida", type=Path, help="por defecto, la carpeta de resultados del servidor")
    args = ap.parse_args(argv)
    return 1 if importar(args.csv, args.estudios, args.salida or carpeta_resultados()) else 0


if __name__ == "__main__":
    raise SystemExit(main())
