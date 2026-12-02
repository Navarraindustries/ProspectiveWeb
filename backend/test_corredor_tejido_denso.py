"""Tejido denso a lo largo del corredor: lo que es vaso no se cuenta, y lo que
no es vaso sí.

«¿Es vaso este punto?» se decía con `vtkSelectEnclosedPoints`, que en mallas
reales falla: en la de case 3 marcaba «dentro» puntos a 13 mm de la pared y
daba «fuera» al 17 % de los puntos justo dentro de ella. Aquí se reproduce con
una hoja abierta junto al corredor, como las que deja la segmentación: el aire
de alrededor contaba como vaso y se perdían milímetros de tejido denso.
"""
import numpy as np
import pytest
import vtk

from services.approach import assess_corridor

ENTRADA = (40.0, 40.0, 75.0)
DIANA_P = (40.0, 40.0, 30.0)
VOLUMEN = np.full((80, 80, 80), 1000.0, dtype=np.float32)   # todo denso
ESPACIADO = (1.0, 1.0, 1.0)

#: 45 mm de corredor, menos 6 dentro del vaso que cruza y 3 dentro de la diana.
ESPERADO_MM = 36.0


def _tubo(p0, p1, r):
    ln = vtk.vtkLineSource(); ln.SetPoint1(*p0); ln.SetPoint2(*p1); ln.Update()
    tf = vtk.vtkTubeFilter(); tf.SetInputData(ln.GetOutput()); tf.SetRadius(r)
    tf.SetNumberOfSides(24); tf.CappingOn(); tf.Update()
    return tf.GetOutput()


def _hoja(o, p1, p2):
    p = vtk.vtkPlaneSource(); p.SetOrigin(*o); p.SetPoint1(*p1); p.SetPoint2(*p2)
    p.SetResolution(20, 20)
    t = vtk.vtkTriangleFilter(); t.SetInputConnection(p.GetOutputPort()); t.Update()
    return t.GetOutput()


def _unir(*polys):
    ap = vtk.vtkAppendPolyData()
    for p in polys:
        ap.AddInputData(p)
    ap.Update()
    t = vtk.vtkTriangleFilter(); t.SetInputData(ap.GetOutput()); t.Update()
    return t.GetOutput()


DIANA = _tubo((32, 40, 30), (48, 40, 30), 3.0)
CRUCE = _tubo((20, 40, 55), (60, 40, 55), 3.0)


def _denso(malla):
    r = assess_corridor(ENTRADA, DIANA_P, malla, volume=VOLUMEN, spacing=ESPACIADO,
                        dense_threshold=500.0)
    assert r.dense_tissue_measurable
    return r.dense_tissue_mm


def test_lo_que_es_vaso_no_se_cuenta_como_tejido():
    assert _denso(_unir(DIANA, CRUCE)) == pytest.approx(ESPERADO_MM, abs=1.0)


def test_una_hoja_abierta_junto_al_corredor_no_se_come_el_tejido():
    hoja = _hoja((30, 41, 40), (50, 41, 40), (30, 41, 70))   # a 1 mm del corredor
    assert _denso(_unir(DIANA, CRUCE, hoja)) == pytest.approx(ESPERADO_MM, abs=1.0)


def test_sin_malla_todo_lo_denso_cuenta():
    vacia = vtk.vtkPolyData()
    assert _denso(vacia) == pytest.approx(45.0, abs=1.0)
