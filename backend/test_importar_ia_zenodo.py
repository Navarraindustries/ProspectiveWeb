"""El importador de resultados de la IA: del `candidatos.csv` de Zenodo a un JSON por serie."""
from __future__ import annotations

import json
import os
from datetime import datetime
from pathlib import Path

import pytest

from scripts import importar_ia_zenodo as imp
from test_ia_deteccion import OTRA_SERIE, SERIE, _dicom

CABECERA = ("estudio,cand,x_mm,y_mm,z_mm,volumen_mm3,prob_max,cortes,forma_zyx,espaciado_xyz,"
            "segundos,memoria_pico_mb\n")
#: Las tres primeras filas del fichero de verdad, y un estudio sin candidatos.
FILAS_002 = ("002,1,-26.795,-141.508,-714.434,308.44,1.0,621,400x485x512,0.391x0.391x0.450,2620.7,5250\n"
             "002,2,6.77,-157.926,-720.701,289.15,0.9998,621,400x485x512,0.391x0.391x0.450,2620.7,5250\n"
             "002,3,-21.129,-155.878,-721.019,238.82,0.9984,621,400x485x512,0.391x0.391x0.450,2620.7,5250\n")
FILA_010 = "010,0,,,,,,300,400x400x400,0.4x0.4x0.5,1800.2,5100\n"


@pytest.fixture
def caso(tmp_path):
    """(csv, estudios, salida): el 002 con dos series en la carpeta y el 010 con una."""
    estudios = tmp_path / "Studies"
    _dicom(estudios / "002")
    _dicom(estudios / "002", serie="1.2.3", prefijo="loc", z0=500.0)
    for n in range(6):
        (estudios / "002" / f"loc{n:03d}.dcm").unlink()          # un localizador: menos cortes
    _dicom(estudios / "010", serie=OTRA_SERIE)
    csv = tmp_path / "candidatos.csv"
    csv.write_text(CABECERA + FILAS_002 + FILA_010, encoding="utf-8")
    return csv, estudios, tmp_path / "resultados"


def _importar(csv: Path, estudios: Path, salida: Path) -> int:
    return imp.main(["--csv", str(csv), "--estudios", str(estudios), "--salida", str(salida)])


def _leer(salida: Path, serie: str) -> dict:
    return json.loads((salida / f"{serie}.json").read_text(encoding="utf-8"))


def test_un_json_por_serie_con_sus_candidatos(caso):
    assert _importar(*caso) == 0
    d = _leer(caso[2], SERIE)
    assert d["version"] == 1 and d["series_uid"] == SERIE and d["segundos"] == 2620.7
    assert d["modelo"] == "nnU-Net ResEnc M · pliegue 1" and d["calculado_el"]
    assert d["candidatos"][0] == {"lps_mm": [-26.795, -141.508, -714.434], "volumen_mm3": 308.44, "confianza": 1.0}
    assert len(d["candidatos"]) == 3


def test_un_estudio_sin_candidatos_tambien_se_escribe(caso):
    _importar(*caso)
    assert _leer(caso[2], OTRA_SERIE)["candidatos"] == []


def test_nada_mas_que_eso_en_la_carpeta(caso):
    _importar(*caso)
    assert sorted(f.name for f in caso[2].iterdir()) == sorted([f"{SERIE}.json", f"{OTRA_SERIE}.json"])


def test_es_idempotente(caso):
    csv, _, salida = caso
    _importar(*caso)
    antes = {f.name: (f.read_bytes(), f.stat().st_mtime_ns) for f in salida.iterdir()}
    os.utime(csv, (1_000_000, 1_000_000))   # el CSV crece y se toca mientras se calculan otros estudios
    assert _importar(*caso) == 0
    assert {f.name: (f.read_bytes(), f.stat().st_mtime_ns) for f in salida.iterdir()} == antes


def test_un_resultado_nuevo_o_roto_se_vuelve_a_escribir(caso):
    csv, _, salida = caso
    _importar(*caso)
    (salida / f"{OTRA_SERIE}.json").write_text("{roto")
    csv.write_text(CABECERA + FILAS_002.splitlines(keepends=True)[0] + FILA_010, encoding="utf-8")
    assert _importar(*caso) == 0
    assert len(_leer(salida, SERIE)["candidatos"]) == 1
    assert _leer(salida, OTRA_SERIE)["candidatos"] == []


def test_un_estudio_malo_no_para_a_los_demas(caso, capsys):
    csv, _, salida = caso
    csv.write_text(CABECERA + "099,0,,,,,,1,1x1x1,1x1x1,1,1\n"           # sin carpeta
                   + "002,1,-26.795,roto,-714.434,308.44,1.0,,,,2620.7,\n" + FILA_010, encoding="utf-8")
    assert _importar(*caso) == 1
    assert [f.name for f in salida.iterdir()] == [f"{OTRA_SERIE}.json"]
    dicho = capsys.readouterr().out
    assert "099" in dicho and "002" in dicho


def test_la_fecha_es_la_del_calculo_si_se_sabe(caso):
    csv, _, salida = caso
    mapa = csv.parent / "mapas" / "002.npz"
    mapa.parent.mkdir()
    mapa.write_bytes(b"")
    os.utime(mapa, (1_700_000_000, 1_700_000_000))
    _importar(*caso)
    assert _leer(salida, SERIE)["calculado_el"] == datetime.fromtimestamp(1_700_000_000).isoformat(timespec="seconds")


def test_por_defecto_van_a_la_carpeta_del_servidor(caso, monkeypatch, tmp_path):
    csv, estudios, _ = caso
    monkeypatch.setenv("PROSPECTIVE_IA_RESULTADOS", str(tmp_path / "otra"))
    assert imp.main(["--csv", str(csv), "--estudios", str(estudios)]) == 0
    assert (tmp_path / "otra" / f"{SERIE}.json").is_file()


def test_lo_importado_lo_lee_el_servidor(caso):
    from services import ia_deteccion as ia
    _importar(*caso)
    r = ia.leer_resultado(caso[2] / f"{SERIE}.json", SERIE)
    assert r is not None and [c.volumen_mm3 for c in r.candidatos] == [308.44, 289.15, 238.82]
