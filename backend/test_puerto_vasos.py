"""Puerto tubular: distancia al cilindro y vasos que atraviesa."""
import math

import numpy as np
import pytest

from services.fantoma_tubos import recta, tubo
from services.puerto import PlanPuerto, distancia_al_cilindro, evaluar_vasos

# El puerto de todos: A=(0,0,0), B=(0,0,40), sin acople, Ø interior 13,5, pared 1.
PLAN = PlanPuerto(a=(0.0, 0.0, 0.0), b=(0.0, 0.0, 40.0))
RADIO = 7.75


def _tubo_paralelo_a_x(y_mm: float, z_mm: float, radio_mm: float = 1.0):
    """Tubo recto de 40 mm paralelo al eje x, centrado en x = 0."""
    eje = recta(40.0) - np.array([20.0, 0.0, 0.0]) + np.array([0.0, y_mm, z_mm])
    return tubo(eje, radio_mm)


def test_distancia_al_cilindro_analitica():
    puntos = np.array([
        [10.0, 0.0, 20.0],     # a radio 10 a media altura
        [0.0, 0.0, 20.0],      # sobre el eje
        [0.0, 0.0, 45.0],      # 5 mm más allá de la boca
        [10.0, 0.0, 45.0],     # en diagonal fuera de la tapa
    ])
    d = distancia_al_cilindro(puntos, (0.0, 0.0, 0.0), (0.0, 0.0, 40.0), RADIO)
    assert d[0] == pytest.approx(2.25)
    assert d[1] == pytest.approx(-RADIO)
    assert d[2] == pytest.approx(5.0)
    assert d[3] == pytest.approx(math.hypot(10.0 - RADIO, 5.0))


def test_tubo_a_distancia_conocida():
    r = evaluar_vasos(_tubo_paralelo_a_x(12.0, 20.0), PLAN)
    assert r.evaluado
    assert r.separacion_min_mm == pytest.approx(12 - 1 - RADIO, abs=r.resolucion_malla_mm)
    assert r.estado == "separacion"
    assert r.atravesados == ()


def test_tubo_tangente():
    r = evaluar_vasos(_tubo_paralelo_a_x(8.75, 20.0), PLAN)
    assert abs(r.separacion_min_mm) <= r.resolucion_malla_mm
    assert r.estado == "contacto"


def test_tubo_que_cruza():
    r = evaluar_vasos(_tubo_paralelo_a_x(0.0, 25.0), PLAN)
    assert r.separacion_min_mm < -r.resolucion_malla_mm
    assert r.estado == "interseccion"
    assert len(r.atravesados) == 1
    v = r.atravesados[0]
    assert v.profundidad_mm == pytest.approx(25.0, abs=1.0)
    assert v.calibre_mm == pytest.approx(2.0, abs=0.4)
    assert v.vertices > 0
    assert r.profundidad_mm == pytest.approx(25.0, abs=1.0)
    assert r.punto is not None


def test_dos_vasos_que_cruzan_son_dos():
    import vtk
    junta = vtk.vtkAppendPolyData()
    junta.AddInputData(_tubo_paralelo_a_x(0.0, 10.0))
    junta.AddInputData(_tubo_paralelo_a_x(0.0, 30.0))
    junta.Update()
    r = evaluar_vasos(junta.GetOutput(), PLAN)
    assert len(r.atravesados) == 2
    assert r.atravesados[0].profundidad_mm == pytest.approx(10.0, abs=1.0)
    assert r.atravesados[1].profundidad_mm == pytest.approx(30.0, abs=1.0)


def test_sin_malla():
    r = evaluar_vasos(None, PLAN)
    assert r.evaluado is False
    assert "sin segmentación" in r.motivo


def test_malla_vacia():
    import vtk
    r = evaluar_vasos(vtk.vtkPolyData(), PLAN)
    assert r.evaluado is False
    assert "sin segmentación" in r.motivo


def test_la_lista_y_la_separacion_no_se_contradicen():
    for y, z in [(12.0, 20.0), (8.75, 20.0), (0.0, 25.0)]:
        r = evaluar_vasos(_tubo_paralelo_a_x(y, z), PLAN)
        assert bool(r.atravesados) == (r.separacion_min_mm < 0), (y, z)
    import vtk
    junta = vtk.vtkAppendPolyData()
    junta.AddInputData(_tubo_paralelo_a_x(0.0, 10.0))
    junta.AddInputData(_tubo_paralelo_a_x(0.0, 30.0))
    junta.Update()
    r = evaluar_vasos(junta.GetOutput(), PLAN)
    assert bool(r.atravesados) == (r.separacion_min_mm < 0)
