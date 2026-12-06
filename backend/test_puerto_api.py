# -*- coding: utf-8 -*-
"""API del puerto tubular: guardar el plan en la sesión y medirlo.

El plan (A, B, acople, diámetros) vive en el estado de la sesión; las cuentas
son las de `services/puerto.py`. Aquí se comprueba lo que añade la ruta: la
revisión, el guardado, el 422 de los planes imposibles, el reparto de la
malla y del volumen cuando faltan, y que el acople propuesto sale en mm
correctos aunque el volumen tenga el espaciado distinto en cada eje.
"""
from __future__ import annotations

import json
import os
import tempfile
import uuid

_tmp = tempfile.mkdtemp(prefix="prospective_puerto_")
os.environ.setdefault("JWT_SECRET", "test-secret-key-do-not-use-in-production")

import numpy as np
import pytest
from fastapi.testclient import TestClient

from conftest import anonymous_client
from main import app
from services import fantoma_tubos
from services.auth_service import create_access_token, get_password_hash
from services.database import Base, SessionLocal, engine
from services.db_models import User
from services.segmentation import write_vtp
from services.sessions import create_session, session_subdir, write_state

Base.metadata.create_all(bind=engine)
client = TestClient(app, raise_server_exceptions=True)

A = {"x": 0, "y": 0, "z": 42}
B = {"x": 0, "y": 0, "z": 0}


def _plan(**extra) -> dict:
    return {"a": A, "b": B, **extra}


def _guardar(sid: str, **extra):
    return client.post(f"/api/port/{sid}", json=_plan(**extra))


def _guardar_en(sid: str, za: float, zb: float, **extra):
    return client.post(f"/api/port/{sid}", json={
        "a": {"x": 60, "y": 60, "z": za}, "b": {"x": 60, "y": 60, "z": zb}, **extra})


def _sesion_con_vaso_cruzado() -> str:
    """Un vaso de 1,5 mm de radio que cruza el eje del puerto a 25 mm de A."""
    eje = np.column_stack([np.linspace(-20, 20, 81), np.zeros(81), np.full(81, 17.0)])
    sid = create_session()
    write_vtp(fantoma_tubos.tubo(eje, 1.5), session_subdir(sid, "meshes") / "vessel_tree.vtp")
    return sid


def _sesion_con_volumen(spacing_zyx, forma, rellenar) -> str:
    """Escribe la caché del volumen como lo hace `services.mpr` (z, y, x)."""
    sid = create_session()
    vol = np.full(forma, -1000.0, dtype=np.float32)
    rellenar(vol)
    meshes = session_subdir(sid, "meshes")
    np.save(meshes / "_volume.npy", vol)
    (meshes / "_volume_meta.json").write_text(json.dumps({
        "shape": list(forma), "spacing": list(spacing_zyx), "wc": 40.0, "ww": 400.0,
        "modality": "CT", "volume_id": "prueba",
    }))
    write_state(sid, "dicom.modality", "CT")
    return sid


def _cabeza_anisotropa(vol: np.ndarray) -> None:
    # Espaciado (z, y, x) = (2, 1, 0.5) mm. Losa de tejido (40 HU) con una capa
    # de hueso: hueso en z = 28..46 mm, piel hasta 52 mm, aire por encima.
    vol[8:27, 20:100, 40:200] = 40.0
    vol[14:24, 20:100, 40:200] = 1000.0


def _sesion_anisotropa() -> str:
    return _sesion_con_volumen((2, 1, 0.5), (60, 120, 240), _cabeza_anisotropa)


class TestGuardar:
    def test_guardar_devuelve_medidas(self):
        sid = create_session()
        r = _guardar(sid, dock_distance_mm=18)
        assert r.status_code == 200, r.text
        s = r.json()
        res = s["result"]
        assert res["depth_mm"] == pytest.approx(42)
        assert res["dock_to_mouth_mm"] == pytest.approx(60)
        assert res["outer_diameter_mm"] == pytest.approx(15.5)
        assert res["c"]["z"] == pytest.approx(60)
        assert s["revision"] == 1
        assert s["plan"]["dock_distance_mm"] == 18

    def test_sin_malla_no_evalua_vasos(self):
        sid = create_session()
        res = _guardar(sid).json()["result"]
        assert res["vessels_evaluated"] is False
        assert "sin segmentación" in res["vessels_reason"]
        assert res["min_clearance_mm"] is None and res["crossed"] == []

    def test_con_malla_evalua(self):
        sid = _sesion_con_vaso_cruzado()
        res = _guardar(sid).json()["result"]
        assert res["vessels_evaluated"] is True
        assert res["clearance_state"] == "interseccion"
        assert len(res["crossed"]) == 1
        assert res["crossed"][0]["depth_mm"] == pytest.approx(25, abs=1.5)

    def test_revision_solo_sube_si_cambia(self):
        sid = create_session()
        assert _guardar(sid).json()["revision"] == 1
        assert _guardar(sid).json()["revision"] == 1
        assert _guardar(sid, inner_diameter_mm=12).json()["revision"] == 2

    def test_la_revision_no_se_reinicia_al_borrar(self):
        # La ficha lleva la revisión en su código: tras quitar un plan y guardar
        # otro no puede repetir «r1» para un plan distinto.
        sid = create_session()
        primera = _guardar(sid).json()["revision"]
        borrado = client.delete(f"/api/port/{sid}").json()
        assert borrado["revision"] == 0                   # sin plan, el GET dice 0
        segunda = _guardar(sid, inner_diameter_mm=12).json()["revision"]
        assert segunda > primera
        assert client.get(f"/api/port/{sid}").json()["revision"] == segunda

    def test_plan_invalido_es_422(self):
        sid = create_session()
        r = _guardar(sid, inner_diameter_mm=50)
        assert r.status_code == 422
        assert "entre 5 y 30" in json.dumps(r.json(), ensure_ascii=False)
        assert client.get(f"/api/port/{sid}").json()["plan"] is None

    @pytest.mark.parametrize("campo", ["a", "b"])
    @pytest.mark.parametrize("valor", [float("nan"), float("inf")])
    def test_coordenadas_no_finitas_son_422(self, campo, valor):
        sid = create_session()
        cuerpo = json.dumps({**_plan(), campo: {"x": valor, "y": 0, "z": 0}})
        r = client.post(f"/api/port/{sid}", content=cuerpo,
                        headers={"Content-Type": "application/json"})
        assert r.status_code == 422
        assert client.get(f"/api/port/{sid}").json()["plan"] is None

    def test_sesion_inexistente_es_404(self):
        assert _guardar("no-existe").status_code == 404

    def test_get_y_delete(self):
        sid = create_session()
        vacio = client.get(f"/api/port/{sid}").json()
        assert vacio["plan"] is None and vacio["revision"] == 0
        _guardar(sid)
        got = client.get(f"/api/port/{sid}").json()
        assert got["plan"] is not None and got["result"]["depth_mm"] == pytest.approx(42)
        r = client.delete(f"/api/port/{sid}")
        assert r.status_code == 200
        assert r.json()["plan"] is None and r.json()["result"] is None
        assert client.get(f"/api/port/{sid}").json()["plan"] is None

    def test_guardar_no_desactualiza_el_informe(self):
        from routers.report import plan_signature
        sid = create_session()
        antes = plan_signature(sid)
        _guardar(sid, dock_distance_mm=10)
        assert plan_signature(sid) == antes


class TestDesactualizado:
    def test_hay_plan_malla_y_no_resultado_es_stale(self):
        from routers.puerto import clear_port_result
        sid = _sesion_con_vaso_cruzado()
        assert _guardar(sid).json()["stale"] is False
        clear_port_result(sid)
        s = client.get(f"/api/port/{sid}").json()
        assert s["stale"] is True and s["result"] is None and s["plan"] is not None

    def test_sin_malla_no_es_stale(self):
        from routers.puerto import clear_port_result
        sid = create_session()
        _guardar(sid)
        clear_port_result(sid)
        assert client.get(f"/api/port/{sid}").json()["stale"] is False

    def test_stored_port_devuelve_el_plan_o_none(self):
        from routers.puerto import clear_port, stored_port
        sid = create_session()
        assert stored_port(sid) is None
        _guardar(sid)
        assert stored_port(sid)["plan"]["a"]["z"] == 42
        clear_port(sid)
        assert stored_port(sid) is None


class TestGuardadosSolapados:
    """Abortar el `fetch` no para el hilo del servidor: dos guardados del mismo
    puerto pueden estar a la vez en el servidor."""

    def test_no_se_entrelazan_y_queda_el_ultimo_en_entrar(self, monkeypatch):
        import threading
        import time

        import routers.puerto as rp
        from models.puerto import PortPlanRequest

        original = rp._resultado
        dentro = threading.Event()

        def lento(session_id, plan, espaciado):
            if plan.diametro_interior_mm == 12:
                dentro.set()
                time.sleep(0.3)   # una malla grande
            return original(session_id, plan, espaciado)

        monkeypatch.setattr(rp, "_resultado", lento)
        sid = create_session()
        primero = threading.Thread(
            target=rp.set_port, args=(sid, PortPlanRequest.model_validate(_plan(inner_diameter_mm=12))))
        primero.start()
        assert dentro.wait(5)
        rp.set_port(sid, PortPlanRequest.model_validate(_plan(inner_diameter_mm=14)))
        primero.join()
        s = client.get(f"/api/port/{sid}").json()
        assert s["plan"]["inner_diameter_mm"] == 14
        assert s["result"]["outer_diameter_mm"] == pytest.approx(16)   # el resultado es de ese plan
        assert s["revision"] == 2

    def test_un_guardado_que_entro_antes_no_pisa_al_que_entro_despues(self):
        import routers.puerto as rp
        from models.puerto import PortPlanRequest

        sid = create_session()
        antes, despues = rp._turno(), rp._turno()
        rp._guardar(sid, PortPlanRequest.model_validate(_plan(inner_diameter_mm=14)), despues)
        tardio = rp._guardar(sid, PortPlanRequest.model_validate(_plan(inner_diameter_mm=12)), antes)
        assert tardio.plan.inner_diameter_mm == 14
        s = client.get(f"/api/port/{sid}").json()
        assert s["plan"]["inner_diameter_mm"] == 14
        assert s["result"]["outer_diameter_mm"] == pytest.approx(16)

    def test_un_guardado_que_entro_antes_de_quitar_no_resucita_el_plan(self):
        import routers.puerto as rp
        from models.puerto import PortPlanRequest

        sid = create_session()
        _guardar(sid)
        turno = rp._turno()
        assert client.delete(f"/api/port/{sid}").status_code == 200
        rp._guardar(sid, PortPlanRequest.model_validate(_plan(inner_diameter_mm=12)), turno)
        assert client.get(f"/api/port/{sid}").json()["plan"] is None


class TestInvalidarConUnGuardadoEnVuelo:
    """Cambiar de serie o de malla no espera al guardado que está midiendo: lo
    que ese guardado escriba después no puede deshacer la invalidación."""

    @staticmethod
    def _a_mitad_de_medir(monkeypatch, hacer):
        """Ejecuta `hacer(sid)` cuando el guardado ya leyó la malla y aún no escribió."""
        import routers.puerto as rp

        original = rp._resultado

        def medir(session_id, plan, espaciado):
            resultado = original(session_id, plan, espaciado)
            hacer(session_id)
            return resultado

        monkeypatch.setattr(rp, "_resultado", medir)

    def test_cambiar_de_serie_mientras_mide_no_resucita_el_plan(self, monkeypatch):
        import routers.puerto as rp

        sid = _sesion_con_vaso_cruzado()
        self._a_mitad_de_medir(monkeypatch, rp.clear_port)
        assert _guardar(sid).status_code == 200
        s = client.get(f"/api/port/{sid}").json()
        assert s["plan"] is None and s["result"] is None

    def test_cambiar_la_malla_mientras_mide_conserva_el_plan_y_descarta_esa_medida(self, monkeypatch):
        import routers.puerto as rp

        sid = _sesion_con_vaso_cruzado()
        self._a_mitad_de_medir(monkeypatch, rp.clear_port_result)
        devuelto = _guardar(sid, inner_diameter_mm=12).json()
        # La respuesta tampoco trae la medida: era de la malla de antes.
        assert devuelto["result"] is None and devuelto["stale"] is True
        s = client.get(f"/api/port/{sid}").json()
        assert s["plan"]["inner_diameter_mm"] == 12   # el plan es del cirujano y se queda
        assert s["result"] is None and s["stale"] is True
        assert s["revision"] == 1

    def test_un_guardado_que_entro_antes_de_cambiar_de_serie_no_escribe(self):
        import routers.puerto as rp
        from models.puerto import PortPlanRequest

        sid = create_session()
        turno = rp._turno()
        rp.clear_port(sid)
        rp._guardar(sid, PortPlanRequest.model_validate(_plan(inner_diameter_mm=12)), turno)
        assert client.get(f"/api/port/{sid}").json()["plan"] is None

    def test_un_guardado_que_entro_antes_de_cambiar_la_malla_guarda_el_plan_sin_medida(self):
        import routers.puerto as rp
        from models.puerto import PortPlanRequest

        sid = _sesion_con_vaso_cruzado()
        _guardar(sid)
        turno = rp._turno()
        rp.clear_port_result(sid)
        rp._guardar(sid, PortPlanRequest.model_validate(_plan(inner_diameter_mm=12)), turno)
        s = client.get(f"/api/port/{sid}").json()
        assert s["plan"]["inner_diameter_mm"] == 12   # no se pierde lo que el cirujano cambió
        assert s["result"] is None and s["stale"] is True

    def test_el_guardado_que_entra_despues_de_cambiar_la_malla_mide(self):
        import routers.puerto as rp

        sid = _sesion_con_vaso_cruzado()
        _guardar(sid)
        rp.clear_port_result(sid)
        s = _guardar(sid).json()
        assert s["result"] is not None and s["result"]["vessels_evaluated"] is True
        assert s["stale"] is False

    def test_un_quitar_que_entro_antes_no_borra_el_plan_guardado_despues(self):
        import routers.puerto as rp

        sid = create_session()
        _guardar(sid)
        turno = rp._turno()            # «Quitar» entra…
        _guardar(sid, inner_diameter_mm=12)   # …y un guardado posterior escribe antes
        habia, _ = rp._quitar(sid, turno, respetar_posteriores=True)
        assert habia is False          # no quitó nada: tampoco deja bloque en la auditoría
        assert client.get(f"/api/port/{sid}").json()["plan"]["inner_diameter_mm"] == 12

    def test_cambiar_de_serie_quita_el_plan_aunque_haya_un_guardado_posterior(self):
        import routers.puerto as rp

        sid = create_session()
        turno = rp._turno()            # el cambio de serie entra…
        _guardar(sid)                  # …y un guardado posterior escribe antes
        rp._quitar(sid, turno)         # sin `respetar_posteriores`: los puntos son de otro volumen
        assert client.get(f"/api/port/{sid}").json()["plan"] is None

    def test_invalidar_no_espera_al_guardado_que_esta_midiendo(self, monkeypatch):
        """Preprocesar invalida con el cerrojo del volumen cogido, y el guardado
        pide ese cerrojo con el del puerto cogido: si invalidar esperase al del
        puerto, los dos se quedarían esperándose. Con dos hilos de verdad: el
        cerrojo es reentrante y en un solo hilo esto no se vería."""
        import threading

        import routers.puerto as rp
        from models.puerto import PortPlanRequest

        original = rp._resultado
        midiendo, seguir = threading.Event(), threading.Event()

        def parado(session_id, plan, espaciado):
            resultado = original(session_id, plan, espaciado)
            midiendo.set()
            assert seguir.wait(10)
            return resultado

        monkeypatch.setattr(rp, "_resultado", parado)
        sid = _sesion_con_vaso_cruzado()
        guardado = threading.Thread(
            target=rp.set_port, args=(sid, PortPlanRequest.model_validate(_plan(inner_diameter_mm=12))))
        guardado.start()
        try:
            assert midiendo.wait(10)
            for invalidar in (rp.clear_port_result, rp.clear_port):
                hilo = threading.Thread(target=invalidar, args=(sid,))
                hilo.start()
                hilo.join(5)
                assert not hilo.is_alive(), f"{invalidar.__name__} se quedó esperando al guardado"
            # Tampoco una lectura: el GET no espera a que acabe de medir.
            lectura = threading.Thread(target=rp.get_port, args=(sid,))
            lectura.start()
            lectura.join(5)
            assert not lectura.is_alive()
        finally:
            seguir.set()
            guardado.join(10)
        assert not guardado.is_alive()
        # La serie cambió mientras medía: ese guardado no dejó nada.
        assert client.get(f"/api/port/{sid}").json()["plan"] is None

    def test_quitar_el_plan_no_lo_resucita_un_guardado_que_estaba_midiendo(self, monkeypatch):
        sid = _sesion_con_vaso_cruzado()
        _guardar(sid)

        def quitar(session_id):
            import routers.puerto as rp
            # Como el «Quitar» del panel (`delete_port`).
            rp._quitar(session_id, rp._turno(), respetar_posteriores=True)

        self._a_mitad_de_medir(monkeypatch, quitar)
        _guardar(sid, inner_diameter_mm=12)
        assert client.get(f"/api/port/{sid}").json()["plan"] is None


class TestModeloYGiro:
    """El modelo del puerto y su giro se guardan con el plan y no entran en la
    medida, que sigue siendo la del cilindro."""

    @staticmethod
    def _sin_medir(monkeypatch) -> list:
        """Hace que medir deje rastro: la lista crece con cada medida."""
        import routers.puerto as rp

        medidas: list = []
        original = rp._resultado

        def contar(session_id, plan, espaciado):
            medidas.append(plan)
            return original(session_id, plan, espaciado)

        monkeypatch.setattr(rp, "_resultado", contar)
        return medidas

    def test_se_guardan_y_se_leen_de_vuelta(self):
        sid = create_session()
        s = _guardar(sid, model_id="tubo_15x10x30", roll_deg=40).json()
        assert s["plan"]["model_id"] == "tubo_15x10x30" and s["plan"]["roll_deg"] == 40
        leido = client.get(f"/api/port/{sid}").json()["plan"]
        assert leido["model_id"] == "tubo_15x10x30" and leido["roll_deg"] == 40

    def test_por_defecto_generico_y_sin_giro(self):
        sid = create_session()
        plan = _guardar(sid).json()["plan"]
        assert plan["model_id"] is None and plan["roll_deg"] == 0

    def test_un_plan_guardado_antes_se_lee_con_los_valores_por_defecto(self):
        sid = create_session()
        viejo = {"a": A, "b": B, "dock_distance_mm": 18.0, "dock_source": "manual",
                 "inner_diameter_mm": 13.5, "wall_mm": 1.0}
        write_state(sid, "port.plan_json", json.dumps(viejo))
        write_state(sid, "port.revision", "3")
        s = client.get(f"/api/port/{sid}").json()
        assert s["plan"]["model_id"] is None and s["plan"]["roll_deg"] == 0
        assert s["plan"]["dock_distance_mm"] == 18 and s["revision"] == 3
        # Volver a guardarlo tal cual no es otro plan: la revisión va en el código de la ficha.
        assert _guardar(sid, dock_distance_mm=18).json()["revision"] == 3

    @pytest.mark.parametrize("enviado, guardado", [(370, 10), (-10, 350), (360, 0), (720.5, 0.5), (359.5, 359.5)])
    def test_el_giro_se_envuelve(self, enviado, guardado):
        sid = create_session()
        assert _guardar(sid, roll_deg=enviado).json()["plan"]["roll_deg"] == pytest.approx(guardado)

    @pytest.mark.parametrize("valor", [float("nan"), float("inf")])
    def test_un_giro_no_finito_es_422(self, valor):
        sid = create_session()
        r = client.post(f"/api/port/{sid}", content=json.dumps(_plan(roll_deg=valor)),
                        headers={"Content-Type": "application/json"})
        assert r.status_code == 422
        assert client.get(f"/api/port/{sid}").json()["plan"] is None

    def test_un_modelo_que_no_esta_en_el_catalogo_se_conserva(self):
        sid = create_session()
        assert _guardar(sid, model_id="ya-no-esta").json()["plan"]["model_id"] == "ya-no-esta"

    def test_un_modelo_vacio_es_el_generico(self):
        sid = create_session()
        assert _guardar(sid, model_id="").json()["plan"]["model_id"] is None

    def test_cambiar_solo_el_giro_conserva_la_medida_y_no_vuelve_a_medir(self, monkeypatch):
        sid = _sesion_con_vaso_cruzado()
        antes = _guardar(sid, model_id="m", roll_deg=0).json()
        medidas = self._sin_medir(monkeypatch)
        s = _guardar(sid, model_id="m", roll_deg=90).json()
        assert medidas == []
        assert s["result"] == antes["result"] and s["result"]["vessels_evaluated"] is True
        assert s["stale"] is False
        assert s["plan"]["roll_deg"] == 90
        assert s["revision"] == antes["revision"] + 1     # la ficha nombra el giro: es otra revisión
        assert client.get(f"/api/port/{sid}").json() == s

    def test_cambiar_solo_el_modelo_conserva_la_medida(self, monkeypatch):
        sid = _sesion_con_vaso_cruzado()
        antes = _guardar(sid).json()
        medidas = self._sin_medir(monkeypatch)
        s = _guardar(sid, model_id="tubo_15x10x30").json()
        assert medidas == [] and s["result"] == antes["result"]
        assert s["plan"]["model_id"] == "tubo_15x10x30"
        # Y volver al genérico, igual.
        s2 = _guardar(sid).json()
        assert medidas == [] and s2["result"] == antes["result"] and s2["plan"]["model_id"] is None

    def test_con_el_acople_del_hueso_se_conservan_la_distancia_y_la_medida(self, monkeypatch):
        sid = _sesion_anisotropa()
        antes = _guardar_en(sid, 40, 20, dock_source="hueso").json()
        assert antes["plan"]["dock_distance_mm"] == pytest.approx(6.5, abs=0.01)
        medidas = self._sin_medir(monkeypatch)
        # El navegador manda la distancia vacía cuando la pone el servidor.
        s = _guardar_en(sid, 40, 20, dock_source="hueso", roll_deg=30).json()
        assert medidas == []
        assert s["plan"]["dock_distance_mm"] == antes["plan"]["dock_distance_mm"]
        assert s["result"] == antes["result"] and s["dock_note"] == antes["dock_note"]

    def test_si_cambia_algo_que_se_mide_se_mide(self, monkeypatch):
        sid = _sesion_con_vaso_cruzado()
        _guardar(sid, roll_deg=10)
        medidas = self._sin_medir(monkeypatch)
        s = _guardar(sid, roll_deg=20, inner_diameter_mm=12).json()
        assert len(medidas) == 1
        assert s["result"]["outer_diameter_mm"] == pytest.approx(14)
        assert s["plan"]["roll_deg"] == 20
        s = _guardar(sid, roll_deg=30, inner_diameter_mm=12, dock_distance_mm=10).json()
        assert len(medidas) == 2 and s["result"]["dock_to_mouth_mm"] == pytest.approx(52)

    def test_guardar_lo_mismo_otra_vez_vuelve_a_medir(self, monkeypatch):
        # Es la manera de pedir la medida de nuevo: no se ataja.
        sid = _sesion_con_vaso_cruzado()
        _guardar(sid, roll_deg=10)
        medidas = self._sin_medir(monkeypatch)
        assert _guardar(sid, roll_deg=10).json()["revision"] == 1
        assert len(medidas) == 1

    def test_con_la_medida_descartada_cambiar_el_giro_mide(self, monkeypatch):
        import routers.puerto as rp

        sid = _sesion_con_vaso_cruzado()
        _guardar(sid)
        rp.clear_port_result(sid)
        medidas = self._sin_medir(monkeypatch)
        s = _guardar(sid, roll_deg=45).json()
        assert len(medidas) == 1
        assert s["result"] is not None and s["stale"] is False and s["plan"]["roll_deg"] == 45

    def test_un_giro_que_entro_antes_de_cambiar_la_malla_no_deja_medida(self):
        import routers.puerto as rp
        from models.puerto import PortPlanRequest

        sid = _sesion_con_vaso_cruzado()
        _guardar(sid)
        turno = rp._turno()
        rp.clear_port_result(sid)
        rp._guardar(sid, PortPlanRequest.model_validate(_plan(roll_deg=45)), turno)
        s = client.get(f"/api/port/{sid}").json()
        assert s["plan"]["roll_deg"] == 45
        assert s["result"] is None and s["stale"] is True

    def test_un_giro_que_entro_antes_de_quitar_no_resucita_el_plan(self):
        import routers.puerto as rp
        from models.puerto import PortPlanRequest

        sid = _sesion_con_vaso_cruzado()
        _guardar(sid)
        turno = rp._turno()
        assert client.delete(f"/api/port/{sid}").status_code == 200
        rp._guardar(sid, PortPlanRequest.model_validate(_plan(roll_deg=45)), turno)
        assert client.get(f"/api/port/{sid}").json()["plan"] is None

    def test_un_giro_que_entro_antes_no_pisa_al_plan_que_entro_despues(self):
        import routers.puerto as rp
        from models.puerto import PortPlanRequest

        sid = _sesion_con_vaso_cruzado()
        _guardar(sid)
        antes, despues = rp._turno(), rp._turno()
        rp._guardar(sid, PortPlanRequest.model_validate(_plan(roll_deg=200)), despues)
        tardio = rp._guardar(sid, PortPlanRequest.model_validate(_plan(roll_deg=45)), antes)
        assert tardio.plan.roll_deg == 200
        assert client.get(f"/api/port/{sid}").json()["plan"]["roll_deg"] == 200

    def test_el_giro_no_cambia_la_medida(self):
        a, b = create_session(), create_session()
        sin = _guardar(a, dock_distance_mm=18).json()["result"]
        con = _guardar(b, dock_distance_mm=18, model_id="m", roll_deg=77).json()["result"]
        sin.pop("computed_at"); con.pop("computed_at")
        assert sin == con


def _medico() -> tuple[int, TestClient]:
    nombre = f"med-{uuid.uuid4().hex[:8]}"
    db = SessionLocal()
    u = User(username=nombre, hashed_password=get_password_hash("x" * 12),
             role="medico", full_name=nombre)
    db.add(u); db.commit(); uid = u.id; db.close()
    c = anonymous_client(app)
    c.headers["Authorization"] = f"Bearer {create_access_token(subject=nombre)}"
    return uid, c


class TestAcceso:
    def test_ruta_usa_session_id(self):
        # La sesión es de otro médico: el control central tiene que cerrarla.
        dueno_id, _ = _medico()
        _, ajeno = _medico()
        sid = create_session(owner_id=dueno_id)
        assert ajeno.get(f"/api/port/{sid}").status_code in (403, 404)
        assert ajeno.post(f"/api/port/{sid}", json=_plan()).status_code in (403, 404)
        assert ajeno.delete(f"/api/port/{sid}").status_code in (403, 404)
        assert ajeno.post(f"/api/port/{sid}/proponer-acople", json=_plan()).status_code in (403, 404)


class TestAcople:
    def test_acople_hueso_sin_volumen(self):
        sid = create_session()
        write_state(sid, "dicom.modality", "CT")
        s = _guardar(sid, dock_source="hueso").json()
        assert s["plan"]["dock_distance_mm"] is None
        assert s["dock_note"] == "no hay volumen cargado"
        assert s["result"]["c"] is None

    def test_acople_manual_no_lleva_nota(self):
        sid = create_session()
        assert _guardar(sid, dock_distance_mm=5).json()["dock_note"] == ""

    def test_proponer_acople_fuera_de_la_cabeza(self):
        # A en el aire: detrás no hay hueso que encontrar.
        sid = _sesion_anisotropa()
        r = client.post(f"/api/port/{sid}/proponer-acople", json={
            "a": {"x": 60, "y": 60, "z": 100}, "b": {"x": 60, "y": 60, "z": 80}})
        assert r.status_code == 200, r.text
        assert r.json()["distance_mm"] is None
        assert r.json()["reason"]

    def test_proponer_acople_solo_en_tc(self):
        sid = _sesion_anisotropa()
        write_state(sid, "dicom.modality", "MR")
        r = client.post(f"/api/port/{sid}/proponer-acople", json={
            "a": {"x": 60, "y": 60, "z": 40}, "b": {"x": 60, "y": 60, "z": 20}})
        assert r.json() == {"distance_mm": None, "reason": "la propuesta solo existe en TC"}

    def test_proponer_acople_en_mm_con_espaciado_anisotropo(self):
        # El meta del volumen trae el espaciado como (z, y, x); el servicio del
        # acople lo espera como (x, y, z). Con (2, 1, 0.5) un orden equivocado
        # lee otros vóxeles y no encuentra este hueso.
        sid = _sesion_anisotropa()
        r = client.post(f"/api/port/{sid}/proponer-acople", json={
            "a": {"x": 60, "y": 60, "z": 40}, "b": {"x": 60, "y": 60, "z": 20}})
        assert r.status_code == 200, r.text
        # El último vóxel de hueso llega a z = 47 mm (vóxel de 2 mm): a 6,5 mm de A.
        assert r.json()["distance_mm"] == pytest.approx(6.5, abs=0.01)
        assert r.json()["reason"] == ""

    def test_guardar_con_hueso_usa_la_propuesta_y_la_recalcula(self):
        sid = _sesion_anisotropa()
        s = _guardar_en(sid, 40, 20, dock_source="hueso").json()
        assert s["plan"]["dock_distance_mm"] == pytest.approx(6.5, abs=0.01)
        assert s["dock_note"] == ""
        # Mover A cambia la propuesta sola: el hueso sigue acabando en z = 47 mm: ahora a 4,5 mm.
        s2 = _guardar_en(sid, 42, 20, dock_source="hueso").json()
        assert s2["plan"]["dock_distance_mm"] == pytest.approx(4.5, abs=0.01)
        assert s2["revision"] == s["revision"] + 1


# ── La serie con la que se marcaron A y B ───────────────────────────────────── #

def test_un_guardado_de_otra_serie_no_se_escribe_y_es_409():
    """El navegador lo mandó antes de cambiar de serie y llegó después: sus A y B
    son puntos del volumen anterior. Antes se escribían sobre la serie nueva."""
    sid = create_session()
    write_state(sid, "dicom.series_id", "serie-nueva")
    r = _guardar(sid, series_id="serie-vieja")
    assert r.status_code == 409
    assert "otra serie" in r.json()["detail"]
    assert client.get(f"/api/port/{sid}").json()["plan"] is None


def test_con_la_serie_vigente_se_guarda_y_la_serie_no_entra_en_el_plan():
    sid = create_session()
    write_state(sid, "dicom.series_id", "1.2.3")
    r = _guardar(sid, series_id="1.2.3")
    assert r.status_code == 200, r.text
    estado = r.json()
    assert estado["plan"] is not None
    assert estado["plan"].get("series_id") is None
    # Guardar lo mismo otra vez no es otra revisión por llevar la serie.
    assert _guardar(sid, series_id="1.2.3").json()["revision"] == estado["revision"]


def test_sin_serie_en_la_peticion_se_guarda_como_antes():
    # Un cliente anterior, o una sesión sin serie elegida, no la manda.
    sid = create_session()
    write_state(sid, "dicom.series_id", "1.2.3")
    assert _guardar(sid).status_code == 200
