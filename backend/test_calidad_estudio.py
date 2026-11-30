"""Calidad del estudio: el semáforo que se calcula al cargar, solo con cabeceras."""
from __future__ import annotations

import pydicom

from services.calidad_estudio import evaluar_calidad


def _cta(**over) -> dict:
    """Una angio-TC de cráneo buena: cortes de 0,625 cada 0,4 mm, píxel 0,45 mm."""
    meta = {"modality": "CT", "spacing_x": 0.45, "spacing_y": 0.45, "spacing_z": 0.4,
            "n_slices": 350, "slice_thickness": 0.625, "image_type": "ORIGINAL\\PRIMARY\\AXIAL",
            "manufacturer": "SIEMENS", "model": "SOMATOM Perspective"}
    meta.update(over)
    return meta


def _codigos(c: dict) -> set[str]:
    return {m["codigo"] for m in c["motivos"]}


class TestAngioTC:
    def test_cortes_finos_es_bueno_y_sin_recomendacion(self):
        c = evaluar_calidad(_cta())
        assert c["nivel"] == "bueno"
        assert c["motivos"] == []
        assert c["recomendacion"] is None
        assert c["equipo"] == "SIEMENS SOMATOM Perspective"
        assert c["grosor_corte_mm"] == 0.625
        assert c["resumen"] == "Cortes de 0,625 mm; píxel de 0,45 mm; cubre 140 mm."

    def test_el_grosor_manda_aunque_el_paso_sea_menor(self):
        # Solapados: 1,5 mm de grosor cada 0,75 mm. La resolución es la del grosor.
        c = evaluar_calidad(_cta(slice_thickness=1.5, spacing_z=0.75, n_slices=200))
        assert c["nivel"] == "limitado"
        assert c["grosor_corte_mm"] == 1.5
        texto = next(m["texto"] for m in c["motivos"] if m["codigo"] == "grosor")
        assert "un aneurisma de 3 mm ocupa unos 2 cortes" in texto
        assert "reconstrucción axial en cortes finos" in c["recomendacion"]

    def test_un_milimetro_es_aceptable(self):
        c = evaluar_calidad(_cta(slice_thickness=1.0, spacing_z=1.0, n_slices=150))
        assert c["nivel"] == "aceptable"
        assert "grosor" in _codigos(c)
        assert c["recomendacion"]
        texto = next(m["texto"] for m in c["motivos"] if m["codigo"] == "grosor")
        assert "se miden con menos precisión" in texto

    def test_cabeza_y_cuello_con_pixel_de_055_sigue_siendo_buena(self):
        assert evaluar_calidad(_cta(spacing_x=0.544, spacing_y=0.544))["nivel"] == "bueno"
        assert evaluar_calidad(_cta(spacing_x=0.7, spacing_y=0.7))["nivel"] == "aceptable"

    def test_con_huecos_manda_el_paso(self):
        c = evaluar_calidad(_cta(slice_thickness=0.6, spacing_z=1.5, n_slices=100))
        assert c["grosor_corte_mm"] == 1.5
        assert c["nivel"] == "limitado"

    def test_mas_de_dos_milimetros_no_sirve_para_el_cuello(self):
        c = evaluar_calidad(_cta(slice_thickness=3.0, spacing_z=3.0, n_slices=50))
        texto = next(m["texto"] for m in c["motivos"] if m["codigo"] == "grosor")
        assert "un solo corte" in texto
        assert "no sirve para medir el cuello" in texto

    def test_pixel_de_cuello_y_torax(self):
        c = evaluar_calidad(_cta(spacing_x=0.9, spacing_y=0.9))
        assert c["nivel"] == "limitado"
        assert "pixel" in _codigos(c)

    def test_filtro_de_hueso_avisa(self):
        c = evaluar_calidad(_cta(convolution_kernel="BONEPLUS"))
        assert c["nivel"] == "aceptable"
        assert "filtro" in _codigos(c)
        # El filtro no es de resolución: no se recomienda otro grosor por él.
        assert c["recomendacion"] is None

    def test_sin_grosor_en_la_cabecera_usa_el_paso(self):
        c = evaluar_calidad(_cta(slice_thickness=0.0, spacing_z=0.5))
        assert c["grosor_corte_mm"] == 0.5
        assert c["nivel"] == "bueno"


class TestCoberturaYGeometria:
    def test_cobertura_corta_es_limitada(self):
        c = evaluar_calidad(_cta(n_slices=40, spacing_z=0.5))   # 19,5 mm
        assert c["nivel"] == "limitado"
        assert "cobertura" in _codigos(c)
        assert c["cobertura_mm"] == 19.5

    def test_cobertura_parcial_es_aceptable(self):
        c = evaluar_calidad(_cta(n_slices=100, spacing_z=0.4))   # 39,6 mm
        assert c["nivel"] == "aceptable"

    def test_geometria_irregular_baja_a_aceptable(self):
        c = evaluar_calidad(_cta(geometry_warning="Geometría de la serie: falta(n) corte(s)"))
        assert c["nivel"] == "aceptable"
        assert "geometria" in _codigos(c)


class TestNoApto:
    def test_proyeccion(self):
        c = evaluar_calidad(_cta(n_slices=3, is_projection=True,
                                 projection_warning="Serie 2D o cuasi-2D (3 cortes)."))
        assert c["nivel"] == "no_apto"
        assert [m["codigo"] for m in c["motivos"]] == ["proyeccion"]
        assert c["recomendacion"] is None

    def test_captura_secundaria(self):
        c = evaluar_calidad(_cta(sop_class_uid="1.2.840.10008.5.1.4.1.1.7"))
        assert c["nivel"] == "no_apto"

    def test_mip(self):
        c = evaluar_calidad(_cta(image_type="DERIVED\\SECONDARY\\MIP"))
        assert c["nivel"] == "no_apto"
        assert "serie axial original" in c["motivos"][0]["texto"]

    def test_derivada_sin_mip_no_es_no_apta(self):
        # Muchas reconstrucciones 3D (también de 3DRA) vienen marcadas DERIVED.
        c = evaluar_calidad(_cta(image_type="DERIVED\\PRIMARY\\AXIAL"))
        assert c["nivel"] == "bueno"

    def test_reformateo(self):
        c = evaluar_calidad(_cta(image_type="DERIVED\\SECONDARY\\REFORMATTED"))
        assert c["nivel"] == "aceptable"
        assert "reformateo" in _codigos(c)


class TestOtrasModalidades:
    def test_tof_3t_fino_es_bueno(self):
        c = evaluar_calidad({"modality": "MR", "spacing_x": 0.4, "spacing_y": 0.4,
                             "spacing_z": 0.6, "slice_thickness": 0.6, "n_slices": 160,
                             "magnetic_field_strength": 3.0})
        assert c["nivel"] == "bueno"
        assert "3 T" in c["resumen"]

    def test_tof_15t_lo_dice_sin_bajar_el_nivel(self):
        c = evaluar_calidad({"modality": "MR", "spacing_x": 0.5, "spacing_y": 0.5,
                             "spacing_z": 0.7, "slice_thickness": 0.7, "n_slices": 140,
                             "magnetic_field_strength": 1.5})
        assert c["nivel"] == "bueno"
        assert "campo" in _codigos(c)

    def test_resonancia_de_bajo_campo_es_limitada(self):
        c = evaluar_calidad({"modality": "MR", "spacing_x": 0.5, "spacing_y": 0.5,
                             "spacing_z": 0.7, "slice_thickness": 0.7, "n_slices": 140,
                             "magnetic_field_strength": 1.0})
        assert c["nivel"] == "limitado"
        assert "TOF a 3 T" in c["recomendacion"]

    def test_3dra_fina_es_buena(self):
        c = evaluar_calidad({"modality": "XA", "spacing_x": 0.2, "spacing_y": 0.2,
                             "spacing_z": 0.2, "n_slices": 512})
        assert c["nivel"] == "bueno"
        assert c["grosor_corte_mm"] is None
        assert "Vóxel de 0,2 mm" in c["resumen"]

    def test_3dra_del_case_3_es_buena(self):
        # Philips, 384 cortes de 0,322 mm: mejor que cualquier angio-TC.
        c = evaluar_calidad({"modality": "XA", "spacing_x": 0.322, "spacing_y": 0.322,
                             "spacing_z": 0.322, "n_slices": 384})
        assert c["nivel"] == "bueno"

    def test_3dra_gruesa(self):
        c = evaluar_calidad({"modality": "XA", "spacing_x": 0.7, "spacing_y": 0.7,
                             "spacing_z": 0.7, "n_slices": 256})
        assert c["nivel"] == "limitado"
        assert "3DRA" in c["recomendacion"]

    def test_modalidad_no_prevista(self):
        c = evaluar_calidad({"modality": "US", "spacing_x": 0.3, "spacing_y": 0.3,
                             "spacing_z": 1.0, "n_slices": 100})
        assert c["nivel"] == "limitado"
        assert "modalidad" in _codigos(c)


class TestPorLaCarga:
    def test_las_cabeceras_llegan_a_la_calidad(self, tmp_path):
        from routers.upload import _build_series_list
        from services.dicom_loader import scan_series
        from test_volume_chunks import _write_classic_ct_series
        from services.sessions import create_session, session_subdir

        sid = create_session()
        _write_classic_ct_series(sid, nz=40, ny=16, nx=16, pixel_spacing=0.5)
        d = session_subdir(sid, "dicom")
        for f in sorted(d.glob("*.dcm")):
            ds = pydicom.dcmread(f)
            ds.SliceThickness = 1.5
            ds.Manufacturer = "GE MEDICAL SYSTEMS"
            ds.ManufacturerModelName = "LightSpeed VCT"
            ds.ConvolutionKernel = "STANDARD"
            ds.save_as(f, enforce_file_format=True)

        raw = scan_series(d)
        assert raw[0]["slice_thickness"] == 1.5
        assert raw[0]["model"] == "LightSpeed VCT"
        serie = _build_series_list(sid, raw)[0]
        assert serie.calidad is not None
        assert serie.calidad.equipo == "GE MEDICAL SYSTEMS LightSpeed VCT"
        assert serie.calidad.grosor_corte_mm == 1.5
        assert serie.calidad.nivel == "limitado"

    def test_una_mip_con_mas_cortes_no_queda_activa(self):
        from routers.upload import _build_series_list
        base = {"modality": "CT", "spacing_x": 0.45, "spacing_y": 0.45, "spacing_z": 0.5,
                "slice_thickness": 0.6}
        raw = [{**base, "series_uid": "mip", "n_slices": 400, "image_type": "DERIVED\\SECONDARY\\MIP"},
               {**base, "series_uid": "axial", "n_slices": 300, "image_type": "ORIGINAL\\PRIMARY\\AXIAL"}]
        series = _build_series_list("sin-sesion", raw)
        assert [s.series_id for s in series] == ["axial", "mip"]
        assert series[1].calidad.nivel == "no_apto"

    def test_la_calidad_vuelve_al_reanudar_y_entra_en_el_informe(self):
        from models import CalidadEstudio
        from routers.session_state import _restored_calidad
        from services.report_generator import _calidad
        from services.sessions import create_session, write_state

        sid = create_session()
        assert _restored_calidad(sid) is None
        cal = CalidadEstudio(**evaluar_calidad(_cta(slice_thickness=1.5, spacing_z=1.5, n_slices=120)))
        write_state(sid, "dicom.calidad", cal.model_dump_json())
        assert _restored_calidad(sid).nivel == "limitado"
        assert _calidad(sid)["nivel"] == "limitado"
