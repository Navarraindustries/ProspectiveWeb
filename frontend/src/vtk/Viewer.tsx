/* Visor clínico — superficie de imagenología siempre negra.
   - Con malla segmentada: render 3D real (.vtp) con vtk.js.
   - Sin malla pero con volumen cargado: vista previa DICOM (MPR axial navegable).
   - Sin nada: placeholder honesto.
   Distribución en rejilla (ViewerGrid): una vista principal y cuatro a la
   derecha o abajo, o la principal sola; las vistas se arrastran para
   intercambiarse y doble clic sube una a principal. Las cinco celdas (escena,
   axial, coronal, sagital, MIP) leen el mismo volumen del navegador. */

import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { ANNOTATION_MODES, kindOfMode, useCursor, usePlanning, type ControlVisor, type DestinoCaptura, type PickMode, type PlacedClip, type StentMap } from "../store/planning";
import { ANNOTATIONS_MAX, centroid, newId, nextLabel, type Annotation } from "./annotations";
import { addPoint, closeRegion, removeLast } from "./annotationDraft";
import { mainHintKind, shouldShowHint, type HintKind } from "./hint";
import type { AnnotationPlane, ArteriaControl } from "../api/types";
import { labelAnchor, labelFor, shapesForSlice, type Box } from "./annotationOverlay";
import type { BarridoMalla, CameraController, CameraState, CameraView, Handle, HandleDragEvent, MeshFocus, MeshLabel, MeshLayer, MeshMarker, MeshLine, MeshTrazo, PartsHandle, SlicePlanesProp } from "./MeshView";
import { slicePlaneSpecs, SLICES3D_MESH_OPACITY } from "./slicePlanes";
import { beginDrag, clipConAsas, clipHandles, dragPose, gizmoReadout, gizmoVisible, type DragStart } from "./clipGizmo";
import { poseDelta } from "./clipPose";
import { clipNormal, fieldColoursOnScreen, isStale, neckAxis, neckPlacement } from "../components/planning/placedClips";
import { MprViewLegacy as MprView } from "./MprViewLegacy";
import { useClientVolume } from "./volume/useClientVolume";
import { useVolumeMeta } from "./useVolumeMeta";
import { VolumeLoadFailed } from "./hud/VolumeLoadFailed";
import { useVesselBand } from "./useVesselBand";
import { volumePresetsFor } from "./volumePresets";
import { levelNoteFor, volumeStateLabel } from "./levelNote";
import { hasWebGL2 } from "./webgl";
import { lesionFrameRadiusMm } from "./lesionFrame";
// El visor la exportaba: se mantiene la salida para no romper a quien la importe de aquí.
export { lesionFrameRadiusMm };
import { ObliqueMprView } from "./ObliqueMprView";
import { cameraHeading, effectiveDirection, mmToVoxel, voxelToMm, type Orientation, type Plane, type Vec3 } from "./geometry";
import { promote, rotate, setPreset, toggleEqual, togglePane, toggleSolo, visiblePanes, type PaneId, type ViewerLayout } from "./layout";
import { alMarcarPuerto, esModoDePuerto, textoDeMarcado } from "./puertoModo";
import { cilindroDe, ejeEnCorte, enTubo, formasDelPuerto, puntoEnEje, PUERTO_HEX, toleranciaRedondeoMm } from "./puerto";
import { HudPuerto } from "./hud/HudPuerto";
import { HudTubo } from "./hud/HudTubo";
import { cilindroEnEscena, escenaDelPuerto, HOLGURA_RGB } from "./puertoEscena";
import { capaDelModelo, ID_MODELO_PUERTO, modeloElegido, piezaALaVista } from "./puertoModelo";
import { useModelosPuerto } from "./useModelosPuerto";
import { camaraPorElTubo } from "./puertoVista";
import { ViewerGrid, type PaneContext } from "./ViewerGrid";
import { layoutActionForKey } from "./layoutShortcuts";
import { gridFor, shortcutPane } from "./layoutGrid";
import { flushSync } from "react-dom";
import { api } from "../api/client";
import { aLaLuz, AVISO_LUZ_AZUL, capasDelTumor } from "./tumorCapas";
import { usePersistWindow } from "./windowPersist";
import { STEPS } from "../pipeline/steps";
import { captureWithLayout, fotoSinContexto, type CaptureFn } from "./captureWithLayout";
import type { SceneFramer } from "./captureRenderWindow";
import { browserDeps, composeCapture, resolverColoresRotulo, type ColoresRotulo, type PaneShot } from "./composeCapture";
import { anilloDelVideo, capasDelVideo, type EntradaCapasVideo, type SacoDeformado } from "./videoCapas";
import { ANCHO_VIDEO_PX, apartarModos, cajaDelVideo, COLOR_WEB, crearVideoCaso, type DatosVideo, type EstadoVideo, type PreguntaVideo } from "./videoCaso";
import { CompareView, VisorOComparacion, type EscenaBaseComparar } from "../components/compare/CompareView";
import { corredorDelVideo } from "./videoCorredor";
import type { FotogramaVideo } from "./videoDirector";
import type { RotuloVideo } from "./videoGuion";
import { HudVideo, HudVideoAvisos, HudVideoPreparando } from "./hud/HudVideo";
import {
  HUD_LEVELS, nextHudLevel, PREF_HUD_LEVEL, PREF_PLANES_HIDDEN, readCineFps, readHudLevel, useStoredChoice, useStoredFlag, writeCineFps,
  type HudLevel,
} from "./viewerPrefs";
import { applyStep, cineShouldStop, clampFps, nextIndex } from "./cine";
import { indexAtArc, planoDeLinea, stepTrackIndex } from "./centerlineWalk";
import { useCenterlineTrack } from "./useCenterlineTrack";
import { startClock } from "./cineClock";
import { HudCineBar } from "./hud/HudCineBar";
import { HudRecorrido, crearProgreso } from "./hud/HudRecorrido";
import { HudIvus } from "./hud/HudIvus";
import { claveDeLinea, marcasEnLinea } from "./ivusVirtual";
import type { GrabFn } from "./captureRenderWindow";
import { HudDeteccion } from "./hud/HudDeteccion";
import { HudPresentacion } from "./hud/HudPresentacion";
import { GIRO_PRESENTACION_GRADOS_S, cifrasClave, escenasDisponibles } from "./presentation";
import { GIRO_ESPERA_GRADOS_S } from "./meshSweep";
import { diameterAtArc, longitudRecorrido } from "./vesselWalk";
import { ShortcutsSheet } from "./hud/ShortcutsSheet";
import { useAnnotationDelete } from "../components/annotations/useAnnotationDelete";
import { cameraMayMove, focusOnPointerDown, refocusAfterHide } from "./pointerFocus";
import { hudCandidateLine, hudManualTag } from "./hudCandidate";
import { candidateNameAt } from "../components/planning/detectCopy";
// Cuello, ápice y borde: el panel de Morfometría pinta la misma muestra (F1-153).
import { CORRIDOR_OPACITY, NECK_DOME_COLOR, NECK_ORIGIN_COLOR, NECK_RIM_COLOR, STENT_COLOR, TRAJ_LINE_COLOR } from "./markerColors";
import { planeOutlines, polygonCentroid, type PlaneOutline } from "./planeOutlines";
import { measureDial } from "./measureDial";
import { indexFromDrag, planeAxis, planeHandles } from "./planeHandles";
import { screenToAxis } from "./dragController";
import { clampOffsetToBox, normalOf, originOf, planeFromNormal, sliceSegment, upOf, type FreePlane } from "./freePlane";
import { approachDirection } from "./approachView";
import { ANNOTATION_HEX, HUD_HEX, hexToRgb01, type OutlinePlane } from "./planeColors";
import { candidatosIa } from "../components/planning/iaSitios";
import { candidateOverlay, nearestCandidate } from "./candidateOverlay";
import { pasosEntrada, type EntradaCandidatos } from "./candidateReveal";
import type { EscenaDeteccion } from "./escenaDeteccion";
import { SACO_LLENO, crearEscenaControl, type EscenaControl } from "./escenaControl";
import { calcularFlujo, coloresDeControl } from "./flujoArterias";
import { usePeliculaDeteccion } from "./usePeliculaDeteccion";
import { MAX_RECORDING_MS, captureFileName, startRecording, type FrameSource, type Recording, type RecordingResult } from "./viewerRecorder";
import { nombreVideoRecorrido } from "./grabarRecorrido";
import { unaPorCuadro } from "./unaPorCuadro";
import { downloadBlob } from "../components/RecordButton";
import { readHeading, readPaneHud } from "./readHud";
import { readPaneShapes } from "./readShapes";
import { HudFrame } from "./hud/HudFrame";
import { HudReadout, type HudLine } from "./hud/HudReadout";
import { HudToggleGroup } from "./hud/HudToggleGroup";
import { ViewerHeader } from "./ViewerHeader";
import { conCapa, estadoCapas, type Capa } from "./capas";
import { capasCabeza, esRm, type EstadoCabeza } from "./cabeza";
import { useCabeza } from "./useCabeza";
import { CAMPO_CALIBRE, conCalibre, pedirCalibre, RANGO_CALIBRE_MM } from "./mapaCalibre";
import { LeyendaCalibre, type EstadoCalibre } from "./hud/LeyendaCalibre";
import { LeyendaRed, type EstadoRed } from "./hud/LeyendaRed";
import { LeyendaDeteccion } from "./hud/LeyendaDeteccion";
import { LeyendasEscena } from "./hud/LeyendasEscena";
import { esDeEntorno } from "./sceneKeys";
import { CAMPO_COLOR_RED, pedirRed } from "./redVasos";
import { legendLines } from "./clipFieldLegend";
import { HudHeadingSlot } from "./hud/HudHeadingSlot";
import { OrientationSheet } from "./OrientationSheet";
import { manualFromMeta, shouldSeed } from "./orientationSeed";
import { windowPresets } from "./windowPresets";
import { unitFor } from "./modality";
import type { Vector3 } from "@kitware/vtk.js/types";
import { cifra } from "../lib/numero";
import { useMediaQuery } from "../hooks/useEstrecho";
import { MQ_TACTIL } from "../pipeline/puntosCorte";
import { requestCandidate } from "../components/planning/candidateGuard";
import { requestLesion } from "../components/planning/lesionMarker";

// vtk.js (~1 MB) is only needed once a 3D mesh is shown, so load MeshView — and
// with it the whole vtk.js runtime — lazily. The landing/login/MPR-only views
// never pull it into their bundle.
const MeshView = lazy(() => import("./MeshView").then((m) => ({ default: m.MeshView })));
const SliceView = lazy(() => import("./SliceView").then((m) => ({ default: m.SliceView })));
const MipView = lazy(() => import("./MipView").then((m) => ({ default: m.MipView })));
const ObliqueView = lazy(() => import("./ObliqueView").then((m) => ({ default: m.ObliqueView })));

/** Qué recorre el cine de una celda: un eje del vóxel o el plano libre. */
type CineTarget = { kind: "axis"; axis: "x" | "y" | "z" } | { kind: "free" } | { kind: "vessel" };
/** El índice de cada corte es la coordenada perpendicular a él. */
const PLANE_AXIS: Record<Plane, "x" | "y" | "z"> = { axial: "z", coronal: "y", sagital: "x" };
/** Posición del eje en `meta.shape`, que va como [z, y, x]. */
const AXIS_DIM = { z: 0, y: 1, x: 2 } as const;

/* Pistas efímeras del panel principal (Task 14): qué gesto usar según lo que
   haya montado ahí. El MIP gira como el 3D pero su rueda es la de los cortes. */
const HINT_TEXT: Record<HintKind, string> = {
  rotate: "ARRASTRAR ROTA · RUEDA ZOOM · DOBLE CLIC EN UNA CELDA LA MAXIMIZA",
  slice: "RUEDA CORTE · CTRL+RUEDA ZOOM · ARRASTRAR VENTANA · SHIFT DESPLAZA",
  mip: "RUEDA CORTE · CTRL+RUEDA ZOOM · ARRASTRAR ROTA · SHIFT DESPLAZA",
};

const STEP_SCENE: Record<string, string> = {
  upload: "Vista previa DICOM",
  segment: "Segmentación vascular",
  detect: "Detección",
  morpho: "Análisis morfométrico",
  treatment: "Cuello y domo",
  devices: "Dispositivo + trayectoria",
  report: "Escena final",
};

/** --hud en 0–1: el punto compartido de los cortes, dibujado en el 3D. */
const HUD_RGB: Vector3 = hexToRgb01(HUD_HEX);
const VESSEL_COLOR: Vector3 = [0.65, 0.7, 0.76];
const DOME_COLOR: Vector3 = [0.32, 0.55, 0.75];
/* El saco cerrado, en verde para no confundirlo con el localizador azul del
   candidato: aquel señala dónde mirar, este ES el cuerpo del aneurisma. */
const SAC_COLOR: Vector3 = [0.25, 0.80, 0.45];
/** Mapa de aposición del stent: satura a ±1 mm; por debajo de 0,3 mm (un vóxel) es ruido. */
export const APPOSITION_RANGE_MM = 1.0;
export const APPOSITION_NOISE_MM = 0.3;
/** Mapa de cobertura metálica: satura a ±10 puntos; ±2 es el margen del propio catálogo (30–35 %). */
export const COVERAGE_RANGE_PP = 10;
export const COVERAGE_NOISE_PP = 2;
const FOLLOWUP_GHOST_COLOR: Vector3 = [0.98, 0.62, 0.20]; // naranja — saco del estudio anterior
/** El dispositivo propio: acero, distinto del oro de los clips y del stent. */
const PROPIO_COLOR: Vector3 = [0.78, 0.84, 0.92];
const DEVICE_COLOR: Vector3 = [0.92, 0.82, 0.45];     // warm gold — placed clip
const COIL_COLOR: Vector3 = [0.85, 0.55, 0.85];       // orchid — packed coils
const DEVICE_LABEL: Record<"clips" | "coils" | "stent", string> = {
  clips: "clips", coils: "coils", stent: "stent",
};

/* Vistas de la cámara 3D, nombradas por desde dónde se mira (F1-116). Se
   llamaban AX · COR · SAG, igual que los cortes de la cabecera, y pulsar
   «AX» aquí parecía subir el corte axial a principal. Un segundo clic en la
   misma vista la mira desde el lado opuesto. */
const CAMERA_BUTTONS: [CameraView, string, string][] = [
  ["fit", "ENCUADRAR", "Reencuadrar la escena completa"],
  ["axial", "ARRIBA", "Desde arriba; otro clic, desde abajo"],
  ["coronal", "DELANTE", "Desde delante; otro clic, desde detrás"],
  ["sagital", "LADO", "Desde la izquierda; otro clic, desde la derecha"],
];
// Dentro del vaso (recorrido) la escena es solo anatomía: sin marcas, líneas,
// rótulos, planos ni asas. Constantes para no rehacer nada en cada render.
const SIN_MARCAS: MeshMarker[] = [];
const SIN_LINEAS: MeshLine[] = [];
const SIN_ROTULOS: MeshLabel[] = [];
const SIN_PLANOS: PlaneOutline[] = [];
const SIN_ASAS: Handle[] = [];
const CENTERLINE_COLOR: Vector3 = [0.25, 0.50, 1.00]; // azul — trazo de la línea central
/** Sobre el mapa de calibre el azul se perdía entre los violetas y azules de la
 *  escala: blanco, que no está en ella. */
const CENTERLINE_SOBRE_CALIBRE: Vector3 = [0.97, 0.97, 0.97];
/** Radio fijo del trazo de la línea central. El tubo de antes seguía el
 *  calibre del vaso y lo llenaba entero: un eje se lee como una línea, y
 *  dentro de la pared translúcida se ve por dónde va sin taparla. */
const CENTERLINE_RADIUS_MM = 0.3;
/** Cuello, ápice y borde marcados: puntos de referencia, más pequeños que el
 *  marcador por defecto para no tapar el relieve que se está midiendo. */
const NECK_MARK_SCALE = 0.6;
const SOURCE_COLOR: Vector3 = [0.25, 0.73, 0.31];     // green — picked source endpoint
const TARGET_COLOR: Vector3 = [0.97, 0.32, 0.29];     // red — picked target endpoint
/** Ángulo de bifurcación: las hijas marcadas y las dos líneas madre → hija. */
const BIF_HIJA_COLOR: Vector3 = [0.75, 0.45, 1.0];
const BIF_LINEA_1_COLOR: Vector3 = [0.3, 0.95, 0.45];
const BIF_LINEA_2_COLOR: Vector3 = [0.85, 0.45, 1.0];
const BIF_LINEA_MM = 0.15;
/** El marcador del final de la línea central, algo menor que los de marcar. */
const FIN_LINEA_SCALE = 0.8;
const STENT_SAC_COLOR: Vector3 = [0.98, 0.75, 0.14];  // ámbar — el saco del stent en tres clics (P10)
const PENDING_COLOR: Vector3 = [0.98, 0.55, 0.10];    // orange — borrador de anotación (DRAFT_HEX en los cortes)
/** La anotación seleccionada, más gruesa en el 3D (en los cortes, trazo 3). */
const ANNOTATION_SELECTED_SCALE = 1.6;
const SCISSORS_COLOR: Vector3 = [1.00, 0.75, 0.10];    // amber — el anillo de la tijera
const DOOMED_COLOR: Vector3 = [1.00, 0.25, 0.25];      // rojo — lo que se llevaría el corte
const CROP_CENTER_COLOR: Vector3 = [0.98, 0.60, 0.20]; // orange — crop ROI centre
const LESION_MARK_COLOR: Vector3 = [0.95, 0.25, 0.55]; // magenta — lesión marcada a mano
const TRAJ_ENTRY_COLOR: Vector3 = [0.40, 0.80, 1.00];  // sky blue — approach entry
const TRAJ_TARGET_COLOR: Vector3 = [0.97, 0.32, 0.29]; // red — approach target
/** El radio del corredor de trabajo que mide el backend (`DEFAULT_CORRIDOR_RADIUS_MM`). */
const CORRIDOR_RADIUS_MM = 5;
const MO_NECK_COLOR: Vector3 = [0.20, 0.75, 1.00];     // sky blue — neck ring/marker
const MO_DOME_COLOR: Vector3 = [1.00, 0.55, 0.10];     // orange — dome-height line/apex
const MO_MAXD_COLOR: Vector3 = [0.85, 0.20, 0.20];     // red — max-diameter span

/** Backend risk colours (#ef4444 / #eab308 / #22c55e) as vtk.js 0–1 triples, so
 *  a marker in the scene is the same colour as its row in the list. */
const PERFORATOR_COLOR: Record<number, Vector3> = {
  1: [0.937, 0.267, 0.267],   // alto
  2: [0.918, 0.702, 0.031],   // medio
  3: [0.133, 0.773, 0.369],   // bajo
};
/** Perforator markers are drawn only when asked for, so they can be a size that
 *  is actually findable: nothing is competing for attention that the user did
 *  not switch on. The colour carries the severity, never the size. */
const PERFORATOR_SCALE = 1.8;
/** Opacidad en el 3D de las anotaciones que no están elegidas. */
const ANNOTATION_IDLE_OPACITY = 0.45;
const PERFORATOR_SCALE_MANY = 0.9;
/** Tope del desplazamiento de un plano por gesto desde su asa (mm): con el eje
 *  casi paralelo al rayo, `screenToAxis` da saltos enormes por píxel. */
const PLANE_DRAG_MAX_MM = 100;

/* Small 3-vector helpers for the morphometric overlay geometry. */
type V3 = [number, number, number];
const vadd = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const vsub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vscale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const vcross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vnorm = (a: V3): V3 => { const m = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / m, a[1] / m, a[2] / m]; };
function perpBasis(axis: V3): [V3, V3] {
  const ref: V3 = Math.abs(axis[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1];
  const u = vnorm(vcross(axis, ref));
  const v = vnorm(vcross(axis, u));
  return [u, v];
}

/* Canal de la cámara del 3D hacia la cinta de rumbo. MeshView avisa en cada
   cambio de cámara (60 veces por segundo al rotar): si el aviso fuera estado
   de ViewerWorkspace, cada fotograma rehacería el visor entero. Así solo se
   repinta SceneHeading. Guarda el último valor porque el primer aviso llega
   al montar la escena, quizá antes de que la cinta se suscriba. */
interface CameraFeed {
  last: { dir: Vec3; up: Vec3 } | null;
  listener: ((cam: { dir: Vec3; up: Vec3 }) => void) | null;
}

function SceneHeading({ feed, orientation, tl, tr }: { feed: RefObject<CameraFeed>; orientation: Orientation; tl: string[]; tr: string[] }) {
  const [cam, setCam] = useState(feed.current.last);
  useEffect(() => {
    const f = feed.current;
    f.listener = setCam;
    setCam(f.last);
    return () => { f.listener = null; };
  }, [feed]);
  if (!cam) return null;
  const h = cameraHeading(cam.dir, cam.up, orientation);
  // Va a la derecha de las lecturas de las esquinas, o no se pinta si no cabe.
  return <HudHeadingSlot tl={tl} tr={tr} azimuthDeg={h.azimuthDeg} elevationDeg={h.elevationDeg} known={h.known} />;
}

/* Placeholder shown while the lazy vtk.js chunk is being fetched. */
function ViewerLoading({ label }: { label: string }) {
  return (
    <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "var(--viewer-bg)" }}>
      <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: ".08em", textTransform: "uppercase", color: "var(--hud-text-dim)" }}>{label}</div>
    </div>
  );
}

export function ViewerWorkspace({ step }: { step: string }) {
  const {
    sessionId, segmentation, allCandidates, selectedCandidate, series, deviceMeshes, stentMap,
    candidates, rejectedCandidates, showRejectedIn3d, setSelectedCandidate, iaDeteccion,
    centerlineMesh, pickMode, clSource, clTarget, setPickMode, setClSource, setClTarget,
    stentSac, setStentSac,
    neckOrigin, neckDome, setNeckOrigin, setNeckDome, neckRim, setNeckRim,
    bifPuntos, setBifPunto, bifResultado, control, setControl, propio,
    scissorsPoints, setScissorsPoints, scissorsPreview,
    annotations, setAnnotations, annotationDraft, setAnnotationDraft, selectedAnnotation, setSelectedAnnotation, setNoteFocusRequest, previewBand, previewMeshUrl,
    cropCenter, setCropCenter, setErasePick, lesionMark, setLesionMark, followup,
    cropRadius, cropInvert, boxCut,
    trajEntry, trajTarget, setTrajEntry, setTrajTarget, sacFrame, puerto, puertoEstado, setPuerto, avisarModeloPuertoEnEscena, tumor, luz: luzDelAlmacen, encenderLuz,
    morphometry, morphoOverlay, setMorphoOverlay, setCaptureViewport, perforators, visiblePerforators, perforatorZones,
    clipRehearsal, registerClipParts, clipField, showClipField, setShowClipField,
    mprWl, setMprWl, takeRestoredWl,
    viewerLayout, setViewerLayout, syncViews, setSyncViews, orientationManual, setOrientationManual,
    setCenterOnLesion, setVerPorElEje, vistaTubo, setVistaTubo, setPuedeVerPorElTubo, profundidadPuerto, registerSceneFramer, volumeVersion, mipPlane: storeMipPlane, setMipPlane,
    volumeMode, volumePreset, setVolumePreset, freePlane, setFreePlane, clipMode, cutFaceVisible, volumeWindows,
    slices3dMeshVisible, setSlices3dMeshVisible, cine, setCine, focusedPane, setFocusedPane,
    imagingStudyId, setCaptureCase, setViewerRecording, setCaseVideo, aneurysmSite, comparacion, setComparacion,
    placedClips, setPlacedClips, plannedClips, fieldClips, fieldMeshOnScreen, setFieldMeshShown, setFieldMeshUrl, clipsTabActive, selectedClipKey, clipGizmoKey,
    centerline, obliqueWalk, setObliqueWalk, setVolumeReady, recorridoVaso, setRecorridoVaso, caseLabel, segmentando,
    pickMiss, setPickMiss,
  } = usePlanning();
  const { mprVoxel, setMprVoxel, focusPoint, setFocusMm } = useCursor();
  // El recorrido VASO necesita los puntos aunque el panel de la línea central no se abra.
  const lineaSinPuntos = useCenterlineTrack();

  // Cuánto HUD se ve (completo · esencial · limpio, tecla H): preferencia del
  // profesional, en su navegador; la rejilla lo publica como `data-hud` y lo
  // aplica hud.css. La ref la lee el estado del visor, que se publica una vez
  // y no puede depender del render.
  const [hudLevel, setHudLevel] = useStoredChoice(PREF_HUD_LEVEL, HUD_LEVELS, "completo", readHudLevel);
  const tactil = useMediaQuery(MQ_TACTIL);
  const hudLevelRef = useRef(hudLevel);
  hudLevelRef.current = hudLevel;
  // Los planos de corte en el 3D van solo con PLANOS, en cualquier nivel del
  // HUD: son geometría de la escena que se quiere ver o no, no HUD. Es una
  // preferencia de quien mira, no del caso.
  const [planesHidden, setPlanesHidden] = useStoredFlag(PREF_PLANES_HIDDEN, true);
  const planesHiddenRef = useRef(planesHidden);
  planesHiddenRef.current = planesHidden;
  // El modo y el preajuste de la vista VOLUMEN viajan con la captura y la
  // grabación; por ref, como el resto, para no rehacer lo ya publicado.
  const volumeModeRef = useRef(volumeMode);
  volumeModeRef.current = volumeMode;
  const volumePresetRef = useRef(volumePreset);
  volumePresetRef.current = volumePreset;
  // El plano libre, el modo de recorte, la cara de corte y la ventana del
  // preajuste activo: sin ellos una captura de un recorte libre no se podría
  // reproducir. Por ref, igual que los anteriores.
  const freePlaneRef = useRef(freePlane);
  freePlaneRef.current = freePlane;
  const clipModeRef = useRef(clipMode);
  clipModeRef.current = clipMode;
  const cutFaceVisibleRef = useRef(cutFaceVisible);
  cutFaceVisibleRef.current = cutFaceVisible;
  const slices3dMeshVisibleRef = useRef(slices3dMeshVisible);
  slices3dMeshVisibleRef.current = slices3dMeshVisible;
  const volumeWindowRef = useRef(volumeWindows[volumePreset] ?? null);
  volumeWindowRef.current = volumeWindows[volumePreset] ?? null;
  // El cine en marcha viaja con la captura y lo leen sus atajos sin depender
  // del render.
  const cineRef = useRef(cine);
  cineRef.current = cine;

  // UNI-175: las capas escondidas con «Capas» (cabecera). Solo cambian lo que
  // se ve: ni la medida, ni el plan, ni el informe. Viven aquí y no se guardan.
  const [capasOcultas, setCapasOcultas] = useState<Set<Capa>>(() => new Set());
  // El vídeo del caso (videoCaso.ts): mientras dura, la escena lleva SUS capas
  // (videoCapas.ts) y qué se ve de ellas cambia escena a escena.
  const [video, setVideo] = useState<{ capas: EntradaCapasVideo; visibles: FotogramaVideo["visibles"]; sacoDeformado: SacoDeformado | null } | null>(null);
  const enVideo = video !== null;
  const ver = useCallback((c: Capa) => !capasOcultas.has(c), [capasOcultas]);
  const onCapaChange = useCallback((c: Capa, visible: boolean) => {
    // «Medidas» es la casilla de Morfometría: la misma, no otra.
    if (c === "medidas") setMorphoOverlay(visible);
    else setCapasOcultas((o) => conCapa(o, c, visible));
  }, [setMorphoOverlay]);

  // 3D morphometric overlay: neck ring + dome-height & max-diameter spans + apex.
  const overlay = useMemo<{ markers: MeshMarker[]; lines: MeshLine[]; dial: { center: V3; axis: V3; radius: number } } | null>(() => {
    // La casilla de Morfometría (o «Medidas» en Capas). Con UNI-175 se puede
    // encender en cualquier paso con morfometría: al presentar, las medidas se
    // enseñan sobre la escena de Dispositivos, no solo en su paso.
    if (!morphoOverlay || !morphometry) return null;
    const c = morphometry.centroid;
    const ax = morphometry.principal_axis;
    if (!c || !ax || ax.length !== 3) return null;
    const centroid: V3 = [c.x, c.y, c.z];
    const dome = morphometry.dome_height_mm || 0;
    const neckR = (morphometry.neck_mm || 0) / 2;
    const maxR = (morphometry.max_diameter_mm || 0) / 2;

    // Draw the plane that ACTUALLY measured the neck. This used to rebuild a
    // ring from the PCA axis at centroid − axis·(dome/2), which coincides with
    // the real plane only when the neck happens to be perpendicular to that
    // axis — i.e. exactly the case the rim fit exists to handle differently.
    // On an oblique neck the ring drawn was not the plane in use, so the user
    // was aiming with a sight that was not attached to the barrel.
    const po = morphometry.plane_origin;
    const pn = morphometry.plane_normal;
    const fitted = !!po && !!pn;
    const axis = fitted
      ? vnorm([pn!.x, pn!.y, pn!.z] as V3)
      : vnorm([ax[0], ax[1], ax[2]] as V3);
    const neckC: V3 = fitted
      ? [po!.x, po!.y, po!.z]
      : vsub(centroid, vscale(axis, dome / 2));
    const apex = vadd(neckC, vscale(axis, dome));
    const [u, v] = perpBasis(axis);

    const markers: MeshMarker[] = [
      { pos: neckC, color: MO_NECK_COLOR, scale: NECK_MARK_SCALE },
      { pos: apex, color: MO_DOME_COLOR, scale: NECK_MARK_SCALE },
    ];
    const lines: MeshLine[] = [
      { a: neckC, b: apex, color: MO_DOME_COLOR },                                   // dome height
      { a: vsub(centroid, vscale(u, maxR)), b: vadd(centroid, vscale(u, maxR)), color: MO_MAXD_COLOR }, // max Ø
    ];
    // Neck ring approximated by N segments in the plane perpendicular to the axis.
    if (neckR > 0.05) {
      const N = 28;
      const ring: V3[] = [];
      for (let k = 0; k < N; k++) {
        const t = (2 * Math.PI * k) / N;
        ring.push(vadd(neckC, vadd(vscale(u, neckR * Math.cos(t)), vscale(v, neckR * Math.sin(t)))));
      }
      for (let k = 0; k < N; k++) lines.push({ a: ring[k], b: ring[(k + 1) % N], color: MO_NECK_COLOR });
    }
    // Dial de medida: centrado en el centroide, radio del Ø máximo + 1 mm.
    return { markers, lines, dial: { center: centroid, axis, radius: maxR + 1 } };
  }, [morphoOverlay, morphometry]);
  // mesh_url carries a generation token (?v=…) from the backend, so it changes
  // on every re-segmentation and vtk.js refetches instead of serving the cache.
  const meshUrl = segmentation?.mesh_url ?? null;
  // During threshold tuning (segment step, no final mesh yet) show the coarse 3D
  // preview mesh forming in near-real-time, like the desktop app.
  // Con un tumor cargado y sin vasos segmentados (un glioma en RM) no: en una
  // T1 lo que más brilla es el cuero cabelludo, y la vista previa del umbral de
  // vasos saca la cabeza entera a escalones y tapa el tumor.
  const segPreview = step === "segment" && !meshUrl && !!previewMeshUrl && pickMode === null && !tumor;
  const displayMeshUrl = meshUrl ?? (segPreview ? previewMeshUrl : null);
  // Fall back to the MPR slices (with the tinted band) only while there is NO
  // mesh yet (initial threshold tuning) and no 3D coarse preview — and never
  // during a 3D pick. Once a mesh exists (segmented or grown) the main view shows
  // it; the tint stays on the bottom MPR strip for further tuning.
  const previewActive = !!previewBand && step === "segment" && pickMode === null && !segPreview && !meshUrl && !tumor;
  // Step 1 (DICOM upload) always shows the volume preview (axial MPR + strip),
  // even after a mesh has been segmented — so navigating back to it from a later
  // step shows the study's DICOM views, not the leftover 3D mesh.
  // Un glioma en RM puede no tener vasos segmentados: el tumor marcado basta
  // para que haya escena 3D (routers/tumor.py).
  const meshVisible = (!!displayMeshUrl || !!tumor) && step !== "upload" && !previewActive;
  // Mapa de calibre (CALIBRE en la cabecera): el árbol pintado según el Ø
  // local. Solo sobre la malla segmentada, no sobre la vista previa del umbral
  // ni mientras se segmenta (el barrido de la malla nueva va con su URL).
  const [showCalibre, setShowCalibre] = useState(false);
  // Las dos luces del retractor sobre el tumor (tumorCapas.ts). Solo con tumor.
  // Vive en el almacén: el panel del puerto la enciende en la simulación.
  const luz = tumor ? luzDelAlmacen : 0;
  const luzAzul = luz >= 0.5;
  const hayCalibre = !!meshUrl && displayMeshUrl === meshUrl && !segmentando;
  const calibreOn = showCalibre && hayCalibre;
  const vesselUrl = displayMeshUrl && calibreOn ? conCalibre(displayMeshUrl) : displayMeshUrl;
  const [calibreDe, setCalibreDe] = useState<{ url: string; estado: EstadoCalibre } | null>(null);
  useEffect(() => {
    if (!calibreOn || !meshUrl) return;
    let vivo = true;
    void pedirCalibre(meshUrl).then((r) => {
      if (vivo) setCalibreDe({ url: meshUrl, estado: r ? { estado: "listo", resumen: r } : { estado: "error" } });
    });
    return () => { vivo = false; };
  }, [calibreOn, meshUrl]);
  const estadoCalibre: EstadoCalibre = calibreDe?.url === meshUrl ? calibreDe.estado : { estado: "cargando" };
  // Red de vasos (RED en la cabecera): el eje de cada vaso del árbol y sus
  // bifurcaciones, encima del árbol translúcido. Mismas condiciones que CALIBRE.
  const [showRed, setShowRed] = useState(false);
  // Encender o apagar CALIBRE o RED rehace la escena (cambia la URL de una
  // capa) y, fuera de Dispositivos, la escena se reencuadraba: el zoom sobre
  // el saco se perdía al pedir el mapa. Hasta el siguiente cambio de paso o
  // de marcado, la cámara se queda donde está.
  const [camaraPorMapa, setCamaraPorMapa] = useState(false);
  const [mapaVisto, setMapaVisto] = useState({ step, pickMode });
  if (mapaVisto.step !== step || mapaVisto.pickMode !== pickMode) {
    setMapaVisto({ step, pickMode });
    setCamaraPorMapa(false);
  }
  const conmutarCalibre = useCallback((on: boolean) => { setCamaraPorMapa(true); setShowCalibre(on); }, []);
  const conmutarRed = useCallback((on: boolean) => { setCamaraPorMapa(true); setShowRed(on); }, []);
  const redOn = showRed && hayCalibre;
  const [redDe, setRedDe] = useState<{ url: string; estado: EstadoRed } | null>(null);
  useEffect(() => {
    if (!redOn || !meshUrl) return;
    let vivo = true;
    void pedirRed(meshUrl).then((r) => {
      if (vivo) setRedDe({ url: meshUrl, estado: r ? { estado: "listo", resumen: r } : { estado: "error" } });
    });
    return () => { vivo = false; };
  }, [redOn, meshUrl]);
  const estadoRed: EstadoRed = redDe?.url === meshUrl ? redDe.estado : { estado: "cargando" };
  const redUrl = redOn && estadoRed.estado === "listo" ? estadoRed.resumen.url : null;
  const candidate = allCandidates[selectedCandidate];
  // Los sitios de la IA de la detección; sin resultado, siempre la misma lista vacía.
  const deIa = candidatosIa(iaDeteccion);
  const leyendaIa = step === "detect" && deIa.length > 0;

  // What the markers should be sized against. The candidate's own diameter is
  // the honest reference — the neck, the apex and the seeds are all placed on
  // or around it — and morphometry refines it once measured.
  const referenceDiameterMm =
    morphometry?.max_diameter_mm || candidate?.max_diameter_mm || null;
  // Frame + highlight the selected candidate during detection and morphometry,
  // so it's obvious where the aneurysm is (and where to place the neck plane).
  const focusUrl =
    (step === "detect" || step === "morpho") && candidate?.dome_mesh_url
      ? candidate.dome_mesh_url
      : undefined;
  const { meta, forSession: metaFor, error: metaError, retry: retryMeta } = useVolumeMeta(sessionId, volumeVersion);
  // «Cabeza» (deslizador de Capas): la piel y el cráneo de la TC alrededor de
  // los vasos. Como las capas ocultas, es del visor y no se guarda; se olvida
  // con la sesión o el volumen, que es de quien son las mallas (useCabeza).
  // Dentro de la vista por el tubo y para la foto del informe (`captureScene`,
  // que pone `fotoInforme`: el modo foto del visor) van a opacidad 0, sin salir
  // de la escena.
  const cabeza = useCabeza(sessionId, volumeVersion, meta?.modality);
  const [fotoInforme, setFotoInforme] = useState(false);
  const capasDeCabeza = useMemo(() => capasCabeza(cabeza.superficies, cabeza.t, vistaTubo || fotoInforme), [cabeza.superficies, cabeza.t, vistaTubo, fotoInforme]);
  // Para la foto del informe cuenta el deslizador, no lo que se ve en ese
  // instante: dentro de la vista por el tubo la cabeza está oculta y vuelve en
  // cuanto se sale, y la foto sale de ella.
  const cabezaPedida = useRef(false);
  cabezaPedida.current = cabeza.t < 1;
  // Un tumor en RM sin vasos: la cabeza translúcida es el único contexto, así
  // que al cargarlo se pone a la vista una vez (luego manda el deslizador).
  const cabezaDelTumor = useRef<string | null>(null);
  const urlTumor = tumor?.tumor_mesh_url ?? null;
  useEffect(() => {
    if (!urlTumor) { cabezaDelTumor.current = null; return; }
    if (cabezaDelTumor.current === urlTumor || !esRm(meta?.modality) || !cabeza.disponible || !meshVisible || meshUrl) return;
    cabezaDelTumor.current = urlTumor;
    if (cabeza.t >= 1) cabeza.setT(0);
  }, [urlTumor, meta?.modality, cabeza, meshVisible, meshUrl]);
  // Lo mismo con la pieza del modelo del puerto: la que hay en la escena, se
  // pinte o no. La pone la sección del modelo, más abajo.
  const piezaEnEscena = useRef(false);
  const fotosEnCurso = useRef(0);
  const vistaTuboAhora = useRef(vistaTubo);
  vistaTuboAhora.current = vistaTubo;
  // Cómo se sale del tubo para la foto; lo pone la sección de la vista por el tubo.
  const salirDelTuboYa = useRef<() => void>(() => undefined);
  // Lo que pinta el deslizador. Sin malla no hay escena 3D donde verlas: moverlo
  // haría calcular al servidor para no enseñar nada.
  const estadoCabeza: EstadoCabeza = cabeza.disponible && !meshVisible
    ? { t: 1, disponible: false, motivo: "Hace falta la escena 3D (la malla de vasos o el tumor): la piel y el cráneo se ven alrededor", calculando: false, aviso: "" }
    : {
        t: cabeza.t, disponible: cabeza.disponible, motivo: cabeza.motivo, calculando: cabeza.calculando,
        aviso: cabeza.aviso || (vistaTubo && cabeza.t < 1 ? "No se pintan dentro de la vista por el tubo: vuelven al salir" : ""),
      };
  // Banda de vasos del volumen: una para los preajustes de los cortes y, en
  // VOLUMEN, para «VASOS» (Tarea 2) — spec §3.1.
  const vesselBand = useVesselBand(sessionId, segmentation, volumeVersion);
  // Un solo volumen en el navegador para las cinco celdas: las laterales y
  // la principal leen el mismo vtkImageData, así que no se descarga dos veces ni
  // pueden enseñar niveles distintos. Sin WebGL2 ni se pide.
  const clientVol = useClientVolume(hasWebGL2() ? sessionId : null, meta, mprVoxel.z);
  const legacy = !hasWebGL2() || !clientVol.image;
  // La orientación fijada a mano vive en el estado de sesión y vuelve con la
  // meta al reanudarla: se siembra una vez por sesión, con la meta de ESA
  // sesión, y nunca pisa la que el usuario acaba de fijar en ella. Al sembrar
  // se pone también el null de una sesión que no tiene ninguna: el store puede
  // traer todavía la del estudio anterior.
  const [seededFor, setSeededFor] = useState<string | null>(null);
  useEffect(() => {
    if (!shouldSeed(seededFor, sessionId, metaFor)) return;
    setSeededFor(sessionId);
    setOrientationManual(manualFromMeta(meta?.orientation_manual));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meta, metaFor, sessionId]);
  // Hasta sembrar, lo del store puede ser de otra sesión: no se usa.
  const manualForSession = seededFor === sessionId ? orientationManual : null;
  // Memoizado, y no un literal por render: esto viaja como prop a los cinco
  // visores y como dependencia de `capturarVisor`. Siendo nuevo cada vez,
  // `capturarVisor` también lo era, el efecto que lo publica en el store corría
  // en CADA render, y `setCaptureCase` volvía a renderizar el árbol entero:
  // ~1000 vueltas por segundo con el visor montado. React Router despacha sus
  // navegaciones con `startTransition`, así que con el hilo ocupado la URL
  // cambiaba y la vista no —«me salgo del pipeline y no se ve la otra
  // pantalla hasta refrescar»—. El bucle no se notaba de otra forma.
  const orientation: Orientation = useMemo(
    () => ({ direction: meta?.direction ?? null, manual: manualForSession }),
    [meta?.direction, manualForSession],
  );
  const [orientationOpen, setOrientationOpen] = useState(false);
  const cameraFeed = useRef<CameraFeed>({ last: null, listener: null });
  const onCameraChange = useCallback((dir: Vec3, up: Vec3) => {
    const cam = { dir: [...dir] as Vec3, up: [...up] as Vec3 };
    cameraFeed.current.last = cam;
    cameraFeed.current.listener?.(cam);
  }, []);
  // El aviso va una sola vez, en la banda: entero si cabe, si no un ⚠ que
  // lo despliega (ViewerHeader). Ya no hay forma corta en la banda.
  const levelNote = levelNoteFor(clientVol.level, clientVol.stride, clientVol.error);
  const [nz, ny, nx] = meta?.shape ?? [1, 1, 1];
  // Al llegar un volumen nuevo: crosshair al centro y la ventana del estudio
  // (lo que hacía MprStrip, que ya no existe). Si la sesión se acaba de
  // reanudar con una ventana guardada, esa: la meta llega después de reanudar
  // y pisaba la ventana restaurada con la del DICOM (F1-248).
  useEffect(() => {
    if (meta) {
      setMprVoxel({ x: Math.floor(nx / 2), y: Math.floor(ny / 2), z: Math.floor(nz / 2) });
      setMprWl(takeRestoredWl() ?? { wc: meta.wc, ww: meta.ww });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meta, nx, ny, nz]);
  // F1-130: «Continuar a segmentación» espera a que el volumen esté aquí. La
  // meta solo se entrega para la sesión y la versión vigentes, así que otra
  // serie la vuelve null y el botón se apaga hasta que llega la suya.
  useEffect(() => { setVolumeReady(!!meta); }, [meta, setVolumeReady]);
  // La ventana viaja con la sesión: al soltar un arrastre de W/L, con rebote.
  usePersistWindow(sessionId, mprWl, meta ? { wc: meta.wc, ww: meta.ww } : null, api.putWindow);
  // El plano libre pasa por el punto compartido más su desplazamiento: un clic
  // en un corte mueve ese punto y podía dejar el plano fuera del volumen (el
  // oblicuo en negro, el recorte LIBRE en todo o nada). Se reacota aquí, en un
  // solo sitio; el plano se lee por ref para que solo lo disparen el punto y
  // la meta, no cada escritura del propio plano (que ya se acota al escribirse).
  useEffect(() => {
    if (!meta) return;
    const fp = freePlaneRef.current;
    const c = clampOffsetToBox(fp, mprVoxel, meta);
    if (c.offsetMm !== fp.offsetMm) setFreePlane(c);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mprVoxel, meta]);
  // «default» es la escena de malla (3D, o el corte axial sin malla);
  // «slices3d», la misma escena con los tres cortes en su sitio y la malla
  // translúcida; «oblique», el corte oblicuo.
  const [viewMode, setViewMode] = useState<"default" | "slices3d" | "oblique">("default");
  // Cortes 3D es la escena de malla con algo más: todo lo que vale para el 3D
  // (captura, manipulador del clip, asas, cámara) vale igual para él.
  const meshScene = viewMode === "default" || viewMode === "slices3d";
  // Camera controller published by MeshView while its scene is on screen.
  const [camera, setCamera] = useState<CameraController | null>(null);
  // Las cámaras de escenas montadas en Dispositivos, donde MeshView conserva la
  // cámara al rehacer la escena (ver el efecto del foco, más abajo).
  const stepRef = useRef(step);
  stepRef.current = step;
  const devicesCameras = useRef(new WeakSet<CameraController>());
  // MeshView publica la cámara cuando la escena ya cargó: el vídeo del caso
  // espera aquí a su escena (y a la de vuelta, al salir), y al salir de la
  // comparación aquí se repone la cámara de trabajo en la escena nueva.
  const alEscenaLista = useRef<((c: CameraController) => void) | null>(null);
  const registerCamera = useCallback((c: CameraController | null) => {
    if (c && stepRef.current === "devices") devicesCameras.current.add(c);
    setCamera(c);
    if (c) {
      const f = alEscenaLista.current;
      alEscenaLista.current = null;
      f?.(c);
    }
  }, []);

  // Captura del 3D para el informe. MeshView registra aquí la suya (cuando
  // la escena ya está en pantalla); al store va una envoltura que, si la
  // escena ocupa un hueco lateral, la sube al principal para capturarla a tamaño
  // completo y luego deja la distribución como estaba (captureWithLayout.ts).
  const meshCapture = useRef<CaptureFn | null>(null);
  // Captura del VISOR ENTERO, la que guarda el profesional en el caso: cada
  // panel publica la suya aquí y el compositor las junta donde están. La del
  // informe (meshCapture) es otra cosa: una sola escena a tamaño completo.
  const paneCaptures = useRef<Map<PaneId, CaptureFn | null>>(new Map());
  const regPane = (id: PaneId) => (fn: CaptureFn | null) => { paneCaptures.current.set(id, fn); };
  // El reencuadre de cada celda (tecla C), publicado igual que la captura: el
  // visor no tiene la cámara de los cortes, del VOLUMEN ni del oblicuo.
  const paneFits = useRef<Map<PaneId, (() => void) | null>>(new Map());
  const regFit = (id: PaneId) => (fn: (() => void) | null) => { paneFits.current.set(id, fn); };
  const viewerRef = useRef<HTMLDivElement>(null);
  // El nodo de cada celda de la rejilla, por vista: la captura compuesta lee
  // de aquí dónde está cada una en pantalla.
  const cellEls = useRef<Partial<Record<PaneId, HTMLDivElement | null>>>({});
  const registerCell = useCallback((id: PaneId, el: HTMLDivElement | null) => { cellEls.current[id] = el; }, []);
  const gridHostRef = useRef<HTMLDivElement | null>(null);
  const registerMeshCapture = useCallback((fn: CaptureFn | null) => { meshCapture.current = fn; }, []);
  // La envoltura es estable: lee la distribución y su setter por refs.
  const layoutRef = useRef<ViewerLayout>(viewerLayout);
  layoutRef.current = viewerLayout;
  const setLayoutRef = useRef(setViewerLayout);
  setLayoutRef.current = setViewerLayout;
  const captureScene = useCallback((): Promise<string | null> => {
    const before = layoutRef.current;
    // Dos fotogramas, no uno: el ResizeObserver que redimensiona el lienzo
    // de vtk.js se entrega DESPUÉS de los requestAnimationFrame del mismo
    // fotograma. En el primero se recoloca y redimensiona; en el segundo ya
    // se puede leer a tamaño completo.
    const dosFotogramas = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    // La rejilla no remonta la escena al subirla: la captura que ya tenía
    // registrada sigue valiendo; solo hay que dejar que el lienzo tome el
    // tamaño del hueco grande antes de leerlo.
    const enGrande = () => captureWithLayout({
      sceneIsMain: () => layoutRef.current.main === "scene",
      current: () => meshCapture.current,
      // flushSync: la celda tiene que estar ya en el hueco grande cuando
      // empiece a contar el fotograma, no cuando React encuentre turno.
      promote: () => flushSync(() => setLayoutRef.current(promote(before, "scene"))),
      restore: () => setLayoutRef.current(before),
      nextFrame: dosFotogramas,
    });
    // Esta captura es la foto del informe, y la piel y el cráneo no entran en
    // el informe: son contexto, y la piel es la cara del paciente. Se apagan
    // para la foto y vuelven después (las capturas y grabaciones de la barra
    // superior van por otro camino y sí las llevan). Con el mismo modo, la
    // pieza del modelo del puerto deja su sitio al cilindro translúcido: casi
    // opaca, taparía la lesión que queda junto a la boca. Tampoco se toma desde
    // dentro del tubo: se sale antes. Qué se hace y en qué orden lo lleva
    // `fotoSinContexto`, con su prueba; aquí van las piezas.
    return fotoSinContexto({
      cabezaPedida: () => cabezaPedida.current,
      piezaDelPuerto: () => piezaEnEscena.current,
      modoFoto: () => {
        // La cuenta: dos fotos seguidas (informe corto y completo) no se
        // devuelven la escena la una a la otra a mitad.
        fotosEnCurso.current += 1;
        if (fotosEnCurso.current === 1) flushSync(() => setFotoInforme(true));
        return () => {
          fotosEnCurso.current -= 1;
          if (fotosEnCurso.current === 0) setFotoInforme(false);
        };
      },
      enTubo: () => vistaTuboAhora.current,
      salirDelTubo: () => salirDelTuboYa.current(),
      nextFrame: dosFotogramas,
    }, enGrande);
  }, []);
  const sceneHasMesh = meshScene && meshVisible;
  useEffect(() => {
    setCaptureViewport(sceneHasMesh ? captureScene : null);
  }, [sceneHasMesh, captureScene, setCaptureViewport]);
  useEffect(() => () => setCaptureViewport(null), [setCaptureViewport]);

  // ── Guardar lo que se está viendo ─────────────────────────────────────── #
  //
  // El BOTÓN no está aquí: está en el topbar, al lado de «Guardar progreso».
  // Estuvo en el HUD y nadie lo encontraba —con el color y el cuerpo de los
  // rótulos de instrumento parecía el título del panel, no algo que pulsar—,
  // y además el HUD solo se ve cuando ya estás mirando el visor. Aquí queda
  // lo que solo el visor sabe hacer: componer sus cinco paneles.
  //
  // Cada panel es una ventana de vtk.js distinta, así que la imagen se compone
  // de las cinco capturas colocadas donde están en pantalla, más el HUD leído
  // del propio DOM: así la imagen dice exactamente lo que decía el visor y no
  // hay una segunda fuente que se separe de la primera.
  //
  // La imagen se adjunta al ESTUDIO DE IMAGEN, que es de donde salió la malla.
  // Sin estudio archivado no hay dónde colgarla y el botón lo dice: no se
  // guarda en la carpeta de la sesión, que se purga a las 24 h.
  // El estado que acompaña a una captura o a una grabación.
  const levelNoteRef = useRef(levelNote);
  levelNoteRef.current = levelNote;
  const placedClipsRef = useRef(placedClips);
  placedClipsRef.current = placedClips;
  const selectedClipKeyRef = useRef(selectedClipKey);
  selectedClipKeyRef.current = selectedClipKey;
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const estadoVisor = useCallback((root: HTMLElement): Record<string, unknown> => ({
    layout: layoutRef.current,
    hud_level: hudLevelRef.current,
    planes_hidden: planesHiddenRef.current,
    // El panel del paso es de Workspace; lo publica en su contenedor.
    panel_collapsed: document.querySelector("[data-panel-collapsed]")?.getAttribute("data-panel-collapsed") === "true",
    volume_mode: volumeModeRef.current,
    volume_preset: volumePresetRef.current,
    free_plane: {
      azimuth_deg: freePlaneRef.current.azimuthDeg,
      elevation_deg: freePlaneRef.current.elevationDeg,
      offset_mm: freePlaneRef.current.offsetMm,
    },
    clip_mode: clipModeRef.current,
    cut_face_visible: cutFaceVisibleRef.current,
    volume_window: volumeWindowRef.current,
    heading: readHeading(root) ?? null,
    level_note: levelNote ?? null,
    view_mode: viewMode,
    // Lo que se dibuja, no el conmutador: sin malla la escena es el corte axial
    // (MPR), aunque `viewMode` se quedara en slices3d de antes.
    scene_mode: viewMode === "oblique" ? "oblique" : !meshVisible ? "slice" : viewMode === "slices3d" ? "slices3d" : "mesh",
    slices3d_mesh_visible: slices3dMeshVisibleRef.current,
    cine: cineRef.current ? { pane: cineRef.current.pane, fps: cineRef.current.fps } : null,
    candidate_index: selectedCandidate,
    candidate_id: allCandidates[selectedCandidate]?.id ?? null,
    neck_mm: morphometry?.neck_mm ?? null,
    max_diameter_mm: morphometry?.max_diameter_mm ?? null,
    window: mprWl ?? null,
    orientation_known: effectiveDirection(orientation).known,
    // La pose de cada clip tal y como está en la lista (también a mitad de un
    // arrastre), y cuál maneja el asa: lo que la captura enseña, por escrito.
    placed_clips: placedClipsRef.current.map((c) => ({
      key: c.key, clip_id: c.clip_id, name: c.name, position: c.position,
      rotation_deg: c.rotation_deg, azimuth_deg: c.azimuthDeg, elevation_deg: c.elevationDeg,
    })),
    selected_clip: (placedClipsRef.current.find((c) => c.key === selectedClipKeyRef.current) ?? placedClipsRef.current.at(-1))?.key ?? null,
    // Cuántas anotaciones podían salir en la imagen (las ocultas no se pintan).
    annotations_visible: annotationsRef.current.filter((a) => a.visible).length,
  }), [levelNote, viewMode, meshVisible, selectedCandidate, allCandidates, morphometry, mprWl, orientation]);

  // Lo que se ve AHORA: cada panel visible con su sitio, su HUD y su captura.
  // Lo usan la captura (una vez) y la grabación (en cada fotograma), así que
  // una imagen y un vídeo del mismo visor no pueden diferir. Se recorre la
  // rejilla y entra cada celda que se ve donde se ve; en «sola» las laterales
  // siguen montadas, pero ocultas, y no entran.
  const leerVisor = useCallback(() => {
    const root = viewerRef.current;
    const layout = layoutRef.current;
    if (!root || !cellEls.current[layout.main]) return null;
    // El origen es la rejilla, no el visor entero: la banda de cabecera queda
    // encima y no entra en la captura (sus conmutadores no son imagen).
    const base = (gridHostRef.current ?? root).getBoundingClientRect();
    const rel = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x - base.x), y: Math.round(r.y - base.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    // La escena: la malla si la hay; si no, el corte axial que hace de escena
    // (registrado como «scene», ver `renderPane`).
    const capturaDe = (id: PaneId) => (id === "scene"
      ? meshCapture.current ?? paneCaptures.current.get("scene") ?? null
      : paneCaptures.current.get(id) ?? null);
    const panes: PaneShot[] = [];
    const anotar = (id: PaneId, el: HTMLElement) => panes.push({ id, rect: rel(el), capture: capturaDe(id), ...readPaneHud(el), shapes: readPaneShapes(el) });
    // Qué celdas se ven no depende de la orientación del visor (vertical solo
    // cambia el lado de la grande): basta `false`.
    const spec = gridFor(layout, false);
    for (const id of [layout.main, ...layout.side]) {
      const el = cellEls.current[id];
      if (el && spec.visible[id]) anotar(id, el);
    }
    const cs = getComputedStyle(root);
    const color = (nombre: string, porDefecto: string) => cs.getPropertyValue(nombre).trim() || porDefecto;
    return {
      width: Math.round(base.width),
      height: Math.round(base.height),
      panes,
      heading: readHeading(root),
      note: levelNoteRef.current ?? undefined,
      colors: { hud: color("--hud", "#cfe3f0"), dim: color("--hud-dim", "#5b6b77"), gap: color("--hud-dim", "#5b6b77") },
      fontFamily: color("--font-mono", "monospace"),
      hudLevel: hudLevelRef.current,
    };
  }, []);

  // Devuelve "saved" si quedó en el estudio y "downloaded" (con el nombre del
  // archivo, para el aviso) si solo se descargó
  // porque no hay estudio archivado. Antes, sin estudio, el botón quedaba
  // desactivado mientras «Grabar» sí descargaba su vídeo: misma situación, dos
  // respuestas. Ahora la captura también se descarga, y el topbar dice que no
  // quedó en el caso.
  const capturarVisor = useCallback(async (): Promise<DestinoCaptura> => {
    const vista = leerVisor();
    if (!vista) throw new Error("No hay visor que capturar.");
    {
      const root = viewerRef.current!;
      const { width, height } = vista;
      const png = await composeCapture({ ...vista, deps: browserDeps });
      if (!png) throw new Error("No hay ningún panel que capturar.");

      const ahora = new Date();
      if (!imagingStudyId) {
        const a = document.createElement("a");
        a.href = png;
        const archivo = captureFileName(ahora);
        a.download = archivo;
        document.body.appendChild(a);
        a.click();
        a.remove();
        return { destino: "downloaded", archivo };
      }
      await api.saveCapture({
        imaging_study_id: imagingStudyId,
        session_id: sessionId ?? "",
        step,
        label: `${STEPS.find((x) => x.key === step)?.label ?? "Captura"} · ${ahora.toLocaleString("es", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}`,
        png_b64: png,
        width, height,
        // El estado que la produjo. Sin esto, dentro de seis semanas la imagen
        // no contesta qué candidato era ni desde dónde se estaba mirando.
        state: estadoVisor(root),
      });
      return { destino: "saved" };
    }
  }, [imagingStudyId, sessionId, step, leerVisor, estadoVisor]);
  // Se publica UNA VEZ una envoltura estable que lee la versión vigente de una
  // ref. Dependiendo de `capturarVisor`, cualquier dependencia suya que naciera
  // nueva en cada render —bastó un objeto literal— volvía a llamar a
  // `setCaptureCase`, que actualiza el store y re-renderiza el árbol: un bucle
  // de ~1000 vueltas/s que dejaba sin turno a las navegaciones de React Router.
  // Así el efecto no puede repetirse aunque alguien añada mañana otra
  // dependencia sin memoizar.
  const capturarRef = useRef(capturarVisor);
  capturarRef.current = capturarVisor;
  useEffect(() => {
    setCaptureCase(() => capturarRef.current());
    return () => setCaptureCase(null);
  }, [setCaptureCase]);

  // Lo mismo para la grabación, por la misma razón: una sola publicación de
  // algo estable que lee por refs. En cada fotograma se relee el visor —si a
  // mitad se cambia de preset o se intercambian vistas, el vídeo lo refleja— y
  // cada panel se copia con `grab`, no con la captura en PNG.
  const leerVisorRef = useRef(leerVisor);
  leerVisorRef.current = leerVisor;
  const estadoVisorRef = useRef(estadoVisor);
  estadoVisorRef.current = estadoVisor;
  useEffect(() => {
    setViewerRecording({
      read: () => {
        const v = leerVisorRef.current();
        if (!v) return null;
        return { ...v, grabs: v.panes.map((p) => p.capture?.grab ?? null) };
      },
      state: () => (viewerRef.current ? estadoVisorRef.current(viewerRef.current) : {}),
    });
    return () => setViewerRecording(null);
  }, [setViewerRecording]);

  // Transient "you clicked outside the mesh" hint — without it a missed pick is
  // silent and the tool feels broken. En el store: el panel de abordaje lo
  // repite junto a «Entrada»/«Diana», donde la persona está mirando (F1-185).
  const onPickMiss = useCallback(() => {
    // Sin herramienta armada (clic para elegir candidato) fallar la malla no es un error.
    if (pickMode === null) return;
    setPickMiss(true);
    setTimeout(() => setPickMiss(false), 1800);
  }, [pickMode, setPickMiss]);
  useEffect(() => { if (!pickMode) setPickMiss(false); }, [pickMode, setPickMiss]);
  // Every placed device is drawn, each in its own colour: planning a stent after
  // a clip leaves both in the plan, and a viewer showing only the last one placed
  // hid that — the clinician saw one device while the report listed two.
  const devices = useMemo(
    () => ([
      { kind: "clips" as const, url: deviceMeshes.clips, color: DEVICE_COLOR },
      { kind: "coils" as const, url: deviceMeshes.coils, color: COIL_COLOR },
      { kind: "stent" as const, url: deviceMeshes.stent, color: STENT_COLOR },
    ]).filter((d): d is { kind: "clips" | "coils" | "stent"; url: string; color: Vector3 } =>
      // Only session files: an empty plan falls back to a bundled sample mesh.
      !!d.url && d.url.startsWith("/data/")),
    [deviceMeshes],
  );
  // También en el informe: su visor se titula «Escena final» y enseñaba el
  // árbol sin el clip, los coils ni el stent que el plan lleva.
  const hayDispositivos = (step === "devices" || step === "report") && devices.length > 0;
  // Control de las arterias: su propia escena, con los vasos atenuados y sin dispositivos.
  const controlOn = step === "devices" && !video && control.activo;
  const showDevice = hayDispositivos && ver("dispositivos") && !controlOn;
  // El mapa de calor del clip ocupa el sitio del saco: es el mismo saco,
  // pintado según el clip colocado. Los dos a la vez se pisarían.
  // Durante el ensayo de cierre manda el saco que se deforma: el campo se
  // calcula para la pose final, y pintarlo encima de la maniobra diría que el
  // clip ya apretaba mientras entraba por el corredor. Basta mirar el ensayo:
  // los fotogramas del saco viven dentro de él, y `sacFrame` se queda con su
  // último valor al salir, así que mirarlo dejaría el campo apagado para siempre.
  // Solo en Dispositivos: en el informe la escena final enseña el saco tal cual.
  // El mapa de calor es el saco pintado: lo esconde «Saco aislado», no «Dispositivos».
  const showField = step === "devices" && hayDispositivos && !!clipField && showClipField && !clipRehearsal && ver("saco") && !controlOn;

  // ── El manipulador del clip ─────────────────────────────────────────── #
  //
  // El clip elegido en la lista de Dispositivos o, si no hay ninguno, el último
  // colocado. Las ASAS, en cambio, solo las lleva el que se pidió con «Mover en
  // el 3D» (clipConAsas): puestas por defecto, un clic con arrastre para acercar
  // la cámara cogía un asa y movía o giraba el clip sin querer.
  const selectedClip = placedClips.find((c) => c.key === selectedClipKey) ?? placedClips.at(-1) ?? null;
  const gizmoClip = clipConAsas(placedClips, clipGizmoKey);
  const gizmoClipRef = useRef(gizmoClip);
  gizmoClipRef.current = gizmoClip;
  const morphometryRef = useRef(morphometry);
  morphometryRef.current = morphometry;
  // La lista ya no es la que se coció en las mallas: el clip se está moviendo
  // (o acaba de moverse) y el plan nuevo aún no ha llegado.
  const clipsStale = isStale(placedClips, plannedClips);
  // El DESFASADO del mapa de calor se mide contra la lista para la que se
  // calculó el campo, no contra el plan: el plan llega antes, y hasta que
  // llega el campo nuevo los colores son los de la pose anterior. Y la
  // respuesta del campo llega antes que su malla: hasta que MeshView avisa de
  // que la capa enseña ESE fichero, los colores siguen siendo los de antes.
  const onLayerLoaded = useCallback((id: string, url: string) => {
    if (id === "clip-field") setFieldMeshUrl(url);
    // La pieza del puerto ya está en la escena: el ensayo de colocación puede moverla.
    if (id === ID_MODELO_PUERTO) avisarModeloPuertoEnEscena();
  }, [setFieldMeshUrl, avisarModeloPuertoEnEscena]);
  // «Enseñado» = la capa está en un 3D a la vista: con la 3D minimizada no habrá
  // aviso que esperar.
  const sceneMounted = sceneHasMesh && !viewerLayout.hidden.includes("scene");
  const fieldShown = showField && sceneMounted;
  useEffect(() => { setFieldMeshShown(fieldShown); }, [fieldShown, setFieldMeshShown]);
  const fieldStale = isStale(placedClips, fieldClips) || !fieldColoursOnScreen({
    shown: fieldShown, fieldUrl: clipField?.field_mesh_url ?? null, loadedUrl: fieldMeshOnScreen.url,
  });
  // Sin ensayo, y solo con la pestaña de clips montada (ver gizmoVisible).
  // Con los dispositivos escondidos, las asas del clip no tienen clip al que agarrarse.
  const gizmoOn = !controlOn && ver("dispositivos") && gizmoVisible({
    sceneHasMesh, step, clipsTabActive, hasClips: !!gizmoClip, rehearsing: !!clipRehearsal,
  });
  const clipGizmoHandles = useMemo(
    () => (gizmoOn && gizmoClip ? clipHandles(gizmoClip, clipNormal(morphometry, gizmoClip)) : []),
    [gizmoOn, gizmoClip, morphometry],
  );
  // La malla del clip sigue al arrastre sin esperar al servidor: la malla
  // cocida con la pose del plan, movida por la diferencia entre esa pose y la
  // de ahora. Al llegar el plan nuevo la lista vuelve a coincidir y la matriz
  // se va (la malla nueva ya viene en su sitio); MeshView conserva la matriz
  // vieja hasta que esa malla nueva termina de cargar (ver layerMatrix).
  const clipsMatrix = useMemo(() => {
    // El que se arrastra con las asas o, sin asas, el que se edita en números.
    const moviendo = gizmoClip ?? selectedClip;
    if (clipRehearsal || !clipsStale || !plannedClips || !moviendo) return undefined;
    const planned = plannedClips.find((c) => c.key === moviendo.key);
    if (!planned) return undefined;   // un clip recién añadido no está en la malla
    const poseOf = (c: PlacedClip) => ({ position: c.position, normal: clipNormal(morphometry, c), rotationDeg: c.rotation_deg });
    return poseDelta(poseOf(planned), poseOf(moviendo));
  }, [clipRehearsal, clipsStale, plannedClips, selectedClip, gizmoClip, morphometry]);

  // Lo que se ve al empezar a arrastrar: Escape vuelve a ello. El gesto entero
  // se calcula desde esta foto (DragStart), no desde la pose que va cambiando.
  const clipDragRef = useRef<{ start: DragStart; before: PlacedClip } | null>(null);
  // FE-18: una pose por cuadro. El puntero manda más movimientos que cuadros
  // se pintan (120 Hz o más), y cada uno escribía la lista de clips del store
  // y repintaba todo el quirófano. Se guarda la última y se aplica en el cuadro.
  const poses = useMemo(() => unaPorCuadro<PlacedClip>(
    (pose) => setPlacedClips((p) => p.map((c) => (c.key === pose.key ? pose : c)))), [setPlacedClips]);
  useEffect(() => () => poses.descartar(), [poses]);
  const onHandleDrag = useCallback((e: HandleDragEvent) => {
    if (!e.id.startsWith("clip:")) return;
    const replace = (pose: PlacedClip) => setPlacedClips((p) => p.map((c) => (c.key === pose.key ? pose : c)));
    if (e.phase === "start") {
      const clip = gizmoClipRef.current;
      if (!clip) return;
      const m = morphometryRef.current;
      clipDragRef.current = {
        start: beginDrag(e.id, clip, clipNormal(m, clip), neckAxis(m), e.camera, e.viewport, e.px, e.py, e.shift),
        before: clip,
      };
      return;
    }
    const d = clipDragRef.current;
    if (!d) return;
    if (e.phase === "move") {
      // Sin corte (el rayo no toca el plano o la esfera) la pose se queda.
      const pose = dragPose(e.id, d.start, e.camera, e.viewport, e.px, e.py, e.shift);
      if (pose) poses.programar(pose);
      return;
    }
    // Al soltar, la última pose; al cancelar, la de antes (y nada pendiente).
    if (e.phase === "cancel") { poses.descartar(); replace(d.before); }
    else poses.soltar();
    clipDragRef.current = null;
  }, [setPlacedClips, poses]);
  // Doble clic en la esfera verde: el clip vuelve al centro del cuello, sin
  // inclinar. El giro se respeta: es una decisión aparte de dónde va.
  const onHandleDoubleClick = useCallback((id: string) => {
    if (id !== "clip:move") return;
    const clip = gizmoClipRef.current;
    if (!clip) return;
    const { position } = neckPlacement(morphometryRef.current, clip.bladeDropMm ?? 0);
    setPlacedClips((p) => p.map((c) => (c.key === clip.key ? { ...c, position, azimuthDeg: 0, elevationDeg: 0 } : c)));
  }, [setPlacedClips]);

  const hayLinea = !!centerlineMesh && centerlineMesh.startsWith("/data/");
  const showCenterline = hayLinea && ver("linea");
  // El saco medido está en la escena (o su mapa de calor): lo que «Saco aislado» esconde.
  const haySaco = !!morphometry?.sac_mesh_url && step !== "segment" && step !== "upload";

  // El modelo del puerto tubular: con uno elegido y A y B marcados, la malla de
  // la pieza real, colocada, en lugar del cilindro genérico (que deja de
  // pintarse en `lines`). El catálogo lo trae el panel al abrirse; aquí se pide
  // solo si el plan llegó con un modelo (al reanudar) y aún no lo hay. Dentro
  // de la vista por el tubo va a opacidad 0, sin salir de la escena: taparía lo
  // que se mira, y ahí sigue el túnel del cilindro. En la foto del informe
  // también, y el cilindro translúcido vuelve a su sitio mientras dura
  // (`piezaALaVista`); el ensayo que hubiera no se entera.
  const modelosPuerto = useModelosPuerto(!!sessionId && puerto.modeloId !== null);
  const piezaVisible = piezaALaVista(vistaTubo, fotoInforme);
  const capaModeloPuerto = useMemo(
    () => capaDelModelo(puerto, modeloElegido(modelosPuerto, puerto.modeloId), !piezaVisible,
      // La pieza a medida del plan guardado (routers/puerto.py, pieza.vtp): su
      // tubo llega justo a la boca. Hasta que el plan con ese modelo se guarda y
      // se mide, el modelo dibujado.
      sessionId && puertoEstado?.result && puertoEstado.plan?.model_id && puertoEstado.plan.model_id === puerto.modeloId
        ? api.piezaPuertoVtpUrl(sessionId, puertoEstado.revision) : null),
    [puerto, modelosPuerto, piezaVisible, sessionId, puertoEstado],
  );
  piezaEnEscena.current = capaModeloPuerto.length > 0;
  // La pieza pintada en lugar del cilindro: en la escena y a la vista.
  const piezaDelPuerto = capaModeloPuerto.length > 0 && piezaVisible;

  const [montajeControl, setMontajeControl] = useState<EscenaControl | null>(null);
  useEffect(() => {
    if (!controlOn) { setMontajeControl(null); return; }
    const { arterias, cerradas, retorno } = control;
    if (montajeControl?.mismas({ arterias, cerradas, retorno })) montajeControl.poner({ arterias, cerradas, retorno });
    else setMontajeControl(crearEscenaControl({ arterias, cerradas, retorno }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- el montaje cambia aquí mismo
  }, [controlOn, control.arterias, control.cerradas, control.retorno]);

  const controlVisto = useRef(false);
  const centroLesion = candidate?.center_mm;
  const lesionControl: Vec3 | null = neckOrigin ?? (centroLesion ? [centroLesion.x, centroLesion.y, centroLesion.z] : null);
  useEffect(() => {
    if (!controlOn) { controlVisto.current = false; return; }
    // Al entrar, la cámara va a las arterias, desde el abordaje si está trazado;
    // una que se añade después no la mueve. Con la escena a medio rehacer no hay
    // cámara que mover (`getState` → null): se espera a la nueva.
    if (controlVisto.current || !camera?.getState()) return;
    const pts = [...control.arterias.flatMap((a) => a.puntos), ...(lesionControl ? [lesionControl] : [])];
    if (!pts.length) return;
    controlVisto.current = true;
    const lo = [0, 1, 2].map((k) => Math.min(...pts.map((p) => p[k]))), hi = [0, 1, 2].map((k) => Math.max(...pts.map((p) => p[k])));
    const centro = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as Vec3;
    // Con holgura: la vista del abordaje no pinta lo que quede más cerca que el radio.
    const radio = Math.max(CONTROL_MARCAR_MM, ...[0, 1, 2].map((k) => (hi[k] - lo[k]) / 2 + 6));
    if (trajEntry && trajTarget) camera.lookAlong([0, 1, 2].map((k) => trajTarget[k] - trajEntry[k]) as Vec3, centro, radio, { volar: true });
    else camera.frame(centro, radio, { volar: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo al entrar
  }, [controlOn, camera, montajeControl, control.arterias]);

  const layers = useMemo<MeshLayer[]>(() => {
    // El vídeo del caso lleva su propia lista, sea cual sea el paso o «Capas».
    if (video) return capasDelVideo(video.capas, video);
    // Sin vasos, un tumor marcado basta (la primera capa, sin URL, se quita al final).
    if (!displayMeshUrl && !tumor) return [];
    if (controlOn && displayMeshUrl) {
      const saco = morphometry?.sac_mesh_url ?? candidate?.dome_mesh_url;
      return [
        { url: vesselUrl ?? displayMeshUrl, color: VESSEL_COLOR, opacity: pickMode !== null ? CONTROL_VASO_MARCANDO : CONTROL_VASO_OPACIDAD, suavizar: displayMeshUrl === meshUrl },
        ...(saco ? [{ url: saco, color: SACO_LLENO, opacity: 1, id: "ctl-saco" }] : []),
        ...capasDeCabeza,
      ];
    }
    const vesselDim = step === "detect" || step === "morpho" || showDevice || pickMode !== null || showCenterline || redOn;
    // En Cortes 3D la malla se vuelve translúcida para ver los cortes a través
    // de ella; con MALLA ○ baja a 0 en vez de salir de las capas, así no se
    // vuelve a descargar al encenderla (la opacidad cambia el actor en sitio).
    // Pero el picker de vtk.js no mira la opacidad: con un modo de marcado
    // activo la malla vuelve a verse, o el cuello, el ápice o una medida
    // caerían sobre una superficie que nadie ve.
    // Con el mapa de calibre el color ES el dato: translúcido al 0,45 se leía
    // apagado. Opaco, salvo que dentro haya algo que ver (la línea, un
    // dispositivo, lo que se está marcando): entonces casi opaco.
    const dentroQueVer = showDevice || pickMode !== null || showCenterline || redOn;
    const vesselOpacity = viewMode === "slices3d"
      ? ((slices3dMeshVisible || pickMode !== null) ? SLICES3D_MESH_OPACITY : 0)
      : calibreOn ? (redOn ? 0.45 : dentroQueVer ? 0.7 : 1)
      : vesselDim ? 0.45 : 1;
    // La segmentada se ve suavizada; la vista previa del umbral cambia a cada
    // ajuste y se ve tal cual.
    const out: MeshLayer[] = [{ url: vesselUrl ?? displayMeshUrl ?? "", color: VESSEL_COLOR, opacity: vesselOpacity, suavizar: displayMeshUrl === meshUrl,
                                ...(calibreOn ? { scalars: { name: CAMPO_CALIBRE, secuencial: RANGO_CALIBRE_MM } } : {}) }];
    // La red trae su color por vértice (tramos y bifurcaciones).
    if (redUrl) out.push({ url: redUrl, color: HUD_RGB, opacity: 1, scalars: { array: CAMPO_COLOR_RED } });
    // En Morfometría se marcan el cuello y el ápice PINCHANDO la superficie, y
    // una mancha opaca encima tapa justo el sitio donde hay que pinchar. Así
    // que ahí el resalte se vuelve translúcido: sigue diciendo dónde está, y
    // deja ver el relieve por debajo.
    const marcando = step === "morpho" || pickMode !== null;
    const resalte = showDevice ? 0.5 : marcando ? 0.35 : 1;
    // Todos los candidatos a la vez en Detección: la zona de cada uno
    // coloreada, la del elegido en azul (ver candidateOverlay.ts).
    const candidateLayers = step === "detect"
      ? candidateOverlay({ candidates, rejected: rejectedCandidates, selected: selectedCandidate, showRejected: showRejectedIn3d, step, resalte, ia: deIa }).layers
      : [];

    // El saco cerrado manda sobre el localizador: en cuanto está marcado el
    // cuello hay una malla que SÍ es el cuerpo del aneurisma, y enseñar las
    // dos a la vez volvería a mezclar «dónde mirar» con «qué es».
    // Durante el cierre del ensayo, el saco es el fotograma constreñido: el
    // sin deformar al lado diría que el clip no toca nada.
    const sacFrames = clipRehearsal?.sac_frames ?? [];
    const sacUrl = (sacFrame !== null && sacFrames[sacFrame])
      ? sacFrames[sacFrame]
      : morphometry?.sac_mesh_url;
    if (showField && clipField) {
      // Opaco: los colores son el dato, y translúcidos sobre el árbol se
      // mezclarían con el rojo del vaso y dejarían de casar con la leyenda.
      // Más tenue mientras el clip se mueve: los colores son los de la pose de
      // antes y, opacos, se leerían como el veredicto de la de ahora.
      out.push({ url: clipField.field_mesh_url, color: SAC_COLOR, opacity: fieldStale ? 0.35 : 1, id: "clip-field", scalars: { array: "colors" }, silhouette: true });
    } else if (sacUrl && step !== "segment" && step !== "upload") {
      // Con contorno: translúcido sobre el árbol, su borde se perdía.
      // «Saco aislado» oculto (Capas) lo quita, salvo durante el ensayo de cierre:
      // ahí el saco que se deforma ES lo que se está mirando.
      if (ver("saco") || clipRehearsal) {
        out.push({ url: sacUrl, color: SAC_COLOR, opacity: resalte, id: "sac", silhouette: true, frame: step === "morpho" });
      }
      // El saco medido manda sobre los candidatos geométricos, no sobre lo que
      // señala la IA en otros sitios.
      out.push(...candidateLayers.filter(esDeEntorno));
    } else if (step === "detect" && candidateLayers.length > 0) {
      out.push(...candidateLayers);
    } else if (candidate?.dome_mesh_url && step !== "segment" && step !== "upload") {
      out.push({ url: candidate.dome_mesh_url, color: DOME_COLOR, opacity: resalte });
    }
    // While rehearsing, the placed clip is replaced by its three moving parts:
    // showing both would put two clips on screen, one of them frozen.
    if (clipRehearsal) {
      out.push({ url: clipRehearsal.body_url,    color: DEVICE_COLOR, opacity: 1, id: "clip-body" });
      out.push({ url: clipRehearsal.blade_a_url, color: DEVICE_COLOR, opacity: 1, id: "clip-blade-a" });
      out.push({ url: clipRehearsal.blade_b_url, color: DEVICE_COLOR, opacity: 1, id: "clip-blade-b" });
      for (const d of devices) if (d.kind !== "clips") out.push(namedDeviceLayer(d, stentMap));
    } else if (showDevice) {
      // Con nombre: cada recolocación (una por edición asentada) trae un fichero
      // nuevo, y sin nombre la escena entera se rehacía, recargaba el árbol y
      // devolvía la cámara al encuadre inicial un cuarto de segundo después de
      // cada retoque. Con nombre solo se sustituye la geometría del clip.
      // Lo que aún rehace la escena en este paso (la primera llegada del campo,
      // que cambia la capa «sac» por «clip-field», y el conmutador CALOR) conserva
      // la cámara: MeshView recibe `preserveCamera` mientras se está en Dispositivos.
      for (const d of devices) {
        out.push({ ...namedDeviceLayer(d, stentMap), ...(d.kind === "clips" && clipsMatrix ? { userMatrix: clipsMatrix } : null) });
      }
    }
    // El dispositivo propio colocado frente al cuello (DispositivoPropioCard).
    if (propio && step === "devices" && ver("dispositivos")) out.push({ url: propio.url, color: PROPIO_COLOR, opacity: 1, id: "propio" });
    // Con los puntos cargados la línea va como trazo fino (`trazoLinea`); el
    // tubo del servidor queda solo para una línea sin puntos (no mientras cargan).
    if (showCenterline && centerlineMesh && lineaSinPuntos) {
      out.push({ url: centerlineMesh, color: calibreOn ? CENTERLINE_SOBRE_CALIBRE : CENTERLINE_COLOR, opacity: 1 });
    }
    // Lo que se llevaría la tijera, en rojo y encima: el profesional decide
    // mirando esto, no leyendo un número de vértices.
    if (scissorsPreview && step === "segment") {
      out.push({ url: scissorsPreview, color: DOOMED_COLOR, opacity: 1, id: "tijera" });
    }
    // Seguimiento: el mapa de cambio pintado sobre los vasos cerca de la
    // lesión (rojo = creció, azul = encogió, gris = dentro del ruido) y el
    // saco del estudio anterior, translúcido, para ver de dónde venía.
    if (followup && step === "morpho") {
      out.push({ url: followup.mapUrl, color: VESSEL_COLOR, opacity: 1, id: "seguimiento",
                 scalars: { name: "cambio_mm", range: followup.range, deadband: followup.noise } });
      if (followup.ghostUrl) out.push({ url: followup.ghostUrl, color: FOLLOWUP_GHOST_COLOR, opacity: 0.3, id: "saco-anterior" });
    }
    // La piel y el hueso, al final: capas de entorno, que MeshView pone y quita
    // sin rehacer la escena, no deja pinchar y no cuenta al encuadrar.
    out.push(...capasDeCabeza);
    // La pieza del puerto, también de entorno: no se pincha (envuelve los vasos),
    // no encuadra y se mueve con su matriz, sin volver a descargarse.
    out.push(...capaModeloPuerto);
    // El tumor marcado, antes que nada de entorno no: entra en el encuadre (en
    // una RM sin vasos es lo único que hay). Sin malla de vasos la primera capa
    // no tiene URL y se quita.
    out.splice(out.length - capasDeCabeza.length - capaModeloPuerto.length, 0, ...capasDelTumor(tumor, luz, vistaTubo || fotoInforme));
    return aLaLuz(out.filter((l) => !!l.url), luz);
  }, [tumor, luz, vistaTubo, fotoInforme, controlOn, propio, capasDeCabeza, capaModeloPuerto, followup, stentMap, displayMeshUrl, vesselUrl, calibreOn, redOn, redUrl, meshUrl, candidate?.dome_mesh_url, candidates, rejectedCandidates, selectedCandidate, showRejectedIn3d, deIa, morphometry?.sac_mesh_url, step, showDevice, devices, showCenterline, centerlineMesh, lineaSinPuntos, pickMode, clipRehearsal, sacFrame, scissorsPreview, showField, clipField, fieldStale, clipsMatrix, viewMode, slices3dMeshVisible, ver, video]);

  // ── Recorrido por dentro del vaso (vesselWalk) ─────────────────────── #
  // Lo pide el panel de la línea central (o DENTRO en la cinta DESDE) por el
  // store; aquí se lleva: la cámara se zambulle hasta el origen, avanza hasta
  // el destino y, al salir, vuelve volando a la vista que había antes.
  const progresoRecorrido = useMemo(crearProgreso, []);
  // Los avisos del recorrido (grabación) usan la pista del visor, que se define más abajo.
  const showHintRef = useRef<(text: string) => void>(() => undefined);
  const [recorrido, setRecorrido] = useState<{ estado: "andando" | "pausa" | "fin" } | null>(null);
  // IVUS virtual junto al recorrido (VINI 3D): visible de entrada; el botón IVUS de la barra lo oculta.
  const [ivusVisible, setIvusVisible] = useState(true);
  const volverA = useRef<CameraState | null>(null);
  const camaraRecorrido = useRef<CameraController | null>(null);
  // La grabación del recorrido (botón ● GRABAR de su barra) y lo que se
  // necesita leer desde los avisos del recorrido sin cierres viejos.
  const grabacionRecorrido = useRef<Recording | null>(null);
  const [grabandoMs, setGrabandoMs] = useState<number | null>(null);
  const pararGrabacionRef = useRef<() => void>(() => undefined);
  const lanzarRecorrido = (desdeMm: number, llegada: "zambullida" | "vuelo") => {
    if (!camera || !centerline) return;
    camaraRecorrido.current = camera;
    progresoRecorrido.poner(desdeMm);
    setRecorrido({ estado: "andando" });
    camera.recorrer({
      track: centerline, desdeMm, llegada,
      ocultar: centerlineMesh ? [centerlineMesh] : [],
      opacas: vesselUrl ? [vesselUrl] : [],
      marcar: [candidate?.dome_mesh_url, morphometry?.sac_mesh_url, ...candidates.map((c) => c.dome_mesh_url), ...deIa.map((c) => c.mesh_url)].filter((u): u is string => !!u),
      alAvanzar: (mm) => progresoRecorrido.poner(mm),
      alEstado: (e) => {
        setRecorrido({ estado: e });
        // Grabando, el vídeo acaba poco después de la vuelta final.
        if (e === "fin" && grabacionRecorrido.current) window.setTimeout(() => pararGrabacionRef.current(), 1200);
      },
      // «corte»: la escena se rehízo (otro paso, otra capa) y el recorrido se fue con ella.
      alParar: () => { camaraRecorrido.current = null; setRecorrido(null); setRecorridoVaso(false); },
    });
  };
  const lanzarRecorridoRef = useRef(lanzarRecorrido);
  lanzarRecorridoRef.current = lanzarRecorrido;
  // Empezar: hace falta la escena 3D; desde el Oblicuo se vuelve a ella.
  useEffect(() => {
    if (!recorridoVaso || recorrido || !centerline) return;
    if (!meshScene) { setViewMode("default"); return; }
    if (!camera) return;
    volverA.current = camera.getState();
    lanzarRecorridoRef.current(0, "zambullida");
  }, [recorridoVaso, recorrido, centerline, meshScene, camera]);
  // Salir (el botón, Esc, otro paso, o la línea central borrada).
  useEffect(() => {
    if (recorridoVaso || !recorrido) return;
    camaraRecorrido.current?.salirRecorrido(volverA.current);
    camaraRecorrido.current = null;
    setRecorrido(null);
  }, [recorridoVaso, recorrido]);
  useEffect(() => { setRecorridoVaso(false); }, [step, setRecorridoVaso]);
  const salirDelVaso = useCallback(() => setRecorridoVaso(false), [setRecorridoVaso]);

  // ── Grabar el recorrido en vídeo (17-11) ── #
  // Solo la escena 3D, a su tamaño, con el avance y el calibre abajo a la
  // izquierda y nada del paciente. Empieza fuera del vaso (la vista de antes de
  // entrar), se zambulle, avanza y da la vuelta final; se para sola al acabar y
  // se descarga. Teclas y mirada siguen valiendo mientras graba.
  // El panel IVUS se copia en el vídeo si estaba abierto al empezar a grabar:
  // el tamaño del vídeo se fija con el primer fotograma.
  const copiaIvus = useRef<GrabFn | null>(null);
  const ivusEnVideo = useRef(false);
  const registrarCopiaIvus = useCallback((g: GrabFn | null) => { copiaIvus.current = g; }, []);
  const fuenteRecorrido = useMemo<FrameSource>(() => ({
    read: () => {
      const v = leerVisorRef.current();
      const pane = v?.panes.find((x) => x.id === "scene");
      const cl = centerlineRef.current;
      if (!v || !pane || !cl) return null;
      const mm = progresoRecorrido.leer();
      const { w, h } = pane.rect;
      // UNI-176: la columna lleva el panel entero (cifras, gráfico, MLA, stent,
      // ramas y notas), no solo el corte: más ancha para que el texto se lea.
      const anchoIvus = ivusEnVideo.current ? Math.min(520, Math.max(340, Math.round(h * 0.5))) : 0;
      return {
        width: w + anchoIvus, height: h, colors: v.colors, fontFamily: v.fontFamily, hudLevel: "completo",
        panes: [{
          id: "scene", rect: { x: 0, y: 0, w, h }, label: "VINI 3D",
          readouts: [{ at: "bl", lines: [`${cifra(mm, 1)} / ${cifra(longitudRecorrido(cl), 1)} mm`, `Ø ${cifra(diameterAtArc(cl, mm), 1)} mm`] }],
        }, ...(anchoIvus ? [{ id: "ivus", rect: { x: w, y: 0, w: anchoIvus, h } }] : [])],
        grabs: [pane.capture?.grab ?? null, ...(anchoIvus ? [copiaIvus.current] : [])],
      };
    },
  }), [progresoRecorrido]);
  const entregarGrabacion = useCallback(async (resultado: Promise<RecordingResult>) => {
    grabacionRecorrido.current = null;
    setGrabandoMs(null);
    try {
      const r = await resultado;
      if (r.blob.size === 0) { showHintRef.current("La grabación salió vacía: el navegador no entregó ningún fotograma."); return; }
      const archivo = nombreVideoRecorrido(r.mimeType);
      downloadBlob(r.blob, archivo);
      showHintRef.current(`Video del recorrido descargado: ${archivo}`);
    } catch (e) {
      showHintRef.current(`No se pudo cerrar la grabación: ${e instanceof Error ? e.message : e}`);
    }
  }, []);
  pararGrabacionRef.current = () => {
    const rec = grabacionRecorrido.current;
    if (rec) void entregarGrabacion(rec.stop());
  };
  const grabarRecorrido = () => {
    const cam = camaraRecorrido.current ?? camera;
    if (!cam || !centerline || grabacionRecorrido.current) return;
    // Desde fuera: la vista que había antes de entrar, y de ahí la zambullida.
    ivusEnVideo.current = ivusVisible && !!copiaIvus.current;
    cam.salirRecorrido(null);
    if (volverA.current) cam.setState(volverA.current);
    let rec: Recording;
    try {
      rec = startRecording(fuenteRecorrido, { bitsPerSecond: 8_000_000, maxMs: MAX_RECORDING_MS, onLimit: (r) => void entregarGrabacion(r) });
    } catch (e) {
      showHintRef.current(e instanceof Error ? e.message : "No se pudo empezar a grabar.");
      lanzarRecorrido(0, "zambullida");
      return;
    }
    grabacionRecorrido.current = rec;
    setGrabandoMs(0);
    window.setTimeout(() => { if (grabacionRecorrido.current === rec) lanzarRecorrido(0, "zambullida"); }, 900);
  };
  useEffect(() => {
    if (grabandoMs === null) return;
    const id = window.setInterval(() => setGrabandoMs(grabacionRecorrido.current?.elapsedMs() ?? null), 500);
    return () => window.clearInterval(id);
  }, [grabandoMs === null]);   // eslint-disable-line react-hooks/exhaustive-deps
  // Salir del vaso (o irse del visor) grabando: se cierra y se descarga igual.
  useEffect(() => {
    if (!recorrido && grabacionRecorrido.current) pararGrabacionRef.current();
  }, [recorrido]);
  useEffect(() => () => { if (grabacionRecorrido.current) pararGrabacionRef.current(); }, []);

  // Los tres cortes de Cortes 3D sobre el volumen del cliente, con la ventana
  // de los cortes. Sin volumen en el cliente (sin WebGL2 o aún cargando) no
  // hay cortes que dibujar: el modo exige WebGL2, como el oblicuo.
  const slicePlanesProp = useMemo<SlicePlanesProp | null>(() => {
    if (viewMode !== "slices3d" || !meta || !clientVol.image) return null;
    return {
      specs: slicePlaneSpecs(mprVoxel, meta), image: clientVol.image,
      wc: mprWl?.wc ?? meta.wc, ww: mprWl?.ww ?? meta.ww,
    };
  }, [viewMode, meta, clientVol.image, mprVoxel, mprWl]);

  const showPlanes = !planesHidden && !!meta;
  // El plano libre se enseña donde significa algo: en la vista Oblicuo, que lo
  // corta, o cuando VOLUMEN recorta por él. Con el recorte por eje sería ruido.
  const showFreePlane = showPlanes && (viewMode === "oblique" || clipMode === "libre");
  const planes = useMemo(
    () => (showPlanes ? planeOutlines(mprVoxel, meta, showFreePlane ? freePlane : null) : []),
    [showPlanes, showFreePlane, freePlane, meta, mprVoxel],
  );
  // Las asas de los planos salen con sus contornos (PLANOS, y el libre
  // solo en Oblicuo o con VOLUMEN en LIBRE); el clip conserva su propia puerta.
  const sceneHandles = useMemo(() => [...clipGizmoHandles, ...planeHandles(planes)], [clipGizmoHandles, planes]);
  const planesRef = useRef(planes);
  planesRef.current = planes;
  const mprVoxelRef = useRef(mprVoxel);
  mprVoxelRef.current = mprVoxel;
  const metaRef = useRef(meta);
  metaRef.current = meta;
  const centerlineRef = useRef(centerline);
  centerlineRef.current = centerline;
  // Punto de la línea central donde dejó el foco el último paso (ver stepTrackIndex).
  const trackIndexRef = useRef<number | null>(null);

  // ── Cine por celda ──────────────────────────────────────────────────── #
  // El eje de VOLUMEN: el elegido en su HUD o, sin elección, el del corte que
  // se recorre en la principal (coronal o sagital; si no, axial). La celda y
  // el cine leen este mismo valor para que el cine mueva lo que se ve.
  const volumeAxis: Plane = storeMipPlane ?? (viewerLayout.main === "coronal" || viewerLayout.main === "sagital" ? viewerLayout.main : "axial");
  // Qué recorre el cine de cada celda: un eje de la rejilla, o el plano libre
  // (VOLUMEN en LIBRE y Oblicuo). null = la celda no tiene nada que recorrer
  // (sin volumen, o la escena enseña la malla o los Cortes 3D).
  const cineTarget = (pane: PaneId): CineTarget | null => {
    if (!meta || !sessionId) return null;
    if (pane === "scene") {
      if (!(viewMode === "oblique" && !legacy && clientVol.image)) return null;
      return centerline && obliqueWalk === "vaso" ? { kind: "vessel" } : { kind: "free" };
    }
    if (pane === "mip") {
      if (!clientVol.image) return null;
      return clipMode === "libre" ? { kind: "free" } : { kind: "axis", axis: PLANE_AXIS[volumeAxis] };
    }
    return { kind: "axis", axis: PLANE_AXIS[pane] };
  };
  // El reloj vive fuera del render: lee la última versión por ref.
  const cineTargetRef = useRef(cineTarget);
  cineTargetRef.current = cineTarget;
  // Sentido actual del recorrido; el rebote lo invierte en los extremos.
  const cineDirRef = useRef<1 | -1>(1);
  /** Lleva el punto compartido al punto i de la línea central y pone el plano
   *  libre perpendicular al vaso allí. Adelantado al render, como el eje. */
  const goToTrackIndex = (i: number) => {
    const t = centerlineRef.current, m = metaRef.current; if (!t || !m) return;
    mprVoxelRef.current = mmToVoxel(t.points[i], m);
    // setFocusMm mueve el vóxel y también focusPoint: el cursor de la gráfica
    // de calibre lee focusPoint y tiene que seguir al recorrido.
    setFocusMm(t.points[i], m);
    const fp = planoDeLinea(t.points, i);
    freePlaneRef.current = fp; setFreePlane(fp);
    trackIndexRef.current = i;
  };
  const currentTrackIndex = (): number | null => {
    const t = centerlineRef.current, m = metaRef.current; if (!t || !m) return null;
    return stepTrackIndex(t, voxelToMm(mprVoxelRef.current, m), trackIndexRef.current, Math.max(1, ...m.spacing));
  };
  /** Un paso del cine en la celda. Con `bounce` (el reloj) da la vuelta en los
   *  extremos; sin él (◀ ▶ de la barra) se queda en el borde. false = la
   *  celda ya no tiene qué recorrer (cambió de modo) y el reloj debe pararse.
   *  El plano libre avanza por el espaciado más fino, como la rueda. */
  const cineMove = (pane: PaneId, dir: 1 | -1, bounce: boolean): boolean => {
    const t = cineTargetRef.current(pane), m = metaRef.current;
    if (!t || !m) return false;
    const vox = mprVoxelRef.current;
    if (t.kind === "axis") {
      const count = m.shape[AXIS_DIM[t.axis]], i = vox[t.axis];
      const next = bounce ? nextIndex(i, dir, count, true) : { index: applyStep(i, dir, count), dir };
      if (bounce) cineDirRef.current = next.dir;
      if (next.index !== i) {
        const v = { ...vox, [t.axis]: next.index };
        // Adelantado al render: dos pasos seguidos no pueden partir del mismo vóxel.
        mprVoxelRef.current = v;
        setMprVoxel(v);
      }
      return true;
    }
    if (t.kind === "vessel") {
      const track = centerlineRef.current; if (!track) return false;
      const count = track.points.length, i = currentTrackIndex() ?? 0;
      const next = bounce ? nextIndex(i, dir, count, true) : { index: applyStep(i, dir, count), dir };
      if (bounce) cineDirRef.current = next.dir;
      if (next.index !== i) goToTrackIndex(next.index);
      return true;
    }
    const p = freePlaneRef.current, stepMm = Math.min(...m.spacing);
    const go = (d: 1 | -1): { want: number; got: FreePlane } => {
      const want = p.offsetMm + d * stepMm;
      return { want, got: clampOffsetToBox({ ...p, offsetMm: want }, vox, m) };
    };
    let d = dir, r = go(d);
    // La caja acotó el paso: estamos en el borde y el rebote da la vuelta.
    if (bounce && r.got.offsetMm !== r.want) { d = d === 1 ? -1 : 1; r = go(d); }
    if (bounce) cineDirRef.current = d;
    if (r.got.offsetMm !== p.offsetMm) { freePlaneRef.current = r.got; setFreePlane(r.got); }
    return true;
  };
  const cineMoveRef = useRef(cineMove);
  cineMoveRef.current = cineMove;
  /** Dónde está la celda en su recorrido, para la barra: el índice del eje o,
   *  en el plano libre, el desplazamiento contado en pasos desde el borde. */
  const cinePosition = (pane: PaneId): { index: number; count: number } | null => {
    const t = cineTarget(pane);
    if (!t || !meta) return null;
    if (t.kind === "axis") return { index: mprVoxel[t.axis], count: meta.shape[AXIS_DIM[t.axis]] };
    if (t.kind === "vessel") { const track = centerline!; return { index: currentTrackIndex() ?? 0, count: track.points.length }; }
    const stepMm = Math.min(...meta.spacing);
    const lo = clampOffsetToBox({ ...freePlane, offsetMm: -Infinity }, mprVoxel, meta).offsetMm;
    const hi = clampOffsetToBox({ ...freePlane, offsetMm: Infinity }, mprVoxel, meta).offsetMm;
    const count = Math.max(1, Math.floor((hi - lo) / stepMm) + 1);
    return { index: Math.min(count - 1, Math.max(0, Math.round((freePlane.offsetMm - lo) / stepMm))), count };
  };

  // La cadencia es una preferencia de quien mira: se lee al arrancar el cine
  // y se guarda al cambiarla. Con el cine parado la barra enseña la guardada.
  const [cineFps, setCineFps] = useState(readCineFps);
  const cineFpsRef = useRef(cineFps);
  cineFpsRef.current = cineFps;
  /** Reproducir/parar el cine de una celda (la barra y, en Task 6, el espacio). */
  const toggleCine = useCallback((pane: PaneId) => {
    if (cineRef.current?.pane === pane) { setCine(null); return; }
    if (!cineTargetRef.current(pane)) return;
    cineDirRef.current = 1;
    const fps = readCineFps();
    setCineFps(fps);
    setCine({ pane, fps, bounce: true });
  }, [setCine]);
  /** Un fotograma por segundo más o menos (la barra y, en Task 6, +/−). Con
   *  el cine en marcha cambia su reloj sin perder el sentido del recorrido. */
  const bumpFps = useCallback((d: 1 | -1) => {
    const fps = clampFps((cineRef.current?.fps ?? cineFpsRef.current) + d);
    writeCineFps(fps);
    setCineFps(fps);
    const c = cineRef.current;
    if (c && c.fps !== fps) setCine({ ...c, fps });
  }, [setCine]);
  // El reloj: uno solo, el del cine vigente; se rehace al cambiar de celda o
  // de cadencia y se para al desmontar.
  useEffect(() => {
    if (!cine) return;
    const pane = cine.pane;
    return startClock(cine.fps, () => { if (!cineMoveRef.current(pane, cineDirRef.current, true)) setCine(null); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cine]);
  // Paradas: otra celda con el foco, una distribución que oculta la celda que
  // reproduce (cineShouldStop), otro paso del pipeline u otra sesión. La
  // visibilidad no depende de vertical/apaisado: `false` basta, como en la
  // captura compuesta. Una celda enfocada que queda oculta suelta el foco:
  // si no, el espacio, C y +/− actuarían sobre una celda que no se ve. Y el
  // foco del teclado pasa a la principal (refocusAfterHide): la celda oculta
  // es `inert` y el navegador la desenfoca, así que Alt+2 ya no llegaría al
  // visor. En efecto de maquetación, para que no haya un fotograma sin foco.
  useLayoutEffect(() => {
    const visible = gridFor(viewerLayout, false).visible;
    if (focusedPane && !visible[focusedPane]) {
      setFocusedPane(null);
      // Después de soltarla: enfocar la principal la vuelve la celda enfocada.
      refocusAfterHide(document.activeElement, cellEls.current[focusedPane], cellEls.current[viewerLayout.main], gridHostRef.current)
        ?.focus({ preventScroll: true });
    }
    if (cineShouldStop(cineRef.current, { focusedPane, visible })) setCine(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedPane, viewerLayout]);
  useEffect(() => {
    if (cineRef.current) setCine(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, sessionId]);
  /** La barra del cine de una celda: solo en la enfocada o en la que reproduce.
   *  En VOLUMEN y en el oblicuo la coloca la propia vista (prop `overlay`). */
  const cineBarFor = (id: PaneId, compact: boolean): ReactNode => {
    if (focusedPane !== id && cine?.pane !== id) return null;
    const pos = cinePosition(id);
    if (!pos) return null;
    const playing = cine?.pane === id;
    const fps = playing ? cine.fps : cineFps;
    return (
      <HudCineBar index={pos.index} count={pos.count} playing={playing} fps={fps} compact={compact}
        onPlay={() => toggleCine(id)} onStep={(d) => { cineMoveRef.current(id, d, false); }}
        // La barra emite la cadencia de destino; las teclas +/− harán lo mismo por bumpFps.
        onFps={(f) => { if (f !== fps) bumpFps(f > fps ? 1 : -1); }} />
    );
  };
  // Foto al agarrar el asa: el eje por el centroide de entonces, el parámetro
  // t0 donde cayó el ratón y el índice o desplazamiento de partida. Cada
  // movimiento se mide contra ella, no contra el plano que ya se ha movido.
  const planeDragRef = useRef<{ plane: OutlinePlane; origin: Vec3; dir: Vec3; t0: number; startIndex: number; startOffset: number } | null>(null);
  const onPlaneDrag = useCallback((e: HandleDragEvent) => {
    const m = metaRef.current;
    if (!m) return;
    const writePlane = (plane: OutlinePlane, index: number, offsetMm: number) => {
      const vox = mprVoxelRef.current;
      // El mismo setter que usan las celdas de corte (planeCfg.onIndexChange).
      if (plane === "axial") setMprVoxel({ ...vox, z: index });
      else if (plane === "coronal") setMprVoxel({ ...vox, y: index });
      else if (plane === "sagital") setMprVoxel({ ...vox, x: index });
      else setFreePlane(clampOffsetToBox({ ...freePlaneRef.current, offsetMm }, vox, m));
    };
    if (e.phase === "start") {
      const plane = e.id.slice("plane:".length) as OutlinePlane;
      const outline = planesRef.current.find((o) => o.plane === plane);
      if (!outline) return;
      const origin = polygonCentroid(outline.corners), dir = planeAxis(plane, freePlaneRef.current);
      const t0 = screenToAxis(e.camera, e.viewport, e.px, e.py, { origin, dir });
      if (t0 === null) return;
      const vox = mprVoxelRef.current;
      const startIndex = plane === "axial" ? vox.z : plane === "coronal" ? vox.y : plane === "sagital" ? vox.x : 0;
      planeDragRef.current = { plane, origin, dir, t0, startIndex, startOffset: freePlaneRef.current.offsetMm };
      return;
    }
    const d = planeDragRef.current;
    if (!d) return;
    if (e.phase === "move") {
      const t = screenToAxis(e.camera, e.viewport, e.px, e.py, { origin: d.origin, dir: d.dir });
      if (t === null) return;   // rayo paralelo al eje: el plano se queda donde estaba
      // Con el eje casi de frente un píxel son metros: se acota el salto por
      // gesto para que el corte no salga disparado al otro extremo.
      const dt = Math.max(-PLANE_DRAG_MAX_MM, Math.min(PLANE_DRAG_MAX_MM, t - d.t0));
      if (d.plane === "libre") writePlane(d.plane, 0, d.startOffset + dt);
      else writePlane(d.plane, indexFromDrag(d.plane, d.startIndex, dt, m), 0);
      return;
    }
    // Escape: el plano vuelve a donde estaba al agarrarlo.
    if (e.phase === "cancel") writePlane(d.plane, d.startIndex, d.startOffset);
    planeDragRef.current = null;
  }, [setMprVoxel, setFreePlane]);
  const onSceneHandleDrag = useCallback(
    (e: HandleDragEvent) => (e.id.startsWith("plane:") ? onPlaneDrag(e) : onHandleDrag(e)),
    [onPlaneDrag, onHandleDrag],
  );

  // Los candidatos de Detección los dibuja `candidateOverlay` (balizas numeradas
  // en la capa superior, el elegido en acento y los descartados tenues).

  // Dial de medida en Morfometría: el progreso 0→1 corre en 800 ms con rAF,
  // una vez por identidad de la medida (`dialDoneRef`); con movimiento reducido,
  // entero de golpe. El rAF se cancela al limpiar.
  // El progreso lleva la medida a la que pertenece (una medida nueva no sale
  // completa con el progreso de la anterior), y se cuantiza (16 escalones en
  // 800 ms) para no rehacer el dial cada fotograma.
  const [dialState, setDialState] = useState<{ m: typeof morphometry; k: number }>({ m: null, k: 0 });
  const dialProgress = dialState.m === morphometry ? dialState.k : 0;
  const dialDoneRef = useRef<typeof morphometry>(null);
  useEffect(() => {
    if (step !== "morpho" || !morphometry) return;
    if (dialDoneRef.current === morphometry) { setDialState({ m: morphometry, k: 1 }); return; }
    const reduce = typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) { setDialState({ m: morphometry, k: 1 }); dialDoneRef.current = morphometry; return; }
    setDialState({ m: morphometry, k: 0 });
    let t0: number | null = null;
    let raf = 0;
    const tick = (now: number) => {
      if (t0 === null) t0 = now;
      const k = Math.min((now - t0) / 800, 1);
      setDialState((prev) => {
        const q = Math.ceil(k * 16) / 16;
        return prev.m === morphometry && prev.k === q ? prev : { m: morphometry, k: q };
      });
      if (k < 1) raf = requestAnimationFrame(tick);
      else dialDoneRef.current = morphometry;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [morphometry, step]);

  // El puerto tubular en la escena: cilindro, A/B/C y holgura mínima; los aros
  // del acople y de la boca van aparte (no son planos de corte y no llevan asa).
  const escenaPuerto = useMemo(() => escenaDelPuerto(puerto, puertoEstado), [puerto, puertoEstado]);
  const contornoPuerto = useMemo<PlaneOutline[]>(
    () => [escenaPuerto.contornoAcople, escenaPuerto.contornoBoca].filter((c): c is Vec3[] => c !== null)
      .map((corners) => ({ plane: "axial" as const, corners, color: hexToRgb01(PUERTO_HEX) })),
    [escenaPuerto],
  );
  const planesConPuerto = useMemo(() => (contornoPuerto.length ? [...planes, ...contornoPuerto] : planes), [planes, contornoPuerto]);

  const markers = useMemo<MeshMarker[]>(() => {
    const out: MeshMarker[] = [];
    // Origen y destino de la línea central: mientras se marcan. Extraída, el
    // tubo ya dice por dónde va y las dos bolas solo estorban.
    // P10: el stent en tres clics marca los mismos origen y destino.
    const tresClics = pickMode === "stent_prox" || pickMode === "stent_dist" || pickMode === "stent_saco";
    const marcandoLinea = !centerlineMesh || pickMode === "cl_source" || pickMode === "cl_target" || tresClics;
    if (stentSac && tresClics) out.push({ pos: stentSac, color: STENT_SAC_COLOR });
    if (clSource && marcandoLinea) out.push({ pos: clSource, color: SOURCE_COLOR });
    if (clTarget && marcandoLinea) out.push({ pos: clTarget, color: TARGET_COLOR });
    // Extraída, el final de la línea con el color del destino y encima de la
    // malla: cae en el punto más hondo del saco, a 1-2 mm de la pared en un
    // saco poco profundo, y la superficie del saco lo tapaba; parecía que la
    // línea se paraba en el cuello.
    const finLinea = showCenterline && !marcandoLinea ? centerline?.points[centerline.points.length - 1] : undefined;
    if (finLinea) out.push({ pos: finLinea, color: TARGET_COLOR, scale: FIN_LINEA_SCALE, encima: true });
    // Ángulo de bifurcación: madre (verde) y las dos hijas (violeta); medida, la
    // bifurcación (blanco) encima de la malla: cae en la base del saco.
    if (bifPuntos.madre) out.push({ pos: bifPuntos.madre, color: SOURCE_COLOR });
    if (bifPuntos.hija1) out.push({ pos: bifPuntos.hija1, color: BIF_HIJA_COLOR });
    if (bifPuntos.hija2) out.push({ pos: bifPuntos.hija2, color: BIF_HIJA_COLOR });
    if (bifResultado) out.push({ pos: [bifResultado.punto.x, bifResultado.punto.y, bifResultado.punto.z], color: [1, 1, 1], scale: FIN_LINEA_SCALE, encima: true });
    for (const p of annotationDraft) out.push({ pos: p, color: PENDING_COLOR });
    for (const a of annotations) {
      if (!a.visible || a.kind !== "marcador" || a.points.length === 0) continue;
      out.push({ pos: a.points[0], color: hexToRgb01(ANNOTATION_HEX.marcador), scale: a.id === selectedAnnotation ? ANNOTATION_SELECTED_SCALE : 1 });
    }
    // Cuello, ápice y borde: solo mientras se mide (Morfometría o marcándolos).
    // Fuera de ahí estorbaban en todos los pasos, también reanudando la sesión.
    const marcandoCuello = pickMode === "neck_origin" || pickMode === "neck_dome" || pickMode === "neck_rim";
    const midiendo = step === "morpho" || marcandoCuello;
    // Escondidas con Capas no se ven, salvo mientras se marcan: marcar a ciegas no.
    if (midiendo && (ver("cuello") || marcandoCuello)) {
      if (neckOrigin) out.push({ pos: neckOrigin, color: NECK_ORIGIN_COLOR, scale: NECK_MARK_SCALE });
      if (neckDome) out.push({ pos: neckDome, color: NECK_DOME_COLOR, scale: NECK_MARK_SCALE });
      for (const r of neckRim) out.push({ pos: r, color: NECK_RIM_COLOR, scale: NECK_MARK_SCALE });
    }
    for (const r of scissorsPoints) out.push({ pos: r, color: SCISSORS_COLOR });
    if (cropCenter) out.push({ pos: cropCenter, color: CROP_CENTER_COLOR });
    if (lesionMark) out.push({ pos: lesionMark, color: LESION_MARK_COLOR });
    if (trajEntry) out.push({ pos: trajEntry, color: TRAJ_ENTRY_COLOR });
    if (trajTarget) out.push({ pos: trajTarget, color: TRAJ_TARGET_COLOR });
    if (overlay) out.push(...overlay.markers);
    // Por el tubo, A cae sobre el plano cercano y B en el centro de la boca: sus
    // bolas taparían justo lo que se mira. El punto de menor holgura se queda.
    out.push(...(vistaTubo ? escenaPuerto.markers.filter((m) => m.color === HOLGURA_RGB) : escenaPuerto.markers));
    // Where each perforator actually is — but only the ones switched on in the
    // list. The panel gave distances with nothing to say WHICH vessel a row
    // meant; the marker answers that, one at a time, on request.
    for (const p of perforators) {
      if (!visiblePerforators.includes(p.id)) continue;
      out.push({
        pos: [p.position_mm.x, p.position_mm.y, p.position_mm.z],
        color: PERFORATOR_COLOR[p.risk_level] ?? PERFORATOR_COLOR[3],
        // Con varias encendidas a la vez, a 1,8 tapaban el saco y el cuello
        // (auditoría F3): grandes solo cuando se busca una.
        scale: visiblePerforators.length > 1 ? PERFORATOR_SCALE_MANY : PERFORATOR_SCALE,
      });
    }
    return out;
  }, [clSource, clTarget, stentSac, centerlineMesh, showCenterline, centerline, bifPuntos, bifResultado, pickMode, step, annotationDraft, annotations, selectedAnnotation, neckOrigin, neckDome, neckRim, scissorsPoints, cropCenter, lesionMark, trajEntry, trajTarget, overlay, escenaPuerto, vistaTubo, perforators, visiblePerforators, ver]);

  const trazoLinea = useMemo<MeshTrazo | null>(
    () => (showCenterline && centerline
      ? { points: centerline.points, color: calibreOn ? CENTERLINE_SOBRE_CALIBRE : CENTERLINE_COLOR, radiusMm: CENTERLINE_RADIUS_MM }
      : null),
    [showCenterline, centerline, calibreOn],
  );

  // El punto compartido de los cortes, con radio fijo en mm (no depende de la
  // escena). Va aparte de `markers`: MeshView lo dibuja encima de la malla.
  const focusMarker = useMemo<MeshFocus | null>(
    () => (showPlanes && meta ? { pos: voxelToMm(mprVoxel, meta), color: HUD_RGB, radiusMm: 0.6 } : null),
    [showPlanes, meta, mprVoxel],
  );

  // Legend bands built from the radii actually used, so they cannot drift from
  // the computation the way the hard-coded ones had.
  const perforatorBands = useMemo(() => {
    const [hi, mid, lo] = perforatorZones ?? [3, 5, 8];
    return [
      // Mismas palabras que la lista de perforantes: «alto <3 mm · medio 3–5 mm…».
      { color: "#ef4444", label: `ALTO <${hi} mm` },
      { color: "#eab308", label: `MEDIO ${hi}–${mid} mm` },
      { color: "#22c55e", label: `BAJO ${mid}–${lo} mm` },
    ];
  }, [perforatorZones]);

  const lines = useMemo<MeshLine[]>(() => {
    // WHY: los tramos ya pinchados del borrador; un ángulo a medias enseña su
    // primer brazo y se ve dónde caerá el vértice.
    const out: MeshLine[] = annotationDraft.slice(1)
      .map((b, i) => ({ a: annotationDraft[i], b, color: PENDING_COLOR }));
    // Las anotaciones hechas: un tubo por tramo; la región, cerrada.
    for (const a of annotations) {
      if (!a.visible || a.kind === "marcador") continue;
      const color = hexToRgb01(ANNOTATION_HEX[a.kind]);
      const elegida = a.id === selectedAnnotation;
      const scale = elegida ? ANNOTATION_SELECTED_SCALE : 1;
      // Las no elegidas, translúcidas: los brazos de un ángulo cruzaban la
      // escena y tapaban el árbol, lo primero que se veía al reanudar (auditoría F3).
      const opacity = elegida ? undefined : ANNOTATION_IDLE_OPACITY;
      const pts = a.points;
      const n = a.kind === "region" ? pts.length : pts.length - 1;
      for (let k = 0; k < n; k++) out.push({ a: pts[k], b: pts[(k + 1) % pts.length], color, scale, opacity });
    }
    // El abordaje no es una regla: es el CORREDOR por el que tiene que caber el
    // clip con su aplicador. Dibujarlo con su radio real y translúcido es lo
    // que hace que el ensayo de colocación enseñe la maniobra y no una flecha.
    if (trajEntry && trajTarget) {
      out.push({ a: trajEntry, b: trajTarget, color: TRAJ_LINE_COLOR,
                 radiusMm: CORRIDOR_RADIUS_MM, opacity: CORRIDOR_OPACITY });
    }
    if (overlay) out.push(...overlay.lines);
    // Por el tubo, la pared casi opaca (que no se lea lo de fuera a través de ella) y sin
    // tapas; fuera, el cilindro solo si no lo sustituye la pieza del modelo.
    out.push(...cilindroEnEscena(escenaPuerto.lines, vistaTubo, piezaDelPuerto));
    // Ángulo de bifurcación: las dos líneas centrales madre → hija, finas.
    if (bifResultado) {
      for (const [linea, color] of [[bifResultado.linea_1, BIF_LINEA_1_COLOR], [bifResultado.linea_2, BIF_LINEA_2_COLOR]] as const) {
        for (let i = 1; i < linea.length; i++) {
          const a = linea[i - 1], b = linea[i];
          out.push({ a: [a.x, a.y, a.z], b: [b.x, b.y, b.z], color, radiusMm: BIF_LINEA_MM, beads: false });
        }
      }
    }
    if (overlay && step === "morpho" && morphometry?.reliable) {
      out.push(...measureDial(overlay.dial.center, overlay.dial.axis, overlay.dial.radius, dialProgress));
    }
    return out;
  }, [annotationDraft, annotations, selectedAnnotation, trajEntry, trajTarget, overlay, step, dialProgress, morphometry?.reliable, bifResultado, escenaPuerto, vistaTubo, piezaDelPuerto]);

  // Entrada de los candidatos (candidateReveal): una por cada lista nueva que
  // llega a Detección. Volver a Detección con la misma lista no la repite.
  // Antes de pintar, para que los números nuevos no asomen un fotograma.
  const [entradaLista, setEntradaLista] = useState<{ token: number; lista: typeof candidates } | null>(null);
  useLayoutEffect(() => {
    if (step !== "detect" || candidates.length === 0) return;
    setEntradaLista((prev) => (prev?.lista === candidates ? prev : { token: (prev?.token ?? 0) + 1, lista: candidates }));
  }, [step, candidates]);
  const entradaCandidatos = useMemo<EntradaCandidatos | undefined>(
    () => entradaLista && entradaLista.lista === candidates && step === "detect"
      ? { token: entradaLista.token, pasos: pasosEntrada({ candidates, rejected: rejectedCandidates, selected: selectedCandidate, showRejected: showRejectedIn3d, step }) }
      : undefined,
    // Los pasos se fijan con la lista: cambiar de candidato elegido no es otra entrada.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entradaLista, candidates, step],
  );

  // Rótulos del 3D: nombre y valor siempre, que en la escena no hay celda estrecha.
  const candidateLabels = useMemo(
    () => candidateOverlay({ candidates, rejected: rejectedCandidates, selected: selectedCandidate, showRejected: showRejectedIn3d, step, resalte: 1, ia: deIa }).labels,
    [candidates, rejectedCandidates, selectedCandidate, showRejectedIn3d, step, deIa],
  );
  const meshLabels = useMemo<MeshLabel[]>(
    () => controlOn ? rotulosDeControl(control.arterias) : [
      ...candidateLabels,
      ...annotations.filter((a) => a.visible && a.points.length > 0)
        .map((a) => ({ pos: labelAnchor(a), text: labelFor(a, false), color: ANNOTATION_HEX[a.kind] })),
      // Por el tubo las letras de A, B y C caerían en el centro de la vista, como sus bolas.
      ...(vistaTubo ? [] : escenaPuerto.labels),
    ],
    [candidateLabels, annotations, escenaPuerto, vistaTubo, controlOn, control.arterias],
  );

  // Translucent preview of the crop ROI so the user SEES what will be kept
  // (cyan) or removed (red) before applying — the crop is otherwise blind.
  const cropPreview = useMemo(
    () => (cropCenter && step === "segment")
      ? { center: cropCenter, radius: cropRadius, shape: "sphere" as const, invert: cropInvert }
      : null,
    [cropCenter, cropRadius, cropInvert, step],
  );

  // Con la sincronización activa, un pick 3D o un clic en un corte mueven el
  // foco común; sin ella, los cortes siguen enlazados por mprVoxel y las
  // cámaras 3D no se mueven.
  const focusFromMm = useCallback((mm: Vec3) => { if (meta && syncViews) setFocusMm(mm, meta); }, [meta, syncViews, setFocusMm]);

  // La cámara 3D sigue al foco sin cambiar el zoom. También al registrarse
  // una escena nueva (cambio de paso, subir la escena al principal). El MIP no
  // mueve su cámara: su corte ya sale de mprVoxel.
  //
  // Salvo cuando el foco viene de un clic sobre el propio 3D: ahí la cámara se
  // queda quieta. Recentrarla tras cada punto movía la malla bajo el cursor,
  // y al marcar varios seguidos (el borde del cuello, el anillo de la tijera)
  // el siguiente clic caía en otro sitio, o fuera de la malla.
  //
  // Y salvo una escena rehecha dentro de Dispositivos con el mismo foco (primera
  // llegada del mapa de calor, CALOR): ahí MeshView ya ha devuelto la cámara del
  // usuario, y volver a centrar la desplazaría también en profundidad, que se ve
  // como un zoom. Al entrar en el paso el foco se aplica con normalidad.
  //
  // F1-154: y salvo con un marcado armado (el borde del cuello sigue armado
  // entre clics): un clic en un corte para orientarse movía el 3D y el
  // siguiente punto caía en otro sitio. Por ref, para que desarmar el marcado
  // no dispare este efecto y recentre justo al terminar.
  const focusFromPick = useRef(false);
  // Y salvo durante «Ver la detección»: los cortes van con la franja y la
  // cámara la lleva la película (usePeliculaDeteccion).
  const peliculaActiva = useRef(false);
  const volarAlFoco = useRef(false);
  const lastFocus = useRef<{ point: Vec3 | null; inDevices: boolean }>({ point: null, inDevices: false });
  const pickModeNow = useRef(pickMode);
  pickModeNow.current = pickMode;
  useEffect(() => {
    // Elegir un candidato o «Ir» a una anotación son peticiones de un clic: la
    // cámara vuela hasta allí. El resto de sincronías (cortes, cruz) van de
    // golpe. La marca se consume siempre, se mueva o no la cámara, para que no
    // haga volar a una sincronía posterior.
    const volar = volarAlFoco.current;
    volarAlFoco.current = false;
    if (focusFromPick.current) { focusFromPick.current = false; return; }
    if (peliculaActiva.current) return;
    if (!focusPoint || !syncViews || !camera) return;
    if (!cameraMayMove({ pickMode: pickModeNow.current, justMeasuredManually: false })) return;
    const inDevices = devicesCameras.current.has(camera);
    if (inDevices && lastFocus.current.inDevices && lastFocus.current.point === focusPoint) return;
    camera.focus(focusPoint, volar ? { volar: true } : undefined);
    lastFocus.current = { point: focusPoint, inDevices };
  }, [focusPoint, syncViews, camera]);

  // Al volver a activar SINCRO, el 3D y los cortes pueden estar en puntos
  // distintos (los cortes siguieron moviéndose solos). Se parte del crosshair:
  // es lo último que el usuario señaló.
  const prevSync = useRef(syncViews);
  useEffect(() => {
    const rising = syncViews && !prevSync.current;
    prevSync.current = syncViews;
    if (rising && meta) setFocusMm(voxelToMm(mprVoxel, meta), meta);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncViews]);

  // Candidato elegido en Detección → foco. Con la meta en las dependencias:
  // al reanudar una sesión el candidato llega antes que el volumen.
  // Si la elección vino de un clic sobre el propio 3D, la vista general se
  // queda como está: saltar al candidato haría perder lo que se estaba mirando.
  const candidateFromScene = useRef(false);
  useEffect(() => {
    if (candidateFromScene.current) { candidateFromScene.current = false; return; }
    const c = allCandidates[selectedCandidate];
    if (c && syncViews && meta && step === "detect") {
      volarAlFoco.current = true;
      setFocusMm([c.center_mm.x, c.center_mm.y, c.center_mm.z], meta);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCandidate, allCandidates, step, meta]);

  // Entrar en Morfometría o Dispositivos con el cuello medido → foco.
  useEffect(() => {
    const n = morphometry?.neck_origin;
    if (n && syncViews && meta && (step === "morpho" || step === "devices")) setFocusMm([n.x, n.y, n.z], meta);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, morphometry?.neck_origin, meta]);

  // El preajuste de VOLUMEN tiene que existir en esta modalidad: la sesión
  // arranca en «Vasos» (XA) y un TC lo cambia a «CTA» al llegar la meta.
  useEffect(() => {
    if (!meta) return;
    const list = volumePresetsFor(meta.modality);
    if (!list.includes(volumePreset)) setVolumePreset(list[0]);
  }, [meta, volumePreset, setVolumePreset]);

  // «Centrar en la lesión»: el cuello medido si lo hay; si no, el candidato.
  const neck = morphometry?.neck_origin;
  const lesion: Vec3 | null = neck
    ? [neck.x, neck.y, neck.z]
    : candidate ? [candidate.center_mm.x, candidate.center_mm.y, candidate.center_mm.z] : null;
  // Para la caja LOCAL de VOLUMEN: memorizado por valor, para que MipView no rehaga sus planos en cada render.
  const lesionDiam = morphometry?.max_diameter_mm ?? candidate?.max_diameter_mm ?? 0;
  const mipLesion = useMemo(() => (lesion ? { center: lesion, diameterMm: lesionDiam } : null), [lesion?.[0], lesion?.[1], lesion?.[2], lesionDiam]);   // eslint-disable-line react-hooks/exhaustive-deps
  const centerOnLesion = () => {
    if (!lesion || !meta) return;
    setFocusMm(lesion, meta);
    camera?.frame(lesion, lesionFrameRadiusMm(lesionDiam), { volar: true });
  };
  // «ABORDAJE»: la cámara mira por el corredor hacia la diana y el plano
  // libre queda perpendicular a él en la diana (spec §4.2). Oblicuo y VOLUMEN
  // en LIBRE siguen ese plano sin más.
  const viewApproach = () => {
    if (!trajEntry || !trajTarget || !meta) return;
    const dir = approachDirection(trajEntry, trajTarget);
    if (!dir) return;
    camera?.lookAlong(dir, trajTarget, lesionFrameRadiusMm(lesionDiam), { volar: true });
    setFocusMm(trajTarget, meta);
    setFreePlane(planeFromNormal(dir));
  };
  // Los paneles lo llaman a través del store. Se registra una envoltura
  // estable que lee la versión vigente: registrar la función de cada render
  // en el store volvería a renderizar el visor, y así sin fin.
  const centerRef = useRef(centerOnLesion);
  centerRef.current = centerOnLesion;
  const canCenter = !!lesion && !!meta;
  useEffect(() => {
    setCenterOnLesion(canCenter ? () => centerRef.current() : null);
  }, [canCenter, setCenterOnLesion]);
  useEffect(() => () => setCenterOnLesion(null), [setCenterOnLesion]);

  // «Ver por el eje» (puerto tubular): el corte oblicuo perpendicular al eje, con el
  // foco en el punto del eje a esa profundidad desde A. Como `viewApproach`, pero sin
  // mover la cámara 3D: el panel lo llama al deslizar y no debe sacudir la escena.
  const cilindroPuerto = useMemo(() => cilindroDe(puerto), [puerto]);
  const verPorElEje = (profundidadMm: number) => {
    if (!cilindroPuerto || !meta) return;
    setViewMode("oblique");
    setFreePlane(planeFromNormal(cilindroPuerto.eje));
    setFocusMm(puntoEnEje(cilindroPuerto, profundidadMm), meta);
  };
  const verEjeRef = useRef(verPorElEje);
  verEjeRef.current = verPorElEje;
  const canVerEje = !!cilindroPuerto && !!meta;
  useEffect(() => {
    setVerPorElEje(canVerEje ? (p) => verEjeRef.current(p) : null);
  }, [canVerEje, setVerPorElEje]);
  useEffect(() => () => setVerPorElEje(null), [setVerPorElEje]);
  // Los círculos se leen del plano que hay, no de lo que pidió el botón: si luego se
  // mueve el corte con la rueda o se gira, siguen donde el eje lo cruza (o se quitan
  // si el corte deja de ser perpendicular, o cae fuera del tubo).
  const circulosDelPuerto = (esc: { pxPorMm: number; centro: { x: number; y: number } }) => {
    if (!cilindroPuerto || !meta) return null;
    const e = ejeEnCorte(cilindroPuerto, originOf(freePlane, mprVoxel, meta), normalOf(freePlane), upOf(freePlane));
    if (!e) return null;
    return (
      <HudPuerto pxPorMm={esc.pxPorMm} radioInteriorMm={cilindroPuerto.radioInteriorMm} radioExteriorMm={cilindroPuerto.radioExteriorMm}
                 centro={{ x: esc.centro.x + e.dx * esc.pxPorMm, y: esc.centro.y - e.dy * esc.pxPorMm }}
                 visible={enTubo(cilindroPuerto, e.profundidadMm, toleranciaRedondeoMm(meta))}
                 profundidadMm={e.profundidadMm} />
    );
  };

  // ── Vista por el tubo (puerto tubular) ─────────────────────────────── #
  // La cámara 3D sobre el eje, mirando de la entrada a la boca, con el plano
  // cercano a la profundidad del store (`profundidadPuerto`, la que mueve el
  // deslizador del panel; puertoVista la acota al tubo). Ocupa la celda de la
  // escena, como el corte de «Ver por el eje»: es una o el otro.
  // Lo que la cámara no puede hacer mientras dura (girar, seguir al foco) y
  // cómo la suelta otra vista lo lleva MeshView (`porElTubo`).
  // Hace falta la malla: sin ella la escena es el corte axial y no hay cámara 3D.
  const canVerTubo = !!cilindroPuerto && meshVisible;
  useEffect(() => { setPuedeVerPorElTubo(canVerTubo); }, [canVerTubo, setPuedeVerPorElTubo]);
  useEffect(() => () => { setPuedeVerPorElTubo(false); setVistaTubo(false); }, [setPuedeVerPorElTubo, setVistaTubo]);
  const salirDelTubo = useCallback(() => setVistaTubo(false), [setVistaTubo]);
  const enRecorrido = !!recorrido;
  // Dentro del vaso la cámara es del recorrido: la vista espera a que la suelte.
  const camaraTubo = useMemo(
    () => (vistaTubo && cilindroPuerto && !enRecorrido
      ? camaraPorElTubo(cilindroPuerto.a, cilindroPuerto.fin, profundidadPuerto, cilindroPuerto.radioInteriorMm) : null),
    [vistaTubo, cilindroPuerto, enRecorrido, profundidadPuerto],
  );
  // La cámara ya entró en esta vista: desde entonces, perder la escena 3D es salir.
  const tuboDentro = useRef(false);
  useEffect(() => {
    if (!vistaTubo) { tuboDentro.current = false; return; }
    // Sin A o B (o quitado el puerto) no hay tubo; sin malla no hay escena 3D.
    if (!canVerTubo) { setVistaTubo(false); return; }
    // Entrar desde dentro del vaso termina el recorrido. Al revés (VINI 3D pedido
    // desde dentro del tubo) no se toca: MeshView le da la cámara y avisa de la salida.
    if (recorridoVaso) { if (!tuboDentro.current) setRecorridoVaso(false); return; }
    if (meshScene && camera) return;
    // Empezar: hace falta la escena 3D; desde el Oblicuo se vuelve a ella, como
    // hace el recorrido. Ya dentro, que se desmonte («Ver por el eje», Oblicuo) es salir.
    if (tuboDentro.current) setVistaTubo(false);
    else if (!meshScene) setViewMode("default");
  }, [vistaTubo, canVerTubo, recorridoVaso, meshScene, camera, setVistaTubo, setRecorridoVaso]);
  // Declarativo, como el giro: si la escena se rehace, la cámara nueva vuelve a entrar.
  useEffect(() => {
    if (!camera) return;
    if (!camaraTubo) { camera.porElTubo(null); return; }
    camera.porElTubo(camaraTubo, salirDelTubo);
    tuboDentro.current = true;
  }, [camera, camaraTubo, salirDelTubo]);
  // Otro paso, otra vista principal u otra sesión: la vista era de lo que se estaba mirando.
  useEffect(() => { setVistaTubo(false); }, [step, viewerLayout.main, sessionId, setVistaTubo]);
  // Para la foto del informe se sale de golpe: la salida normal vuelve volando y
  // la foto no puede esperar a un vuelo. Dentro del tubo `getState` da la cámara
  // de antes de entrar, y ponerla sin vuelo termina la vista en MeshView con la
  // cámara ya en su sitio. El flushSync deja la escena de fuera (marcas, tapas,
  // pared translúcida) pedida antes de que la foto cuente sus fotogramas.
  salirDelTuboYa.current = () => {
    const antes = tuboDentro.current ? camera?.getState() : null;
    if (antes) camera?.setState(antes);
    flushSync(() => setVistaTubo(false));
  };
  const escDelTubo = useCallback(() => {
    // Con un marcado armado (dentro solo caben los de los cortes: A y B del puerto,
    // la región) Esc es suyo («ESC · CANCELAR»); el siguiente sale de la vista.
    if (pickModeNow.current) { setPickMode(null); return; }
    setVistaTubo(false);
  }, [setPickMode, setVistaTubo]);

  // ── Modo presentación (sesión clínica) ─────────────────────────────── #
  // La celda de la escena a pantalla completa, sin paneles ni HUD de trabajo:
  // escenas con ←/→ (árbol, lesión, abordaje, por dentro), cada una con su
  // vuelo de cámara; giro lento en las dos primeras; cifras en grande. Al
  // salir la cámara vuelve a la vista que había. Sin pantalla completa (el
  // navegador la niega) la celda se fija sobre la página.
  const escenaRef = useRef<HTMLDivElement | null>(null);
  const [presentacion, setPresentacion] = useState<{ escena: number; modo: "pantalla" | "fija" } | null>(null);
  const [girando, setGirando] = useState(true);
  const camaraAntesPres = useRef<CameraState | null>(null);
  const escenasPres = useMemo(
    () => escenasDisponibles({ lesion: canCenter, abordaje: !!trajEntry && !!trajTarget, linea: !!centerline }),
    [canCenter, trajEntry, trajTarget, centerline],
  );
  const escenaPres = presentacion ? escenasPres[presentacion.escena]?.id : undefined;
  const escenaGira = escenaPres === "arbol" || escenaPres === "lesion";
  /** Corta el recorrido por dentro sin volar a ningún sitio (lo siguiente ya
   *  vuela), devolviendo el ángulo de visión de antes del endoscopio. */
  const cortarRecorrido = (angulo: number | null) => {
    const cam = camaraRecorrido.current;
    if (cam) {
      cam.salirRecorrido(null);
      const st = cam.getState();
      if (angulo !== null && st) cam.setState({ ...st, viewAngle: angulo });
    }
    camaraRecorrido.current = null;
    setRecorrido(null);
    setRecorridoVaso(false);
  };
  const irAEscena = (i: number) => {
    const e = escenasPres[i];
    if (!e || !camera || !presentacion || i === presentacion.escena) return;
    if (e.id !== "dentro" && (recorrido || recorridoVaso)) cortarRecorrido(camaraAntesPres.current?.viewAngle ?? null);
    setPresentacion({ ...presentacion, escena: i });
    setGirando(true);
    if (e.id === "arbol") camera.setView("fit", { volar: true });
    else if (e.id === "lesion") centerOnLesion();
    else if (e.id === "abordaje") viewApproach();
    else setRecorridoVaso(true);
  };
  const entrarPresentacion = async () => {
    if (!camera) return;
    camaraAntesPres.current = camera.getState();
    let modo: "pantalla" | "fija" = "fija";
    const el = escenaRef.current;
    try {
      if (el && typeof el.requestFullscreen === "function") { await el.requestFullscreen(); modo = "pantalla"; }
    } catch { /* sin pantalla completa: la celda se fija sobre la página */ }
    setPresentacion({ escena: 0, modo });
    setGirando(true);
    // El lienzo sigue a la celda un fotograma después del cambio de tamaño:
    // encuadrar antes dejaría el árbol a la medida de la celda pequeña.
    window.setTimeout(() => camera.setView("fit", { volar: true }), 120);
  };
  const salirPresentacion = () => {
    if (recorrido || recorridoVaso) cortarRecorrido(null);
    setPresentacion(null);
    if (typeof document !== "undefined" && document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    const antes = camaraAntesPres.current;
    camaraAntesPres.current = null;
    if (antes) window.setTimeout(() => camera?.setState(antes, { volar: true }), 120);
  };
  // Envolturas estables para la capa (sus teclas viven en un efecto).
  const presRef = useRef({ irAEscena, salirPresentacion });
  presRef.current = { irAEscena, salirPresentacion };
  const irAEscenaEstable = useCallback((i: number) => presRef.current.irAEscena(i), []);
  const salirEstable = useCallback(() => presRef.current.salirPresentacion(), []);
  const alternarGiro = useCallback(() => setGirando((g) => !g), []);
  const presentando = !!presentacion;
  // Esc en pantalla completa lo coge el navegador: se sale al perderla.
  useEffect(() => {
    if (presentacion?.modo !== "pantalla") return;
    const f = () => { if (!document.fullscreenElement) presRef.current.salirPresentacion(); };
    document.addEventListener("fullscreenchange", f);
    return () => document.removeEventListener("fullscreenchange", f);
  }, [presentacion?.modo]);
  // Sin pantalla completa la celda se fija sobre la página, pero la cabecera,
  // el panel y el dock viven en otras capas y quedarían encima: se ocultan
  // (visibility) mientras dura, sin tocar su estado.
  // Lo mismo mientras dura el vídeo del caso.
  useEffect(() => {
    if (presentacion?.modo !== "fija" && !enVideo) return;
    document.documentElement.setAttribute("data-presentacion-activa", "");
    return () => document.documentElement.removeAttribute("data-presentacion-activa");
  }, [presentacion?.modo, enVideo]);
  // Otro paso del pipeline termina la presentación.
  const presentandoRef = useRef(presentando);
  presentandoRef.current = presentando;
  useEffect(() => { if (presentandoRef.current) presRef.current.salirPresentacion(); }, [step]);

  // ── Vídeo del caso (videoCaso.ts) ───────────────────────────────────── #
  // Lo pide el botón del topbar por el store (`caseVideo`). Mientras dura, la
  // celda de la escena se fija sobre la página, como la presentación «fija»
  // pero sin pedir pantalla completa, y el 3D va en una caja 16:9 centrada,
  // con bandas del fondo del visor y sin ratón; encima, el mismo rótulo que
  // sale en el vídeo (HudVideo). Las poses se calculan con la caja ya puesta.
  // Otro paso, el visor desmontado o la pestaña oculta lo cortan.
  const [cajaVideo, setCajaVideo] = useState<{ w: number; h: number; x: number; y: number } | null>(null);
  const [hudVideo, setHudVideo] = useState<{ rotulo: RotuloVideo; t: number; total: number } | null>(null);
  // La pregunta de antes de grabar, si el vídeo preparado trae avisos (el topbar está oculto).
  const [preguntaVideo, setPreguntaVideo] = useState<PreguntaVideo | null>(null);
  // Al salir, la escena de trabajo se rehace con la cámara que dejó el vídeo
  // (la de antes de empezar), no con su encuadre inicial: hasta que carga.
  const [salidaVideo, setSalidaVideo] = useState(false);
  const cajaVideoRef = useRef(cajaVideo);
  cajaVideoRef.current = cajaVideo;
  const coloresVideo = useRef<ColoresRotulo | null>(null);
  const partesVivas = useRef<PartsHandle | null>(null);
  const registrarPartes = useCallback((h: PartsHandle | null) => { partesVivas.current = h; registerClipParts(h); }, [registerClipParts]);
  const esperaVideo = useRef<((e: Error) => void) | null>(null);
  const videoActivo = useRef(false);
  // Los modos que el vídeo apaga al entrar (oblicuo, recorrido, tubo, marcado),
  // para reponerlos al salir si se sigue en el mismo paso.
  const reponerModos = useRef<{ paso: typeof step; reponer: () => void } | null>(null);
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  // La caja, con la celda ya fijada sobre la página.
  useLayoutEffect(() => {
    const el = escenaRef.current, root = viewerRef.current;
    if (!enVideo || !el || !root) { setCajaVideo(null); return; }
    const r = el.getBoundingClientRect();
    coloresVideo.current = resolverColoresRotulo(root);
    const c = cajaDelVideo(r.width, r.height);
    // Centrada en px enteros: medio píxel emborronaría el lienzo.
    setCajaVideo({ ...c, x: Math.floor((r.width - c.w) / 2), y: Math.floor((r.height - c.h) / 2) });
  }, [enVideo]);
  // El anillo del cuello, con el saco, y el corredor mientras se ve un clip.
  const lineasVideo = useMemo(() => (video ? [
    ...anilloDelVideo(morphometry, MO_NECK_COLOR, video),
    ...corredorDelVideo(video.capas, video, trajEntry, trajTarget, { color: TRAJ_LINE_COLOR, radiusMm: CORRIDOR_RADIUS_MM, opacity: CORRIDOR_OPACITY }),
  ] : SIN_LINEAS), [video, morphometry, trajEntry, trajTarget]);
  // Pone el modo vídeo y espera a que su escena cargue (MeshView publica la
  // cámara al terminar) y el lienzo tome la medida de la caja.
  const montarVideo = (capas: EntradaCapasVideo) => new Promise<PartsHandle>((resolve, reject) => {
    // Con la comparación abierta no hay escena de trabajo que grabar.
    if (comparacion) {
      reject(new Error("Sal de la comparación para grabar el vídeo del caso."));
      return;
    }
    if (!meshVisible || viewerLayout.hidden.includes("scene")) {
      reject(new Error("Abre la vista 3D para grabar el vídeo del caso."));
      return;
    }
    esperaVideo.current = reject;
    alEscenaLista.current = () => {
      // Dos fotogramas y un poco más: el lienzo sigue a la caja después de los rAF (ver captureScene).
      requestAnimationFrame(() => requestAnimationFrame(() => window.setTimeout(() => {
        if (esperaVideo.current !== reject) return;
        esperaVideo.current = null;
        if (partesVivas.current) resolve(partesVivas.current);
        else reject(new Error("La escena 3D no está lista."));
      }, 120)));
    };
    videoActivo.current = true;
    reponerModos.current = {
      paso: step,
      reponer: apartarModos(
        { oblicuo: viewMode === "oblique", recorrido: recorridoVaso, tubo: vistaTubo, marcado: pickMode },
        { oblicuo: (v) => setViewMode(v ? "oblique" : "default"), recorrido: setRecorridoVaso, tubo: setVistaTubo, marcado: setPickMode },
      ),
    };
    setVideo({ capas, visibles: { saco: false, dispositivos: [] }, sacoDeformado: null });
  });
  const salirVideo = () => {
    const rechazar = esperaVideo.current;
    esperaVideo.current = null;
    rechazar?.(new Error("Vídeo del caso cancelado."));
    if (!videoActivo.current) return;
    videoActivo.current = false;
    // El visor como estaba al entrar; si el vídeo lo cortó otro paso, no: lo
    // que estaba encendido era del paso de antes.
    const modos = reponerModos.current;
    reponerModos.current = null;
    if (modos && modos.paso === stepRef.current) modos.reponer();
    setSalidaVideo(true);
    alEscenaLista.current = () => setSalidaVideo(false);
    setVideo(null);
    setHudVideo(null);
  };
  const publicarVideo = (e: EstadoVideo) => {
    setHudVideo({ rotulo: e.rotulo, t: e.tMs, total: e.totalMs });
    const igual = (v: NonNullable<typeof video>) => v.visibles.saco === e.visibles.saco && v.visibles.dispositivos.join() === e.visibles.dispositivos.join()
      && v.sacoDeformado?.dispositivo === e.sacoDeformado?.dispositivo && v.sacoDeformado?.fotograma === e.sacoDeformado?.fotograma;
    setVideo((v) => (!v || igual(v) ? v : { ...v, visibles: e.visibles, sacoDeformado: e.sacoDeformado }));
  };
  // Lo que el vídeo necesita del caso, leído al pulsar. Nada del paciente.
  const datosVideo = (): DatosVideo => {
    if (!sessionId || !displayMeshUrl) throw new Error("Sin malla de vasos no hay vídeo del caso.");
    const malla = (k: "coils" | "stent") => devices.find((d) => d.kind === k)?.url ?? null;
    return {
      sessionId, morphometry, candidato: candidate ?? null, sitio: aneurysmSite,
      entrada: trajEntry, diana: trajTarget,
      linea: centerline ? { points: centerline.points, arcMm: centerline.arcMm } : null,
      // Proximal y distal del stent son el origen y el destino de la línea central.
      extremosStent: clSource && clTarget ? { proximal: clSource, distal: clTarget } : null,
      mallas: { coils: malla("coils"), stent: malla("stent") },
      vasos: { url: displayMeshUrl, color: VESSEL_COLOR, suavizar: displayMeshUrl === meshUrl },
      saco: morphometry?.sac_mesh_url ? { url: morphometry.sac_mesh_url, color: SAC_COLOR, id: "sac", silhouette: true } : null,
      lesion: lesion ? { centro: lesion, radioMm: lesionFrameRadiusMm(lesionDiam) } : null,
      colores: { clip: DEVICE_COLOR, coils: COIL_COLOR, stent: STENT_COLOR },
    };
  };
  const depsVideo = () => ({ datos: datosVideo(), api, camara: () => cameraRef.current, montar: montarVideo, publicar: publicarVideo, salir: salirVideo });
  const depsVideoRef = useRef(depsVideo);
  depsVideoRef.current = depsVideo;
  // Se publica UNA VEZ algo estable que lee por refs (como la captura y la grabación).
  const controlVideo = useMemo(() => crearVideoCaso({
    deps: () => depsVideoRef.current(),
    leerEscena: () => {
      const caja = cajaVideoRef.current, colores = coloresVideo.current;
      if (!videoActivo.current || !caja || !colores) return null;
      const captura: PaneShot["capture"] = meshCapture.current;
      return { width: caja.w, height: caja.h, grab: captura?.grab ?? null, colores };
    },
    preguntar: setPreguntaVideo,
  }), []);
  useEffect(() => {
    setCaseVideo(controlVideo);
    return () => { controlVideo.cortar(); setCaseVideo(null); };
  }, [controlVideo, setCaseVideo]);
  // Otro paso del pipeline corta el vídeo (y avisa a quien graba: no se entrega).
  useEffect(() => { controlVideo.cortar(); }, [step, controlVideo]);
  // ── «Ver la detección» (usePeliculaDeteccion) ───────────────────────── #
  const escenaDeteccion = useRef<EscenaDeteccion | null>(null);
  const deteccion = usePeliculaDeteccion({
    puede: step === "detect" && sceneHasMesh && !presentando && !recorrido && !recorridoVaso && !enVideo && !vistaTubo && pickMode === null,
    enGrande: viewerLayout.main === "scene" && !viewerLayout.hidden.includes("scene"),
    agrandar: () => {
      const antes = viewerLayout;
      setViewerLayout(promote(viewerLayout, "scene"));
      return () => setViewerLayout(antes);
    },
    camara: camera, escena: escenaDeteccion, activa: peliculaActiva,
    candidatos: candidates, ia: deIa, meta, foco: focusPoint, voxel: mprVoxel, setFocusMm, setVoxel: setMprVoxel,
    avisar: (t) => showHintRef.current(t),
  });
  const { enPelicula } = deteccion;
  /** Elegir el sitio que se visita, por el camino de siempre: un candidato, con
   *  la pregunta del panel si hay algo medido; uno de la IA, marcando su punto. */
  const elegirSitio = () => {
    const s = deteccion.guion?.sitios[deteccion.hud?.sitio ?? 0];
    deteccion.salir();
    if (!s) return;
    if (s.indice === null) requestLesion(s.p);
    else if (!requestCandidate(s.indice)) setSelectedCandidate(s.indice);
  };
  // ── Espera de la segmentación y llegada de la malla (meshSweep) ─────── #
  // Mientras segmenta, la malla que haya en el 3D (la gruesa de la vista
  // previa, o la anterior al re-segmentar) gira despacio; tocar el visor lo
  // para hasta la próxima. La malla que llega se descubre de pies a cabeza
  // con una franja en el frente: solo la de una segmentación lanzada aquí,
  // no la que trae «Reanudar».
  const giraEspera = segmentando && step === "segment" && meshScene && !!displayMeshUrl && !presentando && !recorrido && !enVideo;
  const [esperaTocada, setEsperaTocada] = useState(false);
  useEffect(() => { if (segmentando) setEsperaTocada(false); }, [segmentando]);
  useEffect(() => {
    if (!camera || !giraEspera || esperaTocada) return;
    camera.girar(GIRO_ESPERA_GRADOS_S, () => setEsperaTocada(true));
    return () => camera.girar(null);
  }, [camera, giraEspera, esperaTocada]);
  const urlAlSegmentar = useRef<string | null | undefined>(undefined);
  const [barridoMalla, setBarridoMalla] = useState<BarridoMalla | undefined>(undefined);
  useLayoutEffect(() => {
    if (segmentando) { if (urlAlSegmentar.current === undefined) urlAlSegmentar.current = meshUrl; return; }
    const antes = urlAlSegmentar.current;
    urlAlSegmentar.current = undefined;
    if (antes === undefined || !meshUrl || meshUrl === antes) return;
    setBarridoMalla((b) => ({ token: (b?.token ?? 0) + 1, url: meshUrl, color: HUD_RGB }));
  }, [segmentando, meshUrl]);

  // El giro: declarativo, para que vuelva solo si la escena se rehace (la
  // cámara nueva no sabe que giraba). Tocar el visor lo para.
  useEffect(() => {
    if (!camera || !escenaGira || !girando) return;
    camera.girar(GIRO_PRESENTACION_GRADOS_S, () => setGirando(false));
    return () => camera.girar(null);
  }, [camera, escenaGira, girando, presentacion?.escena]);
  // F1-222: la foto del informe. El mismo encuadre que «Centrar en la lesión»
  // pero solo de la cámara 3D (los cortes no se mueven) y con la cámara de
  // antes guardada, para devolver al profesional la vista que tenía.
  const framerRef = useRef<SceneFramer>(() => undefined);
  framerRef.current = (opciones) => {
    if (!lesion || !camera) return;
    const antes = camera.getState();
    camera.frame(lesion, lesionFrameRadiusMm(lesionDiam), { soloZona: opciones?.soloZona });
    return () => { if (antes) camera.setState(antes); };
  };
  const canFrame = !!lesion && !!camera;
  useEffect(() => {
    registerSceneFramer(canFrame ? (opciones) => framerRef.current(opciones) : null);
  }, [canFrame, registerSceneFramer]);
  useEffect(() => () => registerSceneFramer(null), [registerSceneFramer]);

  // `aviso`: un mensaje (tope de anotaciones, cine…) que hay que leer en
  // cualquier nivel del HUD; sin él es la pista del gesto, que esencial y
  // limpio esconden (hud.css).
  const [hint, setHint] = useState<{ text: string; aviso: boolean } | null>(null);
  // La animación de desvanecido corre una vez, al montar el div: reaparecer al
  // cambiar la principal necesita un nodo nuevo (de ahí `key`) o se vería ya apagada.
  const [hintSeq, setHintSeq] = useState(0);
  // Antes que finishAnnotation, que la usa para el aviso del tope.
  const showHintText = useCallback((text: string, aviso = true) => {
    setHint({ text, aviso });
    setHintSeq((n) => n + 1);
  }, []);
  showHintRef.current = showHintText;
  // El retiro va en un efecto y no en `showHintText`: el doble montaje de
  // StrictMode limpia un temporizador armado a mano y, con la pista ya marcada
  // como vista, nada lo rearmaba (la pista se quedaba en el estado).
  useEffect(() => {
    if (!hint) return;
    const t = setTimeout(() => setHint(null), 3000);
    return () => clearTimeout(t);
  }, [hint, hintSeq]);
  const showHint = useCallback((kind: HintKind) => showHintText(HINT_TEXT[kind], false), [showHintText]);

  // Pista del nivel de textos («TEXTOS esencial»), arriba y 1,2 s. Aparte de la
  // de la vista: esa la esconden los niveles y, al cargar, el cambio de pista de
  // la principal (llega la sesión) la pisaría antes de leerse. Sirve también
  // para otros avisos de la distribución que no pueden esconderse en limpio.
  const [levelHint, setLevelHint] = useState<{ text: string; seq: number } | null>(null);
  const levelHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showLevelHintText = useCallback((text: string, ms = 1200) => {
    setLevelHint((p) => ({ text, seq: (p?.seq ?? 0) + 1 }));
    if (levelHintTimer.current) clearTimeout(levelHintTimer.current);
    levelHintTimer.current = setTimeout(() => setLevelHint(null), ms);
  }, []);
  // «TEXTOS», no «HUD» (F1-114): es el nombre del grupo de la cabecera.
  const showLevelHint = useCallback((level: HudLevel) => showLevelHintText(`TEXTOS ${level}`), [showLevelHintText]);
  const changeHudLevel = useCallback((level: HudLevel) => {
    setHudLevel(level);
    showLevelHint(level);
  }, [setHudLevel, showLevelHint]);
  // Al abrir el visor fuera de completo se dice una vez: si no, un HUD
  // esencial heredado de la última sesión parecería un visor roto.
  useEffect(() => {
    if (hudLevelRef.current !== "completo") showLevelHint(hudLevelRef.current);
    return () => { if (levelHintTimer.current) clearTimeout(levelHintTimer.current); };
  }, [showLevelHint]);

  // Cierra el borrador como anotación nueva: queda elegida y el modo se desarma.
  const finishAnnotation = useCallback((points: Vec3[], plane: AnnotationPlane | null) => {
    const kind = kindOfMode(pickMode);
    if (!kind) return;
    // WHY: el servidor no acepta más de ANNOTATIONS_MAX y cada PUT lleva la
    // lista entera; la 201 dejaría sin guardar todo lo que viniera después.
    if (annotations.length >= ANNOTATIONS_MAX) {
      setAnnotationDraft([]);
      setPickMode(null);
      showHintText(`Máximo ${ANNOTATIONS_MAX} anotaciones por sesión`);
      return;
    }
    const a: Annotation = {
      id: newId(), kind, points, plane, label: "", note: "",
      visible: true, created_at: new Date().toISOString(), created_by: "",
    };
    // WHY: la etiqueta se calcula sobre la lista vigente, no sobre la del
    // render; dos cierres en el mismo tick darían la misma.
    setAnnotations((p) => [...p, { ...a, label: nextLabel(kind, p) }]);
    setSelectedAnnotation(a.id);
    // El marcador existe para llevar una nota: el panel se abre con su campo enfocado.
    if (kind === "marcador") setNoteFocusRequest(a.id);
    setAnnotationDraft([]);
    setPickMode(null);
  }, [pickMode, annotations.length, setAnnotations, setSelectedAnnotation, setAnnotationDraft, setPickMode, setNoteFocusRequest, showHintText]);

  // VINI 3D: «Marcar aquí» en el IVUS deja un marcador en el punto de la línea
  // donde va el recorrido. Es una anotación más: se guarda con ellas, se ve en
  // la vista longitudinal y entra en el informe.
  const marcasLinea = useMemo(() => marcasEnLinea(annotations, centerline), [annotations, centerline]);
  const marcarEnRecorrido = useCallback((nota: string) => {
    const t = centerlineRef.current;
    if (!t || t.points.length === 0) return;
    if (annotations.length >= ANNOTATIONS_MAX) { showHintText(`Máximo ${ANNOTATIONS_MAX} anotaciones por sesión`); return; }
    const mm = progresoRecorrido.leer();
    const p = t.points[indexAtArc(t.arcMm, mm)];
    const donde = `VINI 3D, ${cifra(mm, 1)} mm`;
    const a: Annotation = {
      id: newId(), kind: "marcador", points: [[p[0], p[1], p[2]]], plane: null, label: "",
      note: nota ? `${donde}: ${nota}` : donde,
      visible: true, created_at: new Date().toISOString(), created_by: "",
    };
    setAnnotations((prev) => [...prev, { ...a, label: nextLabel("marcador", prev) }]);
    showHintText(`Marcador guardado a ${cifra(mm, 1)} mm: entra en el informe`);
  }, [annotations.length, progresoRecorrido, setAnnotations, showHintText]);

  // Corte de la región en curso: se fija con su primer punto.
  const draftPlaneRef = useRef<AnnotationPlane | null>(null);
  // `plane` es el corte del clic (null en el 3D); una regla o un ángulo pueden
  // mezclar cortes y 3D, y se quedan con el corte del último clic.
  const addAnnotationPoint = useCallback((xyz: Vec3, plane: AnnotationPlane | null) => {
    const kind = kindOfMode(pickMode);
    if (!kind) return;
    if (kind === "region") {
      // WHY: una región es un contorno sobre un corte; en la malla 3D sus puntos
      // no caen en un plano y el área no significaría nada. El aviso lo dice.
      if (!plane) return;
      // Y un solo corte: un punto en otra celda, o tras mover la rueda, haría
      // un contorno alabeado que no se enseña entero en ningún corte.
      const first = draftPlaneRef.current;
      if (annotationDraft.length === 0) draftPlaneRef.current = plane;
      else if (!first || first.plane !== plane.plane || first.index !== plane.index) return;
    }
    const step = addPoint(kind, annotationDraft, xyz);
    if (step.done) finishAnnotation(step.done, plane);
    else setAnnotationDraft(step.draft);
  }, [pickMode, annotationDraft, finishAnnotation, setAnnotationDraft]);

  const onAnnotationKey = useCallback((key: "Enter" | "Backspace" | "Escape") => {
    if (key === "Escape") { setAnnotationDraft([]); setPickMode(null); return; }
    if (key === "Backspace") { setAnnotationDraft(removeLast); return; }
    if (pickMode !== "anot_region") return;
    const points = closeRegion(annotationDraft);
    if (points && draftPlaneRef.current) finishAnnotation(points, draftPlaneRef.current);
  }, [pickMode, annotationDraft, finishAnnotation, setAnnotationDraft, setPickMode]);

  // En Detección, sin herramienta armada, un clic sobre la malla elige el
  // candidato cuyo saco contiene el punto (aceptado o descartado visible).
  const candidatePick = step === "detect" && pickMode === null && allCandidates.length > 0;
  const onPick = useCallback(
    (xyz: [number, number, number]) => {
      if (pickMode === null) {
        if (!candidatePick) return;
        const i = nearestCandidate(xyz, allCandidates, showRejectedIn3d, candidates.length);
        if (i !== null && i !== selectedCandidate) {
          // Con algo medido, el panel pregunta antes (borra morfometría y decisión).
          if (morphometry && requestCandidate(i)) return;
          candidateFromScene.current = true;
          setSelectedCandidate(i);
        }
        return;
      }
      // Cualquier punto marcado en el 3D es también el nuevo foco común: los
      // cortes van a él; la cámara 3D no se mueve (ver focusFromPick).
      focusFromPick.current = syncViews && !!meta;
      focusFromMm(xyz);
      if (pickMode === "cl_source") { setClSource(xyz); setPickMode(null); }
      else if (pickMode === "cl_target") { setClTarget(xyz); setPickMode(null); }
      // P10: los tres clics del stent se encadenan solos: proximal → distal → saco.
      else if (pickMode === "stent_prox") { setClSource(xyz); setPickMode("stent_dist"); }
      else if (pickMode === "stent_dist") { setClTarget(xyz); setPickMode("stent_saco"); }
      else if (pickMode === "stent_saco") { setStentSac(xyz); setPickMode(null); }
      else if (pickMode === "neck_origin") { setNeckOrigin(xyz); setPickMode(null); }
      else if (pickMode === "neck_dome") { setNeckDome(xyz); setPickMode(null); }
      else if (pickMode === "crop_center") { setCropCenter(xyz); setPickMode(null); }
      else if (pickMode === "lesion_mark") { setLesionMark(xyz); setPickMode(null); }
      // Ángulo de bifurcación: los tres clics se encadenan solos.
      else if (pickMode === "bif_madre") { setBifPunto("madre", xyz); setPickMode("bif_hija1"); }
      else if (pickMode === "bif_hija1") { setBifPunto("hija1", xyz); setPickMode("bif_hija2"); }
      else if (pickMode === "bif_hija2") { setBifPunto("hija2", xyz); setPickMode(null); }
      else if (pickMode === "ctl_entrada" || pickMode === "ctl_rama") {
        const papel = pickMode === "ctl_entrada" ? "entrada" as const : "rama" as const;
        setControl((c) => ({ ...c, clic: { p: xyz, papel } }));
        setPickMode(null);
      }
      // Sigue armado: borrar una pieza y tener que rearmar para la siguiente
      // convierte una limpieza de diez clics en veinte.
      else if (pickMode === "erase_piece") { setErasePick(xyz); }
      else if (pickMode === "traj_entry") { setTrajEntry(xyz); setPickMode(null); }
      else if (pickMode === "traj_target") { setTrajTarget(xyz); setPickMode(null); }
      // Sigue armado: el borde necesita al menos tres puntos para un plano.
      // Se suma sobre la lista actual (forma funcional): esta función queda
      // memorizada y su copia de neckRim era la de cuando se armó el modo, así
      // que cada clic sustituía al anterior y el borde nunca pasaba de 1.
      else if (pickMode === "neck_rim") { setNeckRim((prev) => [...prev, xyz]); }
      else if (pickMode === "scissors") { setScissorsPoints((prev) => [...prev, xyz]); }
      else if (kindOfMode(pickMode)) addAnnotationPoint(xyz, null);
    },
    // Todo lo que lee va aquí: con una dependencia de menos, la función se
    // queda con valores de un render anterior (así se perdían los puntos del
    // borde y la elección de candidato veía la lista de antes de re-detectar).
    [morphometry, pickMode, candidatePick, allCandidates, showRejectedIn3d, candidates.length, selectedCandidate, setSelectedCandidate, addAnnotationPoint, setClSource, setClTarget, setStentSac, setBifPunto, setControl, setNeckOrigin, setNeckDome, setCropCenter, setLesionMark, setErasePick, setTrajEntry, setTrajTarget, setNeckRim, setScissorsPoints, setPickMode, focusFromMm, syncViews, meta],
  );

  // Un marcado se hace sobre la malla: si la escena es una vista lateral, sube
  // a principal, porque en una celda pequeña ni se apunta ni se lee el aviso.
  // Las anotaciones no: se marcan también en los cortes, y la región solo en ellos.
  // El puerto tampoco: sus puntos se marcan solo en los cortes (y sin malla).
  useEffect(() => {
    if (pickMode !== null && kindOfMode(pickMode) === null && !esModoDePuerto(pickMode) && viewerLayout.main !== "scene") setViewerLayout(promote(viewerLayout, "scene"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickMode]);

  // Sin ningún corte a la vista no hay dónde marcar el puerto: se abre el axial.
  useEffect(() => {
    if (!esModoDePuerto(pickMode)) return;
    if (!visiblePanes(viewerLayout).some((id) => id === "axial" || id === "coronal" || id === "sagital")) {
      setViewerLayout(togglePane(viewerLayout, "axial"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickMode]);

  // El clic de un corte con un modo de puerto armado fija A o B y pasa al siguiente modo.
  const marcarPuerto = useCallback((xyz: Vec3) => {
    if (pickMode !== "port_a" && pickMode !== "port_b") return;
    const r = alMarcarPuerto(pickMode, xyz, puerto);
    setPuerto(r.puerto);
    setPickMode(r.siguiente);
  }, [pickMode, puerto, setPuerto, setPickMode]);

  // Configuración por plano. El eje vertical de coronal/sagital es 1 − f(z)
  // porque se ven con superior arriba (como los PNG); axial no se voltea. Las
  // líneas de referencia van en las mismas coordenadas que el crosshair: en
  // cada plano marcan dónde lo cortan los otros dos.
  const f = (n: number, i: number) => (n > 1 ? i / (n - 1) : 0.5);
  const annotationKind = kindOfMode(pickMode);
  const planeCfg = (plane: Plane) => ({ ...planeNav(plane), ...planeAnnotation(plane) });
  // Lo que cada corte necesita para marcar anotaciones con el índice que enseña.
  const planeAnnotation = (plane: Plane) => {
    const index = plane === "axial" ? mprVoxel.z : plane === "coronal" ? mprVoxel.y : mprVoxel.x;
    const dp = draftPlaneRef.current;
    return {
      annotationMode: annotationKind !== null || esModoDePuerto(pickMode),
      annotationKind,
      // La región se proyecta solo en su propio corte: en otro sus px no significan nada.
      annotationDraft: annotationKind !== "region" || (dp?.plane === plane && dp.index === index) ? annotationDraft : [],
      onPlaneClickMm: (p: Vec3) => (esModoDePuerto(pickMode) ? marcarPuerto(p) : addAnnotationPoint(p, { plane, index })),
      onAnnotationKey,
    };
  };
  const planeNav = (plane: Plane) => {
    const vox = mprVoxel;
    const set = (v: Partial<typeof vox>) => setMprVoxel({ ...vox, ...v });
    // Un clic en un corte, con SINCRO, es el nuevo foco de todo (el 3D
    // incluido); setFocusMm deja el mismo vóxel en mprVoxel.
    const click = (v: Partial<typeof vox>) => {
      if (syncViews && meta) setFocusMm(voxelToMm({ ...vox, ...v }, meta), meta);
      else set(v);
    };
    if (plane === "axial") return {
      index: vox.z, crosshair: { u: f(nx, vox.x), v: f(ny, vox.y) },
      referenceLines: { u: f(nx, vox.x), v: f(ny, vox.y) },      // sagital vertical, coronal horizontal
      onIndexChange: (i: number) => set({ z: i }),
      onPlaneClick: (u: number, v: number) => click({ x: clampIdx(nx, u), y: clampIdx(ny, v) }),
    };
    if (plane === "coronal") return {
      index: vox.y, crosshair: { u: f(nx, vox.x), v: 1 - f(nz, vox.z) },
      referenceLines: { u: f(nx, vox.x), v: 1 - f(nz, vox.z) },
      onIndexChange: (i: number) => set({ y: i }),
      onPlaneClick: (u: number, v: number) => click({ x: clampIdx(nx, u), z: clampIdx(nz, 1 - v) }),
    };
    return {
      index: vox.x, crosshair: { u: f(ny, vox.y), v: 1 - f(nz, vox.z) },
      referenceLines: { u: f(ny, vox.y), v: 1 - f(nz, vox.z) },
      onIndexChange: (i: number) => set({ x: i }),
      onPlaneClick: (u: number, v: number) => click({ y: clampIdx(ny, u), z: clampIdx(nz, 1 - v) }),
    };
  };

  // Sin malla, la escena ES el corte axial: el principal enseña cortes aunque
  // su celda se llame «scene».
  const sceneIsSlice = meshScene && !meshVisible && !!sessionId && !!meta;
  // La principal que se ve (en CUATRO con VOLUMEN de principal, la 3D).
  const visibleMain = viewerLayout.main;

  // La pista del panel principal ocupaba la esquina para siempre; ahora aparece
  // 3 s cuando cambia lo que hay en él y se desvanece (la animación de
  // .hud-hint dura lo mismo). El texto depende de si el principal es girable
  // (3D o VOLUMEN) o un corte; en cualquier otro caso (oblicuo, sin sesión) no
  // hay nada que enseñar. «?» ya no la repite: abre la hoja de atajos, que
  // tiene todas las teclas y no se desvanece.
  // Girable (3D con malla), corte o VOLUMEN: lo decide mainHintKind (hint.ts).
  const hintKind = mainHintKind({ hudLevel, main: visibleMain, sceneHasMesh, sceneIsSlice });
  useEffect(() => {
    if (hintKind) {
      if (shouldShowHint(hintKind, window.sessionStorage)) showHint(hintKind);
    } else {
      // Solo se retira la pista del gesto: un aviso en pantalla (p. ej. el tope
      // de anotaciones) no es de este efecto.
      setHint((h) => (h && !h.aviso ? null : h));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hintKind]);

  // Hoja «Atajos». Viewer solo la ABRE con «help»: el cierre (Esc, «?», clic
  // fuera) es de la hoja. Si los dos alternaran con el mismo «?», según el
  // orden de las escuchas se cerraría y se volvería a abrir en la misma tecla;
  // la ref se lee en el momento de la tecla, antes del nuevo render.
  const [sheetOpen, setSheetOpen] = useState(false);
  const { askDelete: askDeleteAnnotation, deleteDialog: annotationDeleteDialog } = useAnnotationDelete();
  const sheetOpenRef = useRef(sheetOpen);
  sheetOpenRef.current = sheetOpen;
  const openSheet = useCallback(() => { if (!sheetOpenRef.current) setSheetOpen(true); }, []);
  const closeSheet = useCallback(() => setSheetOpen(false), []);

  // Atajos del visor que reenvía Workspace (vtk/shortcuts). Actúan sobre la
  // celda enfocada; sin foco todavía, sobre la principal, que es la que se mira.
  const onShortcut = (id: string) => {
    // Con la hoja abierta el visor queda detrás: una tecla no puede cambiarlo sin verse.
    if (sheetOpenRef.current) return;
    const pane = shortcutPane(focusedPane, viewerLayout);
    switch (id) {
      case "sync": setSyncViews(!syncViews); return;
      case "center-lesion": if (lesion) centerOnLesion(); return;
      // Ningún atajo mira el nivel: en limpio todos siguen actuando.
      case "hud-cycle": {
        // De la ref, adelantada aquí: dos H antes del siguiente render avanzan dos.
        const next = nextHudLevel(hudLevelRef.current);
        hudLevelRef.current = next;
        changeHudLevel(next);
        return;
      }
      case "help": openSheet(); return;
      case "anot-regla": case "anot-angulo": case "anot-region": case "anot-marcador": {
        // Misma tecla otra vez desarma; setPickMode ya vacía el borrador al cambiar.
        const m = ANNOTATION_MODES[id.slice(5) as keyof typeof ANNOTATION_MODES];
        setPickMode(pickMode === m ? null : m);
        return;
      }
      case "anot-borrar":
        // Pregunta antes, como la fila del panel (F1-6): Supr sobre el visor
        // borraba la anotación elegida sin aviso ni deshacer.
        if (selectedAnnotation) askDeleteAnnotation(selectedAnnotation);
        return;
      case "anot-deshacer-punto":
        if (annotationDraft.length > 0) onAnnotationKey("Backspace");
        return;
      case "cine-toggle": toggleCine(pane); return;   // sin recorrido (3D) no hace nada
      case "cine-faster": bumpFps(1); return;
      case "cine-slower": bumpFps(-1); return;
      // Escape llega de Workspace esté donde esté el foco: el espacio arranca el
      // cine desde cualquier sitio y Escape tiene que pararlo igual.
      case "escape": setCine(null); return;
      case "center":
        // La escena es oblicuo o corte axial (sin malla) con encuadre propio;
        // si no, 3D o CORTES 3D de MeshView, que encuadra con su propia cámara.
        if (pane === "scene" && viewMode !== "oblique" && !sceneIsSlice) camera?.setView("fit");
        else paneFits.current.get(pane)?.();
        return;
    }
  };
  // Dónde va la pista de la principal (hud.css): bajo la cinta de rumbo en la
  // escena 3D y, en VOLUMEN, bajo la fila de controles de arriba.
  // En CUATRO con VOLUMEN de principal la pista va en la 3D (layoutGrid).
  const hintPlace = visibleMain === "mip" ? " hud-hint-vol" : visibleMain === "scene" ? " hud-hint-cinta" : "";
  // Por ref: la escucha se pone una vez y siempre ve el estado del último render.
  const onShortcutRef = useRef(onShortcut);
  onShortcutRef.current = onShortcut;
  useEffect(() => {
    const on = (e: Event) => onShortcutRef.current(String((e as CustomEvent).detail));
    window.addEventListener("viewer:shortcut", on);
    return () => window.removeEventListener("viewer:shortcut", on);
  }, []);

  // «Ir» del panel de anotaciones. Llega por evento porque la meta del volumen
  // (mm → vóxel) solo la tiene el visor. El foco va al centroide; con corte
  // propio, ese corte se fija a su índice exacto: el centroide de una regla
  // trazada en AX 152 podría redondear a 151 y la regla no se vería.
  const focusAnnotation = (id: string) => {
    const a = annotations.find((x) => x.id === id);
    if (!a || !meta || a.points.length === 0) return;
    const c = centroid(a.points);
    volarAlFoco.current = syncViews;
    setFocusMm(c, meta);
    if (a.plane) setMprVoxel({ ...mmToVoxel(c, meta), [PLANE_AXIS[a.plane.plane]]: a.plane.index });
    // Sin SINCRO la cámara 3D no sigue al foco; «Ir» es una petición explícita.
    if (!syncViews) camera?.focus(c, { volar: true });
  };
  // «Ver» de un sitio de la IA: los cortes van al punto y la cámara lo encuadra,
  // como «Centrar en la lesión». Por evento, por lo mismo que «Ir».
  const verPunto = (p: Vec3) => {
    if (!meta) return;
    deteccion.salir();
    setFocusMm(p, meta);
    camera?.frame(p, lesionFrameRadiusMm(0), { volar: true });
  };
  const verPuntoRef = useRef(verPunto);
  verPuntoRef.current = verPunto;
  useEffect(() => {
    const on = (e: Event) => verPuntoRef.current((e as CustomEvent<Vec3>).detail);
    window.addEventListener("viewer:ver-punto", on);
    return () => window.removeEventListener("viewer:ver-punto", on);
  }, []);

  const focusAnnotationRef = useRef(focusAnnotation);
  focusAnnotationRef.current = focusAnnotation;
  useEffect(() => {
    const on = (e: Event) => focusAnnotationRef.current(String((e as CustomEvent).detail));
    window.addEventListener("viewer:focus-annotation", on);
    return () => window.removeEventListener("viewer:focus-annotation", on);
  }, []);

  // Los preajustes de ventana viven en cada celda de corte no compacta, bajo
  // su lectura W/L (los monta SliceView): antes solo en la principal, y una
  // lateral no tenía cómo elegir uno. Fuera de TC no hay presets HU con
  // sentido clínico: se derivan de la meta y de la banda activa (vista previa
  // viva mientras se ajusta el umbral; si no, la banda de vasos del volumen,
  // que sobrevive a la segmentación).
  const wlPresets = meta
    ? windowPresets(meta, previewBand ?? vesselBand)
    : [];

  // `captureAs`: con qué nombre registra su captura. Casi siempre el propio
  // panel; pero sin malla la escena ES un corte axial, y registrándose como
  // «axial» chocaba con el axial lateral: la escena quedaba sin captura
  // («SIN IMAGEN» en el principal) y, al desmontarse uno, el otro perdía la suya.
  // `ctx.compact` lo decide el ancho REAL de la celda (ViewerGrid), no si es la
  // principal: una principal estrecha también necesita el HUD reducido.
  const renderPane = (id: PaneId, ctx: PaneContext, captureAs: PaneId = id): ReactNode => {
    const compact = ctx.compact;
    const active = ctx.isMain;
    if (id === "scene") return renderScene(ctx);
    if (id === "mip") {
      // El MIP necesita el volumen en el navegador (WebGL2 + vtkImageData);
      // sin él la celda dice por qué está vacía en lugar de quedarse negra.
      if (!meta || !clientVol.image) {
        return (
          <HudFrame label="VOLUMEN" active={active}>
            {metaError ? <VolumeLoadFailed onRetry={retryMeta} /> : (
              <HudReadout at="bl" lines={[volumeStateLabel({ series: !!series, webgl2: hasWebGL2(), error: clientVol.error })]} />
            )}
          </HudFrame>
        );
      }
      // Acumula en el eje elegido en su HUD; sin elección, en el del corte que
      // se está recorriendo: el del panel principal si es coronal o sagital;
      // si no (axial, 3D, MIP), el axial.
      const mipPlane: Plane = volumeAxis;
      return (
        // Los Suspense esperan al código de la vista, no al volumen: «visor».
        <Suspense fallback={<ViewerLoading label="Cargando visor…" />}>
          <MipView image={clientVol.image} meta={meta} orientation={orientation} compact={compact} plane={mipPlane} onPlaneChange={setMipPlane} registerCapture={regPane("mip")} registerFit={regFit("mip")}
            overlay={cineBarFor("mip", compact)} showInset={hudLevel !== "limpio"} vesselBand={vesselBand} lesion={mipLesion} />
        </Suspense>
      );
    }
    if (!meta || !sessionId) {
      // Con la meta caída tras los reintentos, decirlo: «CARGANDO…» se quedaba
      // para siempre porque dependía de que hubiera serie, no de la meta (F1-8).
      return (
        <HudFrame label={id.toUpperCase()}>
          {/* Los cortes tienen ruta sin WebGL2 (MprView): aquí no cuenta. */}
          {metaError ? <VolumeLoadFailed onRetry={retryMeta} /> : <HudReadout at="bl" lines={[volumeStateLabel({ series: !!series, webgl2: true, error: null })]} />}
        </HudFrame>
      );
    }
    const c = planeCfg(id);
    // El tinte de banda solo tiene sentido mientras se ajusta el umbral.
    const band = step === "segment" ? previewBand : null;
    if (legacy) {
      return (
        <div style={{ position: "relative", width: "100%", height: "100%" }}>
          {/* Ruta sin WebGL2: MprView no tiene selector de preajustes. */}
          <MprView sessionId={sessionId} meta={meta} plane={id} compact={compact} showSlider={!compact} wc={mprWl?.wc} ww={mprWl?.ww} band={band}
            index={c.index} onIndexChange={c.onIndexChange} crosshair={c.crosshair} onPlaneClick={c.onPlaneClick} onWindowLevel={(wc, ww) => setMprWl({ wc, ww })} />
          {!hasWebGL2() && <HudFrame><HudReadout at="tr" lines={["SIN WEBGL2 · VISOR REDUCIDO"]} tone="warn" /></HudFrame>}
        </div>
      );
    }
    return (
      <Suspense fallback={<ViewerLoading label="Cargando visor…" />}>
        <SliceView image={clientVol.image!} meta={meta} plane={id} index={c.index} onIndexChange={c.onIndexChange}
          wc={mprWl?.wc ?? meta.wc} ww={mprWl?.ww ?? meta.ww} onWindowLevel={(wc, ww) => setMprWl({ wc, ww })}
          onWindowLevelReset={() => setMprWl(null)} presets={wlPresets}
          onPreset={(preset) => setMprWl(preset.reset ? null : { wc: preset.wc, ww: preset.ww })}
          crosshair={c.crosshair} onPlaneClick={c.onPlaneClick} referenceLines={c.referenceLines}
          freeSegment={showFreePlane ? sliceSegment(freePlane, mprVoxel, meta, id, c.index) : null}
          band={band} orientation={orientation}
          active={active} compact={compact} registerCapture={regPane(captureAs)} registerFit={regFit(captureAs)}
          annotationMode={c.annotationMode} annotationKind={c.annotationKind} annotationDraft={c.annotationDraft}
          onPlaneClickMm={c.onPlaneClickMm} onAnnotationKey={c.onAnnotationKey}
          annotationShapes={(box: Box) => shapesForSlice(annotations,
            c.annotationKind && c.annotationDraft.length > 0 ? { kind: c.annotationKind, points: c.annotationDraft } : null,
            id, c.index, meta, box, { compact, selected: selectedAnnotation })
            .concat(formasDelPuerto(puerto, id, c.index, meta, box))} />
      </Suspense>
    );
  };

  // La escena: 3D / volumen / oblicuo, o el corte axial mientras no hay malla.
  // Todo el cromo es HUD: lecturas en mono y grupos de conmutadores sin fondo,
  // en esquinas que no pisan las lecturas propias de SliceView (bl/br/tr).
  const renderScene = (ctx: PaneContext): ReactNode => {
    // `compact` es el tamaño de la celda; `isMain`, si es la principal: una
    // principal estrecha va compacta pero sigue siendo la activa.
    const { compact, isMain } = ctx;
    const isMesh = sceneHasMesh;
    // Dispositivos y bandas de perforantes comparten esquina: en el paso de
    // dispositivos pueden verse las dos cosas a la vez. Las bandas salen de
    // los radios del resultado, no de constantes de aquí.
    const br: HudLine[] = [];
    if (isMesh && showDevice) {
      for (const d of devices) {
        br.push({ text: DEVICE_LABEL[d.kind].toUpperCase(), color: `rgb(${d.color.map((c) => Math.round(c * 255)).join(",")})` });
      }
      if (showField && clipField) br.push(...legendLines(clipField.summary));
    }
    if (isMesh && controlOn) br.push(...leyendaDeControl(control));
    if (isMesh && meshUrl && !controlOn && visiblePerforators.length > 0 && (step === "morpho" || step === "treatment" || step === "devices")) {
      for (const b of perforatorBands) br.push({ text: b.label, color: b.color });
    }
    // Con leyenda abajo a la derecha, el recuadro del maniquí sube encima de ella.
    const insetRaised = !compact && br.length > 0;
    let body: ReactNode;
    let mode: string | null = null;
    // El cuerpo dibuja su propio HudFrame (esquinas y rótulo): el marco de la
    // escena no repite ni esquinas, ni rótulo, ni la lectura del modo.
    let bodyFramed = sceneIsSlice;
    if (viewMode === "oblique" && sessionId && meta) {
      // Sin WebGL2 o sin volumen en el cliente, el oblicuo del servidor (PNG),
      // que no trae marco: ese sí lleva el de la escena.
      if (legacy || !clientVol.image) {
        body = <ObliqueMprView sessionId={sessionId} wc={mprWl?.wc ?? meta.wc} ww={mprWl?.ww ?? meta.ww} />;
        mode = "OBLICUO";
      } else {
        // En PLANO la posición del cine es un desplazamiento, no un punto de la línea.
        const walkIndex = obliqueWalk === "vaso" ? (cinePosition("scene")?.index ?? 0) : 0;
        body = (
          <Suspense fallback={<ViewerLoading label="Cargando visor…" />}>
            <ObliqueView image={clientVol.image} meta={meta} wc={mprWl?.wc ?? meta.wc} ww={mprWl?.ww ?? meta.ww}
              onWindowLevel={(wc, ww) => setMprWl({ wc, ww })} onWindowLevelReset={() => setMprWl(null)} active={isMain} compact={compact}
              registerCapture={registerMeshCapture} registerFit={regFit("scene")} overlay={cineBarFor("scene", compact)} overlayMm={circulosDelPuerto}
              walk={centerline ? { mode: obliqueWalk, index: walkIndex, count: centerline.points.length,
                                   diameterMm: 2 * (centerline.radiiMm[walkIndex] ?? 0) } : null}
              onWalkChange={(w) => {
                setObliqueWalk(w);
                // Al pasar a VASO el Oblicuo se pone ya sobre el vaso, sin esperar al primer paso.
                if (w === "vaso" && centerline) goToTrackIndex(currentTrackIndex() ?? 0);
              }}
              onStep={obliqueWalk === "vaso" && centerline ? (step) => { const i = currentTrackIndex() ?? 0; goToTrackIndex(applyStep(i, step, centerline.points.length)); } : undefined} />
          </Suspense>
        );
        bodyFramed = true;
      }
    } else if (isMesh) {
      // F1-154: tras «Medir saco cerrado» la capa del saco sustituye al
      // localizador, la escena se rehace y MeshView reencuadraba al candidato:
      // la vista desde la que se habían puesto las marcas se perdía. Con un
      // marcado armado o una medida a mano en Morfometría se conserva la cámara.
      body = (
        <Suspense fallback={<ViewerLoading label="Cargando visor…" />}>
          <MeshView layers={layers} markers={recorrido || enVideo || enPelicula || controlOn ? SIN_MARCAS : markers} trazo={recorrido || enVideo || enPelicula || controlOn ? null : trazoLinea} focus={recorrido || vistaTubo || enVideo || enPelicula ? null : focusMarker} planes={recorrido || enVideo || enPelicula ? SIN_PLANOS : planesConPuerto}
            lines={recorrido || enPelicula || controlOn ? SIN_LINEAS : enVideo ? lineasVideo : lines} labels={deteccion.rotulos ?? (recorrido || enVideo ? SIN_ROTULOS : meshLabels)} cropPreview={enVideo ? null : cropPreview}
            boxPreview={step === "segment" && !enVideo ? boxCut : null} referenceDiameterMm={referenceDiameterMm} pickMode={!enVideo && !enPelicula && ((pickMode !== null && !esModoDePuerto(pickMode)) || candidatePick)} onPick={onPick} onPickMiss={onPickMiss} focusUrl={enVideo ? undefined : focusUrl} registerCapture={registerMeshCapture} registerCamera={registerCamera} registerParts={registrarPartes}
            preserveCamera={enVideo || salidaVideo || step === "devices" || camaraPorMapa || vistaTubo || !cameraMayMove({ pickMode, justMeasuredManually: step === "morpho" && !!hudManualTag(morphometry) })}
            handles={recorrido || vistaTubo || enVideo || enPelicula || controlOn ? SIN_ASAS : sceneHandles} onHandleDrag={onSceneHandleDrag} onHandleDoubleClick={onHandleDoubleClick}
            onLayerLoaded={onLayerLoaded} slicePlanes={enVideo ? null : slicePlanesProp}
            orientation={orientation} onCameraChange={onCameraChange} insetRaised={insetRaised} showInset={hudLevel !== "limpio" && !presentando && !enVideo && !enPelicula}
            entrada={enVideo ? undefined : deteccion.retenida && entradaCandidatos ? { ...entradaCandidatos, retenida: true } : entradaCandidatos} escenaDeteccion={escenaDeteccion} montaje={controlOn ? montajeControl : null} barrido={enVideo ? undefined : barridoMalla}
            anchoMinimoPx={enVideo ? ANCHO_VIDEO_PX : null} />
        </Suspense>
      );
      mode = viewMode === "slices3d"
        ? (clientVol.image ? "CORTES 3D" : hasWebGL2() ? "CORTES 3D · CARGANDO VOLUMEN" : "CORTES 3D · SIN WEBGL2")
        : segPreview ? "3D · MALLA GRUESA" : "3D";
    } else if (sceneIsSlice) {
      body = renderPane("axial", ctx, "scene");
    } else if (metaError) {
      body = <VolumeLoadFailed onRetry={retryMeta} />;
    } else {
      body = (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: ".08em", textTransform: "uppercase", color: "var(--hud-text-dim)" }}>
            {series ? "Cargando vista previa del volumen…" : "Carga una serie DICOM para comenzar"}
          </div>
        </div>
      );
    }

    // Arriba a la izquierda: el paso, el candidato y el estado de la vista previa.
    const tl: string[] = [controlOn ? "CONTROL DE LAS ARTERIAS" : STEP_SCENE[step]?.toUpperCase() ?? ""];
    if (candidate && (step === "detect" || (isMesh && focusUrl))) {
      // F1-158: el Ø medido si lo hay; si no, la estimación del detector con «est.».
      tl.push(hudCandidateLine(candidate, morphometry, candidateNameAt(candidates, rejectedCandidates, selectedCandidate)));
      // F1-156: dice que la medida salió de las marcas, no del saco automático.
      const manualTag = hudManualTag(morphometry);
      if (manualTag) tl.push(manualTag);
    }
    if (previewActive && previewBand) {
      const u = unitFor(meta?.modality);
      tl.push(`VISTA PREVIA · CAPTURA [${Math.round(previewBand[0])}${u}, ${Math.round(previewBand[1])}${u}]`);
    }
    if (meshScene && segPreview) tl.push("PULSA «SEGMENTAR» PARA LA MALLA FINAL");
    if (isMesh && gizmoOn && gizmoClip) tl.push(gizmoReadout(gizmoClip));

    // Leyendas de la escena 3D: cada línea lleva la muestra del color con que
    // la escena dibuja lo que nombra; sin ella, «Ø CUELLO» no dice cuál de los
    // trazos es el cuello. Los colores son los de MO_*_COLOR.
    const bl: HudLine[] = [];
    if (isMesh && overlay && morphometry) {
      // El cuello y lo que cuelga de él se anulan cuando no se pudo medir: la
      // leyenda lee la misma bandera que la tabla, para no anotar «Ø cuello
      // 0.0 mm» sobre la escena ni un cuello que la tabla da por no medido.
      if (morphometry.neck_valid !== false) {
        bl.push(
          { text: `Ø CUELLO ${cifra(morphometry.neck_mm, 1)} mm`, color: "rgb(51,191,255)" },
          { text: `H DOMO ${cifra(morphometry.dome_height_mm, 1)} mm`, color: "rgb(255,140,26)" },
        );
      }
      bl.push({ text: `Ø MÁX ${cifra(morphometry.max_diameter_mm, 1)} mm`, color: "rgb(217,51,51)" });
      if (morphometry.neck_valid !== false) bl.push(`AR ${cifra(morphometry.ar, 2)} · DNR ${cifra(morphometry.dnr, 2)}`);
    }
    // Los conmutadores van bajo la lectura de la izquierda: la derecha es de
    // la escalera de cortes y las lecturas de nivel. SINCRO y los demás
    // conmutadores del visor van en la banda de cabecera (ViewerHeader).
    const togglesTop = 22 + tl.length * 16 + 8;
    // Arriba y centrado van las instrucciones: la del marcado armado y, en la
    // vista por el tubo, su rótulo (debajo del aviso si coinciden, y de las
    // lecturas de la izquierda, que en una celda estrecha llegan al centro). La
    // fila «DESDE ▸» de los conmutadores también llega hasta ahí en una celda
    // corriente: la columna se aparta con cualquiera de las dos, como dentro del vaso.
    const avisoDeMarcado = !!pickMode && (!!meshUrl || esModoDePuerto(pickMode));
    const porElTubo = isMesh && !!camaraTubo;

    return (
      <div ref={escenaRef} data-presentacion={presentacion?.modo === "fija" || enVideo ? "fija" : undefined}
        style={{ position: "relative", width: "100%", height: "100%", background: "var(--viewer-bg)", overflow: "hidden" }}>
        {/* Siempre el mismo envoltorio (cambiarlo remontaría el 3D): toda la
            celda, o la caja 16:9 del vídeo del caso, centrada y sin ratón. */}
        <div style={enVideo && cajaVideo
          ? { position: "absolute", left: cajaVideo.x, top: cajaVideo.y, width: cajaVideo.w, height: cajaVideo.h, pointerEvents: "none" }
          : { position: "absolute", inset: 0, pointerEvents: enVideo ? "none" : undefined }}
          // Clic en el 3D durante «Ver la detección»: a la visita (dentro de ella no hace nada).
          onClick={enPelicula ? deteccion.saltar : undefined}>
          {body}
          {/* Desde que entra el modo vídeo: «Preparando…» hasta el primer fotograma, luego el rótulo;
              entre medias, si hay avisos, la pregunta de antes de grabar. */}
          {enVideo && (preguntaVideo
            ? <HudVideoAvisos avisos={preguntaVideo.avisos} onGrabar={() => preguntaVideo.responder(true)} onVolver={() => preguntaVideo.responder(false)} />
            : hudVideo
              ? <HudVideo rotulo={hudVideo.rotulo} progreso={{ t: hudVideo.t, total: hudVideo.total }} />
              : <HudVideoPreparando />)}
        </div>
        {/* Justo encima del lienzo y debajo del resto del HUD: el velo oscurece la
            escena de fuera del círculo, no las lecturas. */}
        {porElTubo && (
          <HudTubo profundidadMm={camaraTubo.profundidadMm} largoMm={camaraTubo.largoMm}
                   diametroInteriorMm={puerto.diametroInteriorMm} luzMm={modeloElegido(modelosPuerto, puerto.modeloId)?.lumen_mm ?? null}
                   bajoAviso={avisoDeMarcado}
                   lecturasHastaPx={compact || presentando ? 0 : togglesTop} onSalir={escDelTubo} />
        )}
        {/* Con el corte axial o el oblicuo dentro, su HudFrame ya dibuja esquinas
            y rótulo; aquí solo queda la lectura del paso (y, para el oblicuo, el
            nivel del volumen, que SliceView ya pinta por su cuenta). */}
        {presentando || enVideo || enPelicula ? null : bodyFramed ? (
          !compact && (
            <div className="hud">
              <HudReadout at="tl" lines={tl} />
            </div>
          )
        ) : (
          <HudFrame active={isMain} label={compact ? (mode ?? "ESCENA") : undefined}>
            {!compact && <HudReadout at="tl" lines={tl} />}
            {!compact && mode && <HudReadout at="tr" lines={[mode]} />}
            {!compact && bl.length > 0 && <HudReadout at="bl" lines={bl} />}
            {!compact && br.length > 0 && <HudReadout at="br" lines={br} />}
            {/* En la celda pequeña no cabe (el rumbo pisa las marcas): se lee al maximizar. */}
            {!compact && isMesh && <SceneHeading feed={cameraFeed} orientation={orientation} tl={tl} tr={mode ? [mode] : []} />}
            {/* El maniquí gris no puede ser la única señal de que la orientación
                es supuesta: una línea ámbar justo encima del recuadro, que sube
                con él cuando hay leyenda abajo a la derecha. */}
            {/* Solo con la meta ya llegada: sin ella la orientación no es
                «asumida», aún no se sabe. */}
            {isMesh && meta && !effectiveDirection(orientation).known && (
              <div style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: insetRaised ? "calc(48% - 18px)" : "calc(24% - 18px)" }}>
                <HudReadout at="br" lines={["ORIENTACIÓN ASUMIDA"]} tone="warn" />
              </div>
            )}
          </HudFrame>
        )}

        {!compact && isMesh && (calibreOn || redOn || leyendaIa) && !recorrido && !enVideo && !enPelicula && (
          <LeyendasEscena>
            {leyendaIa && <LeyendaDeteccion />}
            {calibreOn && <LeyendaCalibre calibre={estadoCalibre} />}
            {redOn && <LeyendaRed red={estadoRed} />}
          </LeyendasEscena>
        )}

        {!compact && isMesh && recorrido && centerline && (
          <HudRecorrido progreso={progresoRecorrido} totalMm={longitudRecorrido(centerline)} diametroEn={(mm) => diameterAtArc(centerline, mm)}
            estado={recorrido.estado}
            onPausa={() => { camaraRecorrido.current?.pausarRecorrido(); setRecorrido({ estado: "pausa" }); }}
            onSeguir={() => camaraRecorrido.current?.seguirRecorrido()}
            onTeclas={(t) => camaraRecorrido.current?.teclasRecorrido(t)}
            onMirarAlFrente={() => camaraRecorrido.current?.mirarAlFrente()}
            onGrabar={grabarRecorrido} onPararGrabacion={() => pararGrabacionRef.current()} grabandoMs={grabandoMs}
            onSalir={salirDelVaso} sinSalir={presentando}
            onIvus={sessionId ? () => setIvusVisible((v) => !v) : undefined} ivusVisible={ivusVisible} />
        )}
        {!compact && isMesh && recorrido && centerline && sessionId && ivusVisible && (
          <HudIvus sessionId={sessionId} claveLinea={`${claveDeLinea(centerline)}|${deviceMeshes.stent ?? ""}`}
                   claveMedida={morphometry ? `${morphometry.candidate_id ?? ""}|${morphometry.neck_mm}|${morphometry.max_diameter_mm}` : ""} progreso={progresoRecorrido}
            onIrA={(mm) => { camaraRecorrido.current?.irARecorrido(mm); setRecorrido({ estado: "pausa" }); }}
            onCerrar={() => setIvusVisible(false)}
            anterior={followup?.previousSessionId ?? null} marcas={marcasLinea} onMarcar={marcarEnRecorrido}
            registrarCopia={registrarCopiaIvus} />
        )}
        {/* Dentro del vaso las vistas DESDE pelearían con el recorrido: se esconden hasta salir.
            Por el tubo también: cada una se llevaría la cámara y terminaría la vista, y la
            fila pisa el rótulo de arriba. Esc o el botón del panel salen. */}
        {presentacion && (
          <HudPresentacion titulo={caseLabel || "Caso sin paciente"}
            subtitulo={candidate ? candidateNameAt(candidates, rejectedCandidates, selectedCandidate) : null}
            cifras={cifrasClave(morphometry, candidate)} escenas={escenasPres} escena={presentacion.escena}
            girando={escenaGira ? girando : null} onEscena={irAEscenaEstable} onGiro={alternarGiro} onSalir={salirEstable} />
        )}
        {deteccion.guion && deteccion.hud && (
          <HudDeteccion guion={deteccion.guion} estado={deteccion.hud}
            elegido={deteccion.guion.sitios[deteccion.hud.sitio]?.indice === selectedCandidate}
            onSaltar={deteccion.saltar} onMover={deteccion.mover} onElegir={elegirSitio} onSalir={deteccion.salir} />
        )}
        {!compact && sessionId && meta && !pickMode && !recorrido && !porElTubo && !presentando && !enVideo && !enPelicula && (
          <div className="hud-controls-col" style={{ position: "absolute", top: togglesTop, left: 14, maxWidth: "calc(100% - 28px)", zIndex: 5, display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 6, fontFamily: "var(--font-mono)" }}>
            {/* Cortes 3D solo con malla: sin ella la escena es el corte axial
                y no hay escena en la que colocar los cortes. */}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
              <HudToggleGroup
                options={[
                  { key: "default", label: meshVisible ? "3D" : "MPR" },
                  ...(meshVisible ? [{ key: "slices3d", label: "Cortes 3D", title: "Los tres cortes en su posición dentro de la escena" }] : []),
                  { key: "oblique", label: "Oblicuo", title: "Un plano libre que se inclina (azimut y elevación) o recorre el vaso; ocupa toda la celda" },
                ]}
                value={viewMode === "slices3d" && !meshVisible ? "default" : viewMode} onChange={(k) => setViewMode(k as typeof viewMode)} />
              {viewMode === "slices3d" && isMesh && (
                <HudToggleGroup options={[{ key: "malla", label: slices3dMeshVisible ? "MALLA ●" : "MALLA ○",
                                            title: slices3dMeshVisible ? "Ocultar la malla para ver solo los cortes" : "Enseñar la malla translúcida" }]}
                  value={slices3dMeshVisible ? "malla" : ""} onChange={() => setSlices3dMeshVisible(!slices3dMeshVisible)} />
              )}
              {isMesh && camera && (
                <HudToggleGroup options={[{ key: "presentar", label: "PRESENTAR", title: "Pantalla completa para la sesión clínica: escenas con ← →, giro lento y cifras en grande" }]}
                  value="" onChange={() => void entrarPresentacion()} />
              )}
            </div>
            {/* Vistas estándar + reencuadre. Sin esto, perder la orientación
                rotando no tenía vuelta atrás. */}
            {isMesh && camera && (
              <HudToggleGroup
                label="DESDE ▸"
                options={[
                  ...CAMERA_BUTTONS.map(([key, label, title]) => ({ key, label, title })),
                  // F1-150: acerca al candidato ELEGIDO, que no tiene por qué ser la lesión.
                  ...(lesion ? [{ key: "lesion", label: "CANDIDATO", title: "Acercar la cámara al candidato elegido" }] : []),
                  ...(trajEntry && trajTarget ? [{ key: "abordaje", label: "ABORDAJE", title: "Mirar a lo largo del corredor; el plano Oblicuo se pone perpendicular a él" }] : []),
                  ...(centerline ? [{ key: "dentro", label: "VINI 3D", title: "VINI 3D (Virtual Intravascular Navigation Imaging): recorrer la línea central por dentro del vaso, con el SONAR al lado" }] : []),
                ]}
                value="" onChange={(k) => (k === "lesion" ? centerOnLesion() : k === "abordaje" ? viewApproach() : k === "dentro" ? setRecorridoVaso(true) : camera.setView(k as CameraView, { volar: true }))} />
            )}
            {/* Solo sin orientación en el DICOM: con ella no hay nada que fijar. */}
            {meta.orientation_known === false && (
              <HudToggleGroup
                options={[{ key: "fix", label: "Fijar orientación", title: "Decir dónde está anterior y cuál es el primer corte" }]}
                value={manualForSession ? "fix" : ""} onChange={() => setOrientationOpen(true)} />
            )}
          </div>
        )}

        {/* Aviso de marcado: pasa a «clic fuera» un momento si se falla la malla.
            `hud-prompt`: es la instrucción de una herramienta armada, no una
            lectura de esquina; se ve también en limpio. */}
        {avisoDeMarcado && pickMode && (
          <div className={`hud-readout hud-prompt${pickMiss ? " hud-err" : ""}`}
               style={{ top: 40, left: "50%", transform: "translateX(-50%)", textAlign: "center", fontFamily: "var(--font-mono)", fontSize: 12, color: pickMiss ? undefined : "var(--hud-text)", pointerEvents: "none", zIndex: 5 }}>
            {(esModoDePuerto(pickMode) ? textoDeMarcado(pickMode) ?? "" : pickMiss ? "Clic fuera de la malla — haz clic sobre la superficie 3D" : pickText(pickMode, annotationDraft.length, pickMode === "scissors" ? scissorsPoints.length : neckRim.length)).toUpperCase()}
            {"\nESC · CANCELAR"}
          </div>
        )}
      </div>
    );
  };

  // ── Comparar dispositivos lado a lado (components/compare) ────────────── #
  // Mientras dura, la vista de comparación ocupa el sitio de la rejilla, que no
  // se monta. Sus dos escenas llevan los vasos y el saco como aquí (sin piel,
  // hueso ni candidatos) y el dispositivo con los colores y el mapa del stent
  // del visor. Otro paso u otra serie la cierran, y también quedarse sin malla
  // (VisorOComparacion). Al salir vuelven la distribución, las capas y la
  // cámara 3D; la vista por el tubo, el recorrido por el vaso y el zoom de los
  // cortes 2D no (se desmontaron con la rejilla; ver VisorOComparacion).
  const baseComparar = useMemo<EscenaBaseComparar | null>(() => {
    if (!displayMeshUrl) return null;
    return {
      vasos: { url: displayMeshUrl, color: VESSEL_COLOR, opacity: 0.45, suavizar: displayMeshUrl === meshUrl },
      saco: morphometry?.sac_mesh_url ? { url: morphometry.sac_mesh_url, color: SAC_COLOR, opacity: 0.5, id: "sac", silhouette: true } : null,
      dispositivo: (p) => {
        if (p.tipo === "web") return { url: p.url, color: COLOR_WEB, opacity: 1, id: p.id };
        const capa = p.tipo === "clip"
          ? deviceLayer({ kind: "clips", url: p.url, color: DEVICE_COLOR }, stentMap)
          : deviceLayer({ kind: "stent", url: p.url, color: STENT_COLOR }, stentMap);
        return { ...capa, id: p.id, ...(p.userMatrix ? { userMatrix: p.userMatrix } : null) };
      },
    };
  }, [displayMeshUrl, meshUrl, morphometry?.sac_mesh_url, stentMap]);
  useEffect(() => { setComparacion(null); }, [step, series?.series_id, setComparacion]);
  const salirComparacion = (aviso?: string) => {
    setComparacion(null);
    if (aviso) showHintText(aviso);
  };

  const onLayoutKey = (e: ReactKeyboardEvent) => {
    // Durante el vídeo del caso la distribución no se toca: movería la escena que se graba.
    if (e.ctrlKey || e.metaKey || enVideo) return;
    const accion = layoutActionForKey(e.code, e.target, e.altKey);
    if (!accion) return;
    e.preventDefault();
    if (accion === "solo") setViewerLayout(toggleSolo(viewerLayout, shortcutPane(focusedPane, viewerLayout)));
    else if (accion === "rotar") setViewerLayout(rotate(viewerLayout));
    else if (accion === "iguales") setViewerLayout(viewerLayout.equal ? viewerLayout : toggleEqual(viewerLayout));
    else setViewerLayout(setPreset(viewerLayout, accion));
  };

  return (
    <div ref={viewerRef}
         style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0 }}>
      {sessionId && (
        <OrientationSheet open={orientationOpen} onClose={() => setOrientationOpen(false)} sessionId={sessionId}
          current={manualForSession} onApply={setOrientationManual} />
      )}
      {/* La cabecera del visor va en su propia banda, encima de la rejilla.
          Estuvo dentro de la celda principal, partida en dos grupos a izquierda
          y derecha, pero en un portátil de 1280 con DERECHA esa celda mide
          ~530 px y los dos grupos se pisaban entre sí y tapaban el rótulo de
          la vista (AXIAL, VOLUMEN…). Fuera de la celda no tapan nada y la
          rejilla toma el resto del alto. La banda elige su nivel por lo que
          mide (bandTier en mainOptions: ancho ≥ 1400, medio ≥ 1100, estrecho
          ≥ 800, iconos por debajo o en táctil); a 1366 con el inspector mide
          ~940 y va en estrecho («▸», DER ABA 4 SOLA, C E L, aviso ⚠). Y no se
          pisa aunque una cifra falle: envuelve a otra línea. Mismas teclas Alt+1/2/3/4
          que la rejilla, para que el foco en un conmutador no las pierda.
          La banda vive en ViewerHeader, con su prueba. */}
      <ViewerHeader
        layout={viewerLayout} onLayoutChange={setViewerLayout} onKeyDown={onLayoutKey}
        planesHidden={planesHidden} onPlanesHiddenChange={setPlanesHidden}
        hudLevel={hudLevel} onHudLevelChange={changeHudLevel}
        syncViews={syncViews} onSyncViewsChange={setSyncViews}
        hasClipField={!!clipField} showClipField={showClipField} clipRehearsal={!!clipRehearsal}
        onShowClipFieldChange={setShowClipField} onHelp={openSheet}
        hasCalibre={hayCalibre} showCalibre={showCalibre} onShowCalibreChange={conmutarCalibre}
        hasRed={hayCalibre} showRed={showRed} onShowRedChange={conmutarRed}
        hasLuz={!!tumor && sceneHasMesh} luzAzul={luzAzul} onLuzAzulChange={(v) => void encenderLuz(v)} avisoLuz={AVISO_LUZ_AZUL}
        levelNote={levelNote}
        capas={estadoCapas(capasOcultas, {
          cuello: (step === "morpho" || pickMode === "neck_origin" || pickMode === "neck_dome" || pickMode === "neck_rim")
            && (!!neckOrigin || !!neckDome || neckRim.length > 0),
          medidas: !!morphometry?.centroid,
          linea: hayLinea, saco: haySaco || (step === "devices" && hayDispositivos && !!clipField),
          dispositivos: hayDispositivos,
        }, morphoOverlay)}
        onCapaChange={onCapaChange}
        cabeza={estadoCabeza} onCabezaChange={cabeza.setT} />
      <ShortcutsSheet open={sheetOpen} onClose={closeSheet} />
      {annotationDeleteDialog}
      {/* Alt+1/2/3 cambian la distribución mientras el foco está en el visor;
          nunca desde un campo de texto (presetForKey). Los dígitos solos son
          del salto de paso de Workspace, que ignora Alt. */}
      {/* `data-hud` en la rejilla y no en la raíz: la banda de cabecera queda
          fuera, y sus botones (TEXTOS ▸ incluido) se ven en cualquier nivel. */}
      <VisorOComparacion
        comparacion={comparacion}
        puedeComparar={!!baseComparar}
        cerrar={() => setComparacion(null)}
        salir={salirComparacion}
        leerCamara={() => cameraRef.current?.getState() ?? null}
        reponerCamara={(estado) => { alEscenaLista.current = (c) => c.setState(estado); }}
        comparar={(c, salir) => baseComparar && (
          <CompareView familia={c.familia} onSalir={salir} base={baseComparar}
            orientation={orientation} encuadre={lesion ? { centro: lesion, radioMm: lesionFrameRadiusMm(lesionDiam) } : null} />
        )}
        rejilla={() => (
      <div ref={gridHostRef} data-hud={hudLevel} data-tactil={tactil ? "true" : undefined} style={{ flex: "1 1 0", position: "relative", minHeight: 0, overflow: "hidden" }}
           tabIndex={0}
           // Los lienzos de vtk.js y los cortes anulan la acción por defecto del
           // puntero, y con ella el foco: sin esto, pinchar en el visor dejaba
           // el foco donde estuviera (el botón de un paso), Alt+1 no llegaba al
           // visor y las teclas de corte no llegaban a la celda pinchada. Va a
           // la celda pinchada; fuera de toda celda, al contenedor. Un control
           // nativo se queda su foco (focusOnPointerDown).
           onPointerDownCapture={(e) => {
             // Arrastrar en la celda que reproduce es tomar el mando: el cine
             // se para. Pulsar su propia barra no cuenta.
             const c = cineRef.current, t = e.target as Element;
             if (c && e.button === 0 && !t.closest?.(".hud-cine")
                 && t.closest?.("[data-pane]")?.getAttribute("data-pane") === c.pane) setCine(null);
             focusOnPointerDown(e.target, e.currentTarget, document.activeElement)?.focus({ preventScroll: true });
           }}
           // Marcador en la malla 3D: vtk marca en el pointerdown y el panel
           // enfoca la nota; el mousedown que sigue enfocaría por defecto el
           // visor y se la quitaría (lo tecleado iría a los atajos). Solo en
           // la escena y con ese modo: en los cortes el punto va en el
           // mouseup y el foco ya lo pone onPointerDownCapture.
           onMouseDownCapture={(e) => {
             const t = e.target as Element;
             if (pickMode === "anot_marcador" && e.button === 0
                 && t.closest?.('[data-pane="scene"]') && !t.closest?.("input, select, textarea, button")) e.preventDefault();
           }}
           onKeyDown={onLayoutKey}>
        <ViewerGrid
          layout={viewerLayout}
          onLayoutChange={setViewerLayout}
          registerCell={registerCell}
          onPaneFocus={setFocusedPane}
          // La barra del cine va en la celda, no en la vista; salvo en la escena
          // (el oblicuo la pone encima de sus deslizadores) y en VOLUMEN (la
          // apila con la fila de preajustes para que no se pisen).
          renderPane={(id, ctx) => (
            <>
              {renderPane(id, ctx)}
              {id !== "scene" && id !== "mip" && cineBarFor(id, ctx.compact)}
            </>
          )}
          mainOverlay={
            <>
              {/* Pista de la principal: fuera de renderPane/renderScene porque
                  aplica igual a la escena 3D, el MIP o un corte. */}
              {/* La escena y VOLUMEN llevan cinta de rumbo arriba: la pista
                  baja para no cruzarla (`hud-hint-cinta`); en VOLUMEN además
                  va por debajo de la fila EJE · RECORTE (`hud-hint-vol`). */}
              {hint && <div key={hintSeq} className={`${hint.aviso ? "hud-hint hud-hint-aviso" : "hud-hint"}${hintPlace}`}>{hint.text}</div>}
              {levelHint && <div key={`nivel-${levelHint.seq}`} className={`hud-hint hud-hint-level${hintPlace}`}>{levelHint.text}</div>}
            </>
          }
        />
      </div>
        )}
      />
    </div>
  );
}

/** La capa de un dispositivo. El stent sobre la línea central trae en su malla
 *  la distancia a la pared (`aposicion_mm`): rojo, separado; azul, comprimido;
 *  gris, dentro del ruido. Si la malla no lo trae (el stent recto), MeshView
 *  usa el color liso. */
/** La capa de un dispositivo con nombre, para que una recolocación sustituya
 *  solo su geometría (ver el comentario de los clips) y el vídeo del caso pueda
 *  mover sus puntos. El stent con mapa lleva nombre también (`device-stent`),
 *  pero su color sale de una escala que solo se monta al rehacer la escena:
 *  `sceneKey` cuenta el campo de color de las capas con nombre, así que cambiar
 *  de mapa (aposición ↔ cobertura) la rehace igual que antes. */
function namedDeviceLayer(d: { kind: "clips" | "coils" | "stent"; url: string; color: Vector3 }, map: StentMap): MeshLayer {
  const layer = deviceLayer(d, map);
  return { ...layer, id: `device-${d.kind}` };
}

function deviceLayer(d: { kind: "clips" | "coils" | "stent"; url: string; color: Vector3 }, map: StentMap): MeshLayer {
  const layer: MeshLayer = { url: d.url, color: d.color, opacity: 1 };
  if (d.kind === "stent") {
    // La cobertura va cambiada de signo: el rojo es siempre «lo que hay que
    // mirar», y ahí es MENOS metal que en el catálogo (poros más abiertos).
    if (map === "coverage") {
      // El fragmento no viaja al servidor: solo hace que la escena vea otra
      // capa y la vuelva a pintar (se identifica por su URL).
      layer.url = `${d.url}#cobertura`;
      layer.scalars = { name: "cobertura_delta_pct", range: COVERAGE_RANGE_PP, deadband: COVERAGE_NOISE_PP, invert: true };
    } else {
      layer.scalars = { name: "aposicion_mm", range: APPOSITION_RANGE_MM, deadband: APPOSITION_NOISE_MM };
    }
  }
  return layer;
}

/** Texto del aviso de marcado para cada modo. */
function pickText(mode: NonNullable<PickMode>, draftCount: number, rimCount: number): string {
  switch (mode) {
    case "cl_source": return "Clic sobre el vaso para marcar el origen";
    case "cl_target": return "Clic sobre el vaso para marcar el destino";
    case "stent_prox": return "Stent · 1 de 3: clic sobre la arteria ANTES del cuello (proximal)";
    case "stent_dist": return "Stent · 2 de 3: clic sobre la arteria DESPUÉS del cuello (distal)";
    case "stent_saco": return "Stent · 3 de 3: clic sobre el saco del aneurisma";
    case "neck_origin": return "Clic sobre el cuello del aneurisma";
    case "neck_dome": return "Clic sobre el ápice del domo";
    case "neck_rim": return `Clic alrededor del borde del cuello (${rimCount}${rimCount < 3 ? " · faltan " + (3 - rimCount) : ""})`;
    case "scissors": return `Clic alrededor de la arteria, rodeándola (${rimCount}${rimCount < 3 ? " · faltan " + (3 - rimCount) : ""})`;
    case "crop_center": return "Clic sobre la malla para el centro del recorte";
    case "lesion_mark": return "Clic sobre la lesión";
    case "erase_piece": return "Clic sobre lo que quieres borrar";
    case "traj_entry": return "Clic para el punto de entrada del abordaje";
    case "traj_target": return "Clic sobre el aneurisma (punto diana)";
    case "anot_regla": return draftCount === 0 ? "Regla: clic en el primer punto" : "Regla: clic en el segundo punto";
    case "anot_angulo": return `Ángulo: clic en el ${["primer punto", "vértice", "tercer punto"][Math.min(draftCount, 2)]}`;
    case "anot_region": return `Región: clic en un corte alrededor del hallazgo (${draftCount} punto${draftCount === 1 ? "" : "s"}) · Intro o el primer punto cierra`;
    case "anot_marcador": return "Marcador: clic donde quieras la nota";
    case "bif_madre": return "Bifurcación · 1 de 3: clic en la arteria MADRE, antes de la bifurcación";
    case "bif_hija1": return "Bifurcación · 2 de 3: clic en una rama HIJA, pasada la bifurcación";
    case "bif_hija2": return "Bifurcación · 3 de 3: clic en la otra rama HIJA";
    case "ctl_entrada": return "Clic sobre la arteria de ENTRADA, a 1 o 2 cm del aneurisma";
    case "ctl_rama": return "Clic sobre una RAMA, a 1 o 2 cm del aneurisma";
    case "port_a": case "port_b": return textoDeMarcado(mode) ?? "";
  }
}

/** El árbol, al ver el control de las arterias: lo justo para situarse. */
const CONTROL_VASO_OPACIDAD = 0.16;
/** Y mientras se marca una: hay que ver dónde se pincha. */
const CONTROL_VASO_MARCANDO = 0.7;
/** Media anchura de lo que se encuadra para marcar (mm). */
const CONTROL_MARCAR_MM = 20;
/** La leyenda: si al aneurisma le llega sangre, y cada arteria con su color. */
function leyendaDeControl({ arterias, cerradas, retorno }: ControlVisor): HudLine[] {
  if (!arterias.some((a) => a.papel === "entrada" && a.puntos.length > 1)) return [];
  const { saco } = calcularFlujo(arterias, new Set(cerradas), retorno), color = coloresDeControl(arterias);
  return [
    saco === "nada" ? "ANEURISMA SIN SANGRE" : saco === "retorno" ? "SANGRE POR LAS RAMAS" : "ANEURISMA CON SANGRE",
    ...arterias.map((a, i) => ({
      text: `${i + 1} ${(a.nombre || a.papel).toUpperCase()}${cerradas.includes(a.id) ? " · CERRADA" : ""}`,
      color: color.get(a.id)!,
    })),
  ];
}
/** El número de cada arteria (y su nombre, si lo tiene), en su extremo de fuera. */
function rotulosDeControl(arterias: readonly ArteriaControl[]): MeshLabel[] {
  const color = coloresDeControl(arterias);
  return arterias.flatMap((a, i) => {
    const p = a.puntos[a.puntos.length - 1];
    return p ? [{ pos: [p[0], p[1], p[2]] as Vec3, text: a.nombre ? `${i + 1} ${a.nombre}` : String(i + 1), color: color.get(a.id)! }] : [];
  });
}

/** A 0–1 click position back to a clamped voxel index. */
const clampIdx = (n: number, u: number) => Math.max(0, Math.min(n - 1, Math.round(u * (n - 1))));
