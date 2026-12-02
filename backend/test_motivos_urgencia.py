"""Lo que la vía rápida enseña del motor: los motivos y los datos que faltan.

Salió de la prueba con un estudio real sin localizar: el motivo de «roto»
hablaba de la circulación anterior sin saber dónde estaba el aneurisma, un
motivo repetía su etiqueta («Aneurisma grande (…): Grande (…): …») y lo que
faltaba se leía «cuello o relación domo-cuello» cuando faltaban las dos cosas.
"""
import pytest
from models.treatment import TreatmentDecisionResult
from services.treatment import (
    LOCATION_ACA_ACOA,
    LOCATION_BASILAR_TIP,
    LOCATION_MCA,
    LOCATION_OTHER,
    LOCATION_PICA,
    LOCATION_UNKNOWN,
    compute_decision,
)


def _decision(**kw) -> TreatmentDecisionResult:
    base = {"neck_mm": 0.0, "aspect_ratio": 0.0, "dnr": 0.0, "max_diameter_mm": 13.1,
            "bottleneck_factor": 0.0, "undulation_index": 0.0, "ruptured": True}
    base.update(kw)
    return TreatmentDecisionResult(**compute_decision(**base))


def _roto(dec: TreatmentDecisionResult):
    return next(f for f in dec.factors if f.name.startswith("Aneurisma roto"))


# ── El motivo de «roto» no afirma dónde está el aneurisma ────────────────── #

@pytest.mark.parametrize("loc", [LOCATION_UNKNOWN, "", LOCATION_OTHER,
                                 LOCATION_BASILAR_TIP, LOCATION_PICA])
def test_roto_sin_localizacion_anterior_no_nombra_la_circulacion(loc):
    dec = _decision(location=loc)
    assert "circulación" not in _roto(dec).detail.lower()
    assert "abordable por ambas vías" in _roto(dec).detail
    assert not any("circulación anterior" in m for m in dec.motivos)


@pytest.mark.parametrize("loc", [LOCATION_MCA, LOCATION_ACA_ACOA])
def test_roto_en_circulacion_anterior_lo_sigue_diciendo(loc):
    assert "circulación anterior" in _roto(_decision(location=loc)).detail


def test_el_voto_de_roto_no_cambia_con_la_localizacion():
    """Cambia el texto, no el peso: los puntos hacia endovascular son los mismos
    (la ACM suma al clipaje, no resta aquí)."""
    def endo(loc):
        return compute_decision(neck_mm=0.0, aspect_ratio=0.0, dnr=0.0, max_diameter_mm=8.0,
                                bottleneck_factor=0.0, undulation_index=0.0,
                                ruptured=True, location=loc)["endo_points"]
    assert endo(LOCATION_UNKNOWN) == endo(LOCATION_OTHER) == endo(LOCATION_MCA) == 30


# ── Un motivo no repite su etiqueta ──────────────────────────────────────── #

def test_el_motivo_no_repite_la_etiqueta_del_factor():
    motivos = _decision(location=LOCATION_UNKNOWN).motivos
    grande = next(m for m in motivos if m.startswith("Aneurisma grande"))
    assert ": Grande" not in grande
    assert grande.endswith(": ligera preferencia endovascular; valorar complejidad.")
    roto = next(m for m in motivos if m.startswith("Aneurisma roto"))
    assert ": Roto:" not in roto
    assert roto.startswith("Aneurisma roto (HSA activa): coiling preferente")


def test_un_detalle_que_no_repite_la_etiqueta_se_deja_entero():
    """«Fuera de la definición de cuello ancho: retención…» no es la etiqueta
    del factor dicha otra vez: quitarle el principio le quitaría el sentido."""
    motivos = _decision(neck_mm=2.0, dnr=3.0, location=LOCATION_UNKNOWN).motivos
    cuello = next(m for m in motivos if m.startswith("Cuello no ancho"))
    assert "Fuera de la definición de cuello ancho: retención del coil" in cuello


# ── Lo que falta, una cosa por pieza ─────────────────────────────────────── #

def test_sin_cuello_ni_dnr_faltan_las_dos_cosas():
    faltan = _decision(location=LOCATION_UNKNOWN).missing_inputs
    assert "cuello" in faltan and "relación domo-cuello" in faltan
    assert not any(" o " in f for f in faltan)
    assert "localización" in faltan


def test_con_el_cuello_medido_no_falta_ninguna_de_las_dos():
    faltan = _decision(neck_mm=3.0, location=LOCATION_MCA).missing_inputs
    assert "cuello" not in faltan and "relación domo-cuello" not in faltan
