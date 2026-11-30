"""Qué series se ofrecen como volumen 3D y cuáles se marcan como proyección."""
from __future__ import annotations

from routers.upload import _build_series_list
from services.sessions import create_session


def _serie(uid, modality, n, spacing=(1.0, 1.0, 1.0)):
    return {"series_uid": uid, "modality": modality, "n_slices": n, "series_description": uid,
            "spacing_x": spacing[0], "spacing_y": spacing[1], "spacing_z": spacing[2]}


def test_unas_pocas_imagenes_de_angiografia_no_son_un_volumen():
    # Visto en un estudio real: dos series «Snapshot» de 15 y 11 imágenes se
    # ofrecían como volúmenes 3D de 1 mm, junto a las 3D-RA de 384 cortes.
    series = _build_series_list(create_session(), [
        _serie("3dra", "XA", 384, (0.36, 0.36, 0.36)),
        _serie("snapshot15", "XA", 15),
        _serie("snapshot11", "XA", 11),
        _serie("ct-fino", "CT", 20, (0.5, 0.5, 1.0)),
    ])
    por_id = {s.series_id: s for s in series}
    assert not por_id["3dra"].is_projection
    assert por_id["snapshot15"].is_projection and por_id["snapshot11"].is_projection
    assert "no un volumen 3D" in por_id["snapshot15"].projection_warning
    assert not por_id["ct-fino"].is_projection          # una pila corta de TC sí es un volumen
    assert series[0].series_id == "3dra"                # y el volumen de verdad va primero


def test_una_angio_tc_de_cortes_gruesos_es_un_volumen_limitado():
    # Zenodo 026: 2 mm cada 2 mm con píxel de 0,39 se marcaba «proyección 2D».
    series = _build_series_list(create_session(), [
        {**_serie("cta-2mm", "CT", 150, (0.393, 0.393, 2.0)), "slice_thickness": 2.0},
        _serie("cine", "XA", 116, (0.2, 0.2, 1.0)),
    ])
    por_id = {s.series_id: s for s in series}
    assert not por_id["cta-2mm"].is_projection
    assert por_id["cta-2mm"].calidad.nivel == "limitado"
    assert "grosor" in {m.codigo for m in por_id["cta-2mm"].calidad.motivos}
    # El cine de angiografía sigue siendo una proyección.
    assert por_id["cine"].is_projection
    assert por_id["cine"].calidad.nivel == "no_apto"


def test_la_carga_del_volumen_usa_la_misma_regla():
    from services.dicom_loader import proporcion_de_proyeccion
    assert not proporcion_de_proyeccion("CT", 2.0, 0.393)
    assert not proporcion_de_proyeccion("MR", 5.0, 0.45)
    assert proporcion_de_proyeccion("XA", 1.0, 0.2)
    assert not proporcion_de_proyeccion("XA", 0.36, 0.36)
