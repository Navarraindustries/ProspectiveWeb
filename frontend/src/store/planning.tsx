/* PlanningContext — state shared across the 7-step workspace:
   session id, DICOM series, thresholds, segmentation, detection, morphometry… */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { animarLuz } from "../vtk/luzAnimada";
import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import type { PartsHandle } from "../vtk/MeshView";
import type { FrameSource } from "../vtk/viewerRecorder";
import type { CaseVideo } from "../vtk/videoCaso";
import type { VersionVideo } from "../vtk/versionVideo";
import type { Familia } from "../vtk/compararCandidatos";
import type { SceneFramer } from "../vtk/captureRenderWindow";

/** Un clip de la lista de colocación. La normal no se guarda: se deriva del eje
 *  del cuello y de los dos ángulos (placedClips.clipNormal), así no puede
 *  quedarse describiendo un cuello que la morfometría ya no tiene. */
export interface PlacedClip {
  key: number;
  clip_id: string;
  name: string;
  position: Vec3;
  rotation_deg: number;
  azimuthDeg: number;
  elevationDeg: number;
  /** Cuánto baja el canto inferior de la hoja desde el centro (mm): «volver al cuello» sube eso. */
  bladeDropMm?: number;
}

/** Dónde acabó una captura del visor: en el caso o, sin estudio archivado,
 *  descargada con ese nombre de archivo (el aviso lo dice, fila 30 del F3). */
export type DestinoCaptura = { destino: "saved" } | { destino: "downloaded"; archivo: string };

/** Lo que el visor le da al grabador del topbar. */
export interface ViewerRecordingSource extends FrameSource {
  /** El estado que se guarda con el vídeo, como con una captura. */
  state: () => Record<string, unknown>;
}
import { loadLayout, saveLayout, type PaneId, type ViewerLayout } from "../vtk/layout";
import { mmToVoxel, type ManualOrientation, type Plane } from "../vtk/geometry";
import type { VolumePreset } from "../vtk/volumePresets";
import { clampPlane, DEFAULT_FREE_PLANE, type FreePlane } from "../vtk/freePlane";
import { clampTilt } from "../vtk/clipPose";
import type { Annotation } from "../vtk/annotations";
import { PUERTO_VACIO, type PuertoLocal } from "../vtk/puerto";
import { marcaEnLaMalla } from "../vtk/puertoModo";
import type { CenterlineTrack } from "../vtk/centerlineWalk";
import type {
  AneurysmCandidate,
  AneurysmLocation,
  AnnotationKind,
  DeviceKind,
  IaDeteccion,
  MorphometryResult,
  PatientSummary,
  ClipAnimationResult,
  ClipFieldResult,
  PerforatorCandidate,
  SegmentResult,
  SeriesInfo,
  TreatmentDecisionRequest,
  TreatmentDecisionResult,
  ClipPlanResult,
  ClipSelectionResult,
  PortModelOut,
  PortState,
  TumorOut,
  TrajectoryResult,
  VolumeMeta,
} from "../api/types";

/** Los documentos ya generados: los que volvieron con una sesión reanudada y
 *  los generados en esta, que el paso Informe perdía al cambiar de paso. */
export interface ReportUrls {
  pdf_url?: string | null;
  dicom_sr_url?: string | null;
  /** Se generó con el plan guardado; false = hay que regenerarlo. */
  pdf_current?: boolean;
  sr_current?: boolean;
  /** Generado en esta sesión: con qué plan (la firma del paso Informe). */
  pdf_signature?: string;
  sr_signature?: string;
}

interface PlanningState {
  patient: PatientSummary | null;
  /** Clinical case being planned (Study row). Known when the pipeline is
   *  entered from a case, so the upload panel no longer has to ask. */
  caseId: number | null;
  caseLabel: string;
  /** Imaging study (acquisition) loaded in this session, once archived. */
  imagingStudyId: number | null;
  sessionId: string | null;
  /** La sesión del store es una urgencia (vía rápida). La pone «Urgencia» y
   *  la restauración de una urgencia; la quita `reset`. La pantalla de urgencia
   *  solo adopta la sesión del store si la lleva: volver con «Atrás» desde una
   *  sesión normal no la marca como urgencia ni le reescribe el paso. */
  urgencia: boolean;
  /** Cuándo se abrió la urgencia (ISO; sin zona = UTC). Etiqueta y cabecera. */
  urgenciaAbiertaEn: string | null;
  /** La referencia de una urgencia reabierta (la del informe corto y la lista);
   *  null en una recién abierta, cuya referencia es el principio de su sesión. */
  urgenciaRef: string | null;
  series: SeriesInfo | null;
  /** Todas las series del estudio cargado, para poder cambiar de una a otra.
   *  Vivía en el estado local del panel de carga, que solo lo rellenaba al
   *  SUBIR: un estudio abierto desde el archivo llegaba sin selector, y con
   *  cuatro 3D-RA en el mismo estudio solo se podía trabajar la primera. */
  seriesList: SeriesInfo[];
  /** Live threshold-preview band [lower, upper] HU set from the segmentation
   *  sliders; the MPR views tint the captured voxels in near-real-time. */
  previewBand: [number, number] | null;
  /** URL of the coarse 3D preview mesh shown while tuning the thresholds. */
  previewMeshUrl: string | null;
  segmentation: SegmentResult | null;
  candidates: AneurysmCandidate[];
  /** Sitios que un veto descartó; se listan aparte pero se pueden elegir. */
  rejectedCandidates: AneurysmCandidate[];
  /** Aceptados seguidos de descartados: `selectedCandidate` indexa ESTA lista. */
  allCandidates: AneurysmCandidate[];
  /** La IA de la detección en esta sesión (un segundo detector, en pruebas);
   *  null hasta que se pregunta. La pide el paso (`useIaDeteccion`). Es del
   *  servidor: ni se guarda con la sesión ni cuenta como cambio. Sus zonas se
   *  recortan de la malla, así que se olvida con ella. */
  iaDeteccion: IaDeteccion | null;
  setIaDeteccion: Dispatch<SetStateAction<IaDeteccion | null>>;
  selectedCandidate: number;
  /** El backend limpió la morfometría al re-detectar (el sitio medido ya no
   *  está). En el store y no en el panel porque «Reanudar» también lo recibe y
   *  el panel de detección tiene que poder decirlo después. */
  morphoInvalidatedNotice: boolean;
  morphometry: MorphometryResult | null;
  /** La localización del aneurisma, elegida UNA vez en Morfometría (F1-165,
   *  fusión nº 21). La heredan PHASES, ELAPSS, UIATS y Decisión, cada uno
   *  traducido a su escala (morphometry/thresholds.ts, siteFor). Antes se
   *  pedía cuatro veces con cuatro valores por defecto. Se guarda en
   *  `clinical.site` y vuelve con la morfometría al reanudar. */
  aneurysmSite: AneurysmLocation | null;
  treatment: TreatmentDecisionResult | null;
  /** Placed device meshes by family, shown together in the viewer. One slot per
   *  family because that is how the backend records them: planning a stent after
   *  a clip leaves BOTH in the report, so the viewer has to show both — and each
   *  needs its own «Limpiar» to take one off without touching the other.
   *  The two stent planners (straight and centreline-guided) share the `stent`
   *  slot, mirroring the single stent record the backend keeps. */
  deviceMeshes: Record<DeviceKind, string | null>;
  /** URL of the extracted vessel centreline tube mesh, shown in the viewer. */
  centerlineMesh: string | null;
  /** Los puntos de la línea central (spec §7): la gráfica de calibre lleva a
   *  ellos y el cine del Oblicuo los recorre. null hasta que se piden. */
  centerline: CenterlineTrack | null;
  setCenterline: (t: CenterlineTrack | null) => void;
  /** Qué recorre el cine del Oblicuo: el desplazamiento del plano o los puntos de la línea central (spec §7.3). */
  obliqueWalk: "plano" | "vaso";
  setObliqueWalk: (m: "plano" | "vaso") => void;
  /** Recorrido por dentro del vaso pedido (vesselWalk): el panel lo pide, el visor lo lleva y lo cierra. */
  recorridoVaso: boolean;
  setRecorridoVaso: (v: boolean) => void;
  /** Hay una segmentación en marcha (el panel la lanza): el visor gira la malla
   *  mientras se espera y, al llegar la nueva, la descubre con un barrido (meshSweep). */
  segmentando: boolean;
  setSegmentando: (v: boolean) => void;
  /** Total arc length (mm) of the extracted centreline — feeds the cl-stent range sliders. */
  centerlineArcMm: number | null;
  /** Qué se pinta sobre el stent de la línea central: a qué distancia queda
   *  de la pared, o cuánto metal tiene la trenza respecto al catálogo. */
  stentMap: StentMap;
  /** Window/level shared by every MPR view (strip, main preview and oblique).
      Null until the volume metadata arrives, then seeded from the DICOM. */
  mprWl: { wc: number; ww: number } | null;
  /** La ventana que volvió con una sesión reanudada. El visor siembra la del
   *  DICOM al llegar la meta del volumen, DESPUÉS de reanudar; esta la gana una
   *  vez y se consume (`takeRestoredWl`). Sin ella la ventana guardada se
   *  perdía nada más abrir el visor (F1-248). */
  restoreWl: (w: { wc: number; ww: number } | null) => void;
  takeRestoredWl: () => { wc: number; ww: number } | null;
  /** Active pick mode: centreline endpoints, the neck plane, an annotation… */
  pickMode: PickMode;
  clSource: Vec3 | null;
  clTarget: Vec3 | null;
  /** P10: el tercer clic del stent en tres clics (el saco). Proximal y distal
   *  son clSource y clTarget: son el origen y el destino de la línea central. */
  stentSac: Vec3 | null;
  /** Semi-automatic neck plane: a point on the neck and the dome apex (click on the mesh). */
  neckOrigin: Vec3 | null;
  neckDome: Vec3 | null;
  /** Ángulo de bifurcación: los tres clics y la medida (se guarda con la sesión). */
  bifPuntos: BifPuntos;
  bifResultado: import("../api/types").BifurcacionResult | null;
  control: ControlVisor;
  /** El dispositivo propio colocado (DispositivoPropioCard): solo su malla. */
  propio: { url: string } | null;
  setPropio: (p: { url: string } | null) => void;
  /** Anotaciones del estudio (reglas, ángulos, regiones, marcadores); se guardan con la sesión. */
  annotations: Annotation[];
  /** Puntos ya pinchados de la anotación en curso, a la espera de los que faltan. */
  annotationDraft: Vec3[];
  selectedAnnotation: string | null;
  /** Estado del guardado de anotaciones en el servidor (lo escribe el hook de guardado). */
  annotationsSync: "guardado" | "guardando" | "error";
  /** El hook de guardado deja aquí su «guarda ya»; saveProgress lo espera antes de guardar. */
  annotationsFlushRef: RefObject<(() => Promise<boolean>) | null>;
  /** Si la lista del servidor ya está en el store. «error»: la lectura al
   *  reanudar falló y lo que hay ([]) NO es la sesión; el guardado automático
   *  no escribe hasta que una lectura salga bien, o pisaría el archivo. */
  annotationsLoadState: "pendiente" | "cargado" | "error";
  /** Id del marcador recién puesto cuya nota espera el foco; el panel se abre,
   *  enfoca el campo y lo vuelve a null. */
  noteFocusRequest: string | null;
  /** La última lista que llegó del servidor (setAnnotationsLoaded). El hook de
   *  guardado la compara por referencia: no hace PUT de lo que acaba de leer. */
  annotationsLoadedRef: RefObject<Annotation[] | null>;
  /** Seed points placed on the volume for grow-from-seeds segmentation. */
  /** Points marked around the neck rim. With three or more the neck plane is
   *  fitted to them instead of assuming it is perpendicular to the dome axis. */
  neckRim: Vec3[];
  /** Puntos del anillo de la tijera, en el orden en que se marcaron. */
  scissorsPoints: Vec3[];
  /** Malla de la pieza que se iría, mientras se está decidiendo el corte. */
  scissorsPreview: string | null;
  /** Qué lado se conserva: 0 la pieza mayor, 1 la otra. */
  scissorsKeepSide: number;
  /** Perforator candidates from GET /perforators, kept in the store so the 3D
   *  viewer can mark where each one is — the panel used to list distances with
   *  no way to see which vessel any row referred to. */
  perforators: PerforatorCandidate[];
  /** Ids of the perforators the user has chosen to show in 3D. Empty by
   *  default: twelve markers appearing unasked around the neck hide the very
   *  geometry they sit on, so each one is shown only when asked for. */
  visiblePerforators: string[];
  /** Clip rehearsal in progress: the three meshes the viewer must draw instead
   *  of the placed clip while the manoeuvre plays. Null when not rehearsing. */
  clipRehearsal: ClipAnimationResult | null;
  /** Mapa de calor del clip colocado y su veredicto; null si aún no se ha pedido. */
  clipField: ClipFieldResult | null;
  showClipField: boolean;
  /** Los clips de la lista de colocación. Viven aquí y no en el panel para que
   *  el manipulador del visor pueda editarlos. */
  placedClips: PlacedClip[];
  /** La lista con la que se cocieron las mallas vigentes; null sin plan. */
  plannedClips: PlacedClip[] | null;
  /** La verificación de la última colocación (cobertura, contacto, ramas).
   *  Vivía en la pestaña y se perdía al desmontarla o al reanudar (F1-28). */
  clipPlan: ClipPlanResult | null;
  setClipPlan: (p: ClipPlanResult | null) => void;
  /** La lista para la que se calculó el mapa de calor vigente; null sin campo.
   *  El plan llega antes que el campo: «DESFASADO» y el mapa atenuado siguen
   *  hasta que llega ESTE, porque hasta entonces el veredicto es el de antes. */
  fieldClips: PlacedClip[] | null;
  /** Qué enseña el 3D del mapa de calor: si la capa está en un 3D montado y
   *  qué fichero tiene puesto. Lo escribe el visor. La respuesta del campo
   *  llega antes que su malla, así que «DESFASADO» sigue hasta que `url` es la
   *  del campo vigente (ver fieldColoursOnScreen). Se guarda la URL y no un
   *  «ya está»: la tarjeta la compara con el campo nuevo en el mismo render en
   *  que este llega, sin esperar a que el visor reaccione. */
  fieldMeshOnScreen: { shown: boolean; url: string | null };
  setFieldMeshShown: (v: boolean) => void;
  setFieldMeshUrl: (url: string | null) => void;
  /** La pestaña de clips está montada. Ella es la que recoloca tras mover el
   *  clip: sin ella, el manipulador del 3D dejaría un delta que nadie replanea. */
  clipsTabActive: boolean;
  setClipsTabActive: (v: boolean) => void;
  selectedClipKey: number | null;
  /** El clip que lleva las asas del 3D, o null: sin pedirlo ninguno las tiene
   *  (ver clipConAsas). Lo enciende y lo apaga «Mover en el 3D». */
  clipGizmoKey: number | null;
  /** Índice del fotograma del saco constreñido que toca enseñar, o null para el
   *  saco sin deformar. Lo escribe el ensayo en cada cuadro y lo lee el visor:
   *  la deformación es geometría calculada en el backend, no una matriz que la
   *  GPU pueda aplicar sola. */
  sacFrame: number | null;
  setSacFrame: (i: number | null) => void;
  /** Outer radius of each risk zone [high, medium, low] in mm, as reported by
   *  the backend, so the viewer legend states the bands really used. */
  perforatorZones: [number, number, number] | null;
  /** Picked centre of the mesh-crop ROI (box/sphere). */
  cropCenter: Vec3 | null;
  /** Punto marcado a mano como la lesión, pendiente de confirmar (Detección). */
  lesionMark: Vec3 | null;
  /** Superposición de un estudio anterior (Morfometría → Seguimiento): el mapa
   *  de cambio y el saco anterior ya colocado. Es de la malla actual, así que
   *  se olvida al resegmentar. */
  followup: FollowupOverlay | null;
  /** Previa del corte por plano: el eje, la altura y qué lado se conserva.
   *  El visor la usa para recortar el render en vivo, de modo que al arrastrar
   *  el deslizador se vea desaparecer justo lo que el corte se llevaría. */
  /** Caja de recorte en vivo: los seis límites en mm. Se dibuja y recorta la
   *  malla a la vez, así que se ve por dónde se corta en los tres ejes. */
  boxCut: { min: [number, number, number]; max: [number, number, number] } | null;
  setBoxCut: (b: { min: [number, number, number]; max: [number, number, number] } | null) => void;
  /** Último punto señalado con el borrador de piezas. El visor solo señala; el
   *  panel de edición es quien llama a la API y lo vuelve a poner en null,
   *  igual que hace con el resto de ediciones de malla. */
  erasePick: Vec3 | null;
  /** Mesh-crop ROI shape/size/mode — shared with the viewer so it can draw a
   *  translucent preview of exactly what the crop will keep/remove. */
  cropRadius: number;
  cropInvert: boolean;
  /** Surgical approach trajectory: entry point and aneurysm target (mm). */
  trajEntry: Vec3 | null;
  trajTarget: Vec3 | null;
  /** Puerto tubular: los puntos y medidas que se editan, y el último cálculo del servidor. */
  puerto: PuertoLocal;
  setPuerto: (p: PuertoLocal) => void;
  puertoEstado: PortState | null;
  setPuertoEstado: (s: PortState | null) => void;
  /** El tumor marcado (DICOM SEG) llevado a la serie: lo carga el panel del
   *  puerto y lo pinta el visor. null sin tumor. */
  tumor: TumorOut | null;
  setTumor: (t: TumorOut | null) => void;
  /** La luz sobre el tumor: 0 blanca, 1 azul (fluorescencia), y lo de en medio
   *  mientras cambia (luzAnimada.ts). Solo cuenta con tumor. */
  luz: number;
  /** Pasa a la luz azul (true) o a la blanca, poco a poco. Se resuelve al
   *  llegar, o enseguida si otra llamada la interrumpe. */
  encenderLuz: (azul: boolean) => Promise<void>;
  /** Puerto tubular: el catálogo de modelos del servidor (el mismo para todas
   *  las sesiones). null mientras no se ha pedido o si no se pudo pedir, y
   *  entonces el puerto es el genérico. Lo pide el panel al abrirse, y el visor
   *  si el plan trae un modelo y aún no hay catálogo (`useModelosPuerto`). */
  modelosPuerto: PortModelOut[] | null;
  setModelosPuerto: (m: PortModelOut[] | null) => void;
  /** Sube cada vez que la malla del modelo del puerto entra en la escena 3D.
   *  `clipParts` se publica antes de que esa malla termine de cargar y no avisa
   *  después: el ensayo de colocación mira esta cuenta para volver a preguntarle
   *  si la pieza ya está, y para recolocarla si la escena se rehízo. */
  modeloPuertoEnEscena: number;
  avisarModeloPuertoEnEscena: () => void;
  /** La trayectoria guardada con su ángulo y su corredor. En el store y no en
   *  el panel para que «Reanudar» la devuelva y el botón diga «Guardada ✓»
   *  (F1-247). */
  trajSaved: TrajectoryResult | null;
  setTrajSaved: (t: TrajectoryResult | null) => void;
  /** Cuándo se guardó y analizó el corredor por última vez (Date.now()). La
   *  selección de clip depende del ángulo de abordaje y se cargaba una sola
   *  vez: guardar el corredor no la cambiaba hasta pulsar «Recalcular»
   *  (F1-193). Quien la muestra relanza la selección cuando cambia. */
  trajectorySavedAt: number;
  setTrajectorySavedAt: (t: number) => void;
  /** El último clic de marcado cayó fuera de la malla. Vivía solo en el visor,
   *  y el panel de abordaje no podía decirlo junto a «Entrada»/«Diana» (F1-185). */
  pickMiss: boolean;
  setPickMiss: (v: boolean) => void;
  /** Enlaces al PDF y al SR que volvieron con la sesión reanudada (F1-249). */
  reportUrls: ReportUrls | null;
  setReportUrls: (u: ReportUrls | null) => void;
  /** Show the 3D morphometric overlay (neck disc, dome/max-diameter lines, labels). */
  morphoOverlay: boolean;
  /** Detección: dibujar también los candidatos descartados en el 3D (tenues). */
  showRejectedIn3d: boolean;
  /** Capture the live 3D viewport as a PNG data URL (set by MeshView while mounted). */
  captureViewport: (() => Promise<string | null>) | null;
  /** Guarda la vista actual del visor como captura del caso. La publica el
   *  visor —es el único que sabe componer sus cinco paneles— y la llama el
   *  botón del topbar, que es donde el profesional la busca. Lanza si falla. */
  captureCase: (() => Promise<DestinoCaptura>) | null;
  setCaptureCase: (fn: (() => Promise<DestinoCaptura>) | null) => void;
  /** Lo que el grabador del topbar necesita del visor: cómo leer cada
   *  fotograma y el estado que acompaña al vídeo. Lo publica el visor. */
  viewerRecording: ViewerRecordingSource | null;
  setViewerRecording: (src: ViewerRecordingSource | null) => void;
  /** El vídeo del caso en un clic: preparar, la fuente de fotogramas y
   *  cancelar. Lo publica el visor (solo él sabe montar la escena del vídeo)
   *  y lo usa el botón del topbar; null sin visor. */
  caseVideo: CaseVideo | null;
  setCaseVideo: (v: CaseVideo | null) => void;
  /** Qué vídeo del topbar está en marcha (null si ninguno): los dos botones no graban a la vez. */
  videoEnCurso: VersionVideo["id"] | null;
  setVideoEnCurso: (v: VersionVideo["id"] | null) => void;
  /** Comparar dispositivos lado a lado: la familia que se compara, o null fuera
   *  del modo. Mientras no es null el visor enseña la comparación en vez de su
   *  rejilla. Es estado de la vista, no del plan: no se guarda. */
  comparacion: { familia: Familia } | null;
  setComparacion: (c: { familia: Familia } | null) => void;
  /** La selección de clips por criterios que ya cargó el panel en esta sesión:
   *  la comparación la reutiliza en vez de volver a pedirla (~20 s). Se olvida
   *  al cambiar la sesión, el caso, la morfometría o el corredor guardado. */
  clipSelection: ClipSelectionResult | null;
  setClipSelection: (r: ClipSelectionResult | null) => void;
  /** Sube tras «Usar en el plan» desde la comparación: el panel de dispositivos
   *  lo usa de `key` para remontar la pestaña y leer el plan nuevo. */
  refrescoDispositivos: number;
  subirRefrescoDispositivos: () => void;
  /** Sube cada vez que se guarda otra estrategia del equipo: la comparación
   *  abierta se cierra, porque el plan que comparaba ya no es el mismo. */
  cambiosEstrategia: number;
  contarCambioEstrategia: () => void;
  /** Sube cada vez que se elige o se quita la talla de WEB del plan (en el
   *  panel o con «Usar en el plan»): la comparación abierta se cierra y
   *  «Comparar colocados» vuelve a leer qué familias hay. */
  cambiosWeb: number;
  contarCambioWeb: () => void;
  /** Encuadra el 3D y los cortes en la lesión (cuello medido o candidato
   *  elegido). Lo registra el visor; los paneles solo lo llaman. */
  centerOnLesion: (() => void) | null;
  /** Puerto tubular: pone el corte oblicuo perpendicular al eje, a esa profundidad
   *  desde A. Lo registra el visor; null sin A y B marcados. */
  verPorElEje: ((profundidadMm: number) => void) | null;
  /** Puerto tubular, vista por el tubo: la cámara 3D va sobre el eje, mirando de
   *  la entrada a la boca. Estado de la vista, no del plan: no se guarda. La
   *  enciende el panel y la apaga quien haga falta (Esc, quitar el puerto, otra
   *  sesión, otra vista); mientras dura, el visor no pinta la piel ni el hueso.
   *  No convive con un marcado sobre la malla 3D (dentro, la cámara no se toca y
   *  el clic no llegaría): armar uno saca de la vista, y entrar desarma el que
   *  hubiera. Los que se marcan en un corte (A y B del puerto, la región) sí. */
  vistaTubo: boolean;
  setVistaTubo: (v: boolean) => void;
  /** ¿Hay escena 3D que enseñe la vista por el tubo? Lo dice el visor: false
   *  sin A y B o sin malla. */
  puedeVerPorElTubo: boolean;
  /** Puerto tubular: la profundidad a lo largo del eje, en mm desde A, del corte
   *  de «Ver por el eje» y de la cámara de la vista por el tubo. Una sola, aquí:
   *  el deslizador del panel y la cámara leen esta y no pueden decir cosas
   *  distintas. Sin acotar: cada vista la acota a su tramo al leerla. Estado de
   *  la vista, no del plan: no se guarda, y se va con el puerto. */
  profundidadPuerto: number;
  setProfundidadPuerto: (mm: number) => void;
  /** F1-222: encuadra la lesión en el 3D para la foto del informe y devuelve
   *  cómo dejar la cámara como estaba. Lo registra el visor; null sin lesión. */
  sceneFramer: SceneFramer | null;
  /** True when results exist that have not been written to a saved session.
   *  Saving is a manual action, so without this a click on the logo threw away
   *  an afternoon's analysis with no warning at all. */
  dirty: boolean;
  /** Distribución del visor: la vista principal y las otras cuatro (en columna,
   *  en franja o ocultas), y qué vista ocupa cada sitio. */
  viewerLayout: ViewerLayout;
  setViewerLayout: (l: ViewerLayout) => void;
  syncViews: boolean;
  setSyncViews: (v: boolean) => void;
  /** Orientación fijada a mano para volúmenes sin etiquetas (3DRA). */
  orientationManual: ManualOrientation | null;
  setOrientationManual: (m: ManualOrientation | null) => void;
  mipMode: "acumulado" | "lamina";
  setMipMode: (m: "acumulado" | "lamina") => void;
  mipSlabMm: number;
  setMipSlabMm: (mm: number) => void;
  /** Eje en el que acumula el MIP, elegido en su propio HUD. `null`: sigue a
   *  la vista principal (coronal o sagital; si no, axial), como antes. */
  mipPlane: Plane | null;
  setMipPlane: (p: Plane | null) => void;
  /** Cómo pinta la vista VOLUMEN: proyección de máxima intensidad o
   *  composición por tejidos con el preajuste de abajo. */
  volumeMode: "mip" | "compuesto";
  setVolumeMode: (m: "mip" | "compuesto") => void;
  volumePreset: VolumePreset;
  setVolumePreset: (p: VolumePreset) => void;
  /** Plano de corte libre del volumen unificado (azimut, elevación, desplazamiento). */
  freePlane: FreePlane;
  /** Guarda el plano ya acotado (clampPlane), para que ningún consumidor reciba ángulos fuera de rango. */
  setFreePlane: (p: FreePlane) => void;
  /** Si el recorte sigue los ejes de la rejilla o el plano libre. */
  clipMode: "eje" | "libre";
  setClipMode: (m: "eje" | "libre") => void;
  /** Si la cara del corte se dibuja rellena o se deja abierta. */
  cutFaceVisible: boolean;
  setCutFaceVisible: (v: boolean) => void;
  /** Si la malla se ve (translúcida) en el modo «Cortes 3D» de la escena. */
  slices3dMeshVisible: boolean;
  setSlices3dMeshVisible: (v: boolean) => void;
  /** Reproductor de cortes de UNA celda (null = parado). Siempre con ida y
   *  vuelta: saltar del último al primero desorienta al recorrer un vaso. */
  cine: { pane: PaneId; fps: number; bounce: true } | null;
  setCine: (c: { pane: PaneId; fps: number; bounce: true } | null) => void;
  /** La celda con el foco de teclado (la última pulsada o enfocada): a ella
   *  van el espacio, +/− y la barra del cine. */
  focusedPane: PaneId | null;
  setFocusedPane: (p: PaneId | null) => void;
  /** Ventana (nivel y anchura) elegida por preajuste; sin entrada, rige la del rango completo. */
  volumeWindows: Partial<Record<VolumePreset, { wc: number; ww: number }>>;
  /** null borra la entrada del preajuste y devuelve su ventana por defecto. */
  setVolumeWindow: (preset: VolumePreset, w: { wc: number; ww: number } | null) => void;
  /** Ventana del modo MIP movida a mano; null = la derivada del umbral (la rampa de siempre). */
  mipWindow: { wc: number; ww: number } | null;
  setMipWindow: (w: { wc: number; ww: number } | null) => void;
  /** Acotar VOLUMEN a la caja de la lesión (spec §6). */
  mipLocal: boolean;
  setMipLocal: (v: boolean) => void;
  /** Sube cada vez que el volumen de la sesión cambia en el servidor sin que
   *  cambie la sesión (otra serie, preproceso o su reversión): el visor vuelve
   *  a pedir la meta y, con su cache_key nuevo, el volumen del navegador. */
  volumeVersion: number;
  bumpVolumeVersion: () => void;
  /** El volumen de la serie actual está en el visor (su meta ha llegado). Lo
   *  escribe el visor; lo lee «Continuar a segmentación» (F1-130), que se
   *  encendía con la serie, antes de que hubiera nada que ver. */
  volumeReady: boolean;
  setVolumeReady: (v: boolean) => void;

  setPatient: (p: PatientSummary | null) => void;
  setCase: (id: number | null, label?: string) => void;
  setImagingStudyId: (id: number | null) => void;
  setSession: (id: string | null) => void;
  /** Marca la sesión del store como urgencia abierta en `abiertaEn` (y, al
   *  reabrirla, con la referencia que trae del servidor). */
  marcarUrgencia: (abiertaEn: string | null, ref?: string | null) => void;
  /** Quita la marca de urgencia sin tocar lo demás: la sesión del store ya no
   *  es la de la vía rápida (se subió otro estudio en el quirófano). */
  desmarcarUrgencia: () => void;
  setSeries: (s: SeriesInfo | null) => void;
  setSeriesList: (s: SeriesInfo[]) => void;
  setPreviewBand: (b: [number, number] | null) => void;
  setPreviewMeshUrl: (u: string | null) => void;
  setSegmentation: (s: SegmentResult | null) => void;
  setCandidates: (c: AneurysmCandidate[]) => void;
  setRejectedCandidates: (c: AneurysmCandidate[]) => void;
  setSelectedCandidate: (i: number) => void;
  setMorphometry: (m: MorphometryResult | null) => void;
  /** Solo el store: el panel de Morfometría hace el PUT a `clinical.site`. */
  setAneurysmSite: (s: AneurysmLocation | null) => void;
  setTreatment: (t: TreatmentDecisionResult | null) => void;
  setMorphoInvalidatedNotice: (v: boolean) => void;
  /** Olvida la medida y todo lo que cuelga de ella: cifras, recomendación y
   *  las marcas del cuello que se pusieron para ese sitio. */
  clearMorphometry: () => void;
  /** Con qué datos se pidió la última decisión. El formulario los tenía en
   *  su estado local: al salir del paso y volver salía en blanco
   *  («Desconocida») junto a un resultado calculado con otra localización,
   *  y «Re-evaluar» recalculaba en silencio con los datos en blanco. */
  treatmentInputs: TreatmentDecisionRequest | null;
  setTreatmentInputs: (r: TreatmentDecisionRequest | null) => void;
  setDeviceMesh: (kind: DeviceKind, url: string | null) => void;
  /** Forget placed devices locally (the API call is the panel's job). */
  clearDeviceMeshes: (kind?: DeviceKind) => void;
  /** Pone la malla de un dispositivo que ya estaba en el plan guardado. No
   *  marca cambios: reponer lo que hay en disco no es un cambio (F1-250). */
  restoreDeviceMesh: (kind: DeviceKind, url: string) => void;
  setCenterlineMesh: (url: string | null) => void;
  setCenterlineArcMm: (v: number | null) => void;
  setStentMap: (m: StentMap) => void;
  setMprWl: (w: { wc: number; ww: number } | null) => void;
  setPickMode: (m: PickMode) => void;
  setClSource: (p: Vec3 | null) => void;
  setClTarget: (p: Vec3 | null) => void;
  setStentSac: (p: Vec3 | null) => void;
  setNeckOrigin: (p: Vec3 | null) => void;
  setBifPunto: (cual: keyof BifPuntos, p: Vec3 | null) => void;
  setBifPuntos: (b: BifPuntos) => void;
  setControl: (u: ControlVisor | ((c: ControlVisor) => ControlVisor)) => void;
  setBifResultado: (r: import("../api/types").BifurcacionResult | null) => void;
  setNeckDome: (p: Vec3 | null) => void;
  setAnnotations: (a: Annotation[] | ((prev: Annotation[]) => Annotation[])) => void;
  setAnnotationDraft: (p: Vec3[] | ((prev: Vec3[]) => Vec3[])) => void;
  setSelectedAnnotation: (id: string | null) => void;
  setAnnotationsSync: (s: "guardado" | "guardando" | "error") => void;
  /** Lo que llega del servidor al reanudar: no es un cambio del usuario, no ensucia. */
  setAnnotationsLoaded: (a: Annotation[]) => void;
  setAnnotationsLoadState: (s: "pendiente" | "cargado" | "error") => void;
  /** Vacía las anotaciones (lista, borrador y elección). Solo cuando cambia
   *  aquello a lo que apuntan: otra malla, otro volumen u otro estudio. */
  clearAnnotations: () => void;
  setNoteFocusRequest: (id: string | null) => void;
  /** Admite una función (`prev => [...prev, p]`): el visor suma cada clic
   *  sobre la lista actual, no sobre la que vio al armar la herramienta. */
  setNeckRim: Dispatch<SetStateAction<Vec3[]>>;
  setScissorsPoints: Dispatch<SetStateAction<Vec3[]>>;
  setScissorsPreview: (url: string | null) => void;
  setScissorsKeepSide: (s: number) => void;
  setPerforators: (p: PerforatorCandidate[], zones?: [number, number, number] | null) => void;
  setClipRehearsal: (a: ClipAnimationResult | null) => void;
  /** `forClips`: la lista para la que se calculó el campo (queda en `fieldClips`). */
  setClipField: (f: ClipFieldResult | null, forClips?: PlacedClip[] | null) => void;
  setShowClipField: (v: boolean) => void;
  setPlacedClips: (u: PlacedClip[] | ((p: PlacedClip[]) => PlacedClip[])) => void;
  setPlannedClips: (p: PlacedClip[] | null) => void;
  setSelectedClipKey: (k: number | null) => void;
  setClipGizmoKey: (k: number | null) => void;
  /** Handle the viewer publishes for moving the rehearsal's parts, and the
   *  panel consumes to drive the motion. Imperative on purpose: a matrix per
   *  frame through React would re-render the workspace 60 times a second. */
  clipParts: PartsHandle | null;
  registerClipParts: (h: PartsHandle | null) => void;
  /** Show or hide one perforator's marker. */
  togglePerforator: (id: string) => void;
  /** Show every perforator, or none. */
  setVisiblePerforators: (ids: string[]) => void;
  setCropCenter: (p: Vec3 | null) => void;
  setLesionMark: (p: Vec3 | null) => void;
  setFollowup: (f: FollowupOverlay | null) => void;
  setErasePick: (p: Vec3 | null) => void;
  setCropRadius: (r: number) => void;
  setCropInvert: (v: boolean) => void;
  setTrajEntry: (p: Vec3 | null) => void;
  setTrajTarget: (p: Vec3 | null) => void;
  setMorphoOverlay: (v: boolean) => void;
  setShowRejectedIn3d: (v: boolean) => void;
  setCaptureViewport: (fn: (() => Promise<string | null>) | null) => void;
  setCenterOnLesion: (fn: (() => void) | null) => void;
  setVerPorElEje: (fn: ((profundidadMm: number) => void) | null) => void;
  setPuedeVerPorElTubo: (v: boolean) => void;
  registerSceneFramer: (fn: SceneFramer | null) => void;
  /** Called after a successful save — the session on disk now matches the store. */
  markSaved: () => void;
  /** FE-8: lo que se guarda en el servidor al momento pero entra en la sesión
   *  guardada solo con «Guardar progreso» (la decisión del equipo, p. ej.). */
  marcarCambios: () => void;
  /** «Guardar progreso» de Workspace, prestado mientras está montado: el aviso
   *  de salida de App («Guardar y salir», F1-110) guarda con él sin duplicar
   *  qué se guarda. null al desmontarse. */
  registerSaver: (fn: (() => Promise<boolean>) | null) => void;
  /** Guarda con el guardado registrado; false si no hay ninguno o falló. */
  saveNow: () => Promise<boolean>;
  reset: () => void;
  resetDownstream: () => void;
  /** Vacía el puerto tubular. Solo al cambiar de serie o de sesión: resegmentar o
   *  preprocesar (resetDownstream) conservan el plan, porque no depende de la malla. */
  olvidarPuerto: () => void;
  /** Quita la medida del puerto y conserva el plan (A, B, acople, diámetros):
   *  lo que se midió era de otra malla u otro volumen. El panel, al ver el plan
   *  sin resultado, lo vuelve a guardar para medirlo. */
  olvidarMedidaPuerto: () => void;
  /** La malla cambió y sigue habiendo malla: olvida lo medido sobre la
   *  anterior (candidatos, medida, decisión, dispositivos, línea, perforantes,
   *  seguimiento, informe), como el servidor. Se quedan la malla, los puntos
   *  del cirujano y las anotaciones. */
  olvidarLoDeLaMalla: () => void;
  /** Cuántas veces se ha cambiado de sesión (sube en cada `reset`). Sirve de
   *  `key` del quirófano: al cambiar de sesión se monta de cero, sin el informe,
   *  las notas ni el «Guardado hh:mm» de la anterior (FE-3). */
  epoca: number;
  /** La época de ahora, leída al momento (estable entre renders). Una acción
   *  larga la anota antes de esperar al servidor y, si al volver ya es otra, no
   *  escribe: la respuesta es de la sesión anterior (FE-4, FE-5). */
  epocaActual: () => number;
}

export type Vec3 = [number, number, number];
export type { CenterlineTrack };
export interface FollowupOverlay {
  mapUrl: string;
  ghostUrl: string | null;
  /** Saturación del color (mm) y franja gris de ruido (mm). */
  range: number;
  noise: number;
  /** El estudio superpuesto: el IVUS de VINI 3D lo corta con la misma superposición. */
  previousSessionId?: string;
}
export type PickMode =
  | "cl_source" | "cl_target" | "neck_origin" | "neck_dome"
  | "stent_prox" | "stent_dist" | "stent_saco"
  | "neck_rim"
  | "scissors"
  | "crop_center" | "erase_piece" | "traj_entry" | "traj_target"
  | "lesion_mark"
  | "anot_regla" | "anot_angulo" | "anot_region" | "anot_marcador"
  | "bif_madre" | "bif_hija1" | "bif_hija2"
  | "ctl_entrada" | "ctl_rama"
  | "port_a" | "port_b" | null;

/** Ángulo de bifurcación guiado: los tres puntos marcados (madre y dos hijas). */
export interface BifPuntos { madre: Vec3 | null; hija1: Vec3 | null; hija2: Vec3 | null }
export const SIN_BIF: BifPuntos = { madre: null, hija1: null, hija2: null };

/** Control de las arterias (ControlArterias): las marcadas, cuáles están cerradas y si el 3D las enseña. */
export interface ControlVisor {
  arterias: import("../api/types").ArteriaControl[];
  cerradas: string[];
  retorno: boolean;
  activo: boolean;
  /** El último clic en el 3D, hasta que el panel lo recoge. */
  clic: { p: Vec3; papel: "entrada" | "rama" } | null;
}
export const SIN_CONTROL: ControlVisor = { arterias: [], cerradas: [], retorno: false, activo: false, clic: null };

export const ANNOTATION_MODES: Record<AnnotationKind, PickMode> = {
  regla: "anot_regla", angulo: "anot_angulo", region: "anot_region", marcador: "anot_marcador",
};

/** El tipo de anotación que arma un modo de pinchado, o null si no es de anotación. */
export function kindOfMode(m: PickMode): AnnotationKind | null {
  const hit = (Object.keys(ANNOTATION_MODES) as AnnotationKind[]).find((k) => ANNOTATION_MODES[k] === m);
  return hit ?? null;
}

export type StentMap = "apposition" | "coverage";

const PlanningContext = createContext<PlanningState | null>(null);

export function PlanningProvider({ children }: { children: ReactNode }) {
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [caseId, setCaseId] = useState<number | null>(null);
  const [caseLabel, setCaseLabel] = useState("");
  const [imagingStudyId, setImagingStudyId] = useState<number | null>(null);
  const setCase = (id: number | null, label = "") => { setCaseId(id); setCaseLabel(label); };
  const [sessionId, setSession] = useState<string | null>(null);
  const [urgencia, setUrgencia] = useState(false);
  const [urgenciaAbiertaEn, setUrgenciaAbiertaEn] = useState<string | null>(null);
  const [urgenciaRef, setUrgenciaRef] = useState<string | null>(null);
  const marcarUrgencia = useCallback((abiertaEn: string | null, ref: string | null = null) => {
    setUrgencia(true);
    setUrgenciaAbiertaEn(abiertaEn);
    setUrgenciaRef(ref || null);
  }, []);
  const desmarcarUrgencia = useCallback(() => {
    setUrgencia(false);
    setUrgenciaAbiertaEn(null);
    setUrgenciaRef(null);
  }, []);
  const [series, setSeries] = useState<SeriesInfo | null>(null);
  const [seriesList, setSeriesList] = useState<SeriesInfo[]>([]);
  const [previewBand, setPreviewBand] = useState<[number, number] | null>(null);
  const [previewMeshUrl, setPreviewMeshUrl] = useState<string | null>(null);
  const [segmentation, _setSegmentation] = useState<SegmentResult | null>(null);
  const [candidates, _setCandidates] = useState<AneurysmCandidate[]>([]);
  const [rejectedCandidates, _setRejectedCandidates] = useState<AneurysmCandidate[]>([]);
  // Memoizada para que los efectos que dependen de ella no se disparen en
  // cada render; con `candidates` vacío (reanudar una sesión donde todo se
  // descartó) es simplemente la lista de descartados.
  const allCandidates = useMemo(() => [...candidates, ...rejectedCandidates], [candidates, rejectedCandidates]);
  const [iaDeteccion, setIaDeteccion] = useState<IaDeteccion | null>(null);
  const [selectedCandidate, _setSelectedCandidate] = useState(0);
  const selectedRef = useRef(0);
  const [morphometry, _setMorphometry] = useState<MorphometryResult | null>(null);
  const [aneurysmSite, _setAneurysmSite] = useState<AneurysmLocation | null>(null);
  const [morphoInvalidatedNotice, setMorphoInvalidatedNotice] = useState(false);
  const [treatment, _setTreatment] = useState<TreatmentDecisionResult | null>(null);
  const [treatmentInputs, setTreatmentInputs] = useState<TreatmentDecisionRequest | null>(null);
  const [deviceMeshes, _setDeviceMeshes] = useState<Record<DeviceKind, string | null>>(
    { clips: null, coils: null, stent: null },
  );
  const [centerlineMesh, _setCenterlineMesh] = useState<string | null>(null);
  const [centerline, _setCenterline] = useState<CenterlineTrack | null>(null);
  const [obliqueWalk, setObliqueWalk] = useState<"plano" | "vaso">("plano");
  // Sin puntos no hay vaso que recorrer: VASO se quedaría marcado sin efecto.
  // Estable: los efectos que piden los puntos la llevan en sus dependencias.
  const [recorridoVaso, setRecorridoVaso] = useState(false);
  const [segmentando, setSegmentando] = useState(false);
  const setCenterline = useCallback((t: CenterlineTrack | null) => { _setCenterline(t); if (!t) { setObliqueWalk("plano"); setRecorridoVaso(false); } }, []);
  const [centerlineArcMm, setCenterlineArcMm] = useState<number | null>(null);
  const [stentMap, setStentMap] = useState<StentMap>("apposition");
  const [mprWl, setMprWl] = useState<{ wc: number; ww: number } | null>(null);
  const restoredWlRef = useRef<{ wc: number; ww: number } | null>(null);
  // FE-3/4/5: la época de la sesión. El ref para leerla en cierres viejos; el
  // estado para remontar el quirófano.
  const epocaRef = useRef(0);
  const [epoca, setEpoca] = useState(0);
  const epocaActual = useCallback(() => epocaRef.current, []);
  const restoreWl = useCallback((w: { wc: number; ww: number } | null) => {
    restoredWlRef.current = w;
    if (w) setMprWl(w);
  }, []);
  const takeRestoredWl = useCallback(() => {
    const w = restoredWlRef.current;
    restoredWlRef.current = null;
    return w;
  }, []);
  const [trajSaved, setTrajSaved] = useState<TrajectoryResult | null>(null);
  // FE-8: guardar (o quitar) la trayectoria cambia lo que «Guardar progreso»
  // tiene que llevarse.
  const setTrajSavedConCambios = useCallback((t: TrajectoryResult | null) => {
    setTrajSaved(t);
    setDirty(true);
  }, []);
  const [trajectorySavedAt, setTrajectorySavedAt] = useState(0);
  const [pickMiss, setPickMiss] = useState(false);
  const [reportUrls, setReportUrls] = useState<ReportUrls | null>(null);
  const [clipPlan, setClipPlan] = useState<ClipPlanResult | null>(null);
  // FE-18: el cursor de los cortes vive en CursorProvider (abajo).
  const limpiarCursorRef = useRef<() => void>(() => undefined);
  const [pickMode, _setPickMode] = useState<PickMode>(null);
  const [annotationDraft, setAnnotationDraft] = useState<Vec3[]>([]);
  // WHY: un borrador a medias pertenece al modo que lo empezó; si el modo
  // cambia (otro tipo, otra herramienta o ninguno), sus puntos ya no cierran
  // nada y se quedarían pintados en el visor. Con ref para comparar con el
  // modo vigente aunque haya dos llamadas en el mismo tick.
  const pickModeRef = useRef<PickMode>(null);
  const [vistaTubo, _setVistaTubo] = useState(false);
  // La vista por el tubo y un marcado sobre la malla no conviven: dentro la
  // cámara no se toca (MeshView corta el clic antes de que llegue a la malla) y
  // el marcado armado no hacía nada, sin avisar. Manda lo último que se pide:
  // armar uno saca de la vista (la cámara vuelve y el clic cae donde debe) y
  // entrar desarma el que hubiera.
  const setPickMode = useCallback((m: PickMode) => {
    if (m !== pickModeRef.current) setAnnotationDraft([]);
    pickModeRef.current = m;
    _setPickMode(m);
    if (marcaEnLaMalla(m)) _setVistaTubo(false);
  }, []);
  const setVistaTubo = useCallback((v: boolean) => {
    if (v && marcaEnLaMalla(pickModeRef.current)) setPickMode(null);
    _setVistaTubo(v);
  }, [setPickMode]);
  const [clSource, setClSource] = useState<Vec3 | null>(null);
  const [clTarget, setClTarget] = useState<Vec3 | null>(null);
  const [stentSac, setStentSac] = useState<Vec3 | null>(null);
  const [neckOrigin, setNeckOrigin] = useState<Vec3 | null>(null);
  const [neckDome, setNeckDome] = useState<Vec3 | null>(null);
  const [bifPuntos, setBifPuntos] = useState<BifPuntos>(SIN_BIF);
  const setBifPunto = useCallback((cual: keyof BifPuntos, punto: Vec3 | null) => setBifPuntos((b) => ({ ...b, [cual]: punto })), []);
  const [bifResultado, setBifResultado] = useState<import("../api/types").BifurcacionResult | null>(null);
  const [control, setControl] = useState<ControlVisor>(SIN_CONTROL);
  const [propio, setPropio] = useState<{ url: string } | null>(null);
  const [annotations, _setAnnotations] = useState<Annotation[]>([]);
  const [selectedAnnotation, setSelectedAnnotation] = useState<string | null>(null);
  const [annotationsSync, setAnnotationsSync] = useState<"guardado" | "guardando" | "error">("guardado");
  const annotationsFlushRef = useRef<(() => Promise<boolean>) | null>(null);
  const [annotationsLoadState, setAnnotationsLoadState] = useState<"pendiente" | "cargado" | "error">("cargado");
  const [noteFocusRequest, setNoteFocusRequest] = useState<string | null>(null);
  const annotationsLoadedRef = useRef<Annotation[] | null>(null);
  const [neckRim, setNeckRim] = useState<Vec3[]>([]);
  const [scissorsPoints, setScissorsPoints] = useState<Vec3[]>([]);
  const [scissorsPreview, setScissorsPreview] = useState<string | null>(null);
  const [scissorsKeepSide, setScissorsKeepSide] = useState(0);
  const [clipRehearsal, setClipRehearsal] = useState<ClipAnimationResult | null>(null);
  const [clipField, _setClipField] = useState<ClipFieldResult | null>(null);
  const [fieldClips, setFieldClips] = useState<PlacedClip[] | null>(null);
  // Campo y lista van juntos: sin campo no hay lista de la que hablar.
  const setClipField = useCallback((f: ClipFieldResult | null, forClips: PlacedClip[] | null = null) => {
    _setClipField(f);
    setFieldClips(f ? forClips : null);
  }, []);
  const [clipsTabActive, setClipsTabActive] = useState(false);
  const [fieldMeshOnScreen, setFieldMeshOnScreen] = useState<{ shown: boolean; url: string | null }>({ shown: false, url: null });
  const setFieldMeshShown = useCallback((shown: boolean) => setFieldMeshOnScreen((o) => (o.shown === shown ? o : { ...o, shown })), []);
  const setFieldMeshUrl = useCallback((url: string | null) => setFieldMeshOnScreen((o) => (o.url === url ? o : { ...o, url })), []);
  const [showClipField, setShowClipField] = useState(true);
  const [placedClips, _setPlacedClips] = useState<PlacedClip[]>([]);
  const [plannedClips, setPlannedClips] = useState<PlacedClip[] | null>(null);
  const [selectedClipKey, setSelectedClipKey] = useState<number | null>(null);
  const [clipGizmoKey, setClipGizmoKey] = useState<number | null>(null);
  // Cualquier escritura pasa por el tope de inclinación: el campo numérico, el
  // manipulador y lo que venga después escriben ángulos, y solo aquí se acotan.
  const setPlacedClips = useCallback((u: PlacedClip[] | ((p: PlacedClip[]) => PlacedClip[])) => {
    _setPlacedClips((prev) => (typeof u === "function" ? u(prev) : u).map((c) => ({ ...c, ...clampTilt(c) })));
    // FE-8: la lista de clips editada entra en la sesión guardada con «Guardar
    // progreso»; sin esto, salir no avisaba y se perdía.
    setDirty(true);
  }, []);
  const [sacFrame, setSacFrame] = useState<number | null>(null);
  const [clipParts, registerClipParts] = useState<PartsHandle | null>(null);
  const [perforators, _setPerforators] = useState<PerforatorCandidate[]>([]);
  const [perforatorZones, setPerforatorZones] = useState<[number, number, number] | null>(null);
  const setPerforators = useCallback(
    (p: PerforatorCandidate[], zones?: [number, number, number] | null) => {
      _setPerforators(p);
      if (zones !== undefined) setPerforatorZones(zones);
    },
    [],
  );
  const [visiblePerforators, setVisiblePerforators] = useState<string[]>([]);
  const togglePerforator = useCallback((id: string) => {
    setVisiblePerforators((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));
  }, []);
  const [cropCenter, setCropCenter] = useState<Vec3 | null>(null);
  const [lesionMark, setLesionMark] = useState<Vec3 | null>(null);
  const [followup, setFollowup] = useState<FollowupOverlay | null>(null);
  const [erasePick, setErasePick] = useState<Vec3 | null>(null);
  const [boxCut, setBoxCut] = useState<{ min: [number, number, number]; max: [number, number, number] } | null>(null);
  const [cropRadius, setCropRadius] = useState(10);
  const [cropInvert, setCropInvert] = useState(false);
  const [trajEntry, setTrajEntry] = useState<Vec3 | null>(null);
  const [trajTarget, setTrajTarget] = useState<Vec3 | null>(null);
  const [puerto, setPuerto] = useState<PuertoLocal>(PUERTO_VACIO);
  const [puertoEstado, setPuertoEstado] = useState<PortState | null>(null);
  const [tumor, setTumor] = useState<TumorOut | null>(null);
  const [luz, setLuz] = useState(0);
  const luzAhora = useRef(0);
  const pararLuz = useRef<{ parar: () => void; soltar: () => void } | null>(null);
  const encenderLuz = useCallback((azul: boolean) => new Promise<void>((resolver) => {
    if (pararLuz.current) { pararLuz.current.parar(); pararLuz.current.soltar(); }
    const paso = (v: number) => { luzAhora.current = v; setLuz(v); };
    const parar = animarLuz(luzAhora.current, azul ? 1 : 0, paso, () => { pararLuz.current = null; resolver(); });
    pararLuz.current = { parar, soltar: resolver };
  }), []);
  const [modelosPuerto, setModelosPuerto] = useState<PortModelOut[] | null>(null);
  const [modeloPuertoEnEscena, setModeloPuertoEnEscena] = useState(0);
  const avisarModeloPuertoEnEscena = useCallback(() => setModeloPuertoEnEscena((n) => n + 1), []);
  const [morphoOverlay, setMorphoOverlay] = useState(false);
  // Encendido por defecto: los descartados son justo los sitios donde podría
  // esconderse algo que nadie miró. Se apaga si estorban en un caso con muchos.
  const [showRejectedIn3d, setShowRejectedIn3d] = useState(true);
  const [captureViewport, _setCaptureViewport] = useState<(() => Promise<string | null>) | null>(null);
  const [captureCase, _setCaptureCase] = useState<(() => Promise<DestinoCaptura>) | null>(null);
  // Guardar una función en useState la INVOCA si se pasa directa; va envuelta.
  const setCaptureCase = useCallback((fn: (() => Promise<DestinoCaptura>) | null) => _setCaptureCase(() => fn), []);
  const [viewerRecording, setViewerRecording] = useState<ViewerRecordingSource | null>(null);
  const [caseVideo, setCaseVideo] = useState<CaseVideo | null>(null);
  const [videoEnCurso, setVideoEnCurso] = useState<VersionVideo["id"] | null>(null);
  const [comparacion, setComparacion] = useState<{ familia: Familia } | null>(null);
  const [clipSelection, setClipSelection] = useState<ClipSelectionResult | null>(null);
  const [refrescoDispositivos, setRefrescoDispositivos] = useState(0);
  const subirRefrescoDispositivos = useCallback(() => setRefrescoDispositivos((n) => n + 1), []);
  const [cambiosEstrategia, setCambiosEstrategia] = useState(0);
  const contarCambioEstrategia = useCallback(() => setCambiosEstrategia((n) => n + 1), []);
  const [cambiosWeb, setCambiosWeb] = useState(0);
  const contarCambioWeb = useCallback(() => setCambiosWeb((n) => n + 1), []);
  // Guardar una función en useState exige envolverla: pasada tal cual, React
  // la toma por actualizador, la llama y guarda lo que devuelve (aquí, una
  // Promise). Así estuvo la captura del informe: nunca era una función.
  const setCaptureViewport = useCallback((fn: (() => Promise<string | null>) | null) => _setCaptureViewport(() => fn), []);
  const [centerOnLesion, _setCenterOnLesion] = useState<(() => void) | null>(null);
  const setCenterOnLesion = useCallback((fn: (() => void) | null) => _setCenterOnLesion(() => fn), []);
  const [verPorElEje, _setVerPorElEje] = useState<((profundidadMm: number) => void) | null>(null);
  const setVerPorElEje = useCallback((fn: ((profundidadMm: number) => void) | null) => _setVerPorElEje(() => fn), []);
  const [puedeVerPorElTubo, setPuedeVerPorElTubo] = useState(false);
  const [profundidadPuerto, setProfundidadPuerto] = useState(0);
  const [sceneFramer, _setSceneFramer] = useState<SceneFramer | null>(null);
  const registerSceneFramer = useCallback((fn: SceneFramer | null) => _setSceneFramer(() => fn), []);
  const [dirty, setDirty] = useState(false);
  const markSaved = () => setDirty(false);
  const marcarCambios = () => setDirty(true);
  // En un ref: cambiar de guardado no tiene que repintar nada.
  const saverRef = useRef<(() => Promise<boolean>) | null>(null);
  const registerSaver = useCallback((fn: (() => Promise<boolean>) | null) => { saverRef.current = fn; }, []);
  const saveNow = useCallback(async () => {
    const fn = saverRef.current;
    if (!fn) return false;
    try { return await fn(); } catch { return false; }
  }, []);
  const [viewerLayout, _setViewerLayout] = useState<ViewerLayout>(() => loadLayout());
  const setViewerLayout = (l: ViewerLayout) => { _setViewerLayout(l); saveLayout(l); };
  const [syncViews, setSyncViews] = useState(true);
  const [orientationManual, setOrientationManual] = useState<ManualOrientation | null>(null);
  const [mipMode, setMipMode] = useState<"acumulado" | "lamina">("acumulado");
  const [mipSlabMm, setMipSlabMm] = useState(10);
  const [mipPlane, setMipPlane] = useState<Plane | null>(null);
  const [volumeMode, setVolumeMode] = useState<"mip" | "compuesto">("mip");
  const [volumePreset, setVolumePreset] = useState<VolumePreset>("Vasos");
  const [freePlane, setFreePlaneState] = useState<FreePlane>(DEFAULT_FREE_PLANE);
  const setFreePlane = (p: FreePlane) => setFreePlaneState(clampPlane(p));
  const [clipMode, setClipMode] = useState<"eje" | "libre">("eje");
  const [cutFaceVisible, setCutFaceVisible] = useState(true);
  const [slices3dMeshVisible, setSlices3dMeshVisible] = useState(true);
  const [cine, setCine] = useState<{ pane: PaneId; fps: number; bounce: true } | null>(null);
  const [focusedPane, setFocusedPane] = useState<PaneId | null>(null);
  const [volumeWindows, setVolumeWindows] = useState<Partial<Record<VolumePreset, { wc: number; ww: number }>>>({});
  const setVolumeWindow = (k: VolumePreset, w: { wc: number; ww: number } | null) =>
    setVolumeWindows((m) => { const n = { ...m }; if (w) n[k] = w; else delete n[k]; return n; });
  const [mipWindow, setMipWindow] = useState<{ wc: number; ww: number } | null>(null);
  const [mipLocal, setMipLocal] = useState(false);
  const [volumeVersion, setVolumeVersion] = useState(0);
  const [volumeReady, setVolumeReady] = useState(false);
  // Un volumen nuevo dentro de la sesión (otra serie, recorte HU, remuestreo)
  // no pasa por reset(): la ventana del MIP y LOCAL describían el volumen
  // anterior y se limpian aquí (spec §3.3, §6). Son setters de useState,
  // estables, así que las dependencias vacías siguen valiendo.
  const bumpVolumeVersion = useCallback(() => {
    setVolumeVersion((v) => v + 1);
    setMipWindow(null);
    setMipLocal(false);
  }, []);

  // Every setter that produces a result worth keeping marks the session dirty.
  // Wrapping them here rather than at each call site means a panel added later
  // cannot forget to do it.
  const touch = <T,>(set: (v: T) => void) => (v: T) => { set(v); setDirty(true); };
  // Otra malla (resegmentar, recortar, borrar, deshacer): el corredor guardado
  // se midió contra la de antes. El backend borra su análisis; aquí la
  // trayectoria guardada deja de decir «Guardada ✓» y pide volver a guardarla.
  const segUrlRef = useRef<string | null>(null);
  const setSegmentation = touch((s: SegmentResult | null) => {
    const url = s?.mesh_url ?? null;
    if (segUrlRef.current !== null && url !== segUrlRef.current) {
      setTrajSaved((t) => (t && !t.stale ? { ...t, corridor: null, stale: true } : t));
    }
    segUrlRef.current = url;
    _setSegmentation(s);
  });
  const setCandidates = touch(_setCandidates);
  const setRejectedCandidates = touch(_setRejectedCandidates);
  // La morfometría trae la localización guardada (`site`): así «Reanudar», que
  // vuelve a pedir la medida, la recupera sin otra llamada. Una medida sin ella
  // no borra la elegida en esta sesión.
  const setMorphometry = touch((m: MorphometryResult | null) => {
    _setMorphometry(m);
    if (m?.site) _setAneurysmSite(m.site);
  });
  const setAneurysmSite = touch(_setAneurysmSite);
  const setTreatment = touch(_setTreatment);
  // La morfometría automática mide el candidato elegido: si la elección
  // cambia, la medida (y la recomendación calculada con ella) es de otro
  // sitio, así que se descartan y el panel vuelve a pedirlas. Con una ref y no
  // con el estado, para que dos llamadas seguidas en el mismo tick (p. ej. la
  // de «Reanudar») comparen con el valor de verdad vigente.
  const setSelectedCandidate = (i: number) => {
    if (i !== selectedRef.current) {
      _setMorphometry(null);
      _setTreatment(null);
    }
    selectedRef.current = i;
    _setSelectedCandidate(i);
  };
  // Cuando el backend invalida la medida, `setSelectedCandidate(0)` no basta:
  // si el elegido ya era el 0 no cambia nada y las cifras viejas seguían en
  // Morfometría y Tratamiento describiendo un sitio que ya no existe.
  const clearMorphometry = () => {
    setMorphometry(null);
    setTreatment(null);
    setNeckOrigin(null);
    setNeckDome(null);
    setNeckRim([]);
  };
  // Sin tubo no hay puntos: quien quita la malla (descartar, recortar, resegmentar) quita el recorrido.
  const setCenterlineMesh = touch((url: string | null) => { _setCenterlineMesh(url); if (!url) setCenterline(null); });
  const setAnnotations = useCallback((a: Annotation[] | ((prev: Annotation[]) => Annotation[])) => {
    _setAnnotations((prev) => (typeof a === "function" ? a(prev) : a));
    setDirty(true);
  }, []);
  const setAnnotationsLoaded = useCallback((a: Annotation[]) => {
    annotationsLoadedRef.current = a;
    _setAnnotations(a);
    setAnnotationsLoadState("cargado");
  }, []);
  const clearAnnotations = useCallback(() => {
    _setAnnotations([]);
    setAnnotationDraft([]);
    setSelectedAnnotation(null);
    setNoteFocusRequest(null);
  }, []);
  const setDeviceMesh = (kind: DeviceKind, url: string | null) => {
    _setDeviceMeshes((d) => ({ ...d, [kind]: url }));
    setDirty(true);
  };
  const restoreDeviceMesh = (kind: DeviceKind, url: string) =>
    _setDeviceMeshes((d) => ({ ...d, [kind]: url }));
  const clearDeviceMeshes = (kind?: DeviceKind) => {
    _setDeviceMeshes((d) => (kind ? { ...d, [kind]: null } : { clips: null, coils: null, stent: null }));
    // El campo describe un plan de clips concreto; sin clips no hay nada que describa.
    if (!kind || kind === "clips") {
      setClipField(null);
      // Sin malla de clips la lista ya no describe nada del plan.
      _setPlacedClips([]);
      setPlannedClips(null);
      setClipPlan(null);
      setSelectedClipKey(null);
      setClipGizmoKey(null);
    }
    setDirty(true);
  };

  // Clear everything downstream of the DICOM upload — used when a new series is
  // uploaded in the same workspace so stale meshes/metrics don't linger.
  const resetDownstream = () => {
    setPreviewBand(null);
    setPreviewMeshUrl(null);
    _setSegmentation(null);
    segUrlRef.current = null;
    _setCandidates([]);
    _setRejectedCandidates([]);
    setIaDeteccion(null);
    selectedRef.current = 0;
    _setSelectedCandidate(0);
    _setMorphometry(null);
    _setAneurysmSite(null);
    _setTreatment(null);
    setMorphoInvalidatedNotice(false);
    setTreatmentInputs(null);
    _setDeviceMeshes({ clips: null, coils: null, stent: null });
    _setCenterlineMesh(null);
    setCenterline(null);
    setCenterlineArcMm(null);
    setPickMode(null);
    setClSource(null);
    setClTarget(null);
    setStentSac(null);
    setNeckOrigin(null);
    setNeckDome(null);
    setBifPuntos(SIN_BIF);
    setControl(SIN_CONTROL);
    setPropio(null);
    setBifResultado(null);
    setNeckRim([]);
    setClipRehearsal(null);
    // Un campo de otra sesión no describe los clips de la nueva.
    setClipField(null);
    _setPlacedClips([]);
    setPlannedClips(null);
    setClipPlan(null);
    setSelectedClipKey(null);
    setClipGizmoKey(null);
    _setPerforators([]);
    setPerforatorZones(null);
    setVisiblePerforators([]);
    // Las anotaciones NO van aquí: también se toman sobre los cortes antes de
    // que haya malla, y la primera segmentación o «Descartar» las borraría (en
    // el store y, por el guardado automático, en disco). Quien cambia aquello
    // a lo que apuntan llama a clearAnnotations().
    setCropCenter(null);
    setLesionMark(null);
    setFollowup(null);
    setErasePick(null);
    setTrajEntry(null);
    setTrajTarget(null);
    setTrajSaved(null);
    // Un PDF de otro volumen no describe nada de lo nuevo.
    setReportUrls(null);
    setMorphoOverlay(false);
    olvidarMedidaPuerto();
    limpiarCursorRef.current();
    // La orientación fijada a mano NO es «aguas abajo»: es del volumen, no de
    // la malla. Resegmentar o preprocesar la dejaba en null a media sesión y
    // el visor, que siembra una vez por sesión, no la recuperaba. Se limpia en
    // reset() y el visor la resiembra al cambiar de sesión.
  };

  // FE-11: la malla cambió (recorte, borrado, deshacer) pero sigue habiendo
  // malla. Lo medido sobre la anterior se va, como en el servidor
  // (services/invalidacion.py): antes el recorte dejaba el clip, su
  // verificación y los perforantes, y el informe los llevaba. Se quedan la
  // malla, los puntos del cirujano (abordaje, extremos de la línea) y las
  // anotaciones.
  const olvidarLoDeLaMalla = () => {
    _setCandidates([]);
    _setRejectedCandidates([]);
    setIaDeteccion(null);
    selectedRef.current = 0;
    _setSelectedCandidate(0);
    _setMorphometry(null);
    _setTreatment(null);
    setTreatmentInputs(null);
    _setDeviceMeshes({ clips: null, coils: null, stent: null });
    _setCenterlineMesh(null);
    setCenterline(null);
    setCenterlineArcMm(null);
    setStentSac(null);
    setNeckOrigin(null);
    setNeckDome(null);
    setBifPuntos(SIN_BIF);
    setControl(SIN_CONTROL);
    setPropio(null);
    setBifResultado(null);
    setNeckRim([]);
    setClipRehearsal(null);
    setClipField(null);
    _setPlacedClips([]);
    setPlannedClips(null);
    setClipPlan(null);
    setSelectedClipKey(null);
    setClipGizmoKey(null);
    _setPerforators([]);
    setPerforatorZones(null);
    setVisiblePerforators([]);
    setFollowup(null);
    setReportUrls(null);
    setMorphoOverlay(false);
    // El servidor quita a la vez `port.result_json` (services/invalidacion.py):
    // sin esto el panel seguía dando por vigente la separación de la malla
    // anterior mientras la ficha decía «no evaluado».
    olvidarMedidaPuerto();
  };

  // Siempre un objeto nuevo, aunque ya no hubiera resultado: es la señal con la
  // que el panel descarta un guardado en vuelo, medido quizá sobre la malla de antes.
  const olvidarMedidaPuerto = () => {
    setPuertoEstado((e) => (e ? { ...e, result: null } : e));
  };

  const olvidarPuerto = () => {
    setPuerto(PUERTO_VACIO);
    setPuertoEstado(null);
    setTumor(null);
    pararLuz.current?.parar(); pararLuz.current?.soltar(); pararLuz.current = null;
    luzAhora.current = 0; setLuz(0);
    // Sin puerto no hay tubo por el que mirar, y la profundidad era de ese tubo.
    setVistaTubo(false);
    setProfundidadPuerto(0);
  };

  // La selección de clips describe esta sesión, este caso, esta medida y este
  // corredor: si cambia cualquiera, la guardada ya no vale.
  useEffect(() => { setClipSelection(null); }, [sessionId, caseId, morphometry, trajectorySavedAt]);

  const reset = () => {
    epocaRef.current += 1;
    setComparacion(null);
    setEpoca(epocaRef.current);
    setDirty(false);
    restoredWlRef.current = null;
    // FE-1: la sesión siguiente es de otro paciente, o de ninguno («Prueba
    // rápida»). Quien abre un caso lo vuelve a poner justo después.
    setPatient(null);
    setCase(null);
    setImagingStudyId(null);
    setSession(null);
    setUrgencia(false);
    setUrgenciaAbiertaEn(null);
    setUrgenciaRef(null);
    setSeries(null);
    setSeriesList([]);
    setOrientationManual(null);
    // El eje del MIP se eligió para el estudio anterior: el nuevo vuelve a
    // seguir a la vista principal.
    setMipPlane(null);
    // El modo y el preajuste de VOLUMEN también son de la sesión: el estudio
    // nuevo abre en MIP y con «Vasos»; si es TC, el visor lo cambia al primer
    // preajuste de tejido al llegar la meta.
    setVolumeMode("mip");
    setVolumePreset("Vasos");
    // El plano libre, el modo de recorte y las ventanas se ajustaron sobre el
    // volumen anterior: el estudio nuevo abre con el recorte por ejes.
    setFreePlaneState(DEFAULT_FREE_PLANE);
    setClipMode("eje");
    setCutFaceVisible(true);
    // WHY: quitar la malla en Cortes 3D era una decisión sobre el estudio
    // anterior; el nuevo abre con ella a la vista.
    setSlices3dMeshVisible(true);
    setVolumeWindows({});
    setMipWindow(null);
    setMipLocal(false);
    // WHY: un cine que siguiera corriendo movería los cortes del estudio nuevo
    // sin que nadie lo pidiera; la celda enfocada era de la sesión anterior.
    setCine(null);
    setFocusedPane(null);
    setObliqueWalk("plano");
    setRecorridoVaso(false);
    resetDownstream();
    olvidarPuerto();
    clearAnnotations();
    // WHY: un «sin guardar» o una lectura fallida eran de la sesión anterior;
    // la siguiente (nueva o reanudada) parte limpia. Una sesión nueva no tiene
    // archivo: vacía ES su lista, así que cuenta como cargada.
    setAnnotationsSync("guardado");
    annotationsLoadedRef.current = null;
    setAnnotationsLoadState("cargado");
  };

  return (
    <PlanningContext.Provider
      value={{
        patient, caseId, caseLabel, imagingStudyId, sessionId, urgencia, urgenciaAbiertaEn, urgenciaRef, marcarUrgencia, desmarcarUrgencia, series, previewBand, previewMeshUrl, segmentation, candidates, rejectedCandidates, allCandidates, iaDeteccion, setIaDeteccion,
        selectedCandidate, morphoInvalidatedNotice, morphometry, aneurysmSite, setAneurysmSite, treatment, deviceMeshes,
        centerlineMesh, centerline, setCenterline, obliqueWalk, setObliqueWalk, recorridoVaso, setRecorridoVaso, segmentando, setSegmentando, centerlineArcMm, stentMap, setStentMap, mprWl, restoreWl, takeRestoredWl, pickMode, clSource, clTarget, stentSac, neckOrigin, neckDome,
        annotations, annotationDraft, selectedAnnotation, annotationsSync, annotationsFlushRef, annotationsLoadedRef, annotationsLoadState, noteFocusRequest, neckRim, scissorsPoints, scissorsPreview, scissorsKeepSide, perforators, visiblePerforators, perforatorZones, clipRehearsal, clipField, showClipField, placedClips, plannedClips, clipPlan, setClipPlan, fieldClips, fieldMeshOnScreen, clipsTabActive, selectedClipKey, clipGizmoKey, clipParts, sacFrame, setSacFrame, cropCenter, lesionMark, setLesionMark, followup, setFollowup, erasePick, boxCut, setBoxCut, cropRadius, cropInvert, trajEntry, trajTarget, puerto, setPuerto, puertoEstado, setPuertoEstado, tumor, setTumor, luz, encenderLuz, modelosPuerto, setModelosPuerto, modeloPuertoEnEscena, avisarModeloPuertoEnEscena, trajSaved, setTrajSaved: setTrajSavedConCambios, trajectorySavedAt, setTrajectorySavedAt, pickMiss, setPickMiss, reportUrls, setReportUrls, morphoOverlay, showRejectedIn3d, captureViewport, captureCase, setCaptureCase, viewerRecording, setViewerRecording, caseVideo, setCaseVideo, videoEnCurso, setVideoEnCurso, comparacion, setComparacion, clipSelection, setClipSelection, refrescoDispositivos, subirRefrescoDispositivos, cambiosEstrategia, contarCambioEstrategia, cambiosWeb, contarCambioWeb, centerOnLesion, verPorElEje, sceneFramer, dirty,
        viewerLayout, syncViews, orientationManual, mipMode, mipSlabMm, mipPlane, volumeMode, volumePreset, volumeVersion, volumeReady, setVolumeReady,
        freePlane, clipMode, cutFaceVisible, slices3dMeshVisible, volumeWindows, mipWindow, mipLocal, cine, focusedPane,
        setPatient, setCase, setImagingStudyId, setSession, setSeries, seriesList, setSeriesList, setPreviewBand, setPreviewMeshUrl, setSegmentation,
        setCandidates, setRejectedCandidates, setSelectedCandidate, setMorphometry, setTreatment, treatmentInputs, setTreatmentInputs,
        setMorphoInvalidatedNotice, clearMorphometry,
        setDeviceMesh, clearDeviceMeshes, restoreDeviceMesh, setCenterlineMesh, setCenterlineArcMm, setMprWl,
        setPickMode, setClSource, setClTarget, setStentSac, setNeckRim, setScissorsPoints, setScissorsPreview, setScissorsKeepSide, setPerforators, togglePerforator, setVisiblePerforators, setClipRehearsal, setClipField, setShowClipField, setFieldMeshShown, setFieldMeshUrl, setClipsTabActive, setPlacedClips, setPlannedClips, setSelectedClipKey, setClipGizmoKey, registerClipParts,
        setNeckOrigin, setNeckDome, bifPuntos, bifResultado, control, setControl, propio, setPropio, setBifPunto, setBifPuntos, setBifResultado,
        setAnnotations, setAnnotationDraft, setSelectedAnnotation, setAnnotationsSync, setAnnotationsLoaded, setAnnotationsLoadState, clearAnnotations, setNoteFocusRequest, setCropCenter, setErasePick, setCropRadius, setCropInvert, setTrajEntry, setTrajTarget, setMorphoOverlay, setShowRejectedIn3d,
        setCaptureViewport, setCenterOnLesion, setVerPorElEje, vistaTubo, setVistaTubo, puedeVerPorElTubo, setPuedeVerPorElTubo, profundidadPuerto, setProfundidadPuerto, registerSceneFramer, markSaved, marcarCambios, registerSaver, saveNow,
        setViewerLayout, setSyncViews, setOrientationManual, setMipMode, setMipSlabMm, setMipPlane, setVolumeMode, setVolumePreset, bumpVolumeVersion,
        setFreePlane, setClipMode, setCutFaceVisible, setSlices3dMeshVisible, setVolumeWindow, setMipWindow, setMipLocal, setCine, setFocusedPane,
        reset, resetDownstream, olvidarPuerto, olvidarMedidaPuerto, olvidarLoDeLaMalla, epoca, epocaActual,
      }}
    >
      <CursorProvider limpiarRef={limpiarCursorRef}>{children}</CursorProvider>
    </PlanningContext.Provider>
  );
}

/* FE-18: el cursor de los cortes, en su propio contexto. Recorrer los cortes o
   mover el punto de foco lo cambia muchas veces por segundo, y dentro del
   estado general cada cambio repintaba los ~30 componentes que leen el store
   (paneles, cabecera, dispositivos…) aunque solo cuatro miran el cursor. Aquí
   su cambio repinta solo a quien llama a useCursor(): `children` es el mismo
   elemento, así que el resto del árbol no se vuelve a pintar. */
export interface CursorState {
  /** Crosshair voxel shared by every MPR view, so navigating in one moves all. */
  mprVoxel: { x: number; y: number; z: number };
  setMprVoxel: (v: { x: number; y: number; z: number }) => void;
  /** Punto (mm de mundo) en el que se centran todas las vistas cuando
   *  `syncViews` está activo. El crosshair (`mprVoxel`) se deriva de él. */
  focusPoint: Vec3 | null;
  setFocusMm: (mm: Vec3, meta: VolumeMeta) => void;
}

const CursorContext = createContext<CursorState | null>(null);

function CursorProvider({ children, limpiarRef }: { children: ReactNode; limpiarRef: { current: () => void } }) {
  const [mprVoxel, setMprVoxel] = useState({ x: 0, y: 0, z: 0 });
  const [focusPoint, setFocusPoint] = useState<Vec3 | null>(null);
  const setFocusMm = useCallback((mm: Vec3, meta: VolumeMeta) => {
    setFocusPoint(mm);
    setMprVoxel(mmToVoxel(mm, meta));
  }, []);
  // resetDownstream (otro volumen) olvida el punto de foco, como antes.
  limpiarRef.current = () => setFocusPoint(null);
  const valor = useMemo(() => ({ mprVoxel, setMprVoxel, focusPoint, setFocusMm }),
                        [mprVoxel, focusPoint, setFocusMm]);
  return <CursorContext.Provider value={valor}>{children}</CursorContext.Provider>;
}

export function useCursor(): CursorState {
  const ctx = useContext(CursorContext);
  if (!ctx) throw new Error("useCursor must be used inside PlanningProvider");
  return ctx;
}

export function usePlanning(): PlanningState {
  const ctx = useContext(PlanningContext);
  if (!ctx) throw new Error("usePlanning must be used inside PlanningProvider");
  return ctx;
}
