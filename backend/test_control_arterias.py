"""Orden de control de las arterias, sobre fantomas de tubos."""
from __future__ import annotations

import os

os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")

import numpy as np
import pytest
from fastapi.testclient import TestClient

from main import app
from services.database import Base, engine
from services.control_arterias import cierre_propuesto, trazar
from services.segmentation import write_vtp
from services.sessions import create_session, session_subdir, write_state
from test_centerline_sin_camino import _malla

Base.metadata.create_all(bind=engine)
client = TestClient(app, raise_server_exceptions=True)

CUELLO = (0.0, 0.0, 0.0)


def _y():
    """Madre por -x; dos hijas a ±60°. El aneurisma, en la bifurcación."""
    return _malla([((-25, 0, 0), (0, 0, 0), 1.5), ((0, 0, 0), (10, 17, 0), 1.1), ((0, 0, 0), (10, -17, 0), 1.1)])


def test_tres_arterias_que_se_juntan_en_el_cuello():
    r = trazar(_y(), CUELLO, [("m1", (-20.0, 0, 0), None), ("a", (8.0, 13.6, 0), None), ("b", (8.0, -13.6, 0), None)])
    assert [a.id for a in r] == ["m1", "a", "b"]
    assert all(a.une_a is None for a in r)
    assert r[0].largo_mm == pytest.approx(20, abs=1.5)
    assert r[0].diametro_mm == pytest.approx(3.0, abs=0.4)
    # Del cuello hacia fuera.
    assert np.linalg.norm(r[0].puntos[0]) < 1.5 < np.linalg.norm(r[0].puntos[-1])


def test_rama_que_sale_de_la_arteria_de_entrada_dice_donde_se_une():
    m = _malla([((-25, 0, 0), (0, 0, 0), 1.5), ((-10, 0, 0), (-10, 14, 0), 1.0)])
    r = trazar(m, CUELLO, [("m1", (-20.0, 0, 0), None), ("perf", (-10.0, 11.0, 0), None)])
    assert r[1].une_a == "m1"
    assert r[1].une_mm == pytest.approx(10, abs=1.5)
    assert r[1].largo_mm < 13           # solo lo suyo, sin el trozo de la madre


def test_la_misma_arteria_dos_veces_se_rechaza():
    with pytest.raises(ValueError, match="ya está marcada"):
        trazar(_y(), CUELLO, [("m1", (-20.0, 0, 0), None), ("otra", (-15.0, 0, 0), None)])


def test_un_clic_en_el_cuello_se_rechaza():
    with pytest.raises(ValueError, match="demasiado cerca"):
        trazar(_y(), CUELLO, [("m1", (-1.5, 0, 0), None)])


def test_un_vaso_que_no_llega_se_rechaza():
    m = _malla([((-25, 0, 0), (0, 0, 0), 1.5), ((-25, 20, 0), (0, 20, 0), 1.5)])
    with pytest.raises(ValueError, match="no hay camino"):
        trazar(m, CUELLO, [("otro", (-20.0, 20, 0), None)])


def test_las_lineas_trazadas_no_se_repiten(monkeypatch):
    import services.control_arterias as ca
    lineas: dict = {}
    trazar(_y(), CUELLO, [("m1", (-20.0, 0, 0), None)], lineas=lineas)
    monkeypatch.setattr(ca, "_hasta_el_cuello", lambda *a: pytest.fail("se ha vuelto a trazar"))
    r = trazar(_y(), CUELLO, [("m1", (-20.0, 0, 0), 3.0)], lineas=lineas)
    assert r[0].cierre_mm == 3.0


def test_un_vaso_que_se_ensancha_lleva_aviso():
    m = _malla([((-12, 0, 0), (0, 0, 0), 1.0), ((-25, 0, 0), (-12, 0, 0), 3.5)])
    r = trazar(m, CUELLO, [("x", (-22.0, 0, 0), None)])
    assert any("ensancha" in t for t in r[0].avisos)


@pytest.mark.parametrize("largo,esperado", [(20, 6.0), (7, 5.0), (3, 1.5)])
def test_sitio_propuesto(largo, esperado):
    assert cierre_propuesto(largo) == pytest.approx(esperado)


def test_de_punta_a_punta():
    """PUT, GET y el 422 sin aneurisma elegido."""
    sid = create_session()
    url = f"/api/control-arterias/{sid}"
    assert client.get(url).json() is None
    cuerpo = {"arterias": [{"id": "m1", "papel": "entrada", "clic": {"x": -20, "y": 0, "z": 0}}]}
    assert client.put(url, json=cuerpo).status_code == 409
    write_vtp(_y(), session_subdir(sid, "meshes") / "vessel_tree.vtp")
    assert client.put(url, json=cuerpo).status_code == 422
    for k in "xyz":
        write_state(sid, f"morpho.neck_origin_{k}", "0.0")
    r = client.put(url, json=cuerpo)
    assert r.status_code == 200, r.text
    assert r.json()["cuello_medido"] is True
    assert client.get(url).json() == r.json()
    assert client.put(url, json={"arterias": []}).json()["arterias"] == []
