"""Detection and morphometry router — wires real AneurysmDetector + MorphometricAnalyzer."""
from __future__ import annotations

import asyncio
import time
import logging
import numpy as np
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path

import json
import math
import re

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from services.access import require_session
from services.auth_service import get_current_user
from services.database import get_db
from services.db_models import User

from models import (
    AneurysmCandidate as PydAneurysmCandidate,
    AneurysmDetectionResult,
    ClinicalSiteRequest,
    ClinicalSiteResult,
    DetectionDiagnostics,
    MorphometryResult,
    NeckPlaneRequest,
    Position3D,
    Veto as PydVeto,
)
from services.sessions import (
    listed_candidates, read_state, session_exists, session_subdir, write_state,
    write_states, mesh_url,
)
from services.aneurysm_detector import AneurysmDetector, AneurysmCandidate as DetCandidate
from services.aneurysm_consensus import MAX_VERTS_GEOMETRIC
from services.morphometrics import MorphometricAnalyzer
from services.sac_isolation import isolate_closed_sac, isolate_sac_volumetric, neck_center
from services.numero import cifra
from services.perforator_risk import neck_origin_from_morpho
from services.segmentation import read_vtp, write_vtp
from services import progress
from services.errores import mensaje_error

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["detection"])

_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="det-worker")

# Modalities that produce noisy 3DRA meshes needing the XA preset
_XA_MODALITIES = {"XA", "RF", "DX", "CR", "DR"}


def _clamp01(v: float) -> float:
    """Clamp a shape index to the [0, 1] the API contract (and the PDF) assume."""
    return min(1.0, max(0.0, v))


#: Cuántos sitios se ofrecen. Es una LISTA CORTA para recorrer, no un
#: veredicto: el clínico los mira todos.
_MAX_CANDIDATES: int = 5

#: Tope de vértices de la copia sobre la que se buscan calibre y cociente. ES
#: el de `consensus` (`MAX_VERTS_GEOMETRIC`), importado y no copiado: si uno
#: cambiara sin el otro, la copia podría quedar por encima del tope y los dos
#: canales se apagarían en silencio, que es justo lo que esto arregla. La
#: segmentación tubular da 78 000–124 000 vértices en Case 3, y por encima del
#: tope los candidatos salían solo de la curvatura, el canal que no ve la
#: lesión por su grosor.
_DETECT_MAX_VERTS = MAX_VERTS_GEOMETRIC

#: A cuánto se decima, por debajo del tope. `vtkQuadricDecimation` apunta a
#: una fracción de TRIÁNGULOS y el número de vértices que sale es aproximado:
#: en la malla tubular de Case 3 pedir 40 000 dio 39 978, a 22 del corte.
_DETECT_TARGET_VERTS = int(_DETECT_MAX_VERTS * 0.95)

#: Tope de vértices de la malla sobre la que corre la CURVATURA. Por qué 80 000
#: y no la malla completa ni los 40 000 de calibre (Task 11 bis, medido sobre
#: la malla tubular nativa de Case 3 con «solo el árbol», 103 978 vértices tras
#: DecimatePro 45 %): a resolución completa la lesión salía 6.ª en el canal de
#: curvatura —12.ª en la lista fusionada— y la curvatura tardaba 16 s; sobre
#: una copia cuadrática de 80 000 sale 2.ª de su canal y 3.ª en la lista, y
#: tarda 7 s; a 40 000 perdía la región de la lesión (Task 6). Por debajo
#: del tope no se toca: `decimate_to` devuelve la misma malla.
_CURVATURE_MAX_VERTS = 80_000

#: Por encima de este número de vértices la copia de calibre se decima desde la
#: copia de curvatura y no desde la malla completa (ver `_detect_hits`). El
#: doble del tope de curvatura: Case 3 e IM_0055 (104 000–107 000) quedan
#: debajo y su resultado es el de siempre.
_CHAIN_DECIMATION_FROM = 2 * _CURVATURE_MAX_VERTS
#: Cuántos sitios se piden al consenso antes de vetar. Los vetos se aplican
#: ANTES del tope de 5: si se cortara primero, cada descartado dejaría un hueco
#: en la lista corta en vez de dar paso al siguiente sitio. 30 es el margen
#: con el que el banco (`eval/detection_bench.py`, `BENCH_TOP`) midió los vetos.
_DETECT_TOP: int = 30

#: Cuánto puede moverse el candidato medido entre dos detecciones sin que su
#: morfometría deje de describirlo. Re-detectar sobre la misma malla da los
#: mismos sitios (el pipeline es determinista); si el id medido cae ahora a
#: más de 2 mm de donde estaba, las cifras guardadas son de otro sitio.
REDETECT_MOVE_MM: float = 2.0

#: Claves por candidato en el estado. Una sola lista para escribir y limpiar:
#: una clave que se escribiera sin limpiarse sobreviviría a la re-detección
#: describiendo un candidato que ya no existe.
_CAND_STATE_SUFFIXES = (
    "vtp_name", "url", "centroid_x", "centroid_y", "centroid_z",
    "diameter_mm", "score", "channels", "patch_kind", "veto_reason", "veto_detail",
    "hu_mean", "hu_max",
)


def _detector_for_modality(modality: str) -> AneurysmDetector:
    """Build the detector with the modality preset.

    XA/3DRA meshes are much noisier than CTA, so they need heavier Laplacian
    pre-smoothing and lower curvature percentiles or the hard gates reject
    every real dome.

    Por qué la fracción de gauss+ bajó de 0.55 a 0.40
    -------------------------------------------------
    Medido sobre case 3, el único caso con diagnóstico médico: el detector
    generaba 144 regiones y devolvía UNA, y no era la buena. La lesión que los
    médicos sitúan en el tronco basilar salía como la región **mejor puntuada**
    (214 puntos, score 0.52) y la tiraba este umbral, por tener una fracción de
    curvatura gaussiana positiva de 0.42.

    El motivo es estructural: una región grande llega hasta el cuello, y el
    cuello es una silla de montar — curvatura negativa. **Cuanto mejor recorta
    la cúpula, peor puntúa aquí.** En las ocho regiones de case 3 la correlación
    entre tamaño y fracción gauss+ es −0.29, y la fracción más alta (0.75) es
    una mota de veinte puntos.

    Con 0.40, y con el radio ya medido sobre la esfera ajustada en vez del
    parche (`_dome_radius_mm`), la lesión del tronco **entra en la lista**.

    Lo que NO se promete es el orden. Entre dos mallas del mismo estudio que
    difieren en 17 vértices de 12 776 esa misma lesión pasa del puesto 1 al 4,
    con el pipeline siendo determinista: los cuatro primeros puntúan entre 0,40
    y 0,57 y la puntuación no los separa. Ver `test_detector_case3.py`.

    Así que esto es una **lista corta**, no un veredicto — y por eso la pantalla
    dejó de etiquetar al primero como «Principal».
    """
    if modality.upper() in _XA_MODALITIES:
        return AneurysmDetector(
            gauss_percentile          = 60.0,
            mean_curv_gate_percentile = 40.0,
            # Radio de la cúpula, no del parche: 1.25 mm ≈ un aneurisma de
            # 2.5 mm de diámetro, por debajo del corte de «tratar o vigilar».
            min_radius_mm             = 1.25,
            max_radius_mm             = 20.0,
            min_points                = 4,
            min_positive_gauss_frac   = 0.40,
            min_sphericity            = 0.25,
            pre_smooth_iterations     = 25,
            # La puerta de curvatura media, adimensional: curvatura media de la
            # región × radio de su esfera ajustada. Una esfera da 1, un tubo
            # 0,5; 0,7 queda entre los dos. Antes era el percentil 40 de TODA
            # la malla, y la malla tubular está llena de vasos finos (radio
            # ~0,5 mm, curvatura ~1): el percentil subía a ~1,0 mm⁻¹ y tiraba
            # cualquier cúpula de más de ~2 mm de radio, cuya curvatura es
            # 0,5–0,6. En Case 3 segmentado de cero la lesión caía por ahí
            # (0,64 < 1,00) y no entraba en la lista; en la sesión del usuario
            # pasaba por los pelos (1,014 ≥ 1,014). Con H·r ≥ 0,7 sale 1.ª en
            # las dos mallas de Case 3 y en IM_0055, e igual con 0,5 o 0,9.
            min_mean_curv_radius      = 0.7,
        )
    return AneurysmDetector(
        gauss_percentile          = 85.0,
        # Suelo absoluto de curvatura gaussiana en lugar del percentil (que
        # queda como respaldo si el suelo se pone a None). El percentil 85 es
        # relativo a la malla: en una cabeza entera llena de vasos finos sube
        # tanto que sobre un saco de 10–30 mm solo forma un parche de 10–40
        # puntos y 7 mm², y el canal de curvatura no lo ve. Con K ≥ 0.028 mm⁻²
        # (la curvatura gaussiana de una esfera de 6 mm) la región es el
        # saco entero y los tres canales coinciden en él. Medido con el banco
        # de puertas sobre las 172 angio-TC de Zenodo y confirmado con una
        # pasada real (2026-10-25): lesiones entre los 5 candidatos 52 → 61,
        # en primer puesto 13 → 28, estudios 46 → 54 de 82; los 90 controles
        # siguen con 5 candidatos. Las puertas de abajo no movían nada. XA se
        # queda con su percentil (otra escala de malla, sin hueso).
        min_gauss_curvature       = 0.028,
        mean_curv_gate_percentile = 75.0,
        min_radius_mm             = 1.0,
        max_radius_mm             = 20.0,
        min_points                = 8,
        # Mismo razonamiento, con margen: en TC las mallas son mucho más
        # densas y aflojar de más llena la lista de hueso.
        min_positive_gauss_frac   = 0.50,
        min_sphericity            = 0.35,
        pre_smooth_iterations     = 10,
        # La misma puerta absoluta que XA (ver arriba). Con el cráneo fuera de
        # la malla (paso 2) el percentil 75 de la curvatura media sube y
        # tiraba 8 de 13 lesiones con H·r entre 0,81 y 1,22; con 0,7 vuelven
        # (en lista 4 → 9 sobre las mismas mallas).
        min_mean_curv_radius      = 0.7,
        # Paso 3 Zenodo, medido sobre las mallas limpias de los pasos 1 y 2
        # (13 lesiones en 10 angio-TC, mismas mallas): la puntuación compuesta
        # prima un radio de 4 mm y dejaba 14.ª un par de sacos de 5 mm con
        # regiones perfectas (106). Con «la región convexa más grande
        # primero» las lesiones entre los 5 pasan de 2 a 4 y entre los 10 de
        # 6 a 8. En 3DRA el mismo orden deja la lesión 1.ª en Case 3 e
        # IM_0055, pero mueve a los otros cuatro: XA se queda como estaba.
        # 26-10: área × fracción de curvatura gaussiana positiva. Con el suelo
        # absoluto las regiones son sacos enteros y las de vaso que iban por
        # delante de una lesión tienen menos pgf (0,62 frente a 0,70): la
        # cúpula de un saco es casi toda convexa. Banco de puertas y pasada
        # real sobre los 172 de Zenodo: entre 5 61 → 63, en 1.º 28 → 30,
        # estudios 54 → 56, ninguna lesión baja, controles 90/90 con 5.
        order_by                  = "area_pgf",
        # 26-10, adoptadas juntas sobre el orden anterior (banco sobre los 172
        # y pasada real): fusión de duplicados por el lado mayor de las cajas
        # (media de los dos, mínimo 3 mm) en vez de 10 mm fijos, y una segunda
        # escala del suelo (esfera de 4 mm) cuyas regiones van detrás de las
        # de 6 mm. Dos sacos vecinos (016, 050, 090) ya no se comen entre sí y
        # un saco de 3–4 mm pegado a su vaso sale como región propia. Entre 5
        # 63 = 63, en 1.º 30 → 31, en lista 82 → 88; ninguna lesión baja de
        # tramo (163 pasa de 1.º a 2.º y 012 y 107 suben a 1.º).
        merge_by                  = "extent",
        merge_min_mm              = 3.0,
        gauss_floor_2             = 0.06,
        # 29-10, banco de puertas sobre las mallas limpias (envolvente) de
        # los 172 y pasada real: dos puertas que devuelven cúpulas grandes.
        # La compacidad fija de 0,2 tiraba la cúpula de sacos de 14–25 mm
        # (038: 0,18 con pgf 0,81 y H·r 1,0); a una región muy convexa y
        # con curvatura de esfera le basta 0,10. Y la luz interior de un
        # saco trombosado es cóncava (037: H·r −1,34, pgf 0,75): la puerta
        # de curvatura media va en valor absoluto cuando pgf ≥ 0,75. Las
        # versiones sin condición repartían (compacidad 0,15 a secas: 018
        # 3.º → 9.º; signo sin pgf: 109_2 fuera de la lista).
        compactness_lax           = 0.10,
        compactness_lax_pgf       = 0.75,
        compactness_lax_hr_max    = 1.5,
        mean_curv_abs_pgf         = 0.75,
        # 29-10 (noche), banco sobre los modelos limpios y pasada real: canal de
        # «saco pequeño» como cuota del 5.º puesto. Los sacos de 3–5 mm forman
        # región propia con la curvatura de una esfera pero el orden por área los
        # deja detrás; el canal no vota (con puestos propios repartía) y solo
        # garantiza al mejor el 5.º si no hay ninguno entre los 5. Entre 5 63 → 65,
        # entre 10 70 → 74, estudios 53 → 55 en el banco; ninguna banda baja.
        small_sac_channel         = True,
        small_sac_quota           = 5,
        # 04-11, dos escalas de curvatura. Con el tope de 80 000 vértices la
        # arista de la copia de curvatura iba de 0,50 a 0,99 mm según el
        # estudio (mediana 0,71), y cada limpieza de la segmentación la
        # cambiaba. Pasada real con la copia a 0,71 mm en los 172 de Zenodo:
        # en 1.º 24 → 32 (sacos ≥ 10 mm 16 → 24), pero entre 5 71 → 68 y
        # entre 10 80 → 74 (las < 5 mm pierden). Con las dos listas, la fina
        # de siempre y los 2 primeros de la gruesa que miden ≥ 12 mm delante
        # (simulación sobre las dos pasadas): 71 / 80 / 36 en 1.º / 96 en
        # lista / 59 estudios, ninguna banda baja entre los 5; 7 sitios nuevos
        # en los 450 de los controles. Con ≥ 10 mm, 72 / 81 / 38 pero 17; con
        # ≥ 14 mm, 71 / 80 / 33 y ninguno. Confirmado con pasada real.
        coarse_edge_mm            = 0.71,
    )


# ── POST /detect/{session_id} ──────────────────────────────────────────────── #

# ── Clearing detection + morphometry ──────────────────────────────────────── #

#: Morphometry state is written per-metric rather than as one blob, so clearing
#: it means listing the keys. `morpho.plane_*` matters most: a manually marked
#: neck plane is REUSED by every later morphometry call, so a plane left over
#: from an edited mesh keeps re-measuring against geometry that has moved.
_MORPHO_STATE_KEYS = (
    "morpho.plane_origin_x", "morpho.plane_origin_y", "morpho.plane_origin_z",
    "morpho.plane_normal_x", "morpho.plane_normal_y", "morpho.plane_normal_z",
    "morpho.plane_seed_x", "morpho.plane_seed_y", "morpho.plane_seed_z",
    "morpho.neck_origin_x", "morpho.neck_origin_y", "morpho.neck_origin_z",
    "morpho.axis_x", "morpho.axis_y", "morpho.axis_z", "morpho.axis_measured",
    "morpho.max_diameter_mm", "morpho.neck_mm", "morpho.neck_perimeter_mm",
    "morpho.dome_height_mm",
    "morpho.volume_mm3", "morpho.surface_area_mm2",
    "morpho.ar", "morpho.dnr", "morpho.bf", "morpho.ui",
    "morpho.compactness", "morpho.rupture_risk", "morpho.rupture_risk_reasons",
    "morpho.neck_source", "morpho.neck_tilt_deg", "morpho.parent_artery_mm",
    "morpho.parent_artery_method",
    "morpho.parent_dir_x", "morpho.parent_dir_y", "morpho.parent_dir_z",
    # El saco aislado y los puntos del borde. Sin esto, «Limpiar candidatos y
    # morfometría» dejaba el saco verde pintado en el visor y los puntos del
    # cuello listos para reaparecer al reanudar: una medida borrada que seguía
    # viéndose.
    "morpho.sac_vtp_name", "morpho.rim_points",
    # Cuánto se movió el plano marcado para aislar el saco: describe esa
    # medida, así que se va con ella.
    "morpho.neck_shift_mm",
    # La marca de saco hasta el límite del recorte describe esa medida: sin
    # ella borrada, Decisión seguiría avisando de vaso padre sin medida detrás.
    "morpho.sac_hit_crop",
    # De qué candidato es el plano marcado (BE-1).
    "morpho.plane_candidate",
    # Qué grupos de la medida valen: van con ella.
    "morpho.volume_valid", "morpho.neck_valid", "morpho.reliable",
)


def _clear_detection_state(session_id: str, meshes_dir: Path, *, morphometry: bool) -> int:
    """Drop candidate meshes + their state. Returns how many files were deleted.

    Re-running the detector used to leave the previous run's candidate files and
    `detect.cand_*` keys in place, so a run that found fewer candidates than the
    last one kept the extra ones on disk and in the state the report reads.
    """
    removed = 0
    for path in meshes_dir.glob("aneurysm_cand_*.vtp"):
        try:
            path.unlink()
            removed += 1
        except OSError as exc:  # noqa: BLE001
            logger.warning("Could not delete %s: %s", path.name, exc)

    # Candidate indices are 1-based and bounded by the previous run's count.
    # Los descartados llevan ids a continuación de los aceptados, así que el
    # recorrido llega hasta aceptados + descartados.
    previous = listed_candidates(session_id)
    blank: dict[str, str] = {}
    for i in range(1, max(previous, removed) + 1):
        prefix = f"detect.cand_{i:03d}"
        for suffix in _CAND_STATE_SUFFIXES:
            blank[f"{prefix}.{suffix}"] = ""
    blank["detect.n_candidates"] = "0"
    blank["detect.n_rejected"] = "0"
    # Los marcados a mano (F1-146) se apuntaron sobre la lista anterior: una
    # detección nueva es otra lista, y el punto sigue guardado en la
    # confirmación de la lesión.
    blank["detect.n_manual"] = "0"
    blank["detect.best_vtp_name"] = ""
    blank["detect.diagnostics_json"] = ""
    write_states(session_id, blank)

    if morphometry:
        # La malla cambió (o se borra el análisis): el candidato elegido para
        # medir era de la detección anterior. Volver a detectar sobre la MISMA
        # malla (morphometry=False, lo que hace «Reanudar») lo conserva salvo
        # que el elegido se haya movido (ver `_match_choice`).
        removed += _clear_morphometry_state(session_id, meshes_dir)

    return removed


def _clear_morphometry_state(session_id: str, meshes_dir: Path) -> int:
    """Borra la elección, la morfometría, el saco y el tratamiento.

    Aparte de `_clear_detection_state` porque la re-detección la necesita
    DESPUÉS de escribir los candidatos nuevos: solo entonces se sabe si el
    candidato medido sigue en su sitio. Devuelve los ficheros borrados (0 o 1).
    """
    removed = 0
    write_state(session_id, "detect.selected_candidate", "")
    write_states(session_id, {key: "" for key in _MORPHO_STATE_KEYS})
    # Y el fichero del saco, no solo su clave: dejarlo en disco hacía que
    # una sesión reanudada volviera a pintarlo.
    sac = meshes_dir / "aneurysm_sac.vtp"
    if sac.exists():
        try:
            sac.unlink()
            removed += 1
        except OSError as exc:  # noqa: BLE001
            logger.warning("Could not delete %s: %s", sac.name, exc)
    # The recommendation and the PHASES score are computed FROM the
    # morphometry, so they describe measurements that no longer exist.
    # Leaving them behind made the PDF recommend a treatment for an
    # aneurysm the same PDF reported as unmeasured.
    from routers.treatment import clear_treatment_state
    clear_treatment_state(session_id)
    # El WEB elegido se dimensionó con este saco y se apoya en este cuello:
    # sin ellos no describe nada (ni en el informe ni en el vídeo del caso).
    from services.web_barril import NOMBRE_MALLA, olvidar_elegido
    olvidar_elegido(session_id)
    pieza = meshes_dir / NOMBRE_MALLA
    if pieza.exists():
        try:
            pieza.unlink()
            removed += 1
        except OSError as exc:  # noqa: BLE001
            logger.warning("Could not delete %s: %s", pieza.name, exc)
    for cmp in meshes_dir.glob("web_cmp_*.vtp"):
        try:
            cmp.unlink()
            removed += 1
        except OSError as exc:  # noqa: BLE001
            logger.warning("Could not delete %s: %s", cmp.name, exc)
    return removed


@router.delete(
    "/detect/{session_id}",
    summary="Clear detected candidates and their morphometry",
    description=(
        "Removes the candidate dome meshes, the detection state and the "
        "morphometry derived from them — including a manually marked neck "
        "plane, which is otherwise reapplied to every later measurement. "
        "Use it to start the analysis over on an edited mesh. Idempotent."
    ),
)
async def clear_detection(session_id: str) -> dict:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    meshes_dir = session_subdir(session_id, "meshes")
    removed = await asyncio.to_thread(
        _clear_detection_state, session_id, meshes_dir, morphometry=True
    )
    logger.info("Cleared detection for session=%s (%d candidate mesh(es))", session_id, removed)
    return {"status": "cleared", "candidate_meshes_removed": removed}


@router.post(
    "/detect/{session_id}",
    response_model=AneurysmDetectionResult,
    summary="Detect aneurysm candidates in the segmented mesh",
    description=(
        "Runs the v6 aneurysm detector on the stored vessel-tree mesh.\n\n"
        "**Algorithm:** Gaussian curvature thresholding → connected-component "
        "analysis → 3 hard shape gates (positive_gauss_frac, compactness, "
        "sphericity) → composite score.\n\n"
        "Each candidate is written as an isolated `.vtp` mesh and its URL is "
        "returned so vtk.js can render individual domes.\n\n"
        "**Prerequisite:** `POST /segment` must be called first."
    ),
)
async def detect_aneurysm(
    session_id: str,
    cached: bool = Query(
        False,
        description=(
            "Devolver la última detección guardada en la sesión sin recalcular "
            "(lo usa «Reanudar»). 404 si no hay ninguna guardada o falta la malla "
            "de algún candidato: entonces hay que pedirla sin `cached`."
        ),
    ),
) -> AneurysmDetectionResult:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    if cached:
        stored = cached_detection(session_id)
        if stored is None:
            raise HTTPException(status_code=404, detail="Esta sesión no tiene una detección guardada.")
        return stored

    meshes_dir = session_subdir(session_id, "meshes")
    vtp_path   = meshes_dir / "vessel_tree.vtp"

    if not vtp_path.exists():
        raise HTTPException(
            status_code=422,
            detail="No hay malla segmentada: segmenta el estudio antes de detectar.",
        )

    # Lleva medio minuto en una malla real; el mismo registro de progreso que
    # la segmentación, con sus fases, para que el panel no sea una barra muda.
    # Con la segmentación en marcha la malla se está reescribiendo, y abrir aquí
    # el progreso pisaría el suyo: comparten la clave de la sesión.
    if progress.running_job(session_id) == "segment":
        raise HTTPException(status_code=409, detail="La segmentación sigue en curso; espera a que termine.")
    progress.start(session_id, job="detect")
    loop = asyncio.get_event_loop()
    try:
        result = await loop.run_in_executor(
            _executor,
            partial(
                _run_detection_sync,
                session_id=session_id,
                vtp_path=vtp_path,
                meshes_dir=meshes_dir,
            ),
        )
    except ValueError as exc:
        progress.finish(session_id, ok=False, message=str(exc))
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.error("Detection failed for session %s: %s", session_id, exc, exc_info=True)
        progress.finish(session_id, ok=False, message=str(exc) or type(exc).__name__)
        raise HTTPException(status_code=500, detail=mensaje_error(f"La detección falló", exc)) from exc

    progress.finish(session_id, ok=True)
    return result


def _detect_hits(poly: "vtk.vtkPolyData", modality: str,
                 detector: AneurysmDetector | None = None,
                 session_id: str | None = None,
                 top: int = _MAX_CANDIDATES,
                 volume: "tuple[np.ndarray, tuple[float, float, float]] | None" = None):
    """Los candidatos: curvatura sobre ≤ 80 000 vértices, calibre sobre ≤ 40 000.

    *volume*, si se da, es ``(volumen (z, y, x), espaciado[, origen])`` con el
    que se segmentó, en el marco de la malla: el suelo de HU (`services.hu_floor`)
    quita de la lista los candidatos en aire o sin contraste. Sin él, y con
    `session_id`, se toma el volumen cacheado de la sesión; en 3DRA no se
    mira (los valores no son HU).

    La malla completa (107 000 vértices en Case 3 a resolución nativa) hace que
    `consensus` apague sus canales de calibre por encima de 40 000; decimarla
    solo para esos canales los devuelve. La curvatura corre sobre la malla tal
    cual hasta 80 000 vértices y, por encima, sobre una copia cuadrática de
    80 000 (`_CURVATURE_MAX_VERTS`): a 40 000 perdía la región de la lesión y
    a 104 000 la dejaba 6.ª de su canal y tardaba el doble.

    En TC hay además una segunda escala (`coarse_edge_mm` del preset): el
    consenso se repite sobre una copia de arista fija de 0,71 mm con los
    mismos picos de calibre, y sus sacos grandes pasan delante
    (`promote_coarse`). Cuesta una curvatura más, no un calibre más.

    La región de un candidato de curvatura sale de esa copia, que el preset
    XA además suaviza y encoge: pintada tal cual quedaba por DENTRO de la
    malla del visor. `hit_patch` la pasa a triángulos de la malla completa
    (`region_on_mesh`).

    Devuelve ``(hits, det_result)``: el resultado de la curvatura, el mismo
    que alimenta el consenso, es el que dan los diagnósticos de la respuesta.
    *detector*, si se da, es el que usa quien llama para esos diagnósticos:
    una sola instancia por petición. *top* es el tope del consenso: el banco
    de pruebas (`eval/detection_bench.py`) pide más de 5 para poder aplicar
    los vetos antes de cortar.

    Si el detector trae `curvature_caps` (dos topes o más), todo lo anterior
    se repite con cada tope y las listas se combinan por puesto mediano
    (`combine_caps`); los diagnósticos son los del tope central.
    """
    from services.aneurysm_consensus import combine_caps
    from services.head_crop import crop_to_head

    if detector is None:
        detector = _detector_for_modality(modality)
    # Lo alto de la malla: en una angio-TC de cabeza y cuello el cuello y el
    # cayado daban 424 de los 450 candidatos de los controles de Zenodo y
    # ninguna de las 122 lesiones (services/head_crop.py). En 3DRA y cabeza
    # sola la malla no llega a los 140 mm y es el mismo objeto.
    poly, crop = crop_to_head(poly)
    caps = _curvature_caps(detector)
    if len(caps) < 2:
        hits, det_result = _detect_hits_cap(poly, modality, detector, session_id, top,
                                            volume, caps[0] if caps else _CURVATURE_MAX_VERTS)
    else:
        long = max(top, _CAPS_LONG)
        shared: dict = {}
        lists, results = [], []
        for cap in caps:
            h, d = _detect_hits_cap(poly, modality, detector, session_id, long, volume, cap,
                                    shared=shared)
            lists.append(h)
            results.append(d)
        logger.info("Combined list of %d curvature caps: %s", len(caps), caps)
        hits = combine_caps(lists, absent=long + 1)[:top]
        det_result = results[len(results) // 2]
    # Para el registro del banco y el diagnóstico, como `geometric_error`.
    det_result.head_crop = crop.as_dict()
    return hits, det_result


#: Cuántos sitios de cada tope entran en la lista combinada: los 40 de la
#: lista larga del banco, con los que se simuló (`combine_caps`). Un sitio que
#: un tope no trae cuenta como puesto 41.
_CAPS_LONG: int = 40


def _curvature_caps(detector: AneurysmDetector) -> list[int]:
    """Los topes de `detector.curvature_caps` («78000,80000,82000»), en orden."""
    raw = str(getattr(detector, "curvature_caps", "") or "")
    caps = sorted({int(float(t)) for t in raw.replace(";", ",").split(",") if t.strip()})
    if any(c < 1_000 for c in caps):
        raise ValueError(f"curvature_caps inválido: {raw!r}")
    return caps


def _detect_hits_cap(poly: "vtk.vtkPolyData", modality: str, detector: AneurysmDetector,
                     session_id: str | None, top: int,
                     volume: "tuple[np.ndarray, tuple[float, float, float]] | None",
                     cap: int, shared: dict | None = None):
    """`_detect_hits` con UN tope de curvatura, sobre la malla ya recortada.

    *shared*, si se da, guarda lo que no depende del tope (la copia gruesa y
    su curvatura) para la siguiente llamada con otro tope.
    """
    from services.aneurysm_consensus import consensus, promote_coarse
    from services.brain_mask import drop_outside_brain
    from services.hu_floor import HuFloor, drop_air
    from services.segmentation import decimate_to, decimate_to_edge

    n = poly.GetNumberOfPoints()
    curv = decimate_to(poly, cap)
    # Por debajo del tope no se toca: la copia ES la malla (mismo objeto), y el
    # resultado es exactamente el de antes de existir esta función.
    if n <= _DETECT_MAX_VERTS:
        small = poly
    else:
        # La copia de calibre sale de la malla completa salvo cuando esta es
        # mucho mayor que la de curvatura (`_CHAIN_DECIMATION_FROM`): entonces
        # sale de la copia de curvatura. Decimar dos veces una malla de 2 M de
        # vértices (angio-TC con banda nativa) costaba 200 s por copia y era
        # casi toda la detección; de 80 000 a 38 000 son segundos. Las mallas
        # de 3DRA (≈ 105 000 vértices) quedan por debajo y no cambian.
        src = curv if n > _CHAIN_DECIMATION_FROM else poly
        small = decimate_to(src, _DETECT_TARGET_VERTS)
        if small.GetNumberOfPoints() > _DETECT_MAX_VERTS:
            # El margen no bastó: otra pasada, ya sobre la copia, antes que
            # dejar que el consenso apague calibre y cociente sin decir nada.
            logger.warning("Decimated copy overshot the cap (%d > %d) — decimating again",
                           small.GetNumberOfPoints(), _DETECT_MAX_VERTS)
            small = decimate_to(small, int(_DETECT_TARGET_VERTS * 0.9))
    logger.info("Detection mesh: %d vertices for curvature, %d for calibre/ratio",
                curv.GetNumberOfPoints(), small.GetNumberOfPoints())
    if session_id:
        progress.update(session_id, "curvatura", 15)
    det_result = detector.detect(curv)
    if session_id:
        progress.update(session_id, "calibre y cociente", 45)
    # tree_poly=poly: la pieza mayor se mide sobre la malla completa, no
    # sobre la copia de 40 000, que en una cabeza entera se fragmenta
    # (Zenodo 026).
    # Se piden el doble de sitios de los que se dan: el suelo de HU quita los
    # que están en aire y los siguientes de la misma lista ordenada ocupan su
    # sitio. Recortar la lista ya ordenada no cambia el puesto de nadie.
    if shared is None:
        shared = {}
    # Máscara de cerebro externa (`services.brain_mask`, P8): si la sesión la
    # tiene, quita los candidatos lejos del cerebro. Puede quitar muchos más
    # que el suelo de HU, así que entonces se piden cuatro veces los sitios.
    if "brain" not in shared:
        shared["brain"] = _session_brain(session_id)
    brain, brain_filter = shared["brain"]
    geo_cache: dict = {}
    pedir = (4 if brain is not None else 2) * top
    hits = consensus(curv, detector, top=pedir, geometric_poly=small,
                     curvature_result=det_result, tree_poly=poly,
                     geometric_cache=geo_cache)
    floor = HuFloor(applied=False)
    is_ct = modality.upper().startswith("CT")
    if is_ct:
        if volume is None and session_id:
            if "volume" not in shared:
                shared["volume"] = _session_volume(session_id)
            volume = shared["volume"]
        if volume is not None:
            hits, floor = drop_air(hits, *volume)
    if brain is not None:
        hits, brain_filter = drop_outside_brain(hits, brain.mascara, brain.origin,
                                                brain.direction, brain.margen_mm)
    coarse_edge = getattr(detector, "coarse_edge_mm", None)
    if coarse_edge:
        # Segunda escala de curvatura (ver el preset de TC y
        # `promote_coarse`): la misma copia de calibre (sus picos, de la
        # caché), otra de curvatura a arista fija. Sus sacos grandes van
        # delante de la lista fina.
        if session_id:
            progress.update(session_id, "curvatura gruesa", 70)
        # La copia gruesa sale de la malla, no del tope: con varios topes se
        # hace una vez. Su curvatura también, salvo que coincida con la fina.
        if "coarse_poly" not in shared:
            shared["coarse_poly"] = decimate_to_edge(poly, float(coarse_edge),
                                                     int(detector.coarse_max_vertices))
            logger.info("Coarse curvature copy: %d vertices (edge %.2f mm)",
                        shared["coarse_poly"].GetNumberOfPoints(), float(coarse_edge))
        coarse_poly = shared["coarse_poly"]
        if coarse_poly.GetNumberOfPoints() == curv.GetNumberOfPoints():
            coarse_det = det_result
        else:
            if "coarse_det" not in shared:
                shared["coarse_det"] = detector.detect(coarse_poly)
            coarse_det = shared["coarse_det"]
        coarse_hits = consensus(coarse_poly, detector, top=pedir, geometric_poly=small,
                                curvature_result=coarse_det, tree_poly=poly,
                                geometric_cache=geo_cache)
        if is_ct and volume is not None:
            coarse_hits, _ = drop_air(coarse_hits, *volume)
        if brain is not None:
            coarse_hits, _ = drop_outside_brain(coarse_hits, brain.mascara, brain.origin,
                                                brain.direction, brain.margen_mm)
        hits = promote_coarse(hits, coarse_hits,
                              min_diameter_mm=float(detector.coarse_promote_min_mm),
                              top=int(detector.coarse_promote_top))
    hits = hits[:top]
    det_result.hu_floor = floor.as_dict()
    det_result.brain_mask = brain_filter.as_dict()
    return hits, det_result


def _session_brain(session_id: str | None):
    """``(CerebroSesion | None, FiltroCerebro)`` de la sesión: ver `services.brain_mask.de_sesion`."""
    from services.brain_mask import FiltroCerebro, de_sesion
    if not session_id:
        return None, FiltroCerebro(applied=False, reason="sin sesión")
    try:
        return de_sesion(session_id)
    except Exception as exc:  # la máscara es opcional: nunca rompe la detección
        logger.warning("Máscara de cerebro de la sesión %s: %s", session_id, exc)
        return None, FiltroCerebro(applied=False, reason="error")


def _session_volume(session_id: str):
    """``(volumen, espaciado)`` cacheado de la sesión, o None si no lo hay.

    Es el mismo volumen (y el mismo marco: índice × espaciado) con el que la
    morfometría aísla el saco (`_SacInputs`).
    """
    try:
        from services.mpr import _get_volume, ensure_volume_cached
        meta = ensure_volume_cached(session_id)
        return _get_volume(session_id), tuple(float(v) for v in meta["spacing"])
    except Exception as exc:
        logger.warning("Suelo de HU sin volumen para la sesión %s: %s", session_id, exc)
        return None


def _previous_choice(session_id: str) -> tuple[str, np.ndarray | None] | None:
    """El candidato medido en la detección anterior y dónde estaba.

    Se lee ANTES de limpiar: la limpieza borra los centroides. None si no se
    había elegido nada; el centroide es None si falta o no se lee.
    """
    chosen = read_state(session_id, "detect.selected_candidate", "") or ""
    m = _CANDIDATE_ID.match(chosen)
    if not m:
        return None
    prefix = f"detect.cand_{m.group(1)}"
    try:
        centroid = np.array([float(read_state(session_id, f"{prefix}.centroid_{a}", ""))
                             for a in "xyz"])
    except ValueError:
        centroid = None
    return chosen, centroid


def _match_choice(previous: tuple[str, np.ndarray | None],
                  new_positions: dict[str, np.ndarray]) -> str | None:
    """El id que el sitio medido tiene en la lista nueva, o None si ya no está.

    Se busca por SITIO, no por id: los ids son posiciones en la lista, y un
    veto que ahora salta sobre un sitio anterior al medido (p. ej. una sesión
    guardada antes de los vetos) renumera todos los de detrás sin moverlos.
    Primero el mismo id si sigue a menos de `REDETECT_MOVE_MM`; si no, el sitio
    nuevo (aceptado o descartado) más cercano al centroide anterior dentro de
    ese radio. None si ninguno cae ahí o si no se sabe dónde estaba: sin el
    centroide anterior no se puede afirmar que sea el mismo sitio, y una
    medida de otro sitio que sigue en pantalla es peor que volver a medir.
    """
    chosen, old = previous
    if old is None:
        return None
    same = new_positions.get(chosen)
    if same is not None and float(np.linalg.norm(same - old)) <= REDETECT_MOVE_MM:
        return chosen
    best: tuple[float, str] | None = None
    for cid, pos in new_positions.items():
        d = float(np.linalg.norm(pos - old))
        if d <= REDETECT_MOVE_MM and (best is None or d < best[0]):
            best = (d, cid)
    return best[1] if best is not None else None


#: Un sitio hallado en detect_tree.vtp sigue valiendo si queda a esta distancia
#: de la malla que se ve. Las dos superficies del mismo vaso difieren en 1–2 mm
#: (la de vasos llega más afuera); un recorte deja fuera centímetros.
_ON_MESH_MM = 5.0


def _detection_mesh(session_id: str, vtp_path: Path):
    """La malla sobre la que se detecta y, si hace falta filtrar, la que se ve.

    En TC con la receta de vasos (routers/segment.py) la segmentación deja dos
    mallas: `vessel_tree.vtp`, la que se ve, se recorta y se mide, y
    `detect_tree.vtp`, la de la receta anterior, a la que está ajustado el
    detector. Se detecta sobre la segunda. Si la primera ya no es la que salió
    de la segmentación (recorte, borrado, deshacer), devuelve también la que se
    ve para quedarse solo con los sitios que siguen sobre ella. Sin
    `detect_tree.vtp` (XA, umbral clásico) se detecta sobre la que se ve, como
    siempre: devuelve (esa malla, None).
    """
    from routers.segment import DETECT_MESH_NAME, mesh_fingerprint
    detect_path = vtp_path.parent / DETECT_MESH_NAME
    if not detect_path.exists():
        return read_vtp(vtp_path), None
    detect = read_vtp(detect_path)
    visible = read_vtp(vtp_path)
    if mesh_fingerprint(visible) == (read_state(session_id, "seg.detect_tree_for") or ""):
        return detect, None
    logger.info("Detección sobre detect_tree.vtp, filtrada por la malla de trabajo editada")
    return detect, visible


def _hits_on_mesh(hits: list, visible, max_mm: float = _ON_MESH_MM) -> list:
    """Los sitios a ≤ `max_mm` de algún vértice de `visible`, en su orden."""
    from scipy.spatial import cKDTree
    from vtkmodules.util import numpy_support as ns
    if visible.GetNumberOfPoints() == 0:
        return []
    tree = cKDTree(ns.vtk_to_numpy(visible.GetPoints().GetData()))
    return [h for h in hits if tree.query(np.asarray(h.position, dtype=float))[0] <= max_mm]


def _run_detection_sync(
    session_id: str,
    vtp_path:   Path,
    meshes_dir: Path,
) -> AneurysmDetectionResult:
    """Load VTP → run AneurysmDetector → vetoes → write candidate VTPs → update state."""
    # Lo que se midió la vez anterior, antes de que la limpieza lo borre.
    previous = _previous_choice(session_id)

    # Start from a clean slate: a run that finds fewer candidates than the last
    # one must not leave the extra domes on disk and in the report's state.
    _clear_detection_state(session_id, meshes_dir, morphometry=False)

    progress.update(session_id, "lectura", 2)
    poly, visible = _detection_mesh(session_id, vtp_path)

    if poly.GetNumberOfPoints() == 0:
        raise ValueError("Segmented mesh has no geometry. Re-run segmentation.")
    progress.update(session_id, "decimación", 5)

    modality   = read_state(session_id, "dicom.modality") or "CT"
    detector   = _detector_for_modality(modality)
    logger.info("Detection preset for modality %s", modality)

    # ── Consenso de tres criterios ────────────────────────────────────── #
    #
    # La curvatura sola no bastaba: sobre case 3 devolvía cinco candidatos, los
    # cinco en la chapa de la parte inferior, y la lesión que el clínico
    # confirma —el punto de MAYOR CALIBRE del árbol, radio 2,33 mm contra una
    # mediana de 0,57— no salía en ninguno. No destaca por curvatura; destaca
    # por grosor. Ver services/aneurysm_consensus.py.
    from services.aneurysm_consensus import (hit_confidence, hit_diameter_mm,
                                             hit_patch)
    from services.candidate_vetoes import evaluate

    # La curvatura se busca sobre la malla (o una copia de 80 000 vértices si
    # es mayor), y calibre y cociente sobre una copia de como mucho 40 000
    # (ver `_detect_hits`). `hit_patch` recibe la malla COMPLETA: el
    # localizador de un canal geométrico es una bola recortada de ella —su
    # posición es de mundo y vale igual en todas las copias—; la región de
    # curvatura es la que el detector encontró en su copia.
    hits, det_result = _detect_hits(poly, modality, detector, session_id, top=_DETECT_TOP)
    if visible is not None:
        # La malla que se ve se recortó o se deshizo después de segmentar: solo
        # valen los sitios que siguen sobre ella.
        hits = _hits_on_mesh(hits, visible)

    # ── Vetos antes del tope ──────────────────────────────────────────── #
    # Cada sitio se juzga (borde, isla, bifurcación, forma). Los aceptados
    # llenan la lista corta hasta `_MAX_CANDIDATES`; los que sobran del tope se
    # tiran como siempre. Los vetados se devuelven TODOS con su motivo: el veto
    # es geométrico y puede equivocarse, así que el clínico tiene que verlos.
    accepted: list = []
    rejected: list = []
    for hit in hits:
        patch, patch_kind = hit_patch(poly, hit)
        veto = evaluate(poly, hit, patch, patch_kind)
        if veto is not None:
            rejected.append((hit, patch, patch_kind, veto))
        elif len(accepted) < _MAX_CANDIDATES:
            accepted.append((hit, patch, patch_kind, None))

    pyd_candidates: list[PydAneurysmCandidate] = []
    pyd_rejected: list[PydAneurysmCandidate] = []
    new_positions: dict[str, np.ndarray] = {}

    # Tejido alrededor de cada sitio (HU medio y máximo en la bola del suelo):
    # para que el clínico vea si un candidato está en hueso o en un vaso con
    # contraste. Solo en TC; el volumen ya está en caché (el suelo lo usó).
    from services.hu_floor import ball_hu, tissue_label
    hu_volume = _session_volume(session_id) if modality.upper().startswith("CT") else None

    # Ids consecutivos: aceptados cand-001.., descartados a continuación. Un
    # solo espacio de ids porque GET /morphometry mide cualquiera de los dos.
    # `rank` es la posición dentro de SU lista, en el orden del consenso.
    groups = ([(item, False, k) for k, item in enumerate(accepted, start=1)]
              + [(item, True, k) for k, item in enumerate(rejected, start=1)])
    for idx, ((hit, patch, patch_kind, veto), is_rejected, rank) in enumerate(groups, start=1):
        progress.update(session_id, "regiones", 85 + 14 * (idx - 1) / max(1, len(groups)))
        cand_name = f"aneurysm_cand_{idx:03d}.vtp"
        # La malla también para los descartados: sin ella no se pueden medir.
        write_vtp(patch, meshes_dir / cand_name)
        url = mesh_url(session_id, cand_name)
        diameter = hit_diameter_mm(hit)
        confidence = hit_confidence(hit)
        hu = ball_hu(*hu_volume, hit.position) if hu_volume is not None else None

        # Persist candidate metadata to session state.
        # En UN lote: las claves de un candidato describen el mismo objeto y
        # no tiene sentido que puedan quedar a medias. Escritas de una en una,
        # cada una reescribía el fichero entero, y en una sesión real eso dejó
        # un candidato sin `centroid_x` —que se lee como 0.0, o sea desplazado
        # al origen— y otro sin `score`.
        prefix = f"detect.cand_{idx:03d}"
        write_states(session_id, {
            f"{prefix}.vtp_name":    cand_name,
            f"{prefix}.url":         url,
            f"{prefix}.centroid_x":  str(hit.position[0]),
            f"{prefix}.centroid_y":  str(hit.position[1]),
            f"{prefix}.centroid_z":  str(hit.position[2]),
            f"{prefix}.diameter_mm": str(diameter),
            f"{prefix}.score":       str(confidence),
            f"{prefix}.channels":    ",".join(hit.channels),
            f"{prefix}.patch_kind":  patch_kind,
            f"{prefix}.veto_reason": veto.reason if veto is not None else "",
            # La frase con la cifra que decidió el veto: sin ella, la lista
            # devuelta sin recalcular (?cached=true) no podría explicarlo.
            f"{prefix}.veto_detail": veto.detail if veto is not None else "",
            f"{prefix}.hu_mean":     "" if hu is None else str(hu[0]),
            f"{prefix}.hu_max":      "" if hu is None else str(hu[1]),
        })

        cand_id = f"cand-{idx:03d}"
        new_positions[cand_id] = np.asarray(hit.position, dtype=float)
        (pyd_rejected if is_rejected else pyd_candidates).append(
            PydAneurysmCandidate(
                id=cand_id,
                center_mm=Position3D(x=hit.position[0], y=hit.position[1],
                                     z=hit.position[2]),
                max_diameter_mm=diameter,
                confidence=round(confidence, 4),
                dome_mesh_url=url,
                selected=(idx == 1 and not is_rejected),
                channels=hit.channels,
                patch_kind=patch_kind,
                rank=rank,
                veto=None if veto is None else PydVeto(
                    reason=veto.reason, label=veto.label, detail=veto.detail),
                hu_mean=None if hu is None else hu[0],
                hu_max=None if hu is None else hu[1],
                tissue=tissue_label(*hu) if hu is not None else None,
            )
        )

    # Persist summary for downstream morphometry / perforators
    write_states(session_id, {
        "detect.n_candidates": str(len(pyd_candidates)),
        "detect.n_rejected": str(len(pyd_rejected)),
        # El «mejor» es un aceptado: un descartado solo se mide si se elige.
        "detect.best_vtp_name": "aneurysm_cand_001.vtp" if pyd_candidates else "",
    })

    # ── ¿Sigue valiendo la morfometría? ───────────────────────────────── #
    # Re-detectar no la borraba nunca (morphometry=False), confiando en que los
    # ids se repiten. Con los vetos los ids se reparten de otra forma, y una
    # malla editada mueve los sitios. Si el sitio medido sigue ahí con otro id,
    # la elección pasa a ese id y la medida se conserva: describe la misma
    # anatomía. Solo si no queda ningún sitio a menos de 2 mm sus cifras
    # describen otro sitio y se tiran con todo lo derivado.
    invalidated = False
    if previous is not None:
        match = _match_choice(previous, new_positions)
        if match is None:
            _clear_morphometry_state(session_id, meshes_dir)
            invalidated = True
            logger.info("Chosen candidate %s moved or vanished — morphometry cleared "
                        "for session %s", previous[0], session_id)
        elif match != previous[0]:
            write_state(session_id, "detect.selected_candidate", match)
            logger.info("Chosen candidate %s renumbered to %s — morphometry kept "
                        "for session %s", previous[0], match, session_id)

    by_reason: dict[str, int] = {}
    for c in pyd_rejected:
        by_reason[c.veto.reason] = by_reason.get(c.veto.reason, 0) + 1

    logger.info(
        "Detection complete — session=%s  candidates=%d  rejected=%d %s",
        session_id, len(pyd_candidates), len(pyd_rejected), by_reason,
    )

    diagnostics = DetectionDiagnostics(
            regions_analyzed        = det_result.n_regions_total,
            rejected_too_few_points = det_result.n_failed_points,
            rejected_size           = det_result.n_failed_size,
            rejected_mean_curvature = det_result.n_failed_mean_curv,
            rejected_positive_gauss = det_result.n_failed_pgf,
            rejected_compactness    = det_result.n_failed_compact,
            rejected_sphericity     = det_result.n_failed_sphericity,
            merged                  = det_result.n_merged,
            removed_components      = det_result.n_removed_components,
            min_radius_mm           = detector.min_radius_mm,
            max_radius_mm           = detector.max_radius_mm,
            n_rejected              = len(pyd_rejected),
            rejected_by_reason      = by_reason,
    )
    # Con la lista, para devolverla tal cual al reanudar (?cached=true).
    write_state(session_id, "detect.diagnostics_json", diagnostics.model_dump_json())

    return AneurysmDetectionResult(
        found=len(pyd_candidates) > 0,
        candidates=pyd_candidates,
        rejected=pyd_rejected,
        morphometry_invalidated=invalidated,
        # Carried out so an empty result can explain itself. On a complete mesh
        # the size gate rejects the vast majority: high-curvature patches merge
        # across several vessels and their equivalent radius exceeds the bound.
        diagnostics=diagnostics,
    )


#: Canal y tipo de un candidato que no salió del detector sino de un punto
#: marcado a mano (F1-146).
MANUAL_CHANNEL = "manual"

#: Lo que responde la morfometría automática sobre un marcado a mano: no hay
#: región detectada que aislar como saco, pero sí la vía manual.
MANUAL_NO_SAC = ("Candidato marcado a mano: no hay saco detectado que aislar. "
                 "Mide en Morfometría marcando el cuello y el ápice.")


def add_manual_candidate(session_id: str, point: tuple[float, float, float]) -> str | None:
    """Apunta un punto marcado a mano como un candidato más; devuelve su id.

    F1-146: cuando el detector no encontró la lesión, el profesional la marca
    y la confirma, pero la lista seguía sin nada que elegir y Morfometría se
    quedaba cerrada justo en el caso que más importa. El punto entra en el
    estado con las mismas claves que un candidato detectado, `channels` y
    `patch_kind` «manual», sin malla, diámetro ni puntuación (el detector no
    midió nada ahí). Va detrás de aceptados y descartados para no mover sus
    ids, con su propio contador (`detect.n_manual`): sumarlo a
    `detect.n_candidates` haría pasar por aceptado al primer descartado.
    Re-detectar lo borra con el resto (`_clear_detection_state`).

    None si la sesión no tiene una detección guardada: sin lista no hay a qué
    añadirlo, y crearla aquí haría que «Reanudar» diera por hecha una
    detección que no se hizo.
    """
    if read_state(session_id, "detect.n_candidates", "") == "":
        return None
    idx = listed_candidates(session_id) + 1
    prefix = f"detect.cand_{idx:03d}"
    write_states(session_id, {
        f"{prefix}.vtp_name":    "",
        f"{prefix}.url":         "",
        f"{prefix}.centroid_x":  str(float(point[0])),
        f"{prefix}.centroid_y":  str(float(point[1])),
        f"{prefix}.centroid_z":  str(float(point[2])),
        f"{prefix}.diameter_mm": "0",
        f"{prefix}.score":       "0",
        f"{prefix}.channels":    MANUAL_CHANNEL,
        f"{prefix}.patch_kind":  MANUAL_CHANNEL,
        f"{prefix}.veto_reason": "",
        f"{prefix}.veto_detail": "",
        f"{prefix}.hu_mean":     "",
        f"{prefix}.hu_max":      "",
        "detect.n_manual":      str(_int_state(session_id, "detect.n_manual") + 1),
    })
    return f"cand-{idx:03d}"


def _is_manual(session_id: str, rank: int) -> bool:
    return read_state(session_id, f"detect.cand_{rank:03d}.patch_kind", "") == MANUAL_CHANNEL


async def _manual_morphometry(session_id: str, candidate_id: str) -> MorphometryResult:
    """GET /morphometry sobre un candidato marcado a mano.

    No hay región detectada que medir. Si ya se midió ESTE candidato marcando
    cuello y ápice (`detect.selected_candidate` lo nombra y hay plano
    guardado), se repite esa medida sobre la malla vascular, como hace la ruta
    del plano de cuello: sin esto «Reanudar» perdía la medida hecha a mano. Si
    no, el 422 que dice cómo medirlo. Un plano guardado de OTRO candidato no
    sirve: mediría el sitio anterior bajo el nombre de este.
    """
    saved_plane = _read_saved_neck_plane(session_id)
    if saved_plane is None or read_state(session_id, "detect.selected_candidate", "") != candidate_id:
        raise HTTPException(status_code=422, detail=MANUAL_NO_SAC)
    vessel = session_subdir(session_id, "meshes") / "vessel_tree.vtp"
    if not vessel.exists():
        raise HTTPException(status_code=422, detail=MANUAL_NO_SAC)
    loop = asyncio.get_event_loop()
    try:
        result = await loop.run_in_executor(
            _executor,
            partial(_run_morphometry_sync, session_id=session_id, vtp_path=vessel,
                    neck_plane=saved_plane, replay=True),
        )
    except ValueError as exc:
        # El plano ya no aísla un saco (malla rehecha): sin medida automática
        # a la que caer, toca volver a marcar.
        logger.warning("Saved neck plane no longer valid for manual %s in %s (%s)",
                       candidate_id, session_id, exc)
        raise HTTPException(status_code=422, detail=MANUAL_NO_SAC) from exc
    result.candidate_id = candidate_id
    result.site = clinical_site(session_id)
    return result


def cached_detection(session_id: str) -> AneurysmDetectionResult | None:
    """La última detección tal como quedó en el estado, sin recalcular.

    «Reanudar» volvía a detectar, y el orden de la lista es inestable: salía
    otra lista y la confirmación de lesión hecha sobre la anterior dejaba de
    corresponder (F1-246). None si no hay detección guardada o si falta la
    malla de algún candidato (entonces solo cabe recalcular).
    """
    raw_n = read_state(session_id, "detect.n_candidates", "")
    if raw_n == "":
        return None
    try:
        n_acc = int(raw_n)
        n_rej = int(read_state(session_id, "detect.n_rejected", "0") or 0)
    except ValueError:
        return None
    meshes_dir = session_subdir(session_id, "meshes")
    from services.candidate_vetoes import LABELS as VETO_LABELS
    from services.hu_floor import tissue_label

    accepted: list[PydAneurysmCandidate] = []
    rejected: list[PydAneurysmCandidate] = []
    for idx in range(1, n_acc + n_rej + 1):
        p = f"detect.cand_{idx:03d}"
        name = read_state(session_id, f"{p}.vtp_name", "") or f"aneurysm_cand_{idx:03d}.vtp"
        if not (meshes_dir / name).exists():
            return None
        try:
            center = [float(read_state(session_id, f"{p}.centroid_{a}", "")) for a in "xyz"]
            diameter = float(read_state(session_id, f"{p}.diameter_mm", "0") or 0)
            score = float(read_state(session_id, f"{p}.score", "0") or 0)
        except ValueError:
            return None
        is_rejected = idx > n_acc
        reason = read_state(session_id, f"{p}.veto_reason", "") or ""
        veto = None
        if is_rejected and reason in VETO_LABELS:
            veto = PydVeto(reason=reason, label=VETO_LABELS[reason],
                           detail=read_state(session_id, f"{p}.veto_detail", "") or "")
        channels = [c for c in (read_state(session_id, f"{p}.channels", "") or "").split(",") if c]
        kind = read_state(session_id, f"{p}.patch_kind", "") or "region"
        hu_mean, hu_max = (_float_state(session_id, f"{p}.hu_{k}") for k in ("mean", "max"))
        (rejected if is_rejected else accepted).append(PydAneurysmCandidate(
            id=f"cand-{idx:03d}",
            center_mm=Position3D(x=center[0], y=center[1], z=center[2]),
            max_diameter_mm=diameter,
            confidence=round(_clamp01(score), 4),
            # La URL de ESTA sesión: la guardada lleva el id de la que detectó.
            dome_mesh_url=mesh_url(session_id, name),
            selected=(idx == 1 and not is_rejected),
            channels=channels,
            patch_kind=kind if kind in ("region", "locator") else "region",
            rank=idx - n_acc if is_rejected else idx,
            veto=veto,
            hu_mean=hu_mean,
            hu_max=hu_max,
            tissue=tissue_label(hu_mean, hu_max),
        ))

    # Los marcados a mano van con los aceptados, que es donde el panel los
    # enseña; sin malla que comprobar (no la tienen).
    n_man = _int_state(session_id, "detect.n_manual")
    for idx in range(n_acc + n_rej + 1, n_acc + n_rej + n_man + 1):
        p = f"detect.cand_{idx:03d}"
        try:
            center = [float(read_state(session_id, f"{p}.centroid_{a}", "")) for a in "xyz"]
        except ValueError:
            continue
        accepted.append(PydAneurysmCandidate(
            id=f"cand-{idx:03d}",
            center_mm=Position3D(x=center[0], y=center[1], z=center[2]),
            max_diameter_mm=0.0, confidence=0.0, dome_mesh_url="", selected=False,
            channels=[MANUAL_CHANNEL], patch_kind="manual", rank=0, veto=None,
        ))

    diagnostics = DetectionDiagnostics(n_rejected=len(rejected))
    raw_diag = read_state(session_id, "detect.diagnostics_json", "")
    if raw_diag:
        try:
            diagnostics = DetectionDiagnostics.model_validate_json(raw_diag)
        except ValueError:
            pass
    return AneurysmDetectionResult(
        # «Encontró» lo dice el detector, no un punto marcado a mano.
        found=n_acc > 0, candidates=accepted, rejected=rejected,
        morphometry_invalidated=False, diagnostics=diagnostics,
    )


#: Id de candidato que acepta GET /morphometry (el mismo que devuelve la detección).
_CANDIDATE_ID = re.compile(r"^cand-(\d{3})$")


def _parent_artery_out(session_id: str) -> float | None:
    """La arteria portadora tal como la lee el planificador de stent.

    F1-205: el panel de dispositivos arrancaba el «Diámetro nominal» en 4 mm
    porque esta cifra solo volvía DESPUÉS de desplegar. Se lee del estado, no
    de la variable local, para que sea exactamente la que usa `routers/plan.py`.
    """
    raw = read_state(session_id, "morpho.parent_artery_mm", "")
    try:
        v = float(raw) if raw else 0.0
    except ValueError:
        return None
    return round(v, 2) if v > 0 else None


# ── GET /morphometry/{session_id} ─────────────────────────────────────────── #

@router.get(
    "/morphometry/{session_id}",
    response_model=MorphometryResult,
    summary="Compute aneurysm morphometry",
    description=(
        "Runs the full morphometric analysis on the best-scoring candidate "
        "mesh from the most recent detection run.\n\n"
        "Returns all clinical indices (cuts in services/index_thresholds.py):\n"
        "- **DNR** (Dome-to-Neck Ratio) — moderate ≥ 1.6, high ≥ 2.0\n"
        "- **AR** (Aspect Ratio) — moderate ≥ 1.2, high ≥ 1.6\n"
        "- **BF** (Bottleneck Factor) — > 1.5 = relatively NARROW neck\n"
        "- **UI** (Undulation Index) — moderate ≥ 0.10, irregular ≥ 0.25\n"
        "- **EI** (Ellipticity Index) — non-spherical if ≥ 0.35\n"
        "- **site** — the location chosen in Morfometría (`clinical.site`)\n"
        "- **NSI** (Non-Sphericity Index)\n\n"
        "Neck origin is saved to session state for the perforators endpoint.\n\n"
        "**Prerequisite:** `POST /detect/{session_id}` must be called first."
    ),
)
async def get_morphometry(
    session_id: str,
    candidate_id: str | None = Query(
        None, pattern=_CANDIDATE_ID.pattern,
        description=(
            "Candidato a medir (`cand-00N`, el que se eligió en Detección). Se "
            "guarda en la sesión para que una repetición sin él mida el mismo "
            "sitio. Sin él y sin elección guardada, el mejor candidato."
        ),
    ),
) -> MorphometryResult:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    best_vtp_name = read_state(session_id, "detect.best_vtp_name", "")
    # Aceptados + descartados: los dos tienen malla y cualquiera se puede medir.
    n_candidates = listed_candidates(session_id)
    if not best_vtp_name and n_candidates == 0:
        raise HTTPException(
            status_code=422,
            detail=(
                "No aneurysm candidate available. "
                "Run POST /detect/{session_id} first."
            ),
        )

    # Antes siempre se medía cand-001, eligiera lo que eligiera el clínico: en
    # Case 3 la lesión es cand-002 y la morfometría describía otro sitio a
    # 40–60 mm. El id se valida contra el patrón y contra el número de
    # candidatos, así que el nombre del fichero nunca sale de la entrada tal cual.
    if candidate_id is not None:
        rank = _candidate_rank(candidate_id)
        if rank is None or rank > n_candidates:
            raise HTTPException(
                status_code=422,
                detail=(
                    f"El candidato '{candidate_id}' no existe: la detección dio "
                    f"{_int_state(session_id, 'detect.n_candidates')} aceptados y "
                    f"{_int_state(session_id, 'detect.n_rejected')} descartados."
                ),
            )
        # Un marcado a mano no tiene malla que medir: o se repite la medida
        # hecha marcando cuello y ápice, o el 422 que dice cómo hacerla. No se
        # guarda aquí como elegido; lo guarda la ruta del plano de cuello.
        if _is_manual(session_id, rank):
            return await _manual_morphometry(session_id, candidate_id)
        # El elegido hasta ahora: en sesiones de antes de guardar el dueño del
        # plano (`morpho.plane_candidate`), el plano es suyo (BE-1).
        elegido_antes = read_state(session_id, "detect.selected_candidate", "")
        write_state(session_id, "detect.selected_candidate", candidate_id)
    else:
        # Una repetición (p. ej. «Reanudar») mide lo que se eligió la última vez.
        chosen = read_state(session_id, "detect.selected_candidate", "")
        elegido_antes = chosen
        rank = _candidate_rank(chosen)
        if rank is not None and rank > n_candidates:
            rank = None
        if rank is not None and _is_manual(session_id, rank):
            return await _manual_morphometry(session_id, chosen)
    if rank is not None:
        best_vtp_name = f"aneurysm_cand_{rank:03d}.vtp"
    elif not best_vtp_name:
        # Solo hay descartados y no se eligió ninguno: medir uno por defecto
        # sería tratar como lesión algo que la detección apartó.
        raise HTTPException(
            status_code=422,
            detail="Todos los sitios se descartaron: elige uno para medirlo.",
        )
    measured_id = f"cand-{rank if rank is not None else 1:03d}"
    # Sin elección guardada se mide cand-001; se guarda como elegido para que
    # una re-detección sepa qué sitio describe esta medida y lo siga. Solo si
    # el fichero medido ES el de cand-001: con un `best_vtp_name` de otro
    # nombre (sesiones antiguas), guardar el id haría que la siguiente
    # repetición buscara `aneurysm_cand_001.vtp`, que no existe, y fallara.
    if rank is None and best_vtp_name == f"aneurysm_cand_{1:03d}.vtp":
        write_state(session_id, "detect.selected_candidate", measured_id)

    meshes_dir = session_subdir(session_id, "meshes")
    vtp_path   = meshes_dir / best_vtp_name

    if not vtp_path.exists():
        raise HTTPException(
            status_code=422,
            detail=f"No se encuentra la malla del candidato ('{best_vtp_name}'). Vuelve a detectar.",
        )

    # A neck plane the user defined earlier is sticky: re-measuring the session
    # (e.g. after «Reanudar», which replays this endpoint) must reproduce the
    # manual closed-sac result, not fall back to the unreliable automatic one.
    saved_plane = _read_saved_neck_plane(session_id)
    # BE-1: pero solo para el candidato en el que se marcó. Con otro, se
    # reproducía el plano de aquel y salían sus cifras con el nombre de este.
    # El plano, el saco, el borde y el perímetro de aquel ya no describen nada:
    # se borran con la decisión que salió de ellos (marcar de nuevo los repone).
    if saved_plane is not None:
        dueno = read_state(session_id, "morpho.plane_candidate", "") or elegido_antes or measured_id
        if dueno != measured_id:
            logger.info("Neck plane of %s dropped: measuring %s (session %s)", dueno, measured_id, session_id)
            _clear_morphometry_state(session_id, meshes_dir)
            write_state(session_id, "detect.selected_candidate", measured_id)
            saved_plane = None

    loop = asyncio.get_event_loop()
    try:
        result = await loop.run_in_executor(
            _executor,
            partial(
                _run_morphometry_sync,
                session_id=session_id,
                vtp_path=vtp_path,
                neck_plane=saved_plane,
                replay=True,
            ),
        )
    except ValueError as exc:
        if saved_plane is None:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        # The stored plane no longer isolates a sac (mesh re-segmented, say).
        # Keep it on record — the user may just need to re-mark — but answer
        # with the automatic analysis instead of failing the whole step.
        logger.warning("Stored neck plane no longer valid for %s (%s) — using auto",
                       session_id, exc)
        result = await loop.run_in_executor(
            _executor,
            partial(_run_morphometry_sync, session_id=session_id, vtp_path=vtp_path),
        )
    except Exception as exc:
        logger.error("Morphometry failed for session %s: %s", session_id, exc, exc_info=True)
        raise HTTPException(status_code=500, detail=mensaje_error(f"La morfometría falló", exc)) from exc

    result.candidate_id = measured_id
    # «Reanudar» repite esta ruta: la localización vuelve con la medida.
    result.site = clinical_site(session_id)
    return result


def _candidate_rank(candidate_id: str) -> int | None:
    """`cand-002` → 2; cualquier otra cosa (vacío, cand-000) → None."""
    m = _CANDIDATE_ID.match(candidate_id or "")
    rank = int(m.group(1)) if m else 0
    return rank if rank >= 1 else None


def _int_state(session_id: str, key: str) -> int:
    try:
        return int(read_state(session_id, key, "0") or 0)
    except ValueError:
        return 0


def _float_state(session_id: str, key: str) -> float | None:
    """La cifra guardada, o None si falta, está vacía o no se lee."""
    raw = read_state(session_id, key, "") or ""
    try:
        return float(raw) if raw else None
    except ValueError:
        return None


def _read_saved_neck_plane(session_id: str) -> NeckPlaneRequest | None:
    """Rebuild the user's neck plane from session state, or None if never set.

    Written by `_run_morphometry_sync` on every manual (Tier-2) run and copied
    verbatim into session snapshots, so it survives save → restore.
    """
    def _f(key: str) -> float | None:
        raw = read_state(session_id, key, "")
        try:
            return float(raw) if raw != "" else None
        except ValueError:
            return None

    ox, oy, oz = _f("morpho.plane_origin_x"), _f("morpho.plane_origin_y"), _f("morpho.plane_origin_z")
    nx, ny, nz = _f("morpho.plane_normal_x"), _f("morpho.plane_normal_y"), _f("morpho.plane_normal_z")
    if None in (ox, oy, oz, nx, ny, nz):
        return None
    if nx == 0.0 and ny == 0.0 and nz == 0.0:
        return None

    sx, sy, sz = _f("morpho.plane_seed_x"), _f("morpho.plane_seed_y"), _f("morpho.plane_seed_z")
    seed = None if None in (sx, sy, sz) else Position3D(x=sx, y=sy, z=sz)

    return NeckPlaneRequest(
        origin=Position3D(x=ox, y=oy, z=oz),
        normal=[nx, ny, nz],
        dome_seed=seed,
        rim_points=_read_rim_points(session_id),
    )


def _read_dome_seed(session_id: str) -> Position3D | None:
    """El ápice marcado a mano (`morpho.plane_seed_*`), o None si la medida es
    la automática o no se guardó."""
    if read_state(session_id, "morpho.neck_source", "") not in ("manual", "rim"):
        return None
    try:
        v = [float(read_state(session_id, f"morpho.plane_seed_{k}", "")) for k in "xyz"]
    except ValueError:
        return None
    if not all(math.isfinite(x) for x in v):
        return None
    return Position3D(x=v[0], y=v[1], z=v[2])


def _read_rim_points(session_id: str) -> list[Position3D]:
    """The points the user marked around the rim, as stored.

    Persisted because they cost real effort to place well: the plane can be
    rebuilt from its origin and normal alone, but without the points a resumed
    session shows the measurement with no marks in the scene, and refining it
    means starting the marking over.
    """
    raw = read_state(session_id, "morpho.rim_points", "")
    if not raw:
        return []
    out: list[Position3D] = []
    for triple in raw.split(";"):
        parts = triple.split(",")
        if len(parts) != 3:
            continue
        try:
            out.append(Position3D(x=float(parts[0]), y=float(parts[1]), z=float(parts[2])))
        except ValueError:
            continue
    return out


@router.post(
    "/morphometry/{session_id}/neck-plane",
    response_model=MorphometryResult,
    summary="Morphometry from a user-defined neck plane (closed-sac)",
    description=(
        "Semi-automatic Tier-2 morphometry. The user supplies a **neck plane** "
        "(a point on the neck and a normal pointing toward the dome). The "
        "backend clips the vessel tree at the plane, keeps the dome-side "
        "connected component, caps it into a **closed watertight sac**, and "
        "measures the neck directly from the clip contour.\n\n"
        "Use this when the automatic analysis returns `reliable=false` (the "
        "detector isolated an open surface cap, on which volume/neck degenerate)."
    ),
)
async def morphometry_neck_plane(
    session_id: str,
    request:    NeckPlaneRequest,
) -> MorphometryResult:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")

    meshes_dir  = session_subdir(session_id, "meshes")
    vessel_path = meshes_dir / "vessel_tree.vtp"
    if not vessel_path.exists():
        raise HTTPException(
            status_code=422,
            detail="vessel_tree.vtp no encontrado. Ejecute la segmentación primero.",
        )

    # El id se valida antes de medir; se guarda como elegido DESPUÉS (abajo).
    if request.candidate_id is not None:
        rank = _candidate_rank(request.candidate_id)
        if rank is None or rank > listed_candidates(session_id):
            raise HTTPException(
                status_code=422,
                detail=f"El candidato '{request.candidate_id}' no está en la lista.",
            )

    loop = asyncio.get_event_loop()
    try:
        result = await loop.run_in_executor(
            _executor,
            partial(
                _run_morphometry_sync,
                session_id=session_id,
                vtp_path=vessel_path,      # parent dir holds vessel_tree.vtp + sac output
                neck_plane=request,
            ),
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.error("Neck-plane morphometry failed for %s: %s", session_id, exc, exc_info=True)
        raise HTTPException(status_code=500, detail=mensaje_error(f"La morfometría falló", exc)) from exc

    # El candidato que mide este plano pasa a ser el elegido. Con uno
    # detectado ya lo era (GET /morphometry lo guardó); con uno marcado a mano
    # (F1-146) es la única ruta que lo mide, y sin guardarlo «Reanudar» no
    # sabría a qué candidato pertenece la medida. Solo tras medir bien: el
    # plano (`morpho.plane_*`) se guarda solo entonces, y guardar antes el
    # elegido dejaba, tras un plano fallido, el plano de OTRO candidato bajo
    # este nombre; GET /morphometry lo repetía como si fuera suyo.
    if request.candidate_id is not None:
        write_state(session_id, "detect.selected_candidate", request.candidate_id)
        result.candidate_id = request.candidate_id
    result.site = clinical_site(session_id)
    return result


# ── Localización del aneurisma (clinical.site) ────────────────────────────── #

#: (nombre en pantalla, escala, clave guardada, campo de la localización en sus entradas)
_SITE_SCORES = (
    ("PHASES", "phases", "phases.json", "site"),
    ("ELAPSS", "elapss", "elapss.json", "location"),
    ("UIATS", "uiats", "uiats.json", "location"),
)


def clinical_site(session_id: str) -> str | None:
    """La localización elegida en Morfometría, o None si no hay o es «Desconocida»."""
    site = read_state(session_id, "clinical.site", "") or ""
    return site if site and not site.startswith("Desconocida") else None


def _recompute_score(scale: str, inputs: dict) -> dict:
    """Lo que se guarda de la escala, calculado otra vez con `inputs`."""
    from models.elapss import ElapssRequest
    from models.phases import PhasesRequest
    from models.uiats import UiatsRequest
    from routers.phases import elapss_record, phases_record, uiats_compute
    from services.elapss import compute_elapss
    from services.phases import compute_phases

    if scale == "phases":
        req = PhasesRequest(**inputs)
        return phases_record(req, compute_phases(req))
    if scale == "elapss":
        req = ElapssRequest(**inputs)
        return elapss_record(req, compute_elapss(req))
    return uiats_compute(UiatsRequest(**inputs))[1]


@router.put(
    "/morphometry/{session_id}/site",
    response_model=ClinicalSiteResult,
    summary="Guardar la localización del aneurisma",
    description=(
        "La localización se elige UNA vez, en Morfometría, y la heredan PHASES, "
        "ELAPSS, UIATS, la decisión terapéutica, el WEB y el informe. Antes se "
        "preguntaba en cuatro sitios con cuatro listas, y dejar uno sin tocar "
        "cambiaba la cifra.\n\n"
        "Al cambiarla nada escrito a mano se pierde. Cada puntuación guardada cuya "
        "categoría cambia se vuelve a calcular con sus mismas entradas "
        "(`recalculated`); si la nueva localización no tiene categoría en esa "
        "escala, sus entradas se apartan y se recalcula al elegir una (`pending`). "
        "La decisión solo se borra si se tomó con otra localización (`cleared`); "
        "el contexto clínico (`clinical.*`) no se toca."
    ),
)
async def set_clinical_site(
    session_id: str,
    req: ClinicalSiteRequest,
    db: Annotated[Session, Depends(get_db)],
    current_user: Annotated[User | None, Depends(get_current_user)],
) -> ClinicalSiteResult:
    if not session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"Sesión '{session_id}' no encontrada: puede haber caducado; vuelve a cargar el estudio")
    # Cambiar la localización recalcula PHASES/ELAPSS/UIATS y puede borrar la
    # decisión: sin esta guarda, cualquiera con la UUID tocaba el plan de otro.
    require_session(db, current_user, session_id)
    # Importado aquí: routers.treatment importa modelos que ya carga este módulo.
    from routers.treatment import clear_decision_only
    from services.clinical_site import site_category

    previous = read_state(session_id, "clinical.site", "") or ""
    cleared: list[str] = []
    recalculated: list[str] = []
    pending: list[str] = []
    if previous == req.site:
        return ClinicalSiteResult(site=req.site)

    # La decisión puntúa la localización y elige las perforantes por ella: si se
    # tomó con otra, describe otro aneurisma. Solo la recomendación; la edad, el
    # WFNS y lo demás escrito a mano (`clinical.*`) se quedan.
    if read_state(session_id, "treatment.recommendation_key", ""):
        used = (read_state(session_id, "treatment.location", "")
                or previous or "Desconocida / No especificada")
        if used != req.site:
            clear_decision_only(session_id)
            cleared.append("Decisión")

    # Antes se borraban las tres, también las que no cambiaban de categoría
    # (ACoP → Basilar es «aca_pcom_posterior» igual) y con UIATS lo marcado a
    # mano. Ahora cada una se recalcula con sus mismas entradas si su categoría
    # cambia, y si la nueva no tiene categoría sus entradas esperan aparte.
    for label, scale, key, field in _SITE_SCORES:
        pending_key = f"{scale}.pending_inputs"
        raw = read_state(session_id, key, "") or ""
        inputs: dict | None = None
        try:
            if raw:
                inputs = dict(json.loads(raw)["inputs"])
            elif read_state(session_id, pending_key, ""):
                inputs = dict(json.loads(read_state(session_id, pending_key, "")))
        except (ValueError, TypeError, KeyError):
            inputs = None
        if inputs is None:
            continue
        new = site_category(scale, req.site)
        if raw and inputs.get(field) == new:
            continue
        if new is None:
            write_state(session_id, pending_key, json.dumps(inputs))
            write_state(session_id, key, "")
            pending.append(label)
            continue
        inputs[field] = new
        try:
            record = _recompute_score(scale, inputs)
        except (ValueError, TypeError) as exc:
            logger.warning("No se pudo recalcular %s para %s: %s", label, session_id, exc)
            write_state(session_id, pending_key, json.dumps(inputs))
            write_state(session_id, key, "")
            pending.append(label)
            continue
        write_state(session_id, key, json.dumps(record))
        write_state(session_id, pending_key, "")
        recalculated.append(label)

    write_state(session_id, "clinical.site", req.site)
    return ClinicalSiteResult(site=req.site, cleared=cleared,
                              recalculated=recalculated, pending=pending)


#: Las medidas de las que dependen la recomendación, el perfil endovascular y el
#: PHASES. Si alguna cambia, lo que se calculó con las anteriores describe un
#: aneurisma que ya no es el medido.
_DECISION_INPUTS: tuple[str, ...] = (
    "morpho.neck_mm", "morpho.ar", "morpho.dnr",
    "morpho.max_diameter_mm", "morpho.bf", "morpho.ui",
)


def _snapshot_decision_inputs(session_id: str) -> dict[str, str]:
    return {k: read_state(session_id, k, "") for k in _DECISION_INPUTS}


def _invalidate_stale_decision(session_id: str, before: dict[str, str]) -> None:
    """Tira la recomendación cuando las medidas de las que salió han cambiado.

    Sólo cuando cambian. Reanudar una sesión vuelve a pasar por aquí para
    reproducir el plano del cuello marcado a mano, y borrar la decisión en cada
    lectura la haría desaparecer por abrir el paso de morfometría.

    El caso que esto arregla: la morfometría automática de un casquete abierto
    da cuello 0, se evalúa el tratamiento igualmente —con el factor del cuello
    saltado— y después se marca el plano a mano y el cuello pasa a medir 3 mm.
    La recomendación guardada seguía siendo la anterior, y el informe la imprimía
    junto a la medida nueva. `_clear_detection_state` ya protegía la otra ruta,
    la de re-detectar, con este mismo razonamiento escrito al lado.
    """
    after = _snapshot_decision_inputs(session_id)
    changed = [k for k in _DECISION_INPUTS if not _same_measure(before[k], after[k])]
    if not changed:
        return
    if not read_state(session_id, "treatment.recommendation_key", ""):
        return          # no había nada que invalidar
    from routers.treatment import clear_treatment_state

    logger.info("Morphometry changed (%s) — clearing the stale treatment decision "
                "for session %s", ", ".join(changed), session_id)
    clear_treatment_state(session_id)


def _same_measure(a: str, b: str) -> bool:
    """Igualdad tolerante: las medidas viajan como texto de un float."""
    if a == b:
        return True
    try:
        return abs(float(a or 0.0) - float(b or 0.0)) < 1e-6
    except ValueError:
        return False


class _VesselTreeMissing(ValueError):
    """Falta `vessel_tree.vtp`: no es culpa del plano, y no se reintenta."""


class _SacInputs:
    """Lo que el aislamiento del saco lee de la sesión, leído UNA vez.

    El plano se prueba hasta cinco veces y el volumen, los umbrales y el árbol
    son los mismos en todas: leerlos por intento repetía el trabajo y, en una
    sesión sin DICOM, volvía a escanear la serie (y a imprimir el aviso de
    GDCM) cinco veces por petición. El árbol se lee solo si hace falta, porque
    el aislamiento volumétrico no lo usa.
    """

    def __init__(self, session_id: str, vtp_path: Path) -> None:
        self.volume = None
        self.spacing = None
        self.lower = float(read_state(session_id, "seg.threshold_lower", "") or 0.0)
        self.upper = float(read_state(session_id, "seg.threshold_upper", "") or 0.0)
        self.vessel_path = vtp_path.parent / "vessel_tree.vtp"
        self._tree: "vtk.vtkPolyData | None" = None
        self.session_id = session_id
        if self.lower or self.upper:
            try:
                from services.mpr import ensure_volume_cached, _get_volume
                meta = ensure_volume_cached(session_id)
                self.volume = _get_volume(session_id)
                self.spacing = meta["spacing"]
            except Exception as exc:
                logger.warning("Volumetric isolation unavailable, will use surface clip: %s", exc)
                self.volume = None

    def tree(self) -> "vtk.vtkPolyData":
        if self._tree is None:
            if not self.vessel_path.exists():
                raise _VesselTreeMissing(
                    "vessel_tree.vtp no disponible — se requiere para aislar el saco."
                )
            self._tree = read_vtp(self.vessel_path)
        return self._tree

    def edited_tree(self) -> "vtk.vtkPolyData | None":
        """La malla de trabajo si el usuario la ha editado; si no, None.

        El historial guarda, por paso, la operación que sustituyó a la malla:
        si la última es «segment», la malla actual es la que salió de segmentar
        (con o sin deshacer hasta ahí); cualquier otra (recorte, borrado,
        cuello, rehacer) la ha cambiado. Sin historial, no hay edición.
        """
        if not hasattr(self, "_edited"):
            self._edited = None
            try:
                from services import mesh_backup
                pasos = mesh_backup.history(self.session_id)
                if pasos and pasos[-1].label != "segment" and self.vessel_path.exists():
                    self._edited = self.tree()
            except Exception as exc:  # noqa: BLE001 — sin esto se mide como antes
                logger.warning("No se pudo saber si la malla está editada: %s", exc)
        return self._edited


def _toca_la_esfera(poly, seed, bound_r: float) -> bool:
    """¿Llega el saco aislado al borde de la esfera que lo acota?"""
    if poly is None or poly.GetNumberOfPoints() == 0:
        return False
    from vtkmodules.util.numpy_support import vtk_to_numpy
    pts = vtk_to_numpy(poly.GetPoints().GetData()).astype(np.float64)
    reach = float(np.max(np.linalg.norm(pts - np.asarray(seed, dtype=float), axis=1)))
    return reach >= bound_r * 0.97


#: Cuánto se agranda la esfera para ver si el saco se cierra solo.
AMPLIACION_ESFERA = 1.5


def _ampliar_si_toca(aislar, primero, seed, bound_r: float, crop_half: float):
    """El saco, sin el recorte de la esfera cuando era el saco y no arteria.

    La esfera sale de la distancia cuello-ápice, y en un saco más ancho que alto,
    o con el ápice fuera del eje (cuello inclinado), corta la pared del lado
    opuesto: el aviso de «vaso padre» salía por mucho que se volviera a marcar el
    cuello (Case 3: esfera de 7,6 mm, saco que se cierra solo a 8,8). Se repite
    con una esfera mayor: si el saco se cierra antes de su borde, era el saco
    entero; si sigue hasta el borde, entra vaso padre y se avisa.

    `aislar(bound_r, crop_half)` devuelve `(saco, cuello)` o lanza `ValueError`.
    Devuelve `(saco, cuello, toca)`.
    """
    saco, cuello = primero
    if not _toca_la_esfera(saco, seed, bound_r):
        return saco, cuello, False
    mayor = bound_r * AMPLIACION_ESFERA
    try:
        saco2, cuello2 = aislar(mayor, max(crop_half, mayor + 4.0))
    except ValueError:
        return saco, cuello, True
    if saco2 is None or saco2.GetNumberOfPoints() < 50 or cuello2 <= 0.0:
        return saco, cuello, True
    if _toca_la_esfera(saco2, seed, mayor):
        return saco, cuello, True
    return saco2, cuello2, False


def _isolate_sac(
    inputs:    _SacInputs,
    origin:    tuple[float, float, float],
    normal:    tuple[float, float, float],
    seed:      tuple[float, float, float],
    bound_r:   float,
    crop_half: float,
) -> tuple["vtk.vtkPolyData", float]:
    """Aísla el saco con UN plano: ``(sac_mesh, neck_diam)`` o `ValueError`.

    Primero en el volumen (cerrado siempre) y, si no sale, recortando la
    superficie del árbol. No valida el resultado: eso lo hace quien prueba los
    desplazamientos del plano, que necesita distinguir «este plano no vale» de
    «ninguno vale».
    """
    sac_mesh: "vtk.vtkPolyData | None" = None
    neck_diam = 0.0
    # Primary: build a WATERTIGHT sac in the volume domain from the cached
    # full-res volume (robust — marching cubes on a bounded mask is always
    # closed, unlike surface clip + fill-holes on the downsampled tree).
    if inputs.volume is not None:
        try:
            sac_mesh, neck_diam = isolate_sac_volumetric(
                inputs.volume, inputs.spacing, origin, normal, seed,
                inputs.lower, inputs.upper, bound_r, half_extent_mm=crop_half,
                keep_mesh=inputs.edited_tree(),
            )
            logger.info("Volumetric sac isolation: %d pts, neck %.2f mm",
                        sac_mesh.GetNumberOfPoints(), neck_diam)
        except Exception as exc:
            logger.warning("Volumetric isolation failed, will try surface clip: %s", exc)
            sac_mesh = None

    # Fallback: surface clip + cap on the (coarse) vessel tree.
    if sac_mesh is None or sac_mesh.GetNumberOfPoints() < 50:
        sac = isolate_closed_sac(inputs.tree(), origin, normal,
                                 dome_seed=seed, max_radius=bound_r)
        sac_mesh, neck_diam = sac.poly_data, sac.neck_diameter_mm
    return sac_mesh, neck_diam


def _run_morphometry_sync(session_id: str, *args, **kwargs):
    """La morfometría, de una en una por sesión: dos a la vez (de dos
    candidatos, o el automático y el marcado) mezclaban sus claves morpho.*."""
    from services.sessions import cerrojo_de_sesion
    with cerrojo_de_sesion(session_id, "morfometria"):
        return _morfometria_sin_cerrojo(session_id, *args, **kwargs)


def _morfometria_sin_cerrojo(
    session_id: str,
    vtp_path:   Path,
    neck_plane: NeckPlaneRequest | None = None,
    replay:     bool = False,
) -> MorphometryResult:
    """Load candidate VTP → run MorphometricAnalyzer → persist state → return result.

    *replay* marks a plane read back from session state by GET /morphometry
    rather than one the user just placed (see ``morpho.neck_shift_mm``).

    When *neck_plane* is given (semi-automatic Tier 2), the vessel tree is
    clipped at the user's neck plane into a closed watertight sac, the neck is
    measured from the clip contour, and morphometry runs on that sac — yielding
    valid volume/DNR/AR/BF instead of the degenerate numbers an open detector
    cap produces.
    """
    before = _snapshot_decision_inputs(session_id)
    analyzer    = MorphometricAnalyzer()
    neck_source = "auto"
    plane_arg   = None
    neck_tilt_deg = 0.0
    used_plane: tuple[tuple[float, float, float], tuple[float, float, float]] | None = None
    sac_hit_crop = False
    neck_shift_mm = 0.0
    base_shift = 0.0
    replay_fixed = False     # plano guardado sin puntos del borde: no se mueve

    if neck_plane is not None:
        # ── Semi-automatic closed-sac isolation ───────────────────────────── #
        rim = getattr(neck_plane, "rim_points", None) or []

        if neck_plane.dome_seed is not None:
            seed = (neck_plane.dome_seed.x, neck_plane.dome_seed.y, neck_plane.dome_seed.z)
        else:
            seed = None

        if len(rim) >= 3 and seed is not None:
            # Orientation from the marked rim, not from the neck→dome axis.
            from services.sac_isolation import fit_plane_to_rim

            o, n, neck_tilt_deg = fit_plane_to_rim(
                [(p.x, p.y, p.z) for p in rim], seed,
            )
            origin = tuple(float(v) for v in o)
            normal = tuple(float(v) for v in n)
            neck_source = "rim"
            logger.info(
                "Neck plane fitted to %d rim points — %.1f° from the dome axis",
                len(rim), neck_tilt_deg,
            )
        else:
            origin = (neck_plane.origin.x, neck_plane.origin.y, neck_plane.origin.z)
            nrm    = np.asarray(neck_plane.normal, dtype=float)
            nrm    = nrm / (np.linalg.norm(nrm) or 1.0)
            normal = tuple(float(v) for v in nrm)
            # El origen guardado ya es el DESPLAZADO, así que al reproducirlo el
            # bucle de abajo lo acepta sin moverlo; el desplazamiento que hubo
            # respecto al clic original es el guardado y hay que sumarlo, o una
            # sesión reanudada diría que el plano no se movió. (Con puntos del
            # borde no hace falta: el plano se vuelve a ajustar desde los
            # puntos, que son los originales, y el bucle repite el mismo
            # desplazamiento.)
            if replay:
                replay_fixed = True
                try:
                    base_shift = float(read_state(session_id, "morpho.neck_shift_mm", "0") or 0)
                except ValueError:
                    base_shift = 0.0
            # Replaying a saved plane: the stored origin/normal ARE the fitted
            # ones, so a rim fit must not be relabelled as the coarser method
            # just because the rim points are not resent. Only when replaying:
            # a fresh one-click plane after a rim fit kept the rim label and
            # its tilt, and the panel described a fit that had not been made.
            if replay and read_state(session_id, "morpho.neck_source", "") == "rim":
                neck_source = "rim"
                try:
                    neck_tilt_deg = float(read_state(session_id, "morpho.neck_tilt_deg", "0") or 0)
                except ValueError:
                    neck_tilt_deg = 0.0

        if seed is None:
            seed = tuple(origin[i] + 3.0 * normal[i] for i in range(3))

        # The two user clicks (neck point + dome apex) size the sac: their
        # distance is roughly the dome height, so bound the isolation to a
        # sphere of that radius around the apex — keeping parent vessels that
        # cross the neck plane out of the sac.
        apex_dist  = float(np.linalg.norm(np.asarray(seed) - np.asarray(origin)))
        bound_r    = apex_dist * 1.25 + 1.5
        crop_half  = max(12.0, apex_dist * 1.35 + 6.0)

        # ── El plano se reintenta antes de rendirse ──────────────────────── #
        #
        # El punto de cuello es un clic sobre la malla, y un milímetro de más o
        # de menos basta para que el plano caiga fuera del cuello: en el hueco
        # entre el saco y el vaso no corta ninguna pared y no hay contorno, o
        # corta un borde rasante y el cuello sale de décimas. Antes eso era un
        # 422 y el usuario volvía a marcar a ciegas. Ahora se prueba primero el
        # plano tal cual, luego ±1 mm y por último ±2 mm a lo largo de la
        # normal: en ese orden para que gane el más cercano a lo que se marcó,
        # y +1 antes que −1 porque hacia el domo el plano deja fuera vaso padre
        # en lugar de meterlo. Más de 2 mm ya no es corregir el clic, es
        # buscar otro cuello, y eso lo decide el usuario.
        #
        # Se sigue probando mientras el cuello mida menos de 1 mm, que es el
        # mismo umbral con el que antes se rechazaba el plano. Si ningún
        # desplazamiento llega, se devuelve el mejor intento —el de cuello más
        # ancho— y el análisis lo marca con `neck_valid=false` y su aviso, en
        # vez de un 422 que no dice qué se consiguió. Solo es 422 si ningún
        # plano aísla nada con cuello.
        #
        # Solo con un plano RECIÉN marcado. Uno guardado ya es el elegido: si
        # fue el mejor intento por debajo de 1 mm y se volviera a buscar a su
        # alrededor, cada «Reanudar» lo movería otros 2 mm y el desplazamiento
        # crecería sin tope. Se reproduce tal cual y se informa el guardado.
        shifts = (0.0,) if replay_fixed else (0.0, 1.0, -1.0, 2.0, -2.0)
        inputs = _SacInputs(session_id, vtp_path)
        last_error: Exception | None = None
        best: tuple[float, "vtk.vtkPolyData", float, tuple[float, float, float]] | None = None
        for shift in shifts:
            o = tuple(origin[i] + shift * normal[i] for i in range(3))
            try:
                attempt, attempt_neck = _isolate_sac(inputs, o, normal, seed, bound_r, crop_half)
            except _VesselTreeMissing:
                raise           # falta un fichero, no hay plano que lo arregle
            except ValueError as exc:
                last_error = exc
                continue
            if attempt is None or attempt.GetNumberOfPoints() < 50 or attempt_neck <= 0.0:
                continue
            if best is None or attempt_neck > best[2]:
                best = (shift, attempt, attempt_neck, o)
            if attempt_neck >= 1.0:
                break           # el primero que vale, en el orden de arriba
        if best is None:
            raise ValueError(
                "No se aísla un saco válido con este plano ni desplazándolo ±2 mm. "
                "Verifica que el punto de cuello esté sobre el cuello y el ápice sobre la cúpula del domo."
            ) from last_error
        shift, sac_mesh, neck_diam, origin = best
        # Un solo clic cae en la pared: el mismo plano, desde el centro del
        # cuello. Se vuelve a aislar con él para que lo guardado sea lo que se
        # repita al reanudar; si el cuello sale otro, se queda el clic.
        if not replay and neck_source != "rim":
            centro = neck_center(sac_mesh, origin, normal, seed)
            corrido = 0.0 if centro is None else float(
                np.linalg.norm(np.asarray(centro) - np.asarray(origin)))
            if centro is not None and 0.3 < corrido <= 2.0 * neck_diam:
                d = float(np.linalg.norm(np.asarray(seed) - np.asarray(centro)))
                radio, medio = d * 1.25 + 1.5, max(12.0, d * 1.35 + 6.0)
                try:
                    otro, otro_neck = _isolate_sac(inputs, centro, normal, seed, radio, medio)
                except ValueError:
                    otro, otro_neck = None, 0.0
                if otro is not None and otro.GetNumberOfPoints() >= 50                         and abs(otro_neck - neck_diam) <= 0.1 * neck_diam:
                    logger.info("Neck point moved %.1f mm in its plane, to the neck centre", corrido)
                    sac_mesh, neck_diam, origin = otro, otro_neck, centro
                    bound_r, crop_half = radio, medio
        sac_mesh, neck_diam, sac_hit_crop = _ampliar_si_toca(
            lambda b, c: _isolate_sac(inputs, origin, normal, seed, b, c),
            (sac_mesh, neck_diam), seed, bound_r, crop_half,
        )
        neck_shift_mm = base_shift + shift
        write_state(session_id, "morpho.neck_shift_mm", str(neck_shift_mm))
        if shift:
            logger.info("Neck plane shifted %.0f mm along the normal to isolate the sac", shift)
        if neck_diam < 1.0:
            logger.warning("No shift within ±2 mm gives a neck of 1 mm — best %.2f mm at %+.0f mm",
                           neck_diam, shift)
        # Persist the closed sac so the UI can display it.
        # El único objeto de este paso que delimita el CUERPO del aneurisma.
        # Se escribía al disco y no lo pintaba nadie: el visor no tenía una
        # sola referencia a él, así que el usuario solo veía el localizador de
        # Detección, que es una bola alrededor de un punto.
        write_vtp(sac_mesh, vtp_path.parent / "aneurysm_sac.vtp")
        write_state(session_id, "morpho.sac_vtp_name", "aneurysm_sac.vtp")
        poly        = sac_mesh
        plane_arg   = (origin, normal, neck_diam)
        # "rim" already recorded that the orientation came from marked points;
        # don't overwrite it with the coarser label.
        if neck_source != "rim":
            neck_source = "manual"

        # Persist the plane ITSELF (not just the numbers it produced) so the
        # measurement is reproducible: GET /morphometry replays it, which is
        # what makes a restored session come back with the manual sac instead
        # of the unreliable automatic cap.
        write_state(session_id, "morpho.plane_origin_x", str(origin[0]))
        write_state(session_id, "morpho.plane_origin_y", str(origin[1]))
        write_state(session_id, "morpho.plane_origin_z", str(origin[2]))
        write_state(session_id, "morpho.plane_normal_x", str(normal[0]))
        write_state(session_id, "morpho.plane_normal_y", str(normal[1]))
        write_state(session_id, "morpho.plane_normal_z", str(normal[2]))
        # De qué candidato es (BE-1): el elegido al medir. POST neck-plane lo
        # guarda como elegido justo antes de esta medida.
        write_state(session_id, "morpho.plane_candidate",
                    read_state(session_id, "detect.selected_candidate", ""))
        used_plane = (tuple(float(v) for v in origin), tuple(float(v) for v in normal))  # type: ignore[assignment]
        # Did the sac stop because the anatomy ended, or because the crop sphere
        # cut it off? One that reaches the bound was still growing when it was
        # clipped: the neck plane let the parent artery into the "sac", so the
        # max diameter, the volume and every index describe artery as much as
        # aneurysm. Without this the failure surfaces only as a 14 mm "aneurysm"
        # on a candidate detected at 4 mm — reported with a green OK badge.
        # (sac_hit_crop viene de _ampliar_si_toca, arriba.)
        # The marked points themselves, so a resumed session can put them back
        # in the scene instead of showing a plane with nothing behind it.
        if rim:
            write_state(session_id, "morpho.rim_points",
                        ";".join(f"{p.x},{p.y},{p.z}" for p in rim))
        elif not replay:
            # Una medida nueva sin borde no es de aquellos puntos: se quedaban y
            # volvían a la escena al reanudar, junto a un plano que no los usó.
            write_state(session_id, "morpho.rim_points", "")
        write_state(session_id, "morpho.plane_seed_x",   str(seed[0]))
        write_state(session_id, "morpho.plane_seed_y",   str(seed[1]))
        write_state(session_id, "morpho.plane_seed_z",   str(seed[2]))

        # ── El PERÍMETRO del cuello, que es lo que dimensiona la mordaza ──── #
        #
        # El clip no cierra sobre el diámetro del cuello: cierra sobre lo que
        # mide el cuello aplastado, o sea la mitad de su perímetro. El diámetro
        # que se guarda arriba sale del ÁREA del contorno, y en un cuello
        # ovalado eso se queda corto justo por el lado que deja el cierre
        # incompleto — un cuello de 6,0 × 2,7 mm equivale a un círculo de 4,0 mm
        # pero su línea de cierre mide 7,1 mm, no 6,0.
        #
        # Solo aquí, con el plano marcado: es el único caso en que el contorno
        # describe el cuello y no un corte cualquiera del árbol. Sin esto, la
        # selección aplica la regla de ×1,5, que es lo que había.
        # El de la medida anterior no vale para esta: si ahora no sale, se
        # queda vacío y la selección usa la regla de ×1,5.
        write_state(session_id, "morpho.neck_perimeter_mm", "")
        try:
            from services.sac_isolation import measure_neck_contour
            perim, _area = measure_neck_contour(
                poly,
                tuple(origin[i] + 0.6 * normal[i] for i in range(3)),
                normal, seed,
            )
            if perim > 0.0:
                write_state(session_id, "morpho.neck_perimeter_mm", str(round(perim, 3)))
                logger.info("Neck contour: %.2f mm perimeter → %.2f mm closing line "
                            "(equivalent-circle neck %.2f mm)",
                            perim, perim / 2.0, neck_diam)
        except Exception as exc:  # noqa: BLE001 — nunca hundir la morfometría por esto
            logger.warning("Neck perimeter not measured: %s", exc)
    else:
        poly = read_vtp(vtp_path)
        # El análisis automático no desplaza ningún plano. Si viene de que el
        # plano guardado ya no aísla nada, el desplazamiento guardado describía
        # una medida que no es esta, y el estado no puede seguir diciéndolo.
        write_state(session_id, "morpho.neck_shift_mm", "0")
        # Sin plano marcado no hay contorno del cuello: el perímetro de una
        # medida marcada anterior dimensionaba el clip de esta.
        write_state(session_id, "morpho.neck_perimeter_mm", "")

    mr = analyzer.analyze(poly, neck_plane=plane_arg)

    # ── Size Ratio: estimate the parent-artery diameter from the full vessel ─ #
    # SR = altura máxima del saco / diámetro de la arteria madre (Dhar 2008):
    # la altura es la distancia perpendicular de la cúpula al plano del cuello,
    # la misma que usa el AR. Antes se dividía el diámetro máximo, que en un saco
    # ancho y bajo infla el cociente. Sin altura medida, el diámetro máximo.
    # Requires the whole vascular tree (the candidate mesh alone is not enough).
    vessel_path = vtp_path.parent / "vessel_tree.vtp"
    if vessel_path.exists():
        try:
            from services.parent_artery import (estimate_parent_artery_diameter,
                                                neck_point_on_axis)
            vessel = read_vtp(vessel_path)
            # El cuello en mundo: el plano marcado si lo hay; si no, la
            # posición del cuello a lo largo del eje del SACO (no del árbol).
            if plane_arg is not None:
                neck_pt = plane_arg[0]
            else:
                neck_pt = neck_point_on_axis(poly, mr.centroid, mr.principal_axis,
                                             mr.neck_plane_pos)
            parent_dia = estimate_parent_artery_diameter(
                vessel, neck_pt, mr.principal_axis, mr.neck_diameter_mm,
            )
            # Lo de la medida anterior no describe esta: si ahora no sale
            # cifra, no puede quedarse la de antes en el estado.
            write_state(session_id, "morpho.parent_artery_mm", "")
            write_state(session_id, "morpho.parent_artery_method", "")
            if parent_dia > 0.1:
                altura = mr.dome_height_mm if mr.dome_height_mm > 0.1 else mr.max_diameter_mm
                mr.size_ratio = altura / parent_dia
                write_state(session_id, "morpho.parent_artery_mm", str(round(parent_dia, 3)))
                # Con qué versión del cálculo: las anteriores al percentil 25
                # (services/parent_artery.py) se quedaban en el estado de las
                # sesiones guardadas, y el dimensionado tiene que poder decirlo.
                write_state(session_id, "morpho.parent_artery_method", "p25")
                logger.info("SR = %.2f (parent Ø %.2f mm)", mr.size_ratio, parent_dia)
        except Exception as exc:
            logger.warning("Parent-artery / SR estimation skipped: %s", exc)

    # ── Neck origin (for perforator router) ───────────────────────────── #
    neck_origin = neck_origin_from_morpho(mr, poly)
    write_state(session_id, "morpho.neck_origin_x",  str(neck_origin[0]))
    write_state(session_id, "morpho.neck_origin_y",  str(neck_origin[1]))
    write_state(session_id, "morpho.neck_origin_z",  str(neck_origin[2]))

    # Principal (neck→dome) axis — used as the neck-plane normal by the device
    # planning endpoints (clip coverage, stent orientation).
    axis = mr.principal_axis or (0.0, 0.0, 1.0)
    write_state(session_id, "morpho.axis_x", str(axis[0]))
    write_state(session_id, "morpho.axis_y", str(axis[1]))
    write_state(session_id, "morpho.axis_z", str(axis[2]))
    # El (0,0,1) de reserva sigue escrito porque clips, coils y plan leen esas
    # claves; esta marca deja que el informe no lo presente como el eje del
    # aneurisma cuando el PCA no dio eje (el panel ya dice «eje vertical»).
    write_state(session_id, "morpho.axis_measured", "1" if mr.principal_axis else "0")

    # Dirección de la arteria madre en el plano del cuello: el giro con que se
    # añade un clip, para que sus palas queden paralelas al vaso.
    parent_dir = None
    if vessel_path.exists() and mr.principal_axis:
        try:
            from services.parent_artery import parent_direction_in_plane
            parent_dir = parent_direction_in_plane(
                read_vtp(vessel_path), neck_origin, axis, mr.neck_diameter_mm,
                parent_mm=float(read_state(session_id, "morpho.parent_artery_mm", "") or 0.0))
        except Exception as exc:  # noqa: BLE001 — sin dirección, el clip sale como antes
            logger.warning("Parent-artery direction skipped: %s", exc)
    for k, v in zip("xyz", parent_dir if parent_dir is not None else ("", "", "")):
        write_state(session_id, f"morpho.parent_dir_{k}", str(v))

    # ── Persist key morphometry ───────────────────────────────────────── #
    # Consumed by the longitudinal comparison, the treatment engine and the
    # report/DICOM-SR builders — every field those read must be written here,
    # or it silently renders as 0 in the PDF.
    write_state(session_id, "morpho.max_diameter_mm",  str(mr.max_diameter_mm))
    write_state(session_id, "morpho.neck_mm",          str(mr.neck_diameter_mm))
    write_state(session_id, "morpho.dome_height_mm",   str(mr.dome_height_mm))
    write_state(session_id, "morpho.volume_mm3",       str(mr.volume_mm3))
    write_state(session_id, "morpho.surface_area_mm2", str(mr.surface_area_mm2))
    write_state(session_id, "morpho.ar",               str(mr.aspect_ratio))
    write_state(session_id, "morpho.dnr",              str(mr.dome_to_neck_ratio))
    write_state(session_id, "morpho.bf",               str(mr.bottleneck_factor))
    write_state(session_id, "morpho.ui",               str(mr.undulation_index))
    # Clamped like the API response: an open mesh can yield sphericity > 1, and
    # the report prints this against a "1.0 = esfera perfecta" reference.
    write_state(session_id, "morpho.compactness",      str(_clamp01(mr.compactness)))
    _riesgo, _motivos = mr.rupture_risk()
    write_state(session_id, "morpho.rupture_risk",     _riesgo)
    # Por qué sale ese nivel, con sus cifras: el informe lo dice tal cual.
    write_state(session_id, "morpho.rupture_risk_reasons", json.dumps(_motivos, ensure_ascii=False))
    write_state(session_id, "morpho.neck_source",      neck_source)
    write_state(session_id, "morpho.neck_tilt_deg",     str(round(neck_tilt_deg, 2)))
    # Decisión repite el aviso del recorte junto al PHASES (F1-17); se escribe
    # siempre para que una medida buena borre la marca de la anterior.
    write_state(session_id, "morpho.sac_hit_crop",      "1" if sac_hit_crop else "0")

    # ── Reliability guard (Tier 1) ────────────────────────────────────── #
    # analyze() nulls volume/neck metrics when the mesh is an open patch or the
    # sac is not physically plausible; surface that reason first so the UI can
    # flag the whole analysis, not just the neck.
    _invalidate_stale_decision(session_id, before)

    warning = None
    if not mr.reliable and mr.reliability_note:
        warning = mr.reliability_note

    # ── Per-group validity ────────────────────────────────────────────── #
    # analyze() nulls the volume group and the neck group INDEPENDENTLY, so both
    # have to travel independently too. Sending only the combined `reliable`
    # made the panel hide a perfectly good neck measurement whenever the volume
    # group had failed — while the 3D legend, which does not consult the flag,
    # went on annotating that same neck in the scene.
    volume_valid = mr.volume_mm3 > 0.0
    neck_valid = mr.neck_diameter_mm >= 1.0
    if not neck_valid and warning is None:
        warning = (
            "Cuello no detectado (diámetro < 1 mm). "
            "DNR, AR y BF son poco fiables. Ajuste manualmente si es posible."
        )

    # ── Clamp shape indices to physical range ─────────────────────────── #
    # Candidate domes are open surface patches, not closed volumes;
    # vtkMassProperties on an open mesh can yield sphericity > 1 or EI < 0.
    # The desktop dataclass shows these raw values; our API contract enforces
    # [0, 1], so clamp (see _clamp01) and flag the mesh as unreliable instead
    # of erroring.
    indices_out_of_range = (
        not (0.0 <= mr.compactness <= 1.0)
        or not (0.0 <= mr.ellipticity_index <= 1.0)
        or not (0.0 <= mr.undulation_index <= 1.0)
    )
    # ── Is the neck contour even possible? ────────────────────────────── #
    # The mouth of a sac cannot be wider than the widest part of the sac. When
    # it comes out that way the plane did not cut the neck: it cut across the
    # parent artery, or missed the sac altogether. Cheap to check, impossible to
    # argue with, and it fires on results that otherwise carry a green badge.
    if mr.neck_diameter_mm > mr.max_diameter_mm * 1.02 > 0:
        note = (
            f"El cuello medido ({cifra(mr.neck_diameter_mm)} mm) es mayor que el Ø máximo "
            f"del saco ({cifra(mr.max_diameter_mm)} mm), lo cual es imposible: el plano no "
            f"cortó por el cuello. Vuelve a marcar el borde en la unión del saco con el vaso."
        )
        warning = f"{warning} {note}" if warning else note
        logger.warning("Neck wider than the sac — session=%s neck=%.2f max=%.2f",
                       session_id, mr.neck_diameter_mm, mr.max_diameter_mm)

    # ── Did the isolation swallow the parent artery? ──────────────────── #
    if sac_hit_crop:
        note = (
            "El saco aislado llega hasta el límite del recorte: el plano de cuello "
            "dejó entrar vaso padre, así que Ø máximo, volumen y los índices "
            "describen arteria además de aneurisma. Vuelve a marcar el borde del "
            "cuello justo en la unión del saco con el vaso."
        )
        warning = f"{warning} {note}" if warning else note
        logger.warning("Sac isolation reached the crop bound — session=%s", session_id)

    # ── ¿Inflan el Ø máximo partes finas pegadas al saco? ─────────────── #
    # Ramas o ruido que quedan unidos al aislar el saco: el Ø máximo se mide
    # hasta su punta. No se cambia la cifra; se enseña la del cuerpo y se
    # avisa cuando se separan de verdad (services/sac_body.py).
    body_max = None
    sac_file = read_state(session_id, "morpho.sac_vtp_name", "")
    if sac_file and (vtp_path.parent / sac_file).exists():
        try:
            from services.sac_body import sac_body
            body = sac_body(read_vtp(vtp_path.parent / sac_file))
        except Exception as exc:  # noqa: BLE001 — un aviso no hunde la medida
            logger.warning("Sac body check skipped: %s", exc)
            body = None
        if body is not None:
            body_max = body.body_max_mm
            if body.inflated:
                note = (
                    f"El saco aislado incluye partes finas (ramas o ruido) que inflan el "
                    f"Ø máximo: {cifra(mr.max_diameter_mm)} mm frente a {cifra(body.body_max_mm)} mm "
                    f"del cuerpo del aneurisma. Revisa el borde marcado: cortando en la unión "
                    f"del saco con el vaso, esas partes quedan fuera."
                )
                warning = f"{warning} {note}" if warning else note

    if indices_out_of_range:
        note = (
            "Índices de forma fuera de rango físico (malla de domo abierta) — "
            "compacidad/EI/UI acotados a [0, 1]; interpretar con cautela."
        )
        warning = f"{warning} {note}" if warning else note

    # La validez viaja con la medida: el informe, el DICOM SR y Decisión la
    # leían del estado sin ella, e imprimían «Volumen 0,00 mm³» o un «Riesgo
    # bajo» de índices que no se habían medido (services/validez_morfometria.py).
    write_states(session_id, {
        "morpho.volume_valid": "1" if volume_valid else "0",
        "morpho.neck_valid": "1" if neck_valid else "0",
        "morpho.reliable": "1" if mr.reliable else "0",
    })

    # ── Map desktop dataclass → Pydantic model ────────────────────────── #
    # La URL del saco cerrado, si el plano de cuello llegó a aislarlo. Se lee
    # del estado y no de la variable local porque GET /morphometry reproduce un
    # plano guardado y tiene que devolver la misma malla.
    sac_name = read_state(session_id, "morpho.sac_vtp_name", "")
    sac_url = ""
    if sac_name and (vtp_path.parent / sac_name).exists():
        sac_url = f"{mesh_url(session_id, sac_name)}?v={int(time.time() * 1000)}"

    # El ± de cada cifra, el mismo de la nota del informe: la pantalla lo
    # enseña junto a la medida (services/margen_medida.py).
    from services.margen_medida import margen_morfometria
    from services.resolucion import lado_malla_mm
    margen = margen_morfometria(
        lado_malla_mm(session_id),
        volume_valid=volume_valid, neck_valid=neck_valid,
        surface_area_mm2=mr.surface_area_mm2, eq_sphere_diam_mm=mr.eq_sphere_diam_mm,
        dome_width_mm=mr.dome_width_mm, neck_mm=mr.neck_diameter_mm,
        dome_height_mm=mr.dome_height_mm, dnr=mr.dome_to_neck_ratio, ar=mr.aspect_ratio,
    )

    return MorphometryResult(
        sac_mesh_url      = sac_url,
        body_max_diameter_mm = body_max,
        margen            = margen,
        volume_mm3        = round(mr.volume_mm3,        2),
        surface_area_mm2  = round(mr.surface_area_mm2,  2),
        eq_sphere_diam_mm = round(mr.eq_sphere_diam_mm, 3),
        max_diameter_mm   = round(mr.max_diameter_mm,   3),
        dome_width_mm     = round(mr.dome_width_mm,     3),
        bbox_w_mm        = round(mr.bbox_w_mm,         3),
        bbox_h_mm         = round(mr.bbox_h_mm,         3),
        neck_mm           = round(mr.neck_diameter_mm,  3),
        dome_height_mm    = round(mr.dome_height_mm,    3),
        dnr               = round(mr.dome_to_neck_ratio, 3),
        ar                = round(mr.aspect_ratio,       3),
        bf                = round(mr.bottleneck_factor,  3),
        compactness       = round(_clamp01(mr.compactness),        4),
        ui                = round(_clamp01(mr.undulation_index),   4),
        ei                = round(_clamp01(mr.ellipticity_index),  4),
        nsi               = round(_clamp01(mr.non_sphericity_idx), 4),
        sr                = round(max(0.0, mr.size_ratio),         3),
        parent_artery_mm  = _parent_artery_out(session_id),
        rupture_risk_label= mr.rupture_risk_label,
        reliable          = mr.reliable,
        neck_source       = neck_source,
        neck_tilt_deg     = round(neck_tilt_deg, 2),
        volume_valid      = volume_valid,
        neck_valid        = neck_valid,
        warning           = warning,
        centroid          = Position3D(
            x=mr.centroid[0], y=mr.centroid[1], z=mr.centroid[2]
        ),
        principal_axis    = list(mr.principal_axis),
        neck_origin       = Position3D(
            x=neck_origin[0], y=neck_origin[1], z=neck_origin[2]
        ),
        parent_direction  = None if parent_dir is None else Position3D(
            x=float(parent_dir[0]), y=float(parent_dir[1]), z=float(parent_dir[2])
        ),
        rim_points        = _read_rim_points(session_id),
        dome_seed         = _read_dome_seed(session_id),
        neck_shift_mm     = neck_shift_mm,
        plane_origin      = None if used_plane is None else Position3D(
            x=used_plane[0][0], y=used_plane[0][1], z=used_plane[0][2]
        ),
        plane_normal      = None if used_plane is None else Position3D(
            x=used_plane[1][0], y=used_plane[1][1], z=used_plane[1][2]
        ),
    )
