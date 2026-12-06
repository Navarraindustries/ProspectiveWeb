"""El informe de guardados huérfanos (UNI-98): clasifica bien y no toca nada."""
from __future__ import annotations

import json
import os
import sqlite3

import pytest

from scripts import informe_guardados_huerfanos as inf


def _base(ruta, sesiones, capturas=(), confirmaciones=(), sin_tablas_de_rastro=False):
    con = sqlite3.connect(ruta)
    con.execute("CREATE TABLE planning_sessions (id INTEGER PRIMARY KEY, session_id TEXT, patient_id INTEGER)")
    con.executemany("INSERT INTO planning_sessions (session_id, patient_id) VALUES (?, ?)", sesiones)
    if not sin_tablas_de_rastro:
        con.execute("CREATE TABLE case_captures (id INTEGER PRIMARY KEY, session_id TEXT)")
        con.execute("CREATE TABLE lesion_confirmations (id INTEGER PRIMARY KEY, session_id TEXT)")
        con.executemany("INSERT INTO case_captures (session_id) VALUES (?)", [(s,) for s in capturas])
        con.executemany("INSERT INTO lesion_confirmations (session_id) VALUES (?)", [(s,) for s in confirmaciones])
    con.commit()
    con.close()


def _guardado(raiz, sid, tam=10, dicom=False):
    d = raiz / sid
    d.mkdir(parents=True)
    if tam:
        (d / "state.json").write_bytes(b"x" * tam)
    if dicom:
        (d / "dicom").mkdir()
        (d / "dicom" / "1.dcm").write_bytes(b"d" * 100)
    return d


@pytest.fixture
def escenario(tmp_path):
    raiz, db = tmp_path / "session_saves", tmp_path / "app.db"
    raiz.mkdir()
    _guardado(raiz, "con-paciente", tam=50)
    _guardado(raiz, "sin-paciente", tam=20)
    _guardado(raiz, "huerfana-grande", tam=1000, dicom=True)
    _guardado(raiz, "huerfana-vacia", tam=0)
    (raiz / "suelto.txt").write_text("no es una carpeta")
    _base(db, [("con-paciente", 7), ("sin-paciente", None), ("sin-carpeta", 3)],
          capturas=["huerfana-grande"], confirmaciones=["huerfana-grande", "sin-paciente"])
    return raiz, db


def test_clasifica_las_tres_clases(escenario):
    raiz, db = escenario
    carpetas = {c.session_id: c for c in inf.clasificar(raiz, *inf.leer_referencias(db))}
    assert set(carpetas) == {"con-paciente", "sin-paciente", "huerfana-grande", "huerfana-vacia"}
    assert carpetas["con-paciente"].clase == inf.CON_PACIENTE
    assert carpetas["sin-paciente"].clase == inf.SIN_PACIENTE
    assert carpetas["huerfana-grande"].clase == inf.HUERFANA
    assert carpetas["huerfana-vacia"].clase == inf.HUERFANA


def test_mide_y_anota_rastros(escenario):
    raiz, db = escenario
    carpetas = {c.session_id: c for c in inf.clasificar(raiz, *inf.leer_referencias(db))}
    g = carpetas["huerfana-grande"]
    assert g.bytes == 1100 and g.ficheros == 2 and g.con_dicom
    assert g.rastros == ["captura", "confirmación"]
    assert carpetas["huerfana-vacia"].ficheros == 0 and carpetas["huerfana-vacia"].rastros == []
    assert carpetas["sin-paciente"].rastros == ["confirmación"]


def test_el_resumen_cuenta_por_clase(escenario):
    raiz, db = escenario
    texto = inf.resumen(inf.clasificar(raiz, *inf.leer_referencias(db)))
    assert "4 carpetas de guardado" in texto
    assert "con paciente: 1" in texto and "sin paciente: 1" in texto and "huérfana: 2" in texto
    assert "Vacías: 1. Con copia del DICOM: 1" in texto
    assert "Todavía nombradas por una captura o una confirmación: 2" in texto
    assert "no se ha borrado nada" in texto
    # La de paciente no sale entre las más grandes: no es candidata.
    assert "con-paci" not in texto.split("más grandes:")[1]


def test_no_toca_nada(escenario, tmp_path, capsys):
    raiz, db = escenario

    def foto():
        return sorted((str(p.relative_to(tmp_path)), p.stat().st_size, p.stat().st_mtime_ns)
                      for p in tmp_path.rglob("*") if p.is_file() and p.suffix != ".json")

    antes = foto()
    salida_json = tmp_path / "informe.json"
    assert inf.main(["--raiz", str(raiz), "--db", str(db), "--json", str(salida_json)]) == 0
    assert foto() == antes
    assert {e["session_id"] for e in json.loads(salida_json.read_text(encoding="utf-8"))} == {
        "con-paciente", "sin-paciente", "huerfana-grande", "huerfana-vacia"}
    assert "solo lectura" in capsys.readouterr().out


def test_la_base_se_abre_en_solo_lectura(escenario):
    _raiz, db = escenario
    os.chmod(db, 0o444)   # si intentara escribir, fallaría
    try:
        sesiones, _ = inf.leer_referencias(db)
    finally:
        os.chmod(db, 0o666)
    assert sesiones == {"con-paciente": True, "sin-paciente": False, "sin-carpeta": True}


def test_una_base_que_no_existe_no_se_crea(tmp_path):
    db = tmp_path / "no-existe.db"
    with pytest.raises(FileNotFoundError):
        inf.leer_referencias(db)
    assert not db.exists()


def test_una_base_sin_las_tablas_de_rastro(tmp_path):
    raiz, db = tmp_path / "s", tmp_path / "vieja.db"
    _guardado(raiz, "a")
    _base(db, [], sin_tablas_de_rastro=True)
    [c] = inf.clasificar(raiz, *inf.leer_referencias(db))
    assert c.clase == inf.HUERFANA and c.rastros == []


def test_sin_carpeta_de_guardados(tmp_path):
    db = tmp_path / "app.db"
    _base(db, [("x", 1)])
    carpetas = inf.clasificar(tmp_path / "no-hay", *inf.leer_referencias(db))
    assert carpetas == []
    assert "0 carpetas" in inf.resumen(carpetas)


def test_sqlite_de():
    assert inf._sqlite_de("sqlite:///C:/datos/app.db").as_posix() == "C:/datos/app.db"
    assert inf._sqlite_de("sqlite:///:memory:") is None
    assert inf._sqlite_de("postgresql://u@h/db") is None
