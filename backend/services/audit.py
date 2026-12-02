"""SkullChain — tamper-evident local audit trail (port of audit/skull_chain.py).

Each block is a SHA-256 hash of (iso_ts | username | patient_hash | action |
payload_hash | prev_hash). Altering any block breaks every subsequent hash, so
tampering is detectable. Backed by a dedicated SQLite DB under the data dir.
"""
from __future__ import annotations

import hmac
import json
import logging
import os
import secrets
import sqlite3
import threading
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path

logger = logging.getLogger(__name__)

GENESIS_HASH = "0" * 64

#: La clave que firma la cadena: AUDIT_HMAC_KEY, o un fichero junto al
#: secreto de los tokens (fuera de data/, donde vive la base de la cadena). Se
#: crea al primer uso. Perderla deja sin verificar los bloques firmados con ella.
_AUDIT_KEY_FILE = Path(__file__).resolve().parents[1] / "secrets" / "audit_key.txt"
_clave_cache: bytes | None = None


def _clave_auditoria() -> bytes:
    global _clave_cache
    if env := os.environ.get("AUDIT_HMAC_KEY"):
        return env.encode("utf-8")
    if _clave_cache is None:
        if not _AUDIT_KEY_FILE.exists():
            _AUDIT_KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
            _AUDIT_KEY_FILE.write_text(secrets.token_hex(32), encoding="utf-8")
        _clave_cache = _AUDIT_KEY_FILE.read_text(encoding="utf-8").strip().encode("utf-8")
    return _clave_cache

# Action constants
ACT_LOGIN              = "LOGIN"
ACT_SEGMENTATION       = "SEGMENTATION_COMPLETE"
ACT_TREATMENT_DECISION = "TREATMENT_DECISION"
ACT_DEVICE_PLACED      = "DEVICE_PLACED"
# Quitar dispositivos del plan también deja bloque: sin él, un clip que
# desaparecía del plan no dejaba rastro de quién ni cuándo (UNI-177).
ACT_DEVICE_CLEARED     = "DEVICE_CLEARED"
ACT_REPORT_GENERATED   = "REPORT_GENERATED"
ACT_SR_GENERATED       = "DICOM_SR_GENERATED"
ACT_INTEGRITY_CHECK    = "INTEGRITY_CHECK"
# Lo que no se puede deshacer, y lo que pasa a formar parte del caso. Antes no
# quedaba rastro de quién borró un paciente o una captura.
ACT_PATIENT_DELETED    = "PATIENT_DELETED"
ACT_CASE_DELETED       = "CASE_DELETED"
ACT_CAPTURE_SAVED      = "CAPTURE_SAVED"
ACT_RECORDING_SAVED    = "RECORDING_SAVED"
ACT_CAPTURE_DELETED    = "CAPTURE_DELETED"
ACT_LESION_CONFIRMED   = "LESION_CONFIRMED"
ACT_LESION_RETRACTED   = "LESION_RETRACTED"
ACT_SESSION_ATTACHED   = "SESSION_ATTACHED"
# Corregir a qué paciente o caso se adjuntó una sesión (UNI-178).
ACT_SESSION_MOVED      = "SESSION_MOVED"
ACT_SEG_GENERATED      = "DICOM_SEG_GENERATED"
ACT_ANNOTATIONS_DELETED = "ANNOTATIONS_DELETED"
# Quién ve a un paciente es parte de su historia: cada cambio de la lista de
# cuentas con las que se comparte deja su bloque.
ACT_PATIENT_SHARED     = "PATIENT_SHARED"
# Borrar una sesión guardada no se deshace; renombrarla cambia cómo se la
# reconoce en la ficha. Ambas dejan bloque.
ACT_SAVED_SESSION_DELETED = "SAVED_SESSION_DELETED"
ACT_SAVED_SESSION_RENAMED = "SAVED_SESSION_RENAMED"
# Guardar una sesión también deja bloque: el panel de pacientes enseña
# «guardé y aparece arriba» y la cadena solo recogía renombrar y borrar.
ACT_SESSION_SAVED = "SESSION_SAVED"
# Borrar una cuenta traspasa sus pacientes a otra: quién, a quién y cuántos.
ACT_USER_DELETED = "USER_DELETED"
# Borrar el DICOM archivado de un caso no se deshace: queda quién y cuántos ficheros.
ACT_STUDY_DELETED = "STUDY_DELETED"
# Altas, aprobaciones, rechazos, cambios de rol y (des)activaciones de cuentas (F1-102).
ACT_USER_SIGNUP_REQUESTED = "USER_SIGNUP_REQUESTED"
ACT_USER_APPROVED = "USER_APPROVED"
ACT_USER_REJECTED = "USER_REJECTED"
ACT_USER_CREATED = "USER_CREATED"
ACT_USER_ROLE_CHANGED = "USER_ROLE_CHANGED"
ACT_USER_DEACTIVATED = "USER_DEACTIVATED"
ACT_USER_REACTIVATED = "USER_REACTIVATED"
# Lo que no dejaba rastro: crear y editar pacientes y casos, archivar y abrir
# un estudio, restaurar una sesión guardada.
ACT_PATIENT_CREATED = "PATIENT_CREATED"
ACT_PATIENT_EDITED = "PATIENT_EDITED"
ACT_CASE_CREATED = "CASE_CREATED"
ACT_CASE_EDITED = "CASE_EDITED"
ACT_STUDY_ARCHIVED = "STUDY_ARCHIVED"
ACT_STUDY_OPENED = "STUDY_OPENED"
ACT_SESSION_RESTORED = "SESSION_RESTORED"
# Puerto tubular: la ficha que sale de la aplicación y quitar el plan (que no se
# deshace). Guardar un plan no deja bloque: el estado de la sesión ya lo guarda.
ACT_PORT_SHEET_GENERATED = "PORT_SHEET_GENERATED"
ACT_PORT_PLAN_DELETED = "PORT_PLAN_DELETED"

#: Overridable so a test run cannot append to the real chain. The suite used to
#: write thousands of blocks into the developer's own audit trail — a
#: tamper-evident record is the last file that should collect test traffic.
_DB_PATH = Path(
    os.environ.get("AUDIT_DB_PATH", "")
    or (Path(__file__).resolve().parents[1] / "data" / "audit" / "chain.db")
)

_CREATE_TABLE = """
CREATE TABLE IF NOT EXISTS blocks (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    iso_ts       TEXT    NOT NULL,
    username     TEXT    NOT NULL DEFAULT '',
    patient_hash TEXT    NOT NULL DEFAULT '',
    action       TEXT    NOT NULL,
    payload_json TEXT    NOT NULL DEFAULT '{}',
    payload_hash TEXT    NOT NULL,
    prev_hash    TEXT    NOT NULL,
    block_hash   TEXT    NOT NULL
)
"""


def patient_hash_for(patient_id: str, dob: str) -> str:
    """El hash de paciente que guarda cada bloque; vacío si no hay paciente.

    Una sola función para `append` y para el filtro por paciente: si cada uno
    lo calculara por su cuenta, un cambio en uno dejaría al otro sin encontrar
    nada y sin avisar."""
    if not (patient_id or dob):
        return ""
    return sha256((patient_id + dob).encode("utf-8")).hexdigest()


class SkullChain:
    """Singleton tamper-evident audit trail backed by a local SQLite DB."""

    _instance: "SkullChain | None" = None
    _lock = threading.Lock()

    def __init__(self, db_path: Path | None = None) -> None:
        self._path = db_path or _DB_PATH
        self._path.parent.mkdir(parents=True, exist_ok=True)
        # `isolation_level=None` hands transaction control to us, which is what
        # `append` needs to take SQLite's write lock BEFORE reading the tip.
        # `timeout` makes a second writer wait for that lock instead of failing.
        self._conn = sqlite3.connect(str(self._path), check_same_thread=False,
                                     isolation_level=None, timeout=30.0)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute(_CREATE_TABLE)
        self._conn.commit()
        if self._conn.execute("SELECT COUNT(*) FROM blocks").fetchone()[0] == 0:
            self._write_genesis()

    @classmethod
    def instance(cls) -> "SkullChain":
        if cls._instance is None:
            with cls._lock:
                if cls._instance is None:
                    cls._instance = cls()
        return cls._instance

    # ── hashing ──────────────────────────────────────────────────────── #

    @staticmethod
    def _compute_block_hash(iso_ts, username, patient_hash, action, payload_hash, prev_hash,
                            firmado: bool = False) -> str:
        """El hash del bloque. Los bloques nuevos van firmados con una clave
        (HMAC-SHA256, prefijo «h2:») que vive fuera de la base de la cadena: con
        el SHA-256 sin clave, quien podía escribir en el fichero recalculaba la
        cadena entera y la verificación daba «correcta». Los bloques de antes
        siguen verificándose con el SHA-256 de siempre."""
        raw = "|".join([iso_ts, username, patient_hash, action, payload_hash, prev_hash])
        if firmado:
            return "h2:" + hmac.new(_clave_auditoria(), raw.encode("utf-8"), sha256).hexdigest()
        return sha256(raw.encode("utf-8")).hexdigest()

    def _last_hash(self) -> str:
        row = self._conn.execute("SELECT block_hash FROM blocks ORDER BY id DESC LIMIT 1").fetchone()
        return row[0] if row else GENESIS_HASH

    def _write_genesis(self) -> None:
        iso_ts = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + "000Z"
        payload_json = "{}"
        payload_hash = sha256(payload_json.encode()).hexdigest()
        block_hash = self._compute_block_hash(iso_ts, "", "", "GENESIS", payload_hash, GENESIS_HASH)
        self._conn.execute(
            "INSERT INTO blocks (iso_ts, username, patient_hash, action, payload_json, payload_hash, prev_hash, block_hash)"
            " VALUES (?,?,?,?,?,?,?,?)",
            (iso_ts, "", "", "GENESIS", payload_json, payload_hash, GENESIS_HASH, block_hash),
        )
        self._conn.commit()

    # ── public API ───────────────────────────────────────────────────── #

    def append(self, action: str, payload: dict, username: str = "",
               patient_id: str = "", patient_dob: str = "") -> str:
        patient_hash = patient_hash_for(patient_id, patient_dob)
        now = datetime.now(timezone.utc)
        iso_ts = now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"
        payload_json = json.dumps(payload, ensure_ascii=False, sort_keys=True)
        payload_hash = sha256(payload_json.encode("utf-8")).hexdigest()
        # Reading the tip and writing the next block must be ONE atomic step.
        # `self._lock` only serialises threads inside this process, so two
        # processes appending at once each read the same tip and wrote blocks
        # both claiming it as predecessor — a fork that `verify_integrity`
        # correctly reports as a break, with nobody having tampered with
        # anything. BEGIN IMMEDIATE takes the write lock before the read, so
        # SQLite serialises writers across processes too.
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                prev_hash = self._last_hash()
                block_hash = self._compute_block_hash(iso_ts, username, patient_hash, action, payload_hash,
                                                      prev_hash, firmado=True)
                self._conn.execute(
                    "INSERT INTO blocks (iso_ts, username, patient_hash, action, payload_json, payload_hash, prev_hash, block_hash)"
                    " VALUES (?,?,?,?,?,?,?,?)",
                    (iso_ts, username, patient_hash, action, payload_json, payload_hash, prev_hash, block_hash),
                )
                self._conn.execute("COMMIT")
            except Exception:
                self._conn.execute("ROLLBACK")
                raise
        logger.debug("SkullChain: appended block %s action=%s", block_hash[:12], action)
        return block_hash

    def verify_integrity(self) -> tuple[bool, list[dict]]:
        rows = self._conn.execute(
            "SELECT id, iso_ts, username, patient_hash, action, payload_json, payload_hash, prev_hash, block_hash"
            " FROM blocks ORDER BY id ASC"
        ).fetchall()
        broken: list[dict] = []
        prev_block_hash: str | None = None
        ya_firma = False
        for row in rows:
            if prev_block_hash is None:
                if row["prev_hash"] != GENESIS_HASH:
                    broken.append({"id": row["id"], "iso_ts": row["iso_ts"], "action": row["action"],
                                   "reason": f"prev_hash mismatch on genesis (got {row['prev_hash'][:12]}…)"})
            elif row["prev_hash"] != prev_block_hash:
                broken.append({"id": row["id"], "iso_ts": row["iso_ts"], "action": row["action"],
                               "reason": f"prev_hash mismatch: expected {prev_block_hash[:12]}… got {row['prev_hash'][:12]}…"})
            # Payload integrity: the stored payload_hash must match the JSON
            # (closes a gap in the desktop original where editing payload_json
            # alone went undetected).
            expected_pl = sha256(row["payload_json"].encode("utf-8")).hexdigest()
            if expected_pl != row["payload_hash"]:
                broken.append({"id": row["id"], "iso_ts": row["iso_ts"], "action": row["action"],
                               "reason": "payload_hash mismatch — payload tampered"})

            firmado = str(row["block_hash"]).startswith("h2:")
            # Una vez que la cadena firma, no vuelve atrás: un bloque sin firma
            # después de uno firmado es uno reescrito sin la clave.
            if ya_firma and not firmado:
                broken.append({"id": row["id"], "iso_ts": row["iso_ts"], "action": row["action"],
                               "reason": "bloque sin firma después de bloques firmados"})
            ya_firma = ya_firma or firmado
            expected = self._compute_block_hash(
                row["iso_ts"], row["username"], row["patient_hash"], row["action"], row["payload_hash"],
                row["prev_hash"], firmado=firmado,
            )
            if not hmac.compare_digest(expected, str(row["block_hash"])):
                broken.append({"id": row["id"], "iso_ts": row["iso_ts"], "action": row["action"],
                               "reason": f"block_hash corrupted: expected {expected[:12]}… stored {row['block_hash'][:12]}…"})
            prev_block_hash = row["block_hash"]
        return (len(broken) == 0), broken

    def get_blocks(self, patient_hash: str | None = None) -> list[dict]:
        """Los bloques, del más antiguo al más reciente; con `patient_hash`, solo los de ese paciente."""
        sql = ("SELECT id, iso_ts, username, patient_hash, action, payload_json, payload_hash, prev_hash, block_hash"
               " FROM blocks")
        args: tuple = ()
        if patient_hash is not None:
            sql += " WHERE patient_hash = ?"
            args = (patient_hash,)
        rows = self._conn.execute(sql + " ORDER BY id ASC", args).fetchall()
        return [dict(r) for r in rows]

    def bloques_de_accion(self, action: str) -> list[dict]:
        """Los bloques de una acción, del más antiguo al más reciente."""
        rows = self._conn.execute(
            "SELECT id, iso_ts, username, patient_hash, action, payload_json, payload_hash, prev_hash, block_hash"
            " FROM blocks WHERE action = ? ORDER BY id ASC", (action,)).fetchall()
        return [dict(r) for r in rows]

    def get_recent(self, patient_hashes: set[str], limit: int,
                   exclude_actions: set[str] = frozenset()) -> list[dict]:
        """Los `limit` bloques más recientes de esos pacientes, el último primero.

        Las acciones excluidas se descartan en SQL, antes del LIMIT: si se
        filtraran después, un puñado de LOGIN recientes dejaría la lista corta
        aunque hubiera actividad de sobra. `USER_*` se excluye por prefijo."""
        hashes = [h for h in patient_hashes if h]  # el hash vacío es «sin paciente»
        if not hashes or limit <= 0:
            return []
        excluidas = sorted(exclude_actions)
        out: list[dict] = []
        # SQLite admite ~900 variables por consulta; se trocea el IN y se
        # recortan al final los trozos unidos, que ya vienen ordenados por trozo.
        for i in range(0, len(hashes), 500):
            trozo = hashes[i:i + 500]
            sql = ("SELECT id, iso_ts, username, patient_hash, action, payload_json, payload_hash, prev_hash, block_hash"
                   f" FROM blocks WHERE patient_hash IN ({','.join('?' * len(trozo))})"
                   " AND substr(action, 1, 5) != 'USER_'")
            args: list = list(trozo)
            if excluidas:
                sql += f" AND action NOT IN ({','.join('?' * len(excluidas))})"
                args += excluidas
            sql += " ORDER BY id DESC LIMIT ?"
            args.append(limit)
            out += [dict(r) for r in self._conn.execute(sql, args).fetchall()]
        out.sort(key=lambda b: b["id"], reverse=True)
        return out[:limit]

    def get_all_blocks(self) -> list[dict]:
        return self.get_blocks()

    def export_txt(self, exported_by: str = "") -> str:
        blocks = self.get_all_blocks()
        all_ok, broken = self.verify_integrity()
        # Hora local, no UTC: quien lo lee en papel la compara con su reloj.
        ahora = datetime.now().astimezone().isoformat(timespec="seconds")
        lines = [
            "=" * 100,
            "  Registro de auditoría de PROSPECTIVE Web",
            f"  Exportado el {ahora} por {exported_by or '—'}",
            "=" * 100, "",
            f"{'Nº':>4}  {'Fecha y hora':<26} {'Usuario':<14} {'Acción':<24} {'Hash':<16}",
            "-" * 100,
        ]
        for b in blocks:
            lines.append(f"{b['id']:>4}  {b['iso_ts']:<26} {(b['username'] or '—'):<14} {b['action']:<24} {b['block_hash'][:12]}…")
        lines += ["-" * 100, "", f"Bloques: {len(blocks)}"]
        if all_ok:
            lines.append(f"Integridad: correcta — {len(blocks)} bloques verificados.")
        else:
            lines.append(f"Integridad: ROTA — bloques afectados: {', '.join(str(b['id']) for b in broken)}")
            for b in broken:
                lines.append(f"  Bloque {b['id']} ({b['iso_ts']}) {b['action']}: {b['reason']}")
        lines.append("=" * 100)
        return "\n".join(lines) + "\n"


def audit_patient(patient) -> dict:
    """Los argumentos de paciente de `audit_append` para una fila `Patient`.

    Solo su historia clínica y su fecha de nacimiento, que la cadena guarda
    como hash: el nombre no entra nunca en el registro."""
    if patient is None:
        return {}
    return {"patient_id": patient.hospital_id or f"id:{patient.id}", "patient_dob": patient.dob or ""}


def hash_de_paciente(patient) -> str:
    """El hash con que la cadena guarda a este paciente: el de `audit_patient`
    (historia clínica o `id:N`, y fecha de nacimiento). Vacío sin paciente."""
    args = audit_patient(patient)
    if not args:
        return ""
    return patient_hash_for(args["patient_id"], args["patient_dob"])


def alias_de_hashes(bloques) -> dict[str, str]:
    """Hash anterior → hash nuevo, de los bloques PATIENT_EDITED que cambiaron
    la historia clínica o la fecha de nacimiento (con lo que cambia el hash)."""
    alias: dict[str, str] = {}
    for b in bloques:
        if b.get("action") != ACT_PATIENT_EDITED:
            continue
        try:
            anterior = json.loads(b.get("payload_json") or "{}").get("hash_anterior")
        except ValueError:
            anterior = None
        if anterior and b.get("patient_hash"):
            alias[anterior] = b["patient_hash"]
    return alias


def hashes_del_paciente(patient, bloques) -> set[str]:
    """Todos los hashes con que la cadena ha guardado a este paciente: el de
    ahora y, siguiendo los PATIENT_EDITED hacia atrás, los de antes de cada
    edición. Sin esto, editar la historia clínica dejaba sus bloques
    anteriores fuera de su ficha."""
    actual = hash_de_paciente(patient)
    if not actual:
        return set()
    alias = alias_de_hashes(bloques)
    out, frontera = {actual}, {actual}
    while frontera:
        frontera = {viejo for viejo, nuevo in alias.items() if nuevo in frontera and viejo not in out}
        out |= frontera
    return out


def pacientes_por_hash(pacientes, alias: dict[str, str] | None = None) -> dict:
    """Invierte el hash de paciente de la cadena: hash → fila `Patient`.

    La cadena no guarda el id del paciente sino el hash de su historia clínica
    y su fecha de nacimiento, así que se invierte calculando el de cada ficha.
    Dos fichas con la misma historia y fecha comparten hash (la HC no es única
    en BD si viene vacía o de datos antiguos): gana la primera en el orden
    recibido. Quien llama ordena por id, para que gane la más antigua y el
    nombre no cambie de una petición a otra. Con `alias` (de
    `alias_de_hashes`), los hashes de antes de editar la historia o la fecha
    también llevan a su ficha."""
    por_hash: dict = {}
    for p in pacientes:
        h = hash_de_paciente(p)
        if h:
            por_hash.setdefault(h, p)
    if alias:
        # Hacia atrás, hasta que no quede ningún hash viejo por resolver.
        cambiado = True
        while cambiado:
            cambiado = False
            for viejo, nuevo in alias.items():
                if viejo not in por_hash and nuevo in por_hash:
                    por_hash[viejo] = por_hash[nuevo]
                    cambiado = True
    return por_hash


#: El último fallo al escribir en la cadena, o None si la última escritura fue
#: bien. Lo enseña /health: antes un fallo se perdía en un aviso de consola y
#: /health seguía diciendo «ok» mientras las acciones quedaban sin rastro.
_ultimo_fallo: dict | None = None


def audit_health() -> dict | None:
    """Qué falló en la última escritura de la auditoría, o None si fue bien."""
    return _ultimo_fallo


def audit_append(action: str, payload: dict, username: str = "",
                 patient_id: str = "", patient_dob: str = "") -> None:
    """Fire-and-forget append that never raises into the caller's flow.

    La acción clínica no se detiene por la auditoría, pero el fallo ya no es
    silencioso: queda como error en el registro y en /health."""
    global _ultimo_fallo
    try:
        SkullChain.instance().append(action, payload, username, patient_id, patient_dob)
        _ultimo_fallo = None
    except Exception as exc:  # noqa: BLE001
        logger.error("Audit append failed (%s): %s", action, exc)
        _ultimo_fallo = {"action": action, "error": f"{type(exc).__name__}: {exc}",
                         "at": datetime.now(timezone.utc).isoformat(timespec="seconds")}


def audit_device(kind: str, session_id: str, user, detail: dict) -> None:
    """Un dispositivo colocado en el plan: qué familia, qué modelo y quién.

    La sesión de trabajo no está ligada a un paciente en el servidor (lo está
    el caso, al guardar), así que aquí no va hash de paciente: la cadena
    enlaza por `session_id` con el guardado del caso."""
    audit_append(ACT_DEVICE_PLACED, {"kind": kind, "session_id": session_id, **detail},
                 username=getattr(user, "username", "") or "")
