"""Las cuentas del puerto tubular: profundidad, acople y diámetro exterior.

El puerto es un cilindro recto entre una entrada A y una boca B, con un acople
C sobre el mismo eje, fuera de A. Aquí solo se fijan las longitudes y los
rangos admitidos; todo en milímetros.
"""
from __future__ import annotations

import math

import pytest

from services.puerto import MedidasPuerto, PlanInvalido, PlanPuerto, medir


def test_ejemplo_del_dossier():
    m = medir(PlanPuerto(a=(0, 0, 0), b=(0, 0, 42), distancia_acople_mm=18))
    assert isinstance(m, MedidasPuerto)
    assert m.profundidad_mm == pytest.approx(42)
    assert m.acople_a_boca_mm == pytest.approx(60)
    assert m.c == pytest.approx((0, 0, -18))
    assert m.eje == pytest.approx((0, 0, 1))
    assert m.diametro_exterior_mm == pytest.approx(15.5)
    assert m.inicio == pytest.approx(m.c)


def test_sin_acople_el_cilindro_empieza_en_a():
    plan = PlanPuerto(a=(1, 2, 3), b=(1, 2, 43), distancia_acople_mm=None)
    m = medir(plan)
    assert m.acople_a_boca_mm is None
    assert m.c is None
    assert m.inicio == plan.a


def test_puntos_coincidentes_se_rechazan():
    with pytest.raises(PlanInvalido):
        medir(PlanPuerto(a=(0, 0, 0), b=(0, 0, 0.5)))


@pytest.mark.parametrize(
    "campo, valor",
    [
        ("diametro_interior_mm", 4.9),
        ("diametro_interior_mm", 30.1),
        ("pared_mm", 0.29),
        ("pared_mm", 3.1),
        ("distancia_acople_mm", -1.0),
        ("distancia_acople_mm", 80.1),
    ],
)
def test_fuera_de_rango_se_rechaza(campo, valor):
    with pytest.raises(PlanInvalido):
        medir(PlanPuerto(a=(0, 0, 0), b=(0, 0, 40), **{campo: valor}))


def test_los_mensajes_llevan_coma_decimal():
    # El panel los enseña tal cual: lo que lee una persona va con coma.
    with pytest.raises(PlanInvalido, match=r"entre 0,3 y 3 mm \(recibido 0,29\)"):
        medir(PlanPuerto(a=(0, 0, 0), b=(0, 0, 40), pared_mm=0.29))
    with pytest.raises(PlanInvalido, match=r"están a 0,50 mm"):
        medir(PlanPuerto(a=(0, 0, 0), b=(0, 0, 0.5)))


@pytest.mark.parametrize(
    "campo, valor",
    [
        ("diametro_interior_mm", 5.0),
        ("diametro_interior_mm", 30.0),
        ("pared_mm", 0.3),
        ("pared_mm", 3.0),
        ("distancia_acople_mm", 0.0),
        ("distancia_acople_mm", 80.0),
    ],
)
def test_extremos_validos_pasan(campo, valor):
    m = medir(PlanPuerto(a=(0, 0, 0), b=(0, 0, 40), **{campo: valor}))
    assert m.profundidad_mm == pytest.approx(40)


def test_caso_espejo():
    plan = PlanPuerto(a=(10, 20, 30), b=(25, 5, 62), distancia_acople_mm=12)
    espejo = PlanPuerto(a=(-10, 20, 30), b=(-25, 5, 62), distancia_acople_mm=12)
    m, e = medir(plan), medir(espejo)
    assert e.profundidad_mm == pytest.approx(m.profundidad_mm)
    assert e.acople_a_boca_mm == pytest.approx(m.acople_a_boca_mm)
    assert e.diametro_exterior_mm == pytest.approx(m.diametro_exterior_mm)
    # El eje es unitario y C queda a la distancia pedida de A.
    assert math.dist(m.c, plan.a) == pytest.approx(12)
    assert sum(v * v for v in m.eje) == pytest.approx(1)
