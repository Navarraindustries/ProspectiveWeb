"""Propuesta del acople del puerto tubular: dónde el eje sale del hueso."""
import numpy as np

from services.puerto import PropuestaAcople, proponer_acople

N = 120
CENTRO = N / 2.0


def _volumen(con_casca: bool = True, esquinas: float | None = None) -> np.ndarray:
    """Aire −1000; esfera de tejido (40 HU) de radio 45 con cáscara de 1000 HU
    entre los radios 45 y 50, centrada, en 120³ vóxeles de 1 mm."""
    z, y, x = np.indices((N, N, N), dtype=np.float64)
    r = np.sqrt((x - CENTRO) ** 2 + (y - CENTRO) ** 2 + (z - CENTRO) ** 2)
    v = np.full((N, N, N), -1000.0)
    v[r < 45] = 40.0
    if con_casca:
        v[(r >= 45) & (r <= 50)] = 1000.0
    if esquinas is not None:
        # Cubos de 8 > k (= 6 en 120³): la mediana de cada esquina analizada es
        # el relleno y no el aire de alrededor.
        for sz in (slice(0, 8), slice(-8, None)):
            for sy in (slice(0, 8), slice(-8, None)):
                for sx in (slice(0, 8), slice(-8, None)):
                    v[sz, sy, sx] = esquinas
    return v


ESP = (1.0, 1.0, 1.0)
A_X = (CENTRO + 20.0, CENTRO, CENTRO)
EJE_X = (-1.0, 0.0, 0.0)


def test_propone_la_cara_externa():
    p = proponer_acople(_volumen(), ESP, A_X, EJE_X, "CT")
    assert p.distancia_mm is not None
    assert abs(p.distancia_mm - 30.0) <= 1.0


def test_espaciado_anisotropo():
    # Esfera definida en milímetros sobre una rejilla de 0,5 × 0,5 × 2 mm: tejido
    # hasta 20 mm del centro y hueso hasta 25. A está a 5 mm del centro sobre +z,
    # así que la cara externa queda a 20 mm: en vóxeles serían 10, no 20.
    sx, sy, sz = 0.5, 0.5, 2.0
    zi, yi, xi = np.indices((60, 120, 120), dtype=np.float64)
    r = np.sqrt((xi * sx - 30.0) ** 2 + (yi * sy - 30.0) ** 2 + (zi * sz - 60.0) ** 2)
    v = np.full(zi.shape, -1000.0)
    v[r < 20] = 40.0
    v[(r >= 20) & (r <= 25)] = 1000.0
    p = proponer_acople(v, (sx, sy, sz), (30.0, 30.0, 65.0), (0.0, 0.0, -1.0), "CT")
    assert p.distancia_mm is not None
    assert abs(p.distancia_mm - 20.0) <= 2.0


def test_solo_en_tc():
    p = proponer_acople(_volumen(), ESP, A_X, EJE_X, "MR")
    assert p.distancia_mm is None
    assert p.motivo == "la propuesta solo existe en TC"


def test_cta_tambien_es_tc():
    p = proponer_acople(_volumen(), ESP, A_X, EJE_X, "cta")
    assert p.distancia_mm is not None


def test_sin_hueso():
    p = proponer_acople(_volumen(con_casca=False), ESP, A_X, EJE_X, "CT")
    assert p.distancia_mm is None
    assert p.motivo == "no se encontró hueso en el eje"


def test_el_eje_sale_de_la_imagen():
    # Recortado en x < 105: la cáscara (hasta x = 110) queda cortada.
    recortado = _volumen()[:, :, :105]
    p = proponer_acople(recortado, ESP, A_X, EJE_X, "CT")
    assert p.distancia_mm is None
    assert p.motivo == "el eje sale de la imagen antes de salir de la cabeza"


def test_sin_volumen():
    p = proponer_acople(None, ESP, A_X, EJE_X, "CT")
    assert p == PropuestaAcople(distancia_mm=None, motivo="no hay volumen cargado")


def test_esquinas_rellenas():
    p = proponer_acople(_volumen(esquinas=-3024.0), ESP, A_X, EJE_X, "CT")
    assert p.distancia_mm is not None
    assert abs(p.distancia_mm - 30.0) <= 1.0


def test_a_fuera_de_la_cabeza():
    a_fuera = (CENTRO + 55.0, CENTRO, CENTRO)  # en el aire, más allá de la cáscara
    p = proponer_acople(_volumen(), ESP, a_fuera, EJE_X, "CT")
    assert p.distancia_mm is None
    assert p.motivo


def test_el_eje_no_sale_de_la_cabeza_en_el_alcance():
    # Tubo de tejido a lo largo de x con una lámina de hueso por medio: se ve
    # hueso, pero detrás no hay salida en 80 mm, así que no se sabe que sea la
    # cara externa.
    v = np.full((30, 30, 200), -1000.0)
    z, y, _ = np.indices(v.shape)
    v[np.hypot(z - 15, y - 15) <= 8] = 40.0
    tubo = np.hypot(z - 15, y - 15) <= 8
    v[:, :, 40:45] = np.where(tubo[:, :, 40:45], 1000.0, v[:, :, 40:45])
    p = proponer_acople(v, ESP, (20.0, 15.0, 15.0), EJE_X, "CT")
    assert p == PropuestaAcople(None, "el eje no sale de la cabeza en 80 mm")
