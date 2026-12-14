# -*- coding: utf-8 -*-
"""Choque del clip con los vasos para muchas poses (services/clip_choque.py)."""
from __future__ import annotations

import math

import numpy as np
import pytest
import vtk

from services import clip_choque as cc


def _caja(lx: float, ly: float, lz: float, centro=(0.0, 0.0, 0.0)) -> vtk.vtkPolyData:
    s = vtk.vtkCubeSource()
    s.SetXLength(lx); s.SetYLength(ly); s.SetZLength(lz); s.SetCenter(*centro)
    t = vtk.vtkTriangleFilter(); t.SetInputConnection(s.GetOutputPort()); t.Update()
    return t.GetOutput()


def _tubo_en_y(radio: float = 2.0, largo: float = 60.0, x: float = 0.0) -> vtk.vtkPolyData:
    """Un vaso recto a lo largo de Y, cerrado, que pasa por (x, 0, 0)."""
    s = vtk.vtkCylinderSource()                     # eje Y por defecto
    s.SetRadius(radio); s.SetHeight(largo); s.SetResolution(48); s.SetCapping(True)
    s.SetCenter(x, 0.0, 0.0)
    t = vtk.vtkTriangleFilter(); t.SetInputConnection(s.GetOutputPort()); t.Update()
    return t.GetOutput()


# ── El recorrido ──────────────────────────────────────────────────────────── #

def test_con_el_corredor_por_defecto_es_una_recta():
    pts = cc.recorrido((0, 0, -30), (0, 0, 0), (0, 0, 0), (1, 0, 0), 12.0, por_defecto=True)
    assert len(pts) == 2
    assert np.allclose(pts[-1], (0, 0, 0))


def test_con_corredor_marcado_entra_con_las_puntas_por_delante():
    # Corredor por Z; el clip en (5, 0, 0) con las puntas hacia +X.
    pts = cc.recorrido((0, 0, -40), (0, 0, 0), (5, 0, 0), (1, 0, 0), 12.0, por_defecto=False)
    assert np.allclose(pts[0], (0, 0, -40))
    assert np.allclose(pts[-1], (5, 0, 0))
    ultimo = pts[-1] - pts[-2]
    assert np.linalg.norm(ultimo) == pytest.approx(12.0)
    assert np.allclose(ultimo / np.linalg.norm(ultimo), (1, 0, 0))
    # Y antes baja por el eje del corredor: el segundo punto está sobre él.
    assert np.allclose(pts[1][:2], (0, 0))


def test_tramos_de_menos_de_medio_milimetro_no_cuentan():
    # El punto de entrada final cae sobre el eje: el tramo del pie a él no existe.
    pts = cc.recorrido((0, 0, -40), (0, 0, 0), (0, 0, 0), (0, 0, 1), 10.0, por_defecto=False)
    assert len(pts) == 3
    assert np.allclose(pts[1], (0, 0, -10))


def test_las_muestras_cubren_todo_el_recorrido_y_acaban_en_el_clip():
    pts = cc.recorrido((0, 0, -40), (0, 0, 0), (5, 0, 0), (1, 0, 0), 12.0, por_defecto=False)
    m = cc.muestras(pts, paso=1.0)
    mm = [d for d, _ in m]
    assert mm == sorted(mm)
    total = sum(float(np.linalg.norm(b - a)) for a, b in zip(pts[:-1], pts[1:]))
    assert mm[-1] == pytest.approx(total)
    assert np.allclose(m[-1][1], (5, 0, 0))
    assert max(b - a for a, b in zip(mm[:-1], mm[1:])) <= 1.0 + 1e-9


def test_las_muestras_seguidas_con_choque_son_un_tramo():
    golpes = [(0.0, 0), (1.0, 3), (2.0, 5), (3.0, 0), (7.0, 2), (8.0, 1)]
    t = cc.tramos_con_choque(golpes, paso=1.0)
    assert [(x.desde_mm, x.hasta_mm, x.contactos) for x in t] == [(1.0, 2.0, 5), (7.0, 8.0, 2)]


def test_un_hueco_corto_entre_choques_es_el_mismo_cruce():
    # Un vaso visto entre las espiras del muelle: 2 mm sin contacto no lo
    # convierten en dos vasos.
    golpes = [(9.0, 4), (10.0, 4), (11.0, 0), (12.0, 0), (13.0, 2), (20.0, 1)]
    t = cc.tramos_con_choque(golpes, paso=1.0)
    assert [(x.desde_mm, x.hasta_mm) for x in t] == [(9.0, 13.0), (20.0, 20.0)]


# ── La rejilla de vasos y la nube del clip ───────────────────────────────── #

def test_un_clip_dentro_del_vaso_choca_y_fuera_no():
    vaso = _tubo_en_y(radio=2.0)
    clip = cc.puntos_del_clip(_caja(1.0, 1.0, 1.0))
    assert len(clip) > 10
    rejilla = cc.VasosEnRejilla(vaso, (-15, -15, -15), (15, 15, 15))
    assert rejilla.contactos(clip) > 0                       # en el centro del vaso
    assert rejilla.contactos(clip + (8.0, 0, 0)) == 0        # a 8 mm, fuera


def test_rozar_la_pared_no_es_entrar():
    vaso = _tubo_en_y(radio=2.0)
    rejilla = cc.VasosEnRejilla(vaso, (-15, -15, -15), (15, 15, 15))
    # Una lámina pegada a la pared por dentro: de 1,7 a 2,0 mm del eje, hundida
    # menos que la tolerancia (0,35 mm). Un poco más adentro, sí cuenta.
    lamina = cc.puntos_del_clip(_caja(0.3, 6.0, 0.6, centro=(1.85, 0, 0)))
    assert len(lamina) > 0
    assert rejilla.contactos(lamina) == 0
    assert rejilla.contactos(lamina - (0.8, 0, 0)) > 0


def test_la_esfera_del_cuello_no_cuenta():
    vaso = _tubo_en_y(radio=2.0)
    clip = cc.puntos_del_clip(_caja(1.0, 1.0, 1.0))
    rejilla = cc.VasosEnRejilla(vaso, (-15, -15, -15), (15, 15, 15),
                                centro_excluido=(0, 0, 0), radio_excluido_mm=3.0)
    assert rejilla.contactos(clip) == 0
    assert rejilla.contactos(clip + (0, 8.0, 0)) > 0          # más allá de la esfera, sí


def test_abrir_gira_cada_hoja_hacia_su_lado_por_la_bisagra():
    geom = {"long_axis": 0, "open_axis": 1, "hinge": 5.0, "jaw_direction": -1}
    pts = np.array([[-5.0, 0.5, 0.0],     # hoja +Y, en la punta
                    [-5.0, -0.5, 0.0],    # hoja −Y
                    [8.0, 0.5, 0.0]])     # cuerpo, detrás de la bisagra
    out = cc.abrir(pts, geom, 20.0)
    assert np.allclose(out[2], pts[2])                        # el cuerpo no se mueve
    # Girar +20° alrededor de +Z por la bisagra (5, 0, 0): mano derecha.
    a = math.radians(20.0)
    rel = pts[0] - (5.0, 0, 0)
    esperado = np.array([rel[0] * math.cos(a) - rel[1] * math.sin(a),
                         rel[0] * math.sin(a) + rel[1] * math.cos(a), 0.0]) + (5.0, 0, 0)
    assert np.allclose(out[0], esperado)
    # Las dos puntas se separan en Y: la mordaza se abre, no se cierra.
    assert abs(out[0][1] - out[1][1]) > abs(pts[0][1] - pts[1][1])
