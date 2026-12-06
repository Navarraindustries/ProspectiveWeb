"""Ficha dimensional del puerto tubular: una página en PDF (más la lista de
vasos atravesados cuando no cabe en ella), sin datos del paciente.

Se comprueba el texto que sale en el PDF (lo que lee quien la recibe), la
geometría en LPS, que no haya veredictos y que el endpoint deje su rastro en la
auditoría: generar la ficha y quitar el plan sí, guardar un plan no.
"""
from __future__ import annotations

import json
import uuid

import numpy as np
import pymupdf
import pytest
from fastapi.testclient import TestClient

from main import app
from services.audit import ACT_PORT_PLAN_DELETED, ACT_PORT_SHEET_GENERATED, SkullChain
from services.database import SessionLocal
from services.db_models import Patient, PlanningSession
from services.puerto import PlanPuerto, ResultadoVasos, VasoAtravesado, medir
from services.puerto_ficha import (
    codigo_de_caso,
    datos_de_ficha,
    render_ficha,
    titulo_de,
)
from services.sessions import create_session, session_subdir

client = TestClient(app, raise_server_exceptions=True)

CAUTELAS = (
    "Distancias estimadas sobre imagen previa a la cirugía.",
    "El cerebro se desplaza al abrir.",
    "No indica que el corredor sea seguro.",
    "No es un plano liberado para fabricación",
)
NO_EVALUADO = ResultadoVasos(evaluado=False, motivo="sin segmentación de vasos")
SESION = "abcdef1234"


def _plan(acople: float | None = 18.0, a=(0.0, 0.0, 42.0)) -> PlanPuerto:
    return PlanPuerto(a=a, b=(0.0, 0.0, 0.0), distancia_acople_mm=acople)


def _datos(plan=None, vasos=NO_EVALUADO, a_paciente=None, revision=1, **modelo) -> dict:
    plan = plan or _plan()
    return datos_de_ficha(SESION, revision, plan, medir(plan), vasos,
                          serie_uid="1.2.826.0.1.3680043.8.498.1", modalidad="CT",
                          espaciado=(0.5, 0.5, 1.0), a_paciente=a_paciente, **modelo)


def _paginas(datos: dict, tmp_path) -> list[str]:
    pdf = render_ficha(datos, tmp_path / "ficha.pdf")
    return [p.get_text() for p in pymupdf.open(str(pdf))]


def _texto(datos: dict, tmp_path) -> str:
    paginas = _paginas(datos, tmp_path)
    assert len(paginas) == 1
    return paginas[0]


def _sin_espacios(t: str) -> str:
    return " ".join(t.split())


def test_codigo_de_caso():
    assert codigo_de_caso("abcdef1234", 3) == "PT-abcdef12-r3"


def test_la_ficha_lleva_las_medidas(tmp_path):
    t = _texto(_datos(), tmp_path)
    for esperado in ("42,0", "60,0", "15,5", "PT-abcdef12-r1",
                     "Ficha de puerto tubular", "prototipo genérico",
                     "1.2.826.0.1.3680043.8.498.1", "CT"):
        assert esperado in t, esperado
    assert "Sin definir: interfaz del acople, obturador, material y proceso. Sin aprobar." \
        in _sin_espacios(t)


def test_la_ficha_lleva_las_cautelas(tmp_path):
    t = _sin_espacios(_texto(_datos(), tmp_path))
    for c in CAUTELAS:
        assert c in t, c


def test_sin_acople(tmp_path):
    t = _texto(_datos(plan=_plan(acople=None)), tmp_path)
    assert "acople sin definir" in t


def test_con_vasos_lista_los_atravesados(tmp_path):
    vasos = ResultadoVasos(
        evaluado=True, separacion_min_mm=-1.5, punto=(0.0, 0.0, 17.0), profundidad_mm=25.0,
        estado="interseccion", resolucion_malla_mm=0.4,
        atravesados=(VasoAtravesado(profundidad_mm=25.0, calibre_mm=3.2, vertices=40),))
    t = _texto(_datos(vasos=vasos), tmp_path)
    assert "-1,5" in t and "0,4" in t and "25,0" in t and "3,2" in t
    assert "no evaluado" not in t


def _plan_hueso() -> PlanPuerto:
    return PlanPuerto(a=(0.0, 0.0, 42.0), b=(0.0, 0.0, 0.0), distancia_acople_mm=6.5,
                      origen_acople="hueso")


def test_acople_desde_el_hueso_lo_dice(tmp_path):
    # Una distancia propuesta no puede leerse igual que una medida a mano.
    t = _sin_espacios(_texto(_datos(plan=_plan_hueso()), tmp_path))
    assert "6,5 mm · estimado sobre el hueso de la TC" in t


def test_acople_a_mano_no_lleva_el_rotulo(tmp_path):
    t = _sin_espacios(_texto(_datos(), tmp_path))
    assert "18,0 mm" in t
    assert "estimado sobre el hueso" not in t


def _vasos_atravesados(n: int) -> ResultadoVasos:
    return ResultadoVasos(
        evaluado=True, separacion_min_mm=-1.5, punto=(0.0, 0.0, 17.0), profundidad_mm=5.0,
        estado="interseccion", resolucion_malla_mm=0.4,
        atravesados=tuple(VasoAtravesado(5.0 * (i + 1), 1.2, 101 + i) for i in range(n)))


def test_hasta_cuatro_vasos_caben_en_la_pagina(tmp_path):
    # El peor caso para el tamaño: acople del hueso (una fila más) y geometría LPS.
    t = _texto(_datos(plan=_plan_hueso(), vasos=_vasos_atravesados(4), a_paciente=np.eye(4)), tmp_path)
    for vertices in ("101", "102", "103", "104"):
        assert vertices in t, vertices
    assert "más" not in t


def test_con_mas_de_cuatro_vasos_la_lista_entera_va_en_la_pagina_siguiente(tmp_path):
    # La primera página no crece (el esquema y las cautelas siguen en ella), pero
    # la ficha no puede callarse vasos que el eje atraviesa.
    datos = _datos(plan=_plan_hueso(), vasos=_vasos_atravesados(7), a_paciente=np.eye(4))
    primera, segunda = _paginas(datos, tmp_path)
    assert "y 3 más: la lista completa está en la página 2" in _sin_espacios(primera)
    assert "Cautelas" in primera
    for vertices in ("101", "102", "103", "104"):
        assert vertices in primera, vertices
    for vertices in ("105", "106", "107"):
        assert vertices not in primera, vertices
    assert "Vasos atravesados (7)" in _sin_espacios(segunda)
    assert datos["codigo"] in segunda   # una hoja suelta dice de qué ficha es
    assert "página 2" in _sin_espacios(segunda)
    for i in range(7):
        assert str(101 + i) in segunda, i


def test_una_lista_muy_larga_sigue_en_mas_paginas_con_su_encabezado(tmp_path):
    datos = _datos(vasos=_vasos_atravesados(150))
    paginas = _paginas(datos, tmp_path)
    assert len(paginas) >= 3
    anexo = "\n".join(paginas[1:])
    for i in (0, 74, 149):
        assert str(101 + i) in anexo, i
    for n, pagina in enumerate(paginas[1:], 2):
        assert "Profundidad desde A (mm)" in pagina   # el encabezado se repite
        # Cada hoja del anexo dice de qué ficha es y qué página es.
        assert f"{datos['codigo']} · página {n}" in _sin_espacios(pagina), n


def test_con_modelo_lleva_su_linea(tmp_path):
    t = _sin_espacios(_texto(_datos(modelo="13 × 8 × 30 mm", giro_deg=40.0), tmp_path))
    assert "Modelo 13 × 8 × 30 mm · giro 40°" in t
    # La medida sigue siendo la del cilindro: sus filas no cambian.
    assert "Ø exterior 15,5 mm" in t


def test_el_giro_con_decimales_lleva_coma(tmp_path):
    t = _sin_espacios(_texto(_datos(modelo="13 × 8 × 30 mm", giro_deg=22.5), tmp_path))
    assert "Modelo 13 × 8 × 30 mm · giro 22,5°" in t


def test_sin_modelo_la_ficha_no_cambia(tmp_path):
    sin, con_giro = _datos(), _datos(giro_deg=40.0)   # un giro sin modelo no dice nada: el genérico es redondo
    con_giro["fecha"] = sin["fecha"]                  # por si entre una y otra cambia el minuto
    assert _texto(con_giro, tmp_path) == _texto(sin, tmp_path)
    assert "Modelo" not in _texto(sin, tmp_path)
    assert "giro" not in _texto(con_giro, tmp_path)


def test_con_modelo_el_titulo_lo_nombra(tmp_path):
    t = _sin_espacios(_texto(_datos(modelo="13 × 8 × 30 mm", giro_deg=40.0), tmp_path))
    assert "Ficha de puerto tubular · 13 × 8 × 30 mm (versión provisional)" in t
    assert "prototipo genérico" not in t


def test_sin_modelo_el_titulo_es_el_generico(tmp_path):
    assert titulo_de(_datos()) == "Ficha de puerto tubular · prototipo genérico"
    assert titulo_de(_datos(giro_deg=40.0)) == "Ficha de puerto tubular · prototipo genérico"


def test_el_titulo_va_en_los_metadatos_del_pdf(tmp_path):
    pdf = render_ficha(_datos(modelo="13 × 8 × 30 mm", giro_deg=0.0), tmp_path / "ficha.pdf")
    assert pymupdf.open(str(pdf)).metadata["title"] ==         "Ficha de puerto tubular · 13 × 8 × 30 mm (versión provisional)"


def test_un_nombre_raro_en_el_titulo_no_rompe_la_ficha(tmp_path):
    t = _sin_espacios(_texto(_datos(modelo="Tubo <b>&amp; ñandú", giro_deg=0.0), tmp_path))
    assert "Ficha de puerto tubular · Tubo <b>&amp; ñandú (versión provisional)" in t


def test_con_modelo_la_ficha_sigue_en_una_pagina(tmp_path):
    # El peor caso para el tamaño, con la fila del modelo: `_texto` exige una sola página.
    datos = _datos(plan=_plan_hueso(), vasos=_vasos_atravesados(4), a_paciente=np.eye(4),
                   modelo="13 × 8 × 30 mm", giro_deg=359.5)
    t = _sin_espacios(_texto(datos, tmp_path))
    assert "Modelo 13 × 8 × 30 mm · giro 359,5°" in t
    assert "Cautelas" in t and "104" in t


def test_un_nombre_de_fichero_raro_no_rompe_la_ficha(tmp_path):
    # Sin el patrón de medidas el nombre del modelo es el del fichero, tal cual.
    t = _sin_espacios(_texto(_datos(modelo="Tubo <b>&amp; ñandú", giro_deg=0.0), tmp_path))
    assert "Tubo <b>&amp; ñandú · giro 0°" in t


def test_sin_vasos(tmp_path):
    t = _texto(_datos(), tmp_path)
    assert "no evaluado" in t
    assert "sin segmentación de vasos" in t


def test_lps_del_caso_espejo():
    a = (10.0, 5.0, 42.0)
    plan = _plan(a=a)
    directo = _datos(plan, a_paciente=np.eye(4))
    espejo = _datos(plan, a_paciente=np.diag([-1.0, 1.0, 1.0, 1.0]))
    lps = {p["nombre"]: p["lps"] for p in directo["puntos"]}
    lps_espejo = {p["nombre"]: p["lps"] for p in espejo["puntos"]}
    assert lps["A"][0] == pytest.approx(10.0)
    assert lps_espejo["A"][0] == pytest.approx(-lps["A"][0])
    assert lps_espejo["A"][1:] == pytest.approx(lps["A"][1:])


def test_lps_aparece_en_el_texto(tmp_path):
    plan = _plan(a=(10.0, 5.0, 42.0))
    t = _texto(_datos(plan, a_paciente=np.diag([-1.0, 1.0, 1.0, 1.0])), tmp_path)
    assert "-10,0" in t
    assert "geometría de la serie no disponible" not in t


def test_sin_geometria_de_serie(tmp_path):
    t = _texto(_datos(a_paciente=None), tmp_path)
    assert "geometría de la serie no disponible" in t


def test_ningun_veredicto(tmp_path):
    vasos = ResultadoVasos(
        evaluado=True, separacion_min_mm=-1.5, punto=(0.0, 0.0, 17.0), profundidad_mm=25.0,
        estado="interseccion", resolucion_malla_mm=0.4,
        atravesados=(VasoAtravesado(25.0, 3.2, 40),))
    for datos in (_datos(), _datos(vasos=vasos, a_paciente=np.eye(4))):
        t = _sin_espacios(_texto(datos, tmp_path)).lower()
        # «seguro» solo vive en la cautela que lo niega: fuera de ella no aparece.
        t = t.replace("no indica que el corredor sea seguro.", "")
        for palabra in ("viable", "no viable", "revisar", "seguro"):
            assert palabra not in t, palabra


# --- Endpoint --------------------------------------------------------------

A = {"x": 0, "y": 0, "z": 42}
B = {"x": 0, "y": 0, "z": 0}
PLAN_API = {"a": A, "b": B, "dock_distance_mm": 18}


def _eventos(accion: str, sid: str) -> list[dict]:
    out = []
    for b in SkullChain.instance().bloques_de_accion(accion):
        b["payload"] = json.loads(b["payload_json"])
        if b["payload"].get("session_id") == sid:
            out.append(b)
    return out


def test_sin_plan_es_404():
    sid = create_session()
    r = client.get(f"/api/port/{sid}/ficha")
    assert r.status_code == 404
    assert "puerto" in r.json()["detail"].lower()
    assert not _eventos(ACT_PORT_SHEET_GENERATED, sid)


def test_endpoint_devuelve_el_pdf_y_lo_deja_en_reports():
    sid = create_session()
    client.post(f"/api/port/{sid}", json=PLAN_API)
    r = client.get(f"/api/port/{sid}/ficha")
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("application/pdf")
    assert r.content[:5] == b"%PDF-"
    assert (session_subdir(sid, "reports") / "puerto_ficha.pdf").read_bytes() == r.content
    texto = "\n".join(p.get_text() for p in pymupdf.open(stream=r.content, filetype="pdf"))
    assert f"PT-{sid[:8]}-r1" in texto
    # Sin DICOM en la sesión no hay geometría, y la ficha sale igual.
    assert "geometría de la serie no disponible" in texto


def test_endpoint_audita():
    sid = create_session()
    assert client.post(f"/api/port/{sid}", json=PLAN_API).status_code == 200
    assert not _eventos(ACT_PORT_SHEET_GENERATED, sid)
    assert not _eventos(ACT_PORT_PLAN_DELETED, sid)       # guardar no deja registro

    assert client.get(f"/api/port/{sid}/ficha").status_code == 200
    ficha = _eventos(ACT_PORT_SHEET_GENERATED, sid)
    assert len(ficha) == 1
    assert ficha[0]["username"] == "admin"
    assert ficha[0]["payload"]["code"] == f"PT-{sid[:8]}-r1"

    assert client.delete(f"/api/port/{sid}").status_code == 200
    quitado = _eventos(ACT_PORT_PLAN_DELETED, sid)
    assert len(quitado) == 1 and quitado[0]["username"] == "admin"
    assert len(_eventos(ACT_PORT_SHEET_GENERATED, sid)) == 1


def test_quitar_sin_plan_no_audita():
    sid = create_session()
    assert client.delete(f"/api/port/{sid}").status_code == 200
    assert not _eventos(ACT_PORT_PLAN_DELETED, sid)


def test_sin_datos_del_paciente():
    nombre, apellido = "Zenobia", "Quintanilla-Vallejo"
    historia, nacimiento = f"HC-{uuid.uuid4().hex[:8]}", "1961-03-17"
    db = SessionLocal()
    p = Patient(surname=apellido, given_name=nombre, hospital_id=historia, dob=nacimiento)
    db.add(p); db.commit()
    sid = create_session()
    db.add(PlanningSession(session_id=sid, patient_id=p.id, label=f"{nombre} {apellido}"))
    db.commit(); db.close()

    client.post(f"/api/port/{sid}", json=PLAN_API)
    r = client.get(f"/api/port/{sid}/ficha")
    assert r.status_code == 200, r.text
    texto = "\n".join(p.get_text() for p in pymupdf.open(stream=r.content, filetype="pdf"))
    # Control positivo: el extractor sí lee este documento.
    assert f"PT-{sid[:8]}-r1" in texto
    for dato in (nombre, apellido, historia, nacimiento, "1961", "17/03"):
        assert dato not in texto, dato


def test_la_fecha_es_la_hora_local_con_su_desfase():
    """La ficha salió fechada el 3 de diciembre a las 22:11 del 2: iba en UTC.
    Lleva la hora local de quien la genera y dice su desfase."""
    from datetime import datetime, timedelta, timezone
    bogota = timezone(timedelta(hours=-5))
    ahora = datetime(2026, 12, 3, 3, 10, tzinfo=timezone.utc).astimezone(bogota)
    plan = _plan()
    d = datos_de_ficha(SESION, 1, plan, medir(plan), NO_EVALUADO, serie_uid="1.2", modalidad="CT",
                       espaciado=(0.5, 0.5, 1.0), a_paciente=None, ahora=ahora)
    assert d["fecha"] == "2026-12-02 22:10 (UTC-05:00)"


def test_la_fecha_sale_en_la_ficha(tmp_path):
    from datetime import datetime, timedelta, timezone
    ahora = datetime(2026, 12, 2, 22, 10, tzinfo=timezone(timedelta(hours=-5)))
    plan = _plan()
    d = datos_de_ficha(SESION, 1, plan, medir(plan), NO_EVALUADO, serie_uid="1.2", modalidad="CT",
                       espaciado=(0.5, 0.5, 1.0), a_paciente=None, ahora=ahora)
    assert "2026-12-02 22:10 (UTC-05:00)" in _sin_espacios(_texto(d, tmp_path))
