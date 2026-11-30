"""Calidad del estudio: qué tanto se puede confiar en lo que se mida sobre él.

Se calcula al cargar, solo con cabeceras, y no cambia la imagen: la
herramienta no «mejora» un estudio, dice qué tiene. Un aneurisma de 3 mm en
cortes de 1,5 mm cae en dos cortes, y eso el cirujano tiene que verlo antes de
medir el cuello.

Lo que más pesa es el grosor de corte reconstruido, no el número de filas del
tomógrafo: un equipo de 64 y uno de 320 filas dan la misma resolución en el
plano (detector de 0,5 mm), y la angio-TC con cortes de menos de 1 mm es
claramente más precisa para aneurismas (meta-análisis de Menke, 2011). El
número de filas no viene en ninguna etiqueta DICOM estándar; el equipo sí
(Manufacturer, ManufacturerModelName) y se muestra tal cual.

Niveles, de mejor a peor: «bueno», «aceptable», «limitado» y «no_apto». Solo
«no_apto» (proyección 2D, captura o MIP) impide el trabajo en 3D, y ni
siquiera eso bloquea aquí: la serie queda la última y la pantalla lo dice.
"""
from __future__ import annotations

from services.numero import cifra, cifra_corta

NIVELES = ("bueno", "aceptable", "limitado", "no_apto")

#: Clase SOP de una captura secundaria: una foto de pantalla, no un volumen.
SOP_CAPTURA_SECUNDARIA = "1.2.840.10008.5.1.4.1.1.7"

#: Palabras de ImageType que delatan una imagen derivada que no es un volumen
#: medible (proyección de máxima intensidad, render de volumen).
_TIPOS_DERIVADOS = ("MIP", "MINIP", "PROJECTION IMAGE", "VOLUME RENDER", "VOLUME_RENDER", "VRT")

#: Umbrales por modalidad, en mm: (bueno hasta, aceptable hasta). Por encima
#: del segundo, limitado.
#: - Angio-TC: corte ≤ 0,8 mm (las reconstrucciones de 0,6-0,75 mm) bueno,
#:   ≤ 1,25 mm aceptable. El píxel pesa menos que el corte: una angio-TC de
#:   cabeza y cuello (campo de 260-280 mm) da 0,5-0,55 mm y sigue siendo buena.
#: - Angio-RM TOF: vóxel de 3 T ~0,45 × 0,56 × 0,65 mm; de 1,5 T ~0,55 × 0,78 × 0,8.
#: - 3DRA: vóxel de 0,1-0,4 mm (el Case 3, de Philips, 0,32); por encima de
#:   0,6 mm ya no es mejor que una angio-TC fina.
_UMBRAL_CORTE = {"CT": (0.8, 1.25), "MR": (0.8, 1.2)}
_UMBRAL_PIXEL = {"CT": (0.6, 0.8), "MR": (0.6, 0.9)}
_UMBRAL_VOXEL_XA = (0.4, 0.6)

#: Cobertura a lo largo de los cortes (mm). La angio-TC de cráneo cubre más de
#: 100 mm y un TOF unos 60-90; por debajo de esto puede faltar la zona del
#: aneurisma.
COBERTURA_LIMITADA_MM = 25.0
COBERTURA_PARCIAL_MM = 50.0

#: Tamaño de referencia para decir cuántos cortes ocupa un aneurisma pequeño.
ANEURISMA_PEQUENO_MM = 3.0

_RECOMENDACION = {
    "CT": ("Pide al centro la reconstrucción axial en cortes finos (0,6-0,75 mm, con "
           "solapamiento y filtro de tejido blando): el tomógrafo suele tenerla aunque no "
           "la envíe. Si hay 3DRA, úsala para medir el cuello."),
    "MR": ("Si se puede, usa un TOF a 3 T con vóxel de 0,6 mm o menos, o la angio-TC o la "
           "3DRA para medir el cuello."),
    "XA": "Reconstruye la 3DRA con un vóxel de 0,3 mm o menos (matriz más fina o campo menor).",
}


def _num(v) -> float | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f > 0 else None


def _peor(a: str, b: str) -> str:
    return a if NIVELES.index(a) >= NIVELES.index(b) else b


def _escala(valor: float, umbral: tuple[float, float]) -> str:
    bueno, aceptable = umbral
    if valor <= bueno + 1e-6:
        return "bueno"
    if valor <= aceptable + 1e-6:
        return "aceptable"
    return "limitado"


def _mm(v: float) -> str:
    return f"{cifra_corta(round(v, 3))} mm"


def _tesla(v: float) -> str:
    return f"{cifra_corta(round(v, 1))} T"


def evaluar_calidad(meta: dict) -> dict:
    """Nivel, motivos y recomendación de una serie a partir de sus cabeceras.

    `meta` es el diccionario de `scan_series` más `is_projection` y
    `projection_warning`: modality, spacing_x/y/z, n_slices, slice_thickness,
    image_type, sop_class_uid, convolution_kernel, magnetic_field_strength,
    manufacturer, model, geometry_warning.
    """
    mod = str(meta.get("modality") or "").upper()
    sx = _num(meta.get("spacing_x")) or 1.0
    sy = _num(meta.get("spacing_y")) or 1.0
    sz = _num(meta.get("spacing_z")) or 1.0
    n = int(meta.get("n_slices") or 0)
    grosor = _num(meta.get("slice_thickness"))
    # La resolución a lo largo de los cortes la pone el más grueso de los dos:
    # el grosor si se solapan (0,625 cada 0,4 mm), el paso si hay huecos.
    z_ef = max(grosor, sz) if grosor else sz
    pixel = max(sx, sy)
    cobertura = sz * (n - 1) if n > 1 else 0.0
    campo = _num(meta.get("magnetic_field_strength"))

    motivos: list[dict] = []

    def motivo(nivel: str, codigo: str, texto: str) -> None:
        motivos.append({"nivel": nivel, "codigo": codigo, "texto": texto})

    tipo = str(meta.get("image_type") or "").upper()
    sop = str(meta.get("sop_class_uid") or "")
    if meta.get("is_projection"):
        motivo("no_apto", "proyeccion",
               (meta.get("projection_warning") or "Proyección 2D")
               + " No sirve para segmentar ni medir en 3D.")
    elif sop == SOP_CAPTURA_SECUNDARIA:
        motivo("no_apto", "derivada",
               "Captura de pantalla (captura secundaria), no un volumen: no sirve para medir.")
    elif any(t in tipo for t in _TIPOS_DERIVADOS):
        motivo("no_apto", "derivada",
               "Imagen derivada (MIP o render de volumen), no los cortes originales: "
               "no sirve para medir. Busca la serie axial original.")
    else:
        if "REFORMATTED" in tipo or "MPR" in tipo.split("\\"):
            motivo("aceptable", "reformateo",
                   "Reformateo de otra serie: si está la axial original, úsala.")

        if mod in _UMBRAL_CORTE:
            nivel = _escala(z_ef, _UMBRAL_CORTE[mod])
            if nivel != "bueno":
                cortes = ANEURISMA_PEQUENO_MM / z_ef
                texto = (f"Cortes de {_mm(z_ef)}: un aneurisma de "
                         f"{cifra(ANEURISMA_PEQUENO_MM, 0)} mm ocupa "
                         + (f"unos {cifra(cortes, 0)} cortes" if cortes >= 1.5 else "un solo corte")
                         + (". Los aneurismas de menos de 3 mm se miden con menos precisión."
                            if nivel == "aceptable" else
                            ". Puede pasar inadvertido y su cuello medirse con error."))
                if mod == "CT" and z_ef > 2.0:
                    texto += " Con más de 2 mm el estudio no sirve para medir el cuello."
                motivo(nivel, "grosor", texto)
            nivel = _escala(pixel, _UMBRAL_PIXEL[mod])
            if nivel != "bueno":
                motivo(nivel, "pixel",
                       f"Píxel de {_mm(pixel)} (campo de visión amplio): los bordes del "
                       "vaso quedan menos definidos.")
        elif mod == "XA":
            voxel = max(sx, sy, sz)
            nivel = _escala(voxel, _UMBRAL_VOXEL_XA)
            if nivel != "bueno":
                motivo(nivel, "voxel",
                       f"Vóxel de {_mm(voxel)}: grueso para una 3DRA, el cuello pierde detalle.")
        else:
            motivo("limitado", "modalidad",
                   f"Modalidad {mod or 'desconocida'}: la herramienta está pensada para "
                   "angio-TC, angio-RM y 3DRA.")

        if mod == "MR" and campo is not None:
            if campo < 1.4:
                motivo("limitado", "campo",
                       f"Resonancia de {_tesla(campo)}: por debajo de 1,5 T los "
                       "aneurismas pequeños se ven mal.")
            elif campo < 2.5:
                motivo("bueno", "campo",
                       f"Resonancia de {_tesla(campo)}: a 3 T se ven mejor los "
                       "aneurismas de menos de 3 mm.")

        kernel = str(meta.get("convolution_kernel") or "").upper()
        if mod == "CT" and any(k in kernel for k in ("BONE", "LUNG", "HUESO", "PULMON")):
            motivo("aceptable", "filtro",
                   f"Reconstruida con filtro «{meta.get('convolution_kernel')}» (de hueso o "
                   "pulmón): más ruido dentro del vaso que con uno de tejido blando.")

        if n > 1:
            if cobertura < COBERTURA_LIMITADA_MM:
                motivo("limitado", "cobertura",
                       f"Cubre solo {cifra(cobertura, 0)} mm a lo largo de los cortes: puede "
                       "no incluir toda la zona del aneurisma.")
            elif cobertura < COBERTURA_PARCIAL_MM:
                motivo("aceptable", "cobertura",
                       f"Cubre {cifra(cobertura, 0)} mm a lo largo de los cortes: revisa que "
                       "incluya la zona del aneurisma.")

        if meta.get("geometry_warning"):
            motivo("aceptable", "geometria",
                   "La pila de cortes tiene irregularidades (ver el aviso de geometría).")

    nivel = "bueno"
    for m in motivos:
        nivel = _peor(nivel, m["nivel"])

    datos: list[str] = []
    equipo = " ".join(x for x in (str(meta.get("manufacturer") or "").strip(),
                                  str(meta.get("model") or "").strip()) if x)
    if mod in _UMBRAL_CORTE or mod == "XA":
        if mod == "XA":
            datos.append(f"vóxel de {_mm(max(sx, sy, sz))}")
        else:
            datos.append(f"cortes de {_mm(z_ef)}")
            datos.append(f"píxel de {_mm(pixel)}")
        if mod == "MR" and campo is not None:
            datos.append(_tesla(campo))
        if n > 1:
            datos.append(f"cubre {cifra(cobertura, 0)} mm")
    resumen = "; ".join(datos)
    if resumen:
        resumen = resumen[0].upper() + resumen[1:] + "."

    resolucion = {"grosor", "pixel", "voxel", "campo"}
    flojos = [m for m in motivos if m["codigo"] in resolucion and m["nivel"] in ("aceptable", "limitado")]
    recomendacion = _RECOMENDACION.get(mod) if flojos and nivel != "no_apto" else None

    return {
        "nivel": nivel,
        "resumen": resumen,
        "equipo": equipo,
        "grosor_corte_mm": round(z_ef, 3) if mod in _UMBRAL_CORTE else None,
        "cobertura_mm": round(cobertura, 1) if n > 1 else None,
        "motivos": motivos,
        "recomendacion": recomendacion,
    }
