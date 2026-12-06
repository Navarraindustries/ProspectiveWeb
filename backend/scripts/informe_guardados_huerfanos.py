"""Cuenta los guardados de `data/session_saves` que nada referencia. Solo lee.

Primer paso de UNI-98. Antes de decidir qué se borra hace falta saber cuántas
carpetas hay de cada clase, cuánto ocupan y de cuándo son. Por eso este script
no borra nada ni tiene opción para hacerlo. La base se abre en solo lectura.

Cada carpeta de guardado se llama como su sesión. Hay tres clases:

- **con paciente**: una fila de `planning_sessions` la nombra y tiene paciente.
  Se reanuda desde Pacientes y no entra en la cuenta de huérfanos.
- **sin paciente**: tiene fila, pero sin paciente. Desde la app no se llega a
  ella (no cuelga de ninguna ficha).
- **huérfana**: ninguna fila la nombra. Muchas las dejaron las pruebas cuando
  escribían en el directorio real (ver `services/sessions.py`), y otras los
  borrados de pacientes de antes de que se llevaran también su carpeta.

Además dice si alguna captura o confirmación de lesión todavía nombra la
sesión. Es un rastro, no una dependencia, pero conviene saberlo antes de
borrar.

Uso (lo ejecuta una persona, a mano):
    .venv/Scripts/python.exe scripts/informe_guardados_huerfanos.py
    .venv/Scripts/python.exe scripts/informe_guardados_huerfanos.py --json informe.json
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

CON_PACIENTE, SIN_PACIENTE, HUERFANA = "con paciente", "sin paciente", "huérfana"
#: Cuántas de las más grandes se listan una a una.
MAS_GRANDES = 10


@dataclass
class Carpeta:
    session_id: str
    clase: str
    bytes: int
    ficheros: int
    #: La modificación más reciente de lo que hay dentro (ISO, hora local).
    modificada: str
    con_dicom: bool
    rastros: list[str] = field(default_factory=list)


def _sqlite_de(url: str) -> Path | None:
    """La ruta del fichero si la URL es de SQLite en disco; None si no."""
    prefijo = "sqlite:///"
    if not url.startswith(prefijo):
        return None
    ruta = url[len(prefijo):]
    return Path(ruta) if ruta and ruta != ":memory:" else None


def leer_referencias(db: Path) -> tuple[dict[str, bool], dict[str, list[str]]]:
    """De la base, en solo lectura: {sesión: ¿tiene paciente?} y los rastros.

    `mode=ro` es de SQLite: no escribe ni crea el fichero si no existe.
    """
    if not db.is_file():
        raise FileNotFoundError(f"No existe la base {db}")
    con = sqlite3.connect(f"{db.resolve().as_uri()}?mode=ro", uri=True)
    try:
        filas = con.execute("SELECT session_id, patient_id FROM planning_sessions").fetchall()
        sesiones = {str(sid): pid is not None for sid, pid in filas if sid}
        rastros: dict[str, list[str]] = defaultdict(list)
        for tabla, nombre in (("case_captures", "captura"), ("lesion_confirmations", "confirmación")):
            try:
                for (sid,) in con.execute(f"SELECT session_id FROM {tabla}"):   # la tabla es fija
                    if sid:
                        rastros[str(sid)].append(nombre)
            except sqlite3.OperationalError:   # una base anterior a esa tabla
                pass
    finally:
        con.close()
    return sesiones, dict(rastros)


def _medir(carpeta: Path) -> tuple[int, int, float]:
    total = n = 0
    ultima = carpeta.stat().st_mtime
    for f in carpeta.rglob("*"):
        try:
            st = f.stat()
        except OSError:
            continue
        ultima = max(ultima, st.st_mtime)
        if f.is_file():
            total += st.st_size
            n += 1
    return total, n, ultima


def clasificar(raiz: Path, sesiones: dict[str, bool], rastros: dict[str, list[str]]) -> list[Carpeta]:
    """Una entrada por carpeta de `raiz`, ordenadas por nombre. No toca nada."""
    salida = []
    if not raiz.is_dir():
        return salida
    for carpeta in sorted(p for p in raiz.iterdir() if p.is_dir()):
        sid = carpeta.name
        if sid not in sesiones:
            clase = HUERFANA
        else:
            clase = CON_PACIENTE if sesiones[sid] else SIN_PACIENTE
        total, n, ultima = _medir(carpeta)
        salida.append(Carpeta(
            session_id=sid, clase=clase, bytes=total, ficheros=n,
            modificada=datetime.fromtimestamp(ultima, UTC).astimezone().isoformat(timespec="minutes"),
            con_dicom=(carpeta / "dicom").is_dir(),
            rastros=sorted(set(rastros.get(sid, []))),
        ))
    return salida


def _gb(b: int) -> str:
    return f"{b / 1e9:.2f} GB".replace(".", ",")


def resumen(carpetas: list[Carpeta]) -> str:
    lineas = [f"{len(carpetas)} carpetas de guardado"]
    for clase in (CON_PACIENTE, SIN_PACIENTE, HUERFANA):
        de = [c for c in carpetas if c.clase == clase]
        lineas.append(f"  {clase}: {len(de)} ({_gb(sum(c.bytes for c in de))})")
    sin_uso = [c for c in carpetas if c.clase != CON_PACIENTE]
    if not sin_uso:
        lineas.append("Nada sin paciente ni huérfano.")
        return "\n".join(lineas)

    por_mes: dict[str, list[Carpeta]] = defaultdict(list)
    for c in sin_uso:
        por_mes[c.modificada[:7]].append(c)
    lineas.append("Sin paciente o huérfanas, por mes de la última modificación:")
    for mes in sorted(por_mes):
        de = por_mes[mes]
        lineas.append(f"  {mes}: {len(de)} ({_gb(sum(c.bytes for c in de))})")

    vacias = [c for c in sin_uso if c.ficheros == 0]
    con_dicom = [c for c in sin_uso if c.con_dicom]
    lineas.append(f"Vacías: {len(vacias)}. Con copia del DICOM: {len(con_dicom)} "
                  f"({_gb(sum(c.bytes for c in con_dicom))}).")
    con_rastro = [c for c in sin_uso if c.rastros]
    if con_rastro:
        lineas.append(f"Todavía nombradas por una captura o una confirmación: {len(con_rastro)}")
        for c in con_rastro[:MAS_GRANDES]:
            lineas.append(f"  {c.session_id[:8]}… ({c.clase}): {', '.join(c.rastros)}")

    lineas.append(f"Las {min(MAS_GRANDES, len(sin_uso))} más grandes:")
    for c in sorted(sin_uso, key=lambda c: c.bytes, reverse=True)[:MAS_GRANDES]:
        lineas.append(f"  {c.session_id[:8]}… {c.clase}, {_gb(c.bytes)}, {c.ficheros} ficheros, {c.modificada}")
    lineas.append("(solo lectura: no se ha borrado nada)")
    return "\n".join(lineas)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--raiz", type=Path, default=None,
                    help="carpeta de los guardados (por defecto, la de la app)")
    ap.add_argument("--db", type=Path, default=None,
                    help="fichero SQLite de la app (por defecto, el de PROSPECTIVE_DB_URL o data/prospective.db)")
    ap.add_argument("--json", type=Path, default=None,
                    help="escribe aquí la lista completa, una entrada por carpeta")
    a = ap.parse_args(argv)

    if a.raiz is None or a.db is None:
        from services.database import DATABASE_URL
        from services.sessions import SAVES_ROOT
        raiz = a.raiz or SAVES_ROOT
        db = a.db or _sqlite_de(DATABASE_URL)
        if db is None:
            print("La base no es un fichero SQLite: pasa --db con la ruta.", file=sys.stderr)
            return 2
    else:
        raiz, db = a.raiz, a.db

    sesiones, rastros = leer_referencias(db)
    carpetas = clasificar(raiz, sesiones, rastros)
    print(f"Guardados: {raiz}\nBase: {db} (solo lectura)")
    print(resumen(carpetas))
    if a.json:
        a.json.write_text(json.dumps([asdict(c) for c in carpetas], ensure_ascii=False, indent=1),
                          encoding="utf-8")
        print(f"Lista completa en {a.json}")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
