"""El catálogo de coils dice lo que dicen las fichas de los fabricantes.

La densidad de empaquetamiento es volumen de coil entre volumen de saco, y el
volumen de coil es el de un cilindro con el DIÁMETRO PRIMARIO (el exterior del
arrollamiento, el que publica el fabricante en pulgadas) y la longitud. El
catálogo llevaba en ese sitio 254 µm o 127 µm para todo, con el nombre «grosor
del hilo»: en 28 de 39 entradas el volumen salía entre 1,3 y 4 veces menor.
También ofrecía tamaños que ningún fabricante vende y una línea periférica.

Estos tests fijan lo contrastado (diciembre de 2026) para que no vuelva.
"""
from __future__ import annotations

import math

import pytest

from services.coils import (
    COIL_CATALOGUE,
    CoilSpec,
    CoilType,
    _slug,
    catalogue_to_api,
    coils_for_aneurysm,
)

POR_ID = {_slug(c.name): c for c in COIL_CATALOGUE}


def _de(prefijo: str) -> list[CoilSpec]:
    return [c for c in COIL_CATALOGUE if c.name.startswith(prefijo)]


class TestDiametroPrimario:

    def test_el_volumen_es_el_cilindro_del_diametro_primario(self):
        for c in COIL_CATALOGUE:
            esperado = math.pi * (c.primary_od_in * 25.4 / 2) ** 2 * c.length_cm * 10
            assert c.wire_volume_mm3 == pytest.approx(esperado), c.name

    def test_medtronic_publica_el_mismo_volumen(self):
        # Tabla de pedido de Axium Prime soft: 0,0115" × 6 cm = 4,02 mm³.
        c = POR_ID["axium-prime-soft-helix-4mm-8cm"]
        assert c.primary_od_in == 0.0115
        assert c.wire_volume_mm3 * 6 / 8 == pytest.approx(4.02, abs=0.01)

    def test_toda_la_familia_target_10_es_de_diez_milesimas(self):
        target = _de("Target ")
        assert target
        assert {c.primary_od_in for c in target} == {0.010}

    def test_nano_cuenta_lo_mismo_por_centimetro_que_ultra(self):
        # Nano es más blando, no más fino: mismo diámetro primario (0,010").
        nano = POR_ID["target-helical-nano-3mm-6cm"]
        ultra = POR_ID["target-helical-ultra-3mm-6cm"]
        assert nano.wire_volume_mm3 == pytest.approx(ultra.wire_volume_mm3)
        assert nano.wire_volume_mm3 == pytest.approx(3.04, abs=0.01)

    def test_coil_400_es_de_veinte_milesimas(self):
        pc400 = _de("Coil 400 ")
        assert pc400
        assert {c.primary_od_in for c in pc400} == {0.020}
        assert POR_ID["coil-400-curve-extra-soft-3mm-6cm"].wire_volume_mm3 == pytest.approx(12.16, abs=0.01)

    def test_axium_cambia_de_diametro_con_el_tamano(self):
        assert POR_ID["axium-3d-4mm-10cm"].primary_od_in == 0.0125
        assert POR_ID["axium-3d-6mm-15cm"].primary_od_in == 0.0125
        assert POR_ID["axium-3d-8mm-20cm"].primary_od_in == 0.0135

    def test_microplex_18_no_es_un_coil_de_diez(self):
        assert POR_ID["microplex-complex-18-4mm-10cm"].primary_od_in == 0.0135
        assert POR_ID["microplex-complex-18-6mm-15cm"].primary_od_in == 0.0140
        assert POR_ID["microplex-complex-18-8mm-20cm"].primary_od_in == 0.0140

    def test_ningun_diametro_fuera_de_lo_que_existe(self):
        # De 0,0095" (los «10» más finos) a 0,020" (Penumbra Coil 400).
        for c in COIL_CATALOGUE:
            assert 0.0095 <= c.primary_od_in <= 0.020, c.name


class TestLoQueSalio:

    def test_no_queda_ruby_que_es_periferico(self):
        assert not [c.name for c in COIL_CATALOGUE if "Ruby" in c.name]

    def test_no_queda_hidrogel_que_pide_otra_cuenta(self):
        assert not [c.name for c in COIL_CATALOGUE if "Hydro" in c.name]
        assert "HYDROCOIL" not in CoilType.__members__

    def test_no_quedan_los_tamanos_que_nadie_vende(self):
        inventados = {
            "target-360-10mm-25cm", "target-ultra-5mm-12cm", "target-ultra-6mm-15cm",
            "target-ultra-7mm-18cm", "target-nano-4mm-8cm", "coil-400-5mm-10cm",
            "microplex-18-4mm-8cm", "axium-prime-6mm-15cm",
        }
        assert not inventados & set(POR_ID)

    def test_los_campos_de_microcateter_sin_fuente_no_estan(self):
        campos = set(CoilSpec.__dataclass_fields__)
        assert "compatible_wire" not in campos and "catheter_id_fr" not in campos
        assert "wire_diameter_um" not in campos


class TestLimitesDeCadaLinea:

    def test_nano_no_pasa_de_tres_y_medio(self):
        nano = [c for c in COIL_CATALOGUE if "Nano" in c.name]
        assert nano and max(c.diameter_mm for c in nano) <= 3.5

    def test_ultra_no_pasa_de_cinco(self):
        ultra = [c for c in COIL_CATALOGUE if "Ultra" in c.name]
        assert ultra and max(c.diameter_mm for c in ultra) <= 5

    def test_helical_ultra_no_pasa_de_cuatro_y_medio(self):
        hu = _de("Target Helical Ultra")
        assert hu and max(c.diameter_mm for c in hu) <= 4.5

    def test_coil_400_helicoidal_solo_hasta_cuatro(self):
        curve = _de("Coil 400 Curve")
        assert curve and max(c.diameter_mm for c in curve) <= 4
        assert all(c.shape_3d == "Helicoidal" for c in curve)
        assert all(c.shape_3d == "Complejo 3D" for c in _de("Coil 400 Complex"))


class TestElCatalogoSigueSirviendo:

    def test_veintiocho_entradas_con_id_unico(self):
        assert len(COIL_CATALOGUE) == 28
        assert len(POR_ID) == 28
        assert len(catalogue_to_api()) == 28

    def test_las_cuatro_marcas(self):
        assert {c.manufacturer for c in COIL_CATALOGUE} == {
            "Stryker", "Penumbra", "MicroVention", "Medtronic",
        }

    @pytest.mark.parametrize("domo", [5.0, 7.0, 9.0, 11.0])
    def test_hay_enmarcado_relleno_y_acabado_para_cada_domo(self, domo):
        for tipo in (CoilType.FRAMING, CoilType.FILLING, CoilType.FINISHING):
            assert coils_for_aneurysm(domo, tipo), f"sin {tipo.value} para {domo} mm"
