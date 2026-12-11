"""La lista de dispositivos del plan que devuelve GET /api/devices (vídeo del caso).

Marca cuál es el plan con la misma regla que `report_generator._chosen_devices`:
solo la familia igual a la estrategia es el plan, el stent cuenta como
`stent_cl` si su tipo guardado es «centerline» y, sin estrategia, no hay plan.
"""
from __future__ import annotations

import os
import tempfile

_tmp = tempfile.mkdtemp(prefix="prospective_resumen_disp_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")

from fastapi.testclient import TestClient

from main import app
from models.plan import DeviceSummaryItem
from services.database import Base, engine
from services.device_state import save_coils, save_placed_clips, save_stent
from services.resumen_dispositivos import resumen_dispositivos
from services.sessions import create_session, write_state

Base.metadata.create_all(bind=engine)
client = TestClient(app, raise_server_exceptions=True)

_NOMBRE_CLIP = "Clip NAVARRO T3 30° 10 mm"
_STENT = {"name": "FD", "diameter_mm": 4.25, "length_mm": 18.4, "kind": "centerline"}


def _sesion(estrategia=None, *, clip=False, coils=(), stent=None) -> str:
    sid = create_session()
    if estrategia:
        write_state(sid, "devices.strategy", estrategia)
    if clip:
        save_placed_clips(sid, {"clips": [{
            "key": 0, "clip_id": "navarro_t3_30_10", "name": _NOMBRE_CLIP,
            "position": [1.0, 2.0, 3.0], "rotation_deg": 0.0,
        }]})
    if coils:
        save_coils(sid, [{"index": i, "name": n} for i, n in enumerate(coils)])
    if stent:
        save_stent(sid, stent)
    return sid


def test_clips_del_plan():
    sid = _sesion("clips", clip=True)
    assert resumen_dispositivos(sid) == [
        DeviceSummaryItem(kind="clips", label=_NOMBRE_CLIP, en_plan=True)]


def test_stent_con_clip_alternativo():
    sid = _sesion("stent_cl", clip=True, stent=_STENT)
    por_familia = {i.kind: i for i in resumen_dispositivos(sid)}
    assert por_familia["stent_cl"].en_plan is True
    assert por_familia["stent_cl"].label == "FD · 4,25 × 18,4 mm"
    assert por_familia["clips"].en_plan is False


def test_stent_recto_no_es_el_de_linea_central():
    sid = _sesion("stent", stent=_STENT)
    [item] = resumen_dispositivos(sid)
    assert item.kind == "stent_cl"
    assert item.en_plan is False


def test_stent_recto_con_su_estrategia():
    sid = _sesion("stent", stent={**_STENT, "kind": "straight"})
    [item] = resumen_dispositivos(sid)
    assert (item.kind, item.en_plan) == ("stent", True)


def test_sin_estrategia():
    sid = _sesion(None, clip=True, coils=("Coil A",), stent=_STENT)
    items = resumen_dispositivos(sid)
    assert {i.kind for i in items} == {"clips", "coils", "stent_cl"}
    assert all(i.en_plan is None for i in items)


def test_coils():
    sid = _sesion("coils", coils=("Coil A", "Coil B"))
    assert resumen_dispositivos(sid) == [
        DeviceSummaryItem(kind="coils", label="Coil A", en_plan=True),
        DeviceSummaryItem(kind="coils", label="Coil B", en_plan=True),
    ]


def test_sin_dispositivos():
    assert resumen_dispositivos(_sesion("clips")) == []


def test_get_devices_lo_devuelve():
    sid = _sesion("stent_cl", clip=True, stent=_STENT)
    r = client.get(f"/api/devices/{sid}")
    assert r.status_code == 200
    resumen = {i["kind"]: i for i in r.json()["summary"]}
    assert resumen["stent_cl"] == {"kind": "stent_cl", "label": "FD · 4,25 × 18,4 mm", "en_plan": True,
                                   "diameter_mm": 4.25, "length_mm": 18.4,
                                   "coverage_pct": None}
    assert resumen["clips"] == {"kind": "clips", "label": _NOMBRE_CLIP, "en_plan": False,
                                "diameter_mm": None, "length_mm": None, "coverage_pct": None}


def test_el_stent_lleva_su_diametro():
    # Revisión final (I3): el vídeo decide si el stent sigue la línea central
    # comparando la distancia de su malla al eje con su radio.
    sid = _sesion("stent", clip=True, stent={**_STENT, "kind": "straight"})
    por_familia = {i.kind: i for i in resumen_dispositivos(sid)}
    assert por_familia["stent"].diameter_mm == 4.25
    assert por_familia["clips"].diameter_mm is None


def test_el_stent_lleva_longitud_y_cobertura_guardadas():
    sid = _sesion("stent", clip=True, stent={**_STENT, "coverage_pct": 31.5})
    por_familia = {i.kind: i for i in resumen_dispositivos(sid)}
    assert por_familia["stent_cl"].length_mm == 18.4
    assert por_familia["stent_cl"].coverage_pct == 31.5
    assert por_familia["clips"].length_mm is None
