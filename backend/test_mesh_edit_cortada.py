"""Una edición de malla que el navegador corta a mitad.

Las ediciones (recortar, borrar una pieza, borrar una región, la tijera,
deshacer) escriben la malla en un hilo. Si el cliente se va mientras tanto —
cierra la pestaña, pierde la red—, la corrutina de la ruta se cancela, pero el
hilo sigue y la malla cambia igual. Lo que venía después del `await` no se
ejecutaba: ni se apuntaban los vértices nuevos ni se olvidaba lo medido sobre
la malla anterior, y un informe posterior describía un aneurisma de una malla
que ya no existía.

Aquí se cancela la corrutina con el hilo parado justo antes de escribir, se le
deja acabar y se mira que la sesión quedó como tras una edición normal.
"""
from __future__ import annotations

import asyncio
import os
import tempfile
import threading

_tmp = tempfile.mkdtemp(prefix="prospective_meshedit_cortada_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")

import pytest
import vtk
from fastapi.testclient import TestClient

import routers.mesh_edit as me
from main import app
from models.detection import Position3D
from models.mesh_edit import (
    ComponentDeleteRequest,
    MeshCropRequest,
    MeshRestoreRequest,
    RegionEraseRequest,
    ScissorsRequest,
)
from services import mesh_backup
from services.database import Base, engine
from services.segmentation import read_vtp, write_vtp
from services.sessions import create_session, read_state, session_subdir, write_states
from test_scissors import _anillo, _arbol_con_rama

Base.metadata.create_all(bind=engine)
client = TestClient(app, raise_server_exceptions=True)

# Una clave de lo medido sobre la malla (services/invalidacion.CLAVES_DE_LA_MALLA).
MEDIDO = "devices.stent"
PLAN = {"a": {"x": 0, "y": 30, "z": 20}, "b": {"x": 0, "y": 30, "z": -20}}


def _sesion() -> str:
    """El árbol con su rama y, a 6 cm, una pieza suelta (el «ruido» que se borra de un clic)."""
    suelta = vtk.vtkSphereSource()
    suelta.SetCenter(60.0, 0.0, 0.0)
    suelta.SetRadius(3.0)
    suelta.Update()
    junta = vtk.vtkAppendPolyData()
    junta.AddInputData(_arbol_con_rama())
    junta.AddInputData(suelta.GetOutput())
    junta.Update()
    sid = create_session()
    write_vtp(junta.GetOutput(), session_subdir(sid, "meshes") / "vessel_tree.vtp")
    return sid


def _con_algo_medido(sid: str) -> None:
    write_states(sid, {MEDIDO: "medido sobre la malla de antes", "seg.n_vertices": "-1"})
    assert client.post(f"/api/port/{sid}", json=PLAN).json()["result"] is not None


def _vertices(sid: str) -> int:
    return read_vtp(session_subdir(sid, "meshes") / "vessel_tree.vtp").GetNumberOfPoints()


def _cortar_a_mitad(monkeypatch, ruta) -> None:
    """Lanza `ruta()` y la cancela con el hilo parado justo antes de escribir la malla."""
    dentro, seguir = threading.Event(), threading.Event()

    def parar_una_vez(original):
        def envuelto(*a, **k):
            if not dentro.is_set():
                dentro.set()
                assert seguir.wait(10)
            return original(*a, **k)
        return envuelto

    monkeypatch.setattr(me, "write_vtp", parar_una_vez(me.write_vtp))
    monkeypatch.setattr(mesh_backup, "undo", parar_una_vez(mesh_backup.undo))

    async def escenario():
        tarea = asyncio.ensure_future(ruta())
        assert await asyncio.to_thread(dentro.wait, 10), "la edición no llegó a escribir"
        tarea.cancel()
        with pytest.raises(asyncio.CancelledError):
            await tarea
        seguir.set()

    asyncio.run(escenario())   # al salir espera a que el hilo de la edición termine


def _p(x: float, y: float, z: float) -> Position3D:
    return Position3D(x=x, y=y, z=z)


EDICIONES = {
    "recortar": lambda sid: me.mesh_crop(
        sid, MeshCropRequest(mode="sphere", center=_p(0, 0, 0), radius=20)),
    "borrar una pieza": lambda sid: me.mesh_component_delete(
        sid, ComponentDeleteRequest(point=_p(63, 0, 0))),
    "borrar una región": lambda sid: me.mesh_erase_region(
        sid, RegionEraseRequest(point=_p(25, 1.5, 0), radius_mm=4)),
    "la tijera": lambda sid: me.mesh_scissors(
        sid, ScissorsRequest(points=[_p(*q) for q in _anillo(15.0)], apply=True)),
}


@pytest.mark.parametrize("nombre", list(EDICIONES))
def test_la_edicion_cortada_deja_la_sesion_como_una_edicion_normal(monkeypatch, nombre):
    sid = _sesion()
    antes = _vertices(sid)
    _con_algo_medido(sid)

    _cortar_a_mitad(monkeypatch, lambda: EDICIONES[nombre](sid))

    despues = _vertices(sid)
    assert despues != antes, "la edición del test no cambió la malla"
    # La malla cambió: lo medido sobre la anterior no puede quedarse.
    assert read_state(sid, MEDIDO, "") == ""
    puerto = client.get(f"/api/port/{sid}").json()
    assert puerto["plan"] is not None and puerto["result"] is None
    # Y la sesión dice cuántos vértices tiene la malla que hay.
    assert read_state(sid, "seg.n_vertices", "") == str(despues)


def test_deshacer_cortado_tambien_olvida_lo_medido(monkeypatch):
    sid = _sesion()
    original = _vertices(sid)
    r = client.post(f"/api/mesh-crop/{sid}", json={"mode": "sphere", "center": {"x": 0, "y": 0, "z": 0}, "radius": 20})
    assert r.status_code == 200, r.text
    assert _vertices(sid) != original
    _con_algo_medido(sid)

    _cortar_a_mitad(monkeypatch, lambda: me.mesh_restore(sid, MeshRestoreRequest(scope="undo")))

    assert _vertices(sid) == original
    assert read_state(sid, MEDIDO, "") == ""
    assert client.get(f"/api/port/{sid}").json()["result"] is None
    assert read_state(sid, "seg.n_vertices", "") == str(original)


def test_una_edicion_normal_sigue_respondiendo_igual():
    # El control: sin cortar nada, la ruta devuelve lo de siempre e invalida.
    sid = _sesion()
    _con_algo_medido(sid)
    r = client.post(f"/api/mesh-crop/{sid}", json={"mode": "sphere", "center": {"x": 0, "y": 0, "z": 0}, "radius": 20})
    assert r.status_code == 200, r.text
    assert r.json()["vertices"] == _vertices(sid)
    assert read_state(sid, MEDIDO, "") == ""
    assert read_state(sid, "seg.n_vertices", "") == str(_vertices(sid))


def test_un_clic_fallido_no_invalida_nada():
    # Borrar una pieza lejos de la superficie no quita nada: ni se gasta un paso
    # de deshacer ni se tira lo medido.
    sid = _sesion()
    _con_algo_medido(sid)
    r = client.post(f"/api/mesh-component-delete/{sid}",
                    json={"point": {"x": 500, "y": 500, "z": 500}, "max_distance_mm": 1})
    assert r.status_code == 200, r.text
    assert r.json()["removed"] is None
    assert read_state(sid, MEDIDO, "") != ""
