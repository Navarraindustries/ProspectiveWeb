"""IA en la detección: el servidor sabe buscar aneurismas con el nnU-Net.

`services/ia_deteccion.py` hace las cuentas y `routers/ia.py` las sirve. Aquí se
fija lo que no puede fallar: que cada marca cae en su sitio del paciente
(también con los cortes guardados al revés), que se pinta la pared del vaso y
solo si la hay, que el detector geométrico no se entera, y que el cálculo de
fondo (aquí, un programa de mentira: el modelo no se corre nunca) avanza,
termina, se muere y se cancela sin dejar nada a medias.
"""
from __future__ import annotations

import json
import os
import sys
import threading
import time
import uuid
from pathlib import Path

os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")

import numpy as np
import pytest
import vtk
from fastapi.testclient import TestClient
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian

from conftest import anonymous_client
from main import app
from services import ia_deteccion as ia
from services.auth_service import create_access_token, get_password_hash
from services.database import Base, SessionLocal, engine
from services.db_models import User
from services.sessions import create_session, read_state, session_subdir, write_state, write_states

Base.metadata.create_all(bind=engine)
client = TestClient(app, raise_server_exceptions=True)

SERIE = "2.25.43563173555217012525827186619932453377"
OTRA_SERIE = "2.25.999"
#: El volumen del Caso 002 de Zenodo, tal como lo guarda la sesión.
META_002 = {"shape": [621, 512, 512], "spacing": [0.45, 0.390625, 0.390625], "wc": 60.0, "ww": 600.0,
            "modality": "CT", "direction": [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
            "orientation_known": True, "orientation_checked": True, "origin_mm": [-108.5, -235.5, -937.969971]}
IDENTIDAD = {**META_002, "origin_mm": [-100.0, -50.0, 20.0]}


@pytest.fixture(autouse=True)
def _aparte(tmp_path, monkeypatch):
    """Cada prueba con su carpeta de resultados, sin modelo y sin nada en marcha."""
    monkeypatch.setenv("PROSPECTIVE_IA_RESULTADOS", str(tmp_path / "resultados"))
    monkeypatch.delenv("PROSPECTIVE_IA_MODELO", raising=False)
    monkeypatch.delenv("PROSPECTIVE_IA_PYTHON", raising=False)
    ia.parar_todo()
    ia._ERRORES.clear()
    yield
    ia.parar_todo()
    ia._ERRORES.clear()


@pytest.fixture
def resultados(tmp_path) -> Path:
    c = tmp_path / "resultados"
    c.mkdir(exist_ok=True)
    return c


def _cand(x, y, z, vol=100.0, conf=0.9) -> dict:
    return {"lps_mm": [x, y, z], "volumen_mm3": vol, "confianza": conf}


def _guardar(carpeta: Path, candidatos: list[dict], serie: str = SERIE, **over) -> Path:
    datos = {"version": 1, "series_uid": serie, "modelo": "nnU-Net ResEnc M · pliegue 1",
             "calculado_el": "2026-12-10T11:01:00", "segundos": 2620, "candidatos": candidatos, **over}
    ruta = carpeta / f"{serie}.json"
    ruta.write_text(json.dumps(datos), encoding="utf-8")
    return ruta


def _sesion(serie: str = SERIE, modalidad: str = "CT", meta: dict | None = IDENTIDAD,
            owner_id: int | None = None) -> str:
    sid = create_session(owner_id=owner_id)
    write_states(sid, {"dicom.series_id": serie, "dicom.modality": modalidad})
    if meta is not None:
        (session_subdir(sid, "meshes") / "_volume_meta.json").write_text(json.dumps(meta))
    return sid


def _cilindro(centro, radio: float = 2.0, largo: float = 40.0) -> vtk.vtkPolyData:
    c = vtk.vtkCylinderSource()
    c.SetCenter(*centro); c.SetRadius(radio); c.SetHeight(largo); c.SetResolution(40)
    t = vtk.vtkTriangleFilter(); t.SetInputConnection(c.GetOutputPort())
    s = vtk.vtkLinearSubdivisionFilter(); s.SetNumberOfSubdivisions(4); s.SetInputConnection(t.GetOutputPort())
    s.Update()
    return s.GetOutput()


def _esfera(centro, radio: float, caras: int = 60) -> vtk.vtkPolyData:
    e = vtk.vtkSphereSource()
    e.SetCenter(*centro); e.SetRadius(radio); e.SetThetaResolution(caras); e.SetPhiResolution(caras)
    e.Update()
    return e.GetOutput()


def _malla(sid: str, *piezas: vtk.vtkPolyData) -> None:
    """La malla visible de la sesión."""
    from services.segmentation import write_vtp
    a = vtk.vtkAppendPolyData()
    for pieza in piezas:
        a.AddInputData(pieza)
    a.Update()
    write_vtp(a.GetOutput(), session_subdir(sid, "meshes") / "vessel_tree.vtp")


def _tubo(sid: str, centro, **kw) -> None:
    """Un vaso recto (a lo largo de y) que pasa por `centro`, como malla de la sesión."""
    _malla(sid, _cilindro(centro, **kw))


def _geometricos(sid: str, centros: list[tuple], rechazados: int = 0) -> None:
    estado = {"detect.n_candidates": str(len(centros) - rechazados), "detect.n_rejected": str(rechazados)}
    for i, c in enumerate(centros, 1):
        for eje, v in zip("xyz", c):
            estado[f"detect.cand_{i:03d}.centroid_{eje}"] = str(v)
    write_states(sid, estado)


def _pedir(sid: str) -> dict:
    r = client.get(f"/api/detect/{sid}/ia")
    assert r.status_code == 200, r.text
    return r.json()


# ── El programa de mentira ───────────────────────────────────────────────── #

CABECERA = """
import argparse, json, sys, time
from pathlib import Path
ap = argparse.ArgumentParser()
for a in ("--dicom", "--modelo", "--salida", "--serie"):
    ap.add_argument(a, required=True)
args = ap.parse_args()
assert sys.flags.isolated and sys.flags.utf8_mode
def linea(hecho, total): print(json.dumps({"hecho": hecho, "total": total}), flush=True)
def esperar(nombre):
    while not (Path(args.modelo) / nombre).exists(): time.sleep(0.02)
def resultado(**o):
    Path(args.salida).write_text(json.dumps({"version": 1, "series_uid": args.serie, "modelo": "m",
        "calculado_el": "2026-12-10T12:00:00", "segundos": 3, "candidatos": [], **o}), encoding="utf-8")
"""
EN_MARCHA = "linea(0, 8); linea(2, 8); esperar('seguir'); linea(8, 8); resultado()"


@pytest.fixture
def programa(tmp_path, monkeypatch):
    """Configura la IA con un programa de mentira. Devuelve una función: cuerpo → carpeta del modelo."""
    modelo = tmp_path / "modelo"
    (modelo / "fold_1").mkdir(parents=True)
    for f in ("plans.json", "dataset.json", "fold_1/checkpoint_final.pth"):
        (modelo / f).write_text("{}")

    def poner(cuerpo: str) -> Path:
        lanzador = tmp_path / "lanzador.py"
        lanzador.write_text(CABECERA + cuerpo, encoding="utf-8")
        monkeypatch.setattr(ia, "LANZADOR", lanzador)
        monkeypatch.setenv("PROSPECTIVE_IA_MODELO", str(modelo))
        monkeypatch.setenv("PROSPECTIVE_IA_PYTHON", sys.executable)
        return modelo

    return poner


def _hasta(sid: str, condicion, plazo: float = 20.0) -> dict:
    fin = time.monotonic() + plazo
    while True:
        s = _pedir(sid)
        if condicion(s):
            return s
        assert time.monotonic() < fin, s
        time.sleep(0.05)


# ── Situación ────────────────────────────────────────────────────────────── #

class TestSituacion:
    def test_sin_configurar_no_esta_disponible(self, monkeypatch, tmp_path):
        monkeypatch.delenv("PROSPECTIVE_IA_RESULTADOS")
        monkeypatch.setattr(ia, "RESULTADOS_POR_DEFECTO", tmp_path / "no-existe")
        s = _pedir(_sesion())
        assert s["estado"] == "no_disponible" and s["motivo"]
        assert s["candidatos"] == [] and s["avance"] is None
        # Tampoco en XA: sin configurar, la función no existe.
        assert _pedir(_sesion(modalidad="XA"))["estado"] == "no_disponible"

    def test_una_xa_no_aplica(self, resultados):
        _guardar(resultados, [_cand(0, 0, 0)])
        s = _pedir(_sesion(modalidad="XA"))
        assert s["estado"] == "no_aplica" and "TC" in s["motivo"] and s["candidatos"] == []

    def test_sin_modelo_y_sin_resultado_no_se_puede(self):
        assert _pedir(_sesion())["estado"] == "no_disponible"

    @pytest.mark.parametrize("serie", ["", "unknown", "../../secreto", "1..2", "CON"])
    def test_una_serie_sin_identificador_no_se_puede_guardar(self, serie, programa):
        # «unknown» es la de un DICOM sin series: guardar ahí mezclaría pacientes.
        programa("")
        s = _pedir(_sesion(serie))
        assert s["estado"] == "no_disponible" and s["motivo"]
        assert client.post(f"/api/detect/{_sesion(serie)}/ia").status_code == 422

    def test_con_modelo_y_sin_resultado_esta_sin_calcular(self, programa):
        programa("")
        assert _pedir(_sesion())["estado"] == "sin_calcular"

    def test_un_modelo_incompleto_no_cuenta(self, programa):
        modelo = programa("")
        (modelo / "fold_1" / "checkpoint_final.pth").unlink()
        assert _pedir(_sesion())["estado"] == "no_disponible"

    def test_sesion_inexistente_es_404(self):
        for metodo in ("get", "post", "delete"):
            assert getattr(client, metodo)(f"/api/detect/{uuid.uuid4()}/ia").status_code == 404


class TestResultadoGuardado:
    def test_listo_con_sus_datos_y_en_orden(self, resultados):
        # Por confianza y luego por volumen, aunque el fichero venga en otro orden.
        _guardar(resultados, [_cand(1, 0, 0, vol=100, conf=0.8), _cand(2, 0, 0, vol=150, conf=0.9),
                              _cand(3, 0, 0, vol=190, conf=0.9)])
        s = _pedir(_sesion())
        assert s["estado"] == "listo" and s["modelo"] == "nnU-Net ResEnc M · pliegue 1"
        assert s["calculado_el"] == "2026-12-10T11:01:00" and s["segundos"] == 2620
        assert [c["id"] for c in s["candidatos"]] == ["ia-001", "ia-002", "ia-003"]
        assert [c["volumen_mm3"] for c in s["candidatos"]] == [190, 150, 100]
        assert [c["confianza"] for c in s["candidatos"]] == [0.9, 0.9, 0.8]

    def test_las_marcas_diminutas_no_se_ensenan(self, resultados):
        # Como en el caso 013 de Zenodo: la lesión (278 mm³) y tres motas de menos de 5.
        _guardar(resultados, [_cand(1, 0, 0, vol=278, conf=1.0), _cand(2, 0, 0, vol=4.8, conf=0.97),
                              _cand(3, 0, 0, vol=49.9, conf=0.99), _cand(4, 0, 0, vol=50, conf=0.6)])
        s = _pedir(_sesion())
        assert [c["volumen_mm3"] for c in s["candidatos"]] == [278, 50]
        assert [c["id"] for c in s["candidatos"]] == ["ia-001", "ia-002"]

    def test_cero_candidatos_tambien_es_un_resultado(self, resultados):
        _guardar(resultados, [])
        s = _pedir(_sesion())
        assert s["estado"] == "listo" and s["candidatos"] == []

    def test_se_lee_con_marca_de_bytes(self, resultados):
        ruta = _guardar(resultados, [])
        ruta.write_bytes(b"\xef\xbb\xbf" + ruta.read_bytes())
        assert _pedir(_sesion())["estado"] == "listo"

    @pytest.mark.parametrize("roto", [
        "{a medias", "[]", "null", '{"version": 1}',
        json.dumps({"version": 2, "series_uid": SERIE, "candidatos": []}),
        json.dumps({"version": 1, "series_uid": OTRA_SERIE, "candidatos": []}),
        json.dumps({"version": 1, "series_uid": SERIE, "candidatos": [_cand(0, 0, 0), {"lps_mm": [1, 2]}]}),
        json.dumps({"version": 1, "series_uid": SERIE, "candidatos": [_cand(float("nan"), 0, 0)]}),
        json.dumps({"version": 1, "series_uid": SERIE, "candidatos": [_cand(0, 0, 0, conf=7)]}),
    ])
    def test_un_fichero_roto_es_no_tener_resultado(self, resultados, programa, caplog, roto):
        programa("")
        (resultados / f"{SERIE}.json").write_text(roto, encoding="utf-8")
        with caplog.at_level("WARNING", logger="services.ia_deteccion"):
            assert _pedir(_sesion())["estado"] == "sin_calcular"
        assert any("ilegible" in r.getMessage() for r in caplog.records)

    def test_sin_geometria_es_error_y_no_un_sitio_inventado(self, resultados):
        _guardar(resultados, [_cand(0, 0, 0)])
        s = _pedir(_sesion(meta=None))
        assert s["estado"] == "error" and s["motivo"] and s["candidatos"] == []


# ── Dónde cae cada marca ─────────────────────────────────────────────────── #

FORMA = (12, 20, 16)                 # cortes, filas, columnas
PASO = 1.5
PIXEL = (0.5, 0.75)                  # fila (y), columna (x): distintos a propósito
PUNTO = (3, 14, 5)                   # corte, fila, columna del vóxel que brilla


def _dicom(carpeta: Path, *, al_reves: bool = False, iop=(1, 0, 0, 0, 1, 0), serie: str = SERIE,
           prefijo: str = "c", z0: float = -40.0) -> np.ndarray:
    """Una serie pequeña con un vóxel que brilla; devuelve dónde está ese vóxel (LPS, mm).

    `al_reves`: el último corte es el primer fichero y lleva el primer
    InstanceNumber. `iop`: la orientación de filas y columnas; la posición de
    cada corte avanza siempre por z de paciente."""
    carpeta.mkdir(parents=True, exist_ok=True)
    fila, col = np.array(iop[:3], float), np.array(iop[3:], float)
    for k in range(FORMA[0]):
        orden = FORMA[0] - 1 - k if al_reves else k
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.2"
        meta.MediaStorageSOPInstanceUID = f"{serie}.{k + 1}"
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        ruta = carpeta / f"{prefijo}{orden:03d}.dcm"
        ds = FileDataset(str(ruta), {}, file_meta=meta, preamble=b"\0" * 128)
        ds.SOPClassUID, ds.SOPInstanceUID = meta.MediaStorageSOPClassUID, meta.MediaStorageSOPInstanceUID
        ds.SeriesInstanceUID, ds.StudyInstanceUID = serie, f"{serie}.0"
        ds.Modality, ds.PatientName, ds.PatientID = "CT", "ANON", "0"
        ds.InstanceNumber = orden + 1
        ds.ImageOrientationPatient = [float(v) for v in iop]
        ds.ImagePositionPatient = [-30.0, 25.0, z0 + PASO * k]
        ds.PixelSpacing, ds.SliceThickness = list(PIXEL), PASO
        ds.Rows, ds.Columns = FORMA[1], FORMA[2]
        ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
        ds.BitsAllocated = ds.BitsStored = 16
        ds.HighBit, ds.PixelRepresentation = 15, 1
        ds.RescaleSlope, ds.RescaleIntercept = 1, 0
        px = np.zeros(FORMA[1:], dtype=np.int16)
        if k == PUNTO[0]:
            px[PUNTO[1], PUNTO[2]] = 1000
        ds.PixelData = px.tobytes()
        ds.save_as(str(ruta), enforce_file_format=True)
    return (np.array([-30.0, 25.0, z0 + PASO * PUNTO[0]])
            + fila * PIXEL[1] * PUNTO[2] + col * PIXEL[0] * PUNTO[1])


def _donde_lo_ve_la_aplicacion(sid: str) -> np.ndarray:
    """El vóxel que brilla en el volumen que carga la aplicación, en mm (índice × espaciado)."""
    from services.dicom_loader import load_series
    v = load_series(SERIE, session_subdir(sid, "dicom"))
    z, y, x = np.unravel_index(int(v.volume.argmax()), v.volume.shape)
    sz, sy, sx = v.spacing
    return np.array([x * sx, y * sy, z * sz])


#: La orientación de siempre, con la normal hacia los pies, boca abajo, y con
#: la cabeza girada 20° en el plano.
_C, _S = float(np.cos(0.35)), float(np.sin(0.35))
ORIENTACIONES = {"normal": (1, 0, 0, 0, 1, 0), "normal al revés": (1, 0, 0, 0, -1, 0),
                 "boca abajo": (-1, 0, 0, 0, -1, 0), "girada": (_C, _S, 0, -_S, _C, 0)}


class TestDondeCae:
    def test_caso_002(self, resultados):
        # Comprobado con el estudio de verdad: la marca de la IA cae sobre el
        # primer candidato geométrico de la sesión guardada.
        _guardar(resultados, [_cand(-26.795, -141.508, -714.434)])
        c = _pedir(_sesion(meta=META_002))["candidatos"][0]["center_mm"]
        p = np.array([c["x"], c["y"], c["z"]])
        assert np.allclose(p, (81.7, 94.0, 223.5), atol=0.1)
        assert np.linalg.norm(p - (81.59, 94.26, 222.90)) < 1.5

    @pytest.mark.parametrize("al_reves", [False, True], ids=["en orden", "al reves"])
    @pytest.mark.parametrize("iop", ORIENTACIONES.values(), ids=ORIENTACIONES.keys())
    @pytest.mark.parametrize("fuente", ["dicom", "cache"])
    def test_la_marca_cae_donde_la_aplicacion_ve_el_voxel(self, resultados, iop, al_reves, fuente):
        sid = _sesion(meta=None)
        lps = _dicom(session_subdir(sid, "dicom"), al_reves=al_reves, iop=iop)
        esperado = _donde_lo_ve_la_aplicacion(sid)
        if fuente == "cache":
            # La caché de la sesión basta: los DICOM ya no se leen.
            from services.mpr import ensure_volume_cached
            ensure_volume_cached(sid)
            for f in session_subdir(sid, "dicom").iterdir():
                f.unlink()
        _guardar(resultados, [_cand(*lps)])
        c = _pedir(sid)["candidatos"][0]["center_mm"]
        assert np.allclose((c["x"], c["y"], c["z"]), esperado, atol=0.01)

    def test_el_marco_de_los_dicom_se_guarda_y_no_se_relee(self, resultados):
        sid = _sesion(meta=None)
        _guardar(resultados, [_cand(*_dicom(session_subdir(sid, "dicom")))])
        primera = _pedir(sid)
        for f in session_subdir(sid, "dicom").iterdir():
            f.unlink()
        assert _pedir(sid) == primera and primera["estado"] == "listo"

    @pytest.mark.parametrize("cache", [
        {**IDENTIDAD, "origin_mm": [0.0, 0.0, 0.0]},       # relleno de las cachés antiguas: no se sabía
        {**IDENTIDAD, "direction": None},
        {**IDENTIDAD, "series_id": OTRA_SERIE},            # la caché que no se dejó borrar al cambiar de serie
        {**IDENTIDAD, "origin_mm": [0.0, float("nan"), 0.0]},
    ], ids=["origen de relleno", "sin direccion", "otra serie", "no finito"])
    def test_una_cache_que_no_dice_la_verdad_no_se_usa(self, resultados, cache):
        sid = _sesion(meta=cache)
        lps = _dicom(session_subdir(sid, "dicom"))
        _guardar(resultados, [_cand(*lps)])
        c = _pedir(sid)["candidatos"][0]["center_mm"]
        assert np.allclose((c["x"], c["y"], c["z"]), _donde_lo_ve_la_aplicacion(sid), atol=0.01)

    def test_cambiar_de_serie_no_reutiliza_el_marco_de_la_otra(self, resultados):
        sid = _sesion(meta=None)
        d = session_subdir(sid, "dicom")
        _guardar(resultados, [_cand(*_dicom(d))])
        _pedir(sid)
        lps = _dicom(d, serie=OTRA_SERIE, prefijo="otra", z0=300.0)
        _guardar(resultados, [_cand(*lps)], serie=OTRA_SERIE)
        write_state(sid, "dicom.series_id", OTRA_SERIE)
        c = _pedir(sid)["candidatos"][0]["center_mm"]
        assert c["z"] == pytest.approx(PASO * PUNTO[0], abs=0.01)


# ── La zona que se pinta ─────────────────────────────────────────────────── #

def _puntos(sid: str, url: str) -> np.ndarray:
    from vtk.util.numpy_support import vtk_to_numpy

    from services.segmentation import read_vtp
    ruta, _, version = url.partition("?")
    prefijo = f"/data/sessions/{sid}/meshes/"
    assert ruta.startswith(prefijo) and version.startswith("v=")
    return vtk_to_numpy(read_vtp(session_subdir(sid, "meshes") / ruta[len(prefijo):]).GetPoints().GetData())


class TestZona:
    """Con `IDENTIDAD`, LPS (-100, -50, 20) es el origen del volumen."""

    def _marca(self, resultados, *piezas, en=(40, 60, 50)) -> tuple[dict, np.ndarray | None]:
        """Una marca en `en` sobre una malla: cómo sale y los puntos que pinta."""
        sid = _sesion()
        _malla(sid, *piezas)
        _guardar(resultados, [_cand(en[0] - 100, en[1] - 50, en[2] + 20)])
        c = _pedir(sid)["candidatos"][0]
        assert c["en_vaso"] == bool(c["mesh_url"])
        return c, _puntos(sid, c["mesh_url"]) if c["mesh_url"] else None

    def test_se_pinta_la_pared_y_no_una_bola(self, resultados):
        c, pts = self._marca(resultados, _cilindro((40, 60, 50)))
        assert c["en_vaso"] is True and c["mesh_url"].split("?")[0].endswith("/ia_cand_001.vtp")
        # Está en la pared del tubo (2 mm del eje) y a menos de 5,5 mm del centro.
        assert np.allclose(np.hypot(pts[:, 0] - 40, pts[:, 2] - 50), 2.0, atol=0.15)
        d = np.linalg.norm(pts - (40, 60, 50), axis=1)
        assert d.max() <= 5.55 and d.max() > 5.3

    def test_un_saco_grande_se_pinta_entero(self, resultados):
        # La IA marca una bolita en medio del saco, con la pared a 11 mm.
        c, pts = self._marca(resultados, _esfera((40, 60, 50), 11.0))
        assert c["en_vaso"] is True
        assert np.allclose(pts.min(axis=0), (29, 49, 39), atol=0.1)
        assert np.allclose(pts.max(axis=0), (51, 71, 61), atol=0.1)

    def test_dentro_de_un_saco_abierto_tambien(self, resultados):
        # Recortado por abajo, como lo deja una malla editada: sin tapa, pero
        # el centro sigue dentro.
        corte = vtk.vtkPlane(); corte.SetOrigin(40, 60, 46); corte.SetNormal(0, 0, 1)
        f = vtk.vtkClipPolyData(); f.SetInputData(_esfera((40, 60, 50), 11.0)); f.SetClipFunction(corte); f.Update()
        c, pts = self._marca(resultados, f.GetOutput(), en=(40, 60, 54))
        assert c["en_vaso"] is True and pts[:, 2].min() >= 45.99

    def test_por_fuera_a_ocho_milimetros_no_hay_vaso(self, resultados):
        c, pts = self._marca(resultados, _cilindro((50, 60, 50)), en=(40, 60, 50))    # pared a 8 mm
        assert c["en_vaso"] is False and pts is None

    def test_por_fuera_pero_cerca_si(self, resultados):
        c, pts = self._marca(resultados, _cilindro((46, 60, 50)), en=(40, 60, 50))    # pared a 4 mm
        # Hasta 2,5 mm más allá de la pared más cercana.
        assert c["en_vaso"] is True
        assert np.linalg.norm(pts - (40, 60, 50), axis=1).max() == pytest.approx(6.5, abs=0.1)

    def test_fuera_de_un_saco_grande_no_esta_dentro(self, resultados):
        c, _ = self._marca(resultados, _esfera((40, 60, 50), 11.0), en=(40, 60, 69))  # a 8 mm de la pared
        assert c["en_vaso"] is False

    def test_un_trocito_suelto_no_se_pinta(self, resultados):
        # Una rama fina que pasa cerca, suelta: menos de la quinta parte de las celdas.
        c, pts = self._marca(resultados, _cilindro((40, 60, 50)), _esfera((44.5, 60, 50), 0.5, caras=8))
        assert c["en_vaso"] is True and pts[:, 0].max() < 42.1

    def test_otro_vaso_de_buen_tamano_si(self, resultados):
        _, pts = self._marca(resultados, _cilindro((40, 60, 50)), _cilindro((44.5, 60, 50)))
        assert pts[:, 0].max() > 43

    def test_el_trozo_mas_cercano_manda_aunque_sea_el_menor(self, resultados):
        # La marca está en una esfera pequeña; el tubo grande de al lado también entra.
        c, pts = self._marca(resultados, _esfera((40, 60, 50), 1.0, caras=12), _cilindro((44.5, 60, 50)))
        assert c["en_vaso"] is True
        assert pts[:, 0].min() == pytest.approx(39, abs=0.1) and pts[:, 0].max() > 43

    def test_la_zona_no_lleva_colores(self, resultados):
        # Un escalar en los puntos lo pintaría el visor en vez del color de la capa.
        sid = _sesion()
        _malla(sid, _cilindro((40, 60, 50)), _cilindro((44.5, 60, 50)))    # dos trozos: el caso que los numera
        _guardar(resultados, [_cand(-60, 10, 70)])
        _pedir(sid)
        from services.segmentation import read_vtp
        m = read_vtp(session_subdir(sid, "meshes") / "ia_cand_001.vtp")
        for datos in (m.GetPointData(), m.GetCellData()):
            assert datos.GetScalars() is None and not datos.HasArray("RegionId")

    def test_lejos_de_la_pared_no_hay_malla(self, resultados):
        sid = _sesion()
        _tubo(sid, (40, 60, 50))
        _guardar(resultados, [_cand(-60, 10, 70, conf=0.9), _cand(-40, 10, 70, conf=0.5)])
        dentro, fuera = _pedir(sid)["candidatos"]
        assert dentro["en_vaso"] is True
        assert fuera["en_vaso"] is False and fuera["mesh_url"] == ""
        assert not (session_subdir(sid, "meshes") / "ia_cand_002.vtp").exists()

    def test_sin_segmentar_no_hay_zonas_y_se_dice(self, resultados):
        _guardar(resultados, [_cand(-60, 10, 70)])
        s = _pedir(_sesion())
        assert s["estado"] == "listo" and "segment" in s["motivo"].lower()
        assert s["candidatos"][0]["en_vaso"] is False and s["candidatos"][0]["mesh_url"] == ""

    def test_no_se_rehacen_cada_vez(self, resultados, monkeypatch):
        sid = _sesion()
        _tubo(sid, (40, 60, 50))
        _guardar(resultados, [_cand(-60, 10, 70)])
        primera = _pedir(sid)
        monkeypatch.setattr(ia, "read_vtp", lambda *_: pytest.fail("no hacía falta leer la malla"))
        assert _pedir(sid) == primera

    def test_otra_malla_rehace_las_zonas(self, resultados):
        sid = _sesion()
        _tubo(sid, (40, 60, 50))
        _guardar(resultados, [_cand(-60, 10, 70)])
        assert _pedir(sid)["candidatos"][0]["en_vaso"] is True
        _tubo(sid, (80, 60, 50))          # la malla ya no pasa por ahí
        c = _pedir(sid)["candidatos"][0]
        assert c["en_vaso"] is False and c["mesh_url"] == ""
        assert not (session_subdir(sid, "meshes") / "ia_cand_001.vtp").exists()

    def test_otro_resultado_rehace_las_zonas(self, resultados):
        sid = _sesion()
        _tubo(sid, (40, 60, 50))
        _guardar(resultados, [_cand(-60, 10, 70), _cand(-60, 15, 70)])
        _pedir(sid)
        _guardar(resultados, [_cand(-20, 10, 70)])
        assert [c["en_vaso"] for c in _pedir(sid)["candidatos"]] == [False]
        assert list(session_subdir(sid, "meshes").glob("ia_cand_*.vtp")) == []

    def test_cambiar_la_malla_las_borra_y_no_toca_lo_demas(self, resultados):
        from services.invalidacion import olvidar_lo_medido_en_la_malla
        sid = _sesion()
        _tubo(sid, (40, 60, 50))
        _guardar(resultados, [_cand(-60, 10, 70)])
        _pedir(sid)
        ruta = session_subdir(sid, "meshes") / "ia_cand_001.vtp"
        assert ruta.exists()
        assert "ia_cand_001.vtp" in olvidar_lo_medido_en_la_malla(sid)
        assert not ruta.exists() and read_state(sid, "ia.zonas_json", "") == ""
        assert _pedir(sid)["candidatos"][0]["en_vaso"] is True and ruta.exists()

    def test_el_detector_geometrico_no_se_entera(self, resultados):
        sid = _sesion()
        _tubo(sid, (40, 60, 50))
        _geometricos(sid, [(40, 60, 50)])
        (session_subdir(sid, "meshes") / "aneurysm_cand_001.vtp").write_bytes(b"suyo")
        _guardar(resultados, [_cand(-60, 10, 70)])
        _pedir(sid)
        assert (session_subdir(sid, "meshes") / "aneurysm_cand_001.vtp").read_bytes() == b"suyo"
        assert read_state(sid, "detect.n_candidates") == "1"

    def test_una_malla_ilegible_no_tumba_la_respuesta(self, resultados):
        sid = _sesion()
        (session_subdir(sid, "meshes") / "vessel_tree.vtp").write_bytes(b"no es una malla")
        _guardar(resultados, [_cand(-60, 10, 70)])
        s = _pedir(sid)
        assert s["estado"] == "listo" and s["candidatos"][0]["en_vaso"] is False


# ── Coincidencia con el detector geométrico ──────────────────────────────── #

class TestCoincidencia:
    def _con(self, resultados, marcas, geometricos, rechazados=0):
        sid = _sesion()
        _geometricos(sid, geometricos, rechazados)
        # Las marcas, en el marco de la sesión; de más a menos confianza.
        _guardar(resultados, [_cand(x - 100, y - 50, z + 20, conf=0.9 - 0.1 * i)
                              for i, (x, y, z) in enumerate(marcas)])
        return [(c["coincide_con"], c["distancia_mm"]) for c in _pedir(sid)["candidatos"]]

    def test_el_mas_cercano(self, resultados):
        [(con, d)] = self._con(resultados, [(10, 10, 10)], [(14, 10, 10), (10, 12, 10)])
        assert con == "cand-002" and d == pytest.approx(2.0)

    def test_a_mas_de_cinco_milimetros_no(self, resultados):
        assert self._con(resultados, [(10, 10, 10)], [(15.1, 10, 10)]) == [(None, None)]

    def test_a_cinco_justos_si(self, resultados):
        [(con, d)] = self._con(resultados, [(10, 10, 10)], [(15, 10, 10)])
        assert con == "cand-001" and d == pytest.approx(5.0)

    def test_uno_a_uno_gana_la_mas_cercana(self, resultados):
        # La segunda marca está más cerca: se lo queda, aunque tenga menos confianza.
        assert self._con(resultados, [(13, 10, 10), (11, 10, 10)], [(10, 10, 10)]) == [
            (None, None), ("cand-001", pytest.approx(1.0))]

    def test_solo_con_los_aceptados(self, resultados):
        assert self._con(resultados, [(10, 10, 10)], [(40, 10, 10), (10, 10, 10)], rechazados=1) == [(None, None)]

    def test_se_calcula_con_la_lista_de_ahora(self, resultados):
        sid = _sesion()
        _guardar(resultados, [_cand(-90, -40, 30)])
        assert _pedir(sid)["candidatos"][0]["coincide_con"] is None
        _geometricos(sid, [(10, 10, 11)])
        c = _pedir(sid)["candidatos"][0]
        assert c["coincide_con"] == "cand-001" and c["distancia_mm"] == pytest.approx(1.0)
        write_state(sid, "detect.n_candidates", "0")
        assert _pedir(sid)["candidatos"][0]["coincide_con"] is None


# ── El cálculo de fondo ──────────────────────────────────────────────────── #

class TestTrabajoDeFondo:
    def test_avanza_y_termina(self, programa, resultados):
        modelo = programa("print('nnU-Net saluda'); print('basura ' * 5000, file=sys.stderr); " + EN_MARCHA)
        sid = _sesion()
        r = client.post(f"/api/detect/{sid}/ia")
        assert r.status_code == 200 and r.json()["estado"] == "en_curso"
        s = _hasta(sid, lambda s: s["avance"] and s["avance"]["hecho"] == 2)
        assert s["avance"]["total"] == 8 and s["avance"]["quedan_s"] >= 0
        (modelo / "seguir").touch()
        s = _hasta(sid, lambda s: s["estado"] != "en_curso")
        assert s["estado"] == "listo" and s["avance"] is None and s["segundos"] == 3
        # Guardado por serie: otra sesión de la misma serie ya lo tiene, y no queda nada a medias.
        assert [f.name for f in resultados.iterdir()] == [f"{SERIE}.json"]
        assert _pedir(_sesion())["estado"] == "listo"

    def test_con_resultado_no_se_vuelve_a_calcular(self, programa, resultados):
        programa("sys.exit('no hacía falta')")
        _guardar(resultados, [])
        assert client.post(f"/api/detect/{_sesion()}/ia").json()["estado"] == "listo"
        assert ia._TRABAJO is None

    @pytest.mark.parametrize("cuerpo", [
        "linea(1, 8); raise RuntimeError('C:/pacientes/JUAN PEREZ.dcm')",
        "sys.exit(0)",                                    # acaba bien y no deja nada
        "Path(args.salida).write_text('{a medias')",
        "resultado(series_uid='9.9.9')",
    ], ids=["se muere", "sin resultado", "resultado roto", "de otra serie"])
    def test_si_se_muere_se_dice_sin_rutas(self, programa, resultados, caplog, cuerpo):
        programa(cuerpo)
        sid = _sesion()
        client.post(f"/api/detect/{sid}/ia")
        s = _hasta(sid, lambda s: s["estado"] != "en_curso")
        assert s["estado"] == "error" and s["motivo"]
        for fuga in ("JUAN", "Traceback", "RuntimeError", ":/", "\\"):
            assert fuga not in s["motivo"]
        assert "JUAN" not in caplog.text            # ni en el registro: un DICOM puede llamarse como el paciente
        assert list(resultados.iterdir()) == []

    @pytest.mark.parametrize("codigo, dice", [(3, "leer"), (4, "memoria")])
    def test_los_fallos_conocidos_dicen_que_hacer(self, programa, codigo, dice):
        programa(f"sys.exit({codigo})")
        sid = _sesion()
        client.post(f"/api/detect/{sid}/ia")
        assert dice in _hasta(sid, lambda s: s["estado"] != "en_curso")["motivo"]

    def test_tras_un_error_se_puede_volver_a_intentar(self, programa):
        programa("sys.exit(1)")
        sid = _sesion()
        client.post(f"/api/detect/{sid}/ia")
        _hasta(sid, lambda s: s["estado"] == "error")
        programa("resultado()")
        assert client.post(f"/api/detect/{sid}/ia").json()["estado"] in ("en_curso", "listo")
        assert _hasta(sid, lambda s: s["estado"] != "en_curso")["estado"] == "listo"

    def test_un_python_que_no_arranca(self, programa, tmp_path, monkeypatch):
        programa("")
        falso = tmp_path / "python.exe"
        falso.write_text("esto no es un programa")
        monkeypatch.setenv("PROSPECTIVE_IA_PYTHON", str(falso))
        sid = _sesion()
        client.post(f"/api/detect/{sid}/ia")
        s = _hasta(sid, lambda s: s["estado"] != "en_curso")
        assert s["estado"] == "error" and str(tmp_path) not in s["motivo"]

    def test_cancelar_mata_el_programa(self, programa, resultados):
        modelo = programa("linea(1, 8)\nwhile True:\n"
                          "    (Path(args.modelo) / 'latido').write_text(str(time.time())); time.sleep(0.05)")
        sid = _sesion()
        client.post(f"/api/detect/{sid}/ia")
        _hasta(sid, lambda s: s["avance"])
        r = client.delete(f"/api/detect/{sid}/ia")
        assert r.status_code == 200 and r.json()["estado"] == "sin_calcular"
        assert ia._TRABAJO is None
        # Muerto de verdad, también el python que cuelga del lanzador del entorno virtual.
        time.sleep(0.5)
        antes = (modelo / "latido").read_text()
        time.sleep(0.5)
        assert (modelo / "latido").read_text() == antes
        assert _pedir(sid)["estado"] == "sin_calcular" and list(resultados.iterdir()) == []

    def test_cancelar_sin_nada_en_marcha_no_falla(self, programa):
        programa("")
        assert client.delete(f"/api/detect/{_sesion()}/ia").json()["estado"] == "sin_calcular"

    def test_de_uno_en_uno(self, programa):
        modelo = programa(EN_MARCHA)
        sid, otra = _sesion(), _sesion(OTRA_SERIE)
        client.post(f"/api/detect/{sid}/ia")
        r = client.post(f"/api/detect/{otra}/ia")
        assert r.status_code == 409 and "otro estudio" in r.json()["detail"]
        s = _pedir(otra)
        assert s["estado"] == "sin_calcular" and "otro estudio" in s["motivo"]
        # Cancelar desde la otra no toca el que está en marcha.
        assert client.delete(f"/api/detect/{otra}/ia").status_code == 200
        assert _pedir(sid)["estado"] == "en_curso"
        # Pulsar dos veces en la misma no es un error ni lanza otro.
        assert client.post(f"/api/detect/{sid}/ia").json()["estado"] == "en_curso"
        (modelo / "seguir").touch()
        assert _hasta(sid, lambda s: s["estado"] != "en_curso")["estado"] == "listo"

    def test_reanudar_el_caso_sigue_viendo_su_calculo(self, programa):
        # Guardar y reanudar da otro id de sesión al mismo estudio: el cálculo
        # de 40 minutos sigue siendo el suyo.
        modelo = programa(EN_MARCHA)
        client.post(f"/api/detect/{_sesion()}/ia")
        reanudada = _sesion()
        assert _pedir(reanudada)["estado"] == "en_curso"
        assert client.post(f"/api/detect/{reanudada}/ia").json()["estado"] == "en_curso"
        (modelo / "seguir").touch()
        assert _hasta(reanudada, lambda s: s["estado"] != "en_curso")["estado"] == "listo"

    def test_dos_a_la_vez_lanzan_uno(self, programa):
        programa("esperar('seguir')")
        sids = [_sesion(f"2.25.{n}") for n in range(1, 7)]
        codigos: list[int] = []
        hilos = [threading.Thread(target=lambda s=s: codigos.append(client.post(f"/api/detect/{s}/ia").status_code))
                 for s in sids]
        for h in hilos:
            h.start()
        for h in hilos:
            h.join()
        assert sorted(codigos) == [200] + [409] * 5

    def test_apagar_el_servidor_mata_el_programa(self, programa):
        programa("linea(1, 8); esperar('nunca')")
        sid = _sesion()
        client.post(f"/api/detect/{sid}/ia")
        _hasta(sid, lambda s: s["avance"])
        proceso = ia._TRABAJO.proceso
        ia.parar_todo()
        assert proceso.poll() is not None and ia._TRABAJO is None

    def test_no_se_lanza_si_no_aplica(self, programa):
        programa("")
        r = client.post(f"/api/detect/{_sesion(modalidad='XA')}/ia")
        assert r.status_code == 422 and "TC" in r.json()["detail"]

    def test_sin_modelo_no_se_lanza(self):
        assert client.post(f"/api/detect/{_sesion()}/ia").status_code == 422


# ── Acceso ───────────────────────────────────────────────────────────────── #

def _medico() -> tuple[int, TestClient]:
    nombre = f"med-{uuid.uuid4().hex[:8]}"
    db = SessionLocal()
    u = User(username=nombre, hashed_password=get_password_hash("x" * 12), role="medico", full_name=nombre)
    db.add(u); db.commit(); uid = u.id; db.close()
    c = anonymous_client(app)
    c.headers["Authorization"] = f"Bearer {create_access_token(subject=nombre)}"
    return uid, c


class TestAcceso:
    def test_la_sesion_de_otro_no_se_abre(self, resultados):
        _guardar(resultados, [])
        dueno_id, dueno = _medico()
        _, ajeno = _medico()
        sid = _sesion(owner_id=dueno_id)
        for metodo in ("get", "post", "delete"):
            assert getattr(ajeno, metodo)(f"/api/detect/{sid}/ia").status_code == 403
        assert dueno.get(f"/api/detect/{sid}/ia").json()["estado"] == "listo"

    def test_sin_credenciales_es_401(self):
        sid = _sesion()
        for metodo in ("get", "post", "delete"):
            assert getattr(anonymous_client(app), metodo)(f"/api/detect/{sid}/ia").status_code == 401


# ── El lanzador (ml/ia_sesion.py), sin el modelo ─────────────────────────── #

ML = Path(__file__).resolve().parents[1] / "ml"


@pytest.fixture
def lanzador(monkeypatch):
    monkeypatch.syspath_prepend(str(ML))
    import detector_ia_zenodo
    import ia_sesion
    return ia_sesion, detector_ia_zenodo


class _Predictor:
    """Lo que `ia_sesion` toca de nnU-Net: cómo se trocea el volumen y cada bloque."""

    def _internal_get_sliding_window_slicers(self, forma):
        return ["bloque"] * 3

    def _internal_maybe_mirror_and_predict(self, x):
        return x


class TestLanzador:
    def _correr(self, lanzador, monkeypatch, tmp_path, predecir):
        ia_sesion, detector = lanzador
        dicom = tmp_path / "dicom"
        _dicom(dicom)
        _dicom(dicom, serie=OTRA_SERIE, prefijo="otra", z0=500.0)
        (dicom / "otra000.dcm").unlink()                 # la otra serie tiene menos cortes
        vistos: dict = {}
        original = detector.leer_estudio

        def leer(carpeta, serie=None):
            vistos["img"], n = original(carpeta, serie)
            return vistos["img"], n

        def cargar(args):
            vistos["args"] = args
            return _Predictor(), {}

        monkeypatch.setattr("rsna_a_nnunet.recorte_cabeza",
                            lambda arr, *_: (0, arr.shape[0], 0, arr.shape[1], 0, arr.shape[2]))
        monkeypatch.setattr(detector, "leer_estudio", leer)
        monkeypatch.setattr(detector, "cargar", cargar)
        monkeypatch.setattr(detector, "sin_dormir_ni_estorbar", lambda: None)
        monkeypatch.setattr(ia_sesion, "_hilos", lambda: 4)
        monkeypatch.setattr(detector, "predecir", lambda p, img: predecir(p, img, detector))
        salida = tmp_path / "salida.json"
        codigo = ia_sesion.main(["--dicom", str(dicom), "--modelo", str(tmp_path), "--salida", str(salida),
                                 "--serie", OTRA_SERIE])
        return codigo, salida, vistos

    @staticmethod
    def _bien(p, img, _detector):
        import SimpleITK as sitk
        for _ in p._internal_get_sliding_window_slicers((1, 1, 1)):
            p._internal_maybe_mirror_and_predict("x")
        dif = np.full(sitk.GetArrayFromImage(img).shape, -5.0)
        dif[2, 10, 5] = 4.0                               # un vóxel suelto, seguro
        dif[6:8, 10:12, 5:7] = 1.0                        # una mancha mayor, menos segura
        return dif

    def test_usa_la_serie_pedida_avanza_y_deja_el_resultado(self, lanzador, monkeypatch, tmp_path, capsys):
        codigo, salida, vistos = self._correr(lanzador, monkeypatch, tmp_path, self._bien)
        assert codigo == 0
        lineas = [json.loads(l) for l in capsys.readouterr().out.splitlines() if l.startswith("{")]
        assert lineas == [{"hecho": n, "total": 3} for n in range(4)]
        assert vistos["img"].GetSize()[2] == FORMA[0] - 1          # la de --serie, no la de más cortes
        assert vistos["args"].pliegue == 1 and vistos["args"].hilos == 4 and not vistos["args"].espejo
        datos = json.loads(salida.read_text(encoding="utf-8"))
        assert datos["series_uid"] == OTRA_SERIE and datos["version"] == 1 and datos["segundos"] >= 0
        # La más segura primero, aunque sea menor; en LPS, donde estaba el vóxel.
        assert [c["volumen_mm3"] for c in datos["candidatos"]] == [pytest.approx(v, abs=0.01)
                                                                   for v in (0.56, 4.5)]
        esperado = vistos["img"].TransformIndexToPhysicalPoint((5, 10, 2))
        assert datos["candidatos"][0]["lps_mm"] == pytest.approx(esperado, abs=0.01)
        # Y el servidor lo entiende tal cual.
        assert ia.leer_resultado(salida, OTRA_SERIE) is not None
        assert [f.name for f in tmp_path.iterdir() if f.is_file()] == ["salida.json"]

    @pytest.mark.parametrize("fallo, codigo", [("agotada", 4), ("torch", 4), ("otro", 1)])
    def test_un_fallo_no_deja_resultado(self, lanzador, monkeypatch, tmp_path, fallo, codigo):
        def predecir(p, img, detector):
            raise {"agotada": detector.MemoriaAgotada("quedan 1 GB"),
                   "torch": RuntimeError("DefaultCPUAllocator: not enough memory: you tried to allocate"),
                   "otro": RuntimeError("algo")}[fallo]

        obtenido, salida, _ = self._correr(lanzador, monkeypatch, tmp_path, predecir)
        assert obtenido == codigo and not salida.exists()

    def test_una_serie_que_no_esta(self, lanzador, tmp_path):
        ia_sesion, _ = lanzador
        _dicom(tmp_path / "dicom")
        assert ia_sesion.main(["--dicom", str(tmp_path / "dicom"), "--modelo", "m",
                               "--salida", str(tmp_path / "s.json"), "--serie", "9.9"]) == 3

    def test_sin_serie_sigue_leyendo_la_de_mas_cortes(self, lanzador, monkeypatch, tmp_path):
        _, detector = lanzador
        monkeypatch.setattr("rsna_a_nnunet.recorte_cabeza",
                            lambda arr, *_: (0, arr.shape[0], 0, arr.shape[1], 0, arr.shape[2]))
        _dicom(tmp_path, serie=OTRA_SERIE, prefijo="a", z0=500.0)
        (tmp_path / "a000.dcm").unlink()
        _dicom(tmp_path)
        img, n = detector.leer_estudio(tmp_path)
        assert n == FORMA[0] and img.GetOrigin()[2] == pytest.approx(-40.0)
