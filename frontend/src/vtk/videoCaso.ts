/* El modo vídeo del caso: prepararlo, darle fotogramas al grabador y cerrarlo.

   - `prepararVideo` pide al servidor lo que falta (el resumen de dispositivos,
     la animación de cada clip y el WEB elegido), compone el caso y su guion,
     pone el visor en modo vídeo con sus capas (y espera a que carguen) y
     calcula las poses de cámara con las vistas del visor, al instante. Al
     acabar, pase lo que pase, la cámara vuelve a donde estaba.
   - `fuenteDelVideo` es el `FrameSource` del grabador. El grabador marca el
     ritmo y aquí no hay reloj: en cada `read()` se calcula el fotograma de
     `ahora − t0`, se aplica (cámara, piezas, rótulo) y se devuelve la escena
     para que la copie.
   - `crearVideoCaso` junta las dos cosas con el cierre: cancelar (o la
     pestaña oculta, otro paso, el visor desmontado) devuelve la cámara y las
     capas como estaban.

   Nada del paciente: ni nombre, ni historia, ni `caseLabel`; la escena va sin
   piel ni hueso (videoCapas.ts). Sin React: el visor da las dependencias. */
import type { Vector3 } from "@kitware/vtk.js/types";
import {
  LEGACY_BASILAR,
  type AneurysmCandidate, type ClipAnimationResult, type ClipPlacement, type ClipPlanRequest,
  type DeviceClearResult, type DeviceSummaryItem, type MorphometryResult, type WebChoice, type WebSizingResult,
} from "../api/types";
import { duracionDelEnsayoMs, poseDelEnsayo } from "../components/planning/ensayoClip";
import { fromStoredClip, toPlacement } from "../components/planning/placedClips";
import type { GrabFn } from "./captureRenderWindow";
import type { ColoresRotulo, FrameLayout } from "./composeCapture";
import { pintarLogo, type CrearTrazo, type CtxMarca } from "./pintarMarca";
import type { Vec3 } from "./geometry";
import { lesionFrameRadiusMm } from "./lesionFrame";
import type { CameraController, CameraState, MeshLayer, PartsHandle } from "./MeshView";
import { cifrasClave } from "./presentation";
import type { FrameSource } from "./viewerRecorder";
import { VERSION_CASO, duracionConMarcaMs, duracionMarcaMs, momentoDelVideo, type VersionVideo } from "./versionVideo";
import { ID_VASOS_VIDEO, type EntradaCapasVideo, type SacoDeformado } from "./videoCapas";
import { CERCA_DE_LADO_MM, entraPorLaIzquierda, focoDeLado, RADIO_DE_LADO_MM, vistasDeLado } from "./videoCorredor";
import { coilsEn, parametrizarStentDelCaso, stentEn, webEn, type EjeStent, type PistasStent } from "./videoColocacion";
import { duracionTotalMs, fotograma, type FotogramaVideo, type PosesVideo } from "./videoDirector";
import {
  DURACION_COLOCACION_MS, DURACION_MS, MAX_CLIPS, agruparNombres, guionDelVideo, partirNombreClip,
  type CasoVideo, type DispositivoVideo, type EscenaVideo, type RotuloVideo,
} from "./videoGuion";

/** El WEB no tiene color en el visor (solo se pinta en el vídeo y en la
 *  comparación lado a lado): uno propio entre los de dispositivos. */
export const COLOR_WEB: Vector3 = [0.45, 0.8, 0.95];
/** Lo que se espera a que el visor monte la escena del vídeo: con el topbar
 *  oculto, una espera sin fin dejaría la pantalla colgada. */
export const PLAZO_MONTAR_MS = 30_000;
/** El ancho del vídeo (1920 × 1080): el grabador lo fija y el visor dibuja la caja a ese ancho. */
export const ANCHO_VIDEO_PX = 1920;

/** Lo que el visor sabe del caso, leído al pulsar. */
export interface DatosVideo {
  sessionId: string;
  morphometry: MorphometryResult | null;
  candidato: AneurysmCandidate | null;
  /** La localización elegida (`aneurysmSite`). */
  sitio: string | null;
  entrada: Vec3 | null;
  diana: Vec3 | null;
  /** La línea central (puntos y arco), para el eje del stent. Los clips no van
   *  aquí: salen de la misma respuesta del servidor que sus nombres. */
  linea: EjeStent | null;
  /** Los clics proximal y distal (origen y destino de la línea central), si
   *  están: dicen hacia dónde se abre el stent. */
  extremosStent: PistasStent["clics"];
  /** Las mallas de dispositivos de la sesión (solo ficheros de la sesión). La
   *  de clips cocida no entra: cada clip se pinta con las piezas de su ensayo. */
  mallas: { stent: string | null; coils: string | null };
  vasos: MeshLayer;
  saco: MeshLayer | null;
  /** Dónde encuadra «Centrar en la lesión»: el cuello medido o el candidato. */
  lesion: { centro: Vec3; radioMm: number } | null;
  colores: { clip: Vector3; coils: Vector3; stent: Vector3 };
}

export interface ApiVideo {
  placedDevices: (sid: string) => Promise<Pick<DeviceClearResult, "summary" | "strategy" | "placed_clips"> & Partial<Pick<DeviceClearResult, "mesh_urls">>>;
  /** `opciones.videoSlot`: el hueco del clip en el vídeo, para que cada uno tenga sus ficheros. */
  clipAnimation: (sid: string, req: ClipPlanRequest, opciones?: { videoSlot?: number; compararSlot?: number }) => Promise<ClipAnimationResult>;
  webSizing: (sid: string) => Promise<Pick<WebSizingResult, "chosen">>;
}

/** Lo que el visor enseña mientras dura (HUD y capas): cambia pocas veces por segundo. */
export interface EstadoVideo {
  rotulo: RotuloVideo;
  tMs: number;
  totalMs: number;
  visibles: FotogramaVideo["visibles"];
  /** El fotograma del saco del clip que está cerrando, o null (el saco de siempre). */
  sacoDeformado: SacoDeformado | null;
}

export interface DepsVideo {
  datos: DatosVideo;
  api: ApiVideo;
  /** La cámara de la escena 3D que haya ahora (cambia al rehacerse la escena). */
  camara: () => CameraController | null;
  /** Pone el visor en modo vídeo con estas capas y la caja 16:9, y resuelve
   *  cuando la escena está cargada y ya tiene el tamaño del vídeo. */
  montar: (capas: EntradaCapasVideo) => Promise<PartsHandle>;
  publicar: (e: EstadoVideo) => void;
  /** Quita el modo vídeo: capas, caja y HUD como estaban. */
  salir: () => void;
  /** false si se canceló mientras se preparaba. */
  vivo?: () => boolean;
}

export interface VideoListo {
  guion: EscenaVideo[];
  poses: PosesVideo;
  /** Lo que conviene arreglar antes de grabar (`avisosDelVideo`), uno por línea; vacío si nada. */
  avisos: string[];
  /** Pone el fotograma en el visor: piezas, cámara (que pinta) y rótulo.
   *  `tMs`, si se sabe, es para el reloj del HUD. */
  aplicar: (f: FotogramaVideo, tMs?: number) => void;
  /** La versión con la que se preparó (el caso, o Navarro con sus logos).
   *  `prepararVideo` siempre la pone; sin ella, `VERSION_CASO`. */
  version?: VersionVideo;
  /** Lo que dura la grabación entera: entrada de logos + caso + salida.
   *  `prepararVideo` siempre la pone; sin ella, `duracionTotalMs(guion)`. */
  totalMs?: number;
}

/** Lo que el grabador necesita del visor en cada fotograma. */
export interface EscenaGrabable {
  /** La caja 16:9, en px css. */
  width: number;
  height: number;
  grab: GrabFn | null;
  colores: ColoresRotulo;
}

/** Lo que el visor publica en el store para el botón «Vídeo del caso». */
export interface CaseVideo {
  /** Prepara el vídeo. `alCancelar` avisa si el visor lo corta después (Esc
   *  no: lo atiende quien graba; sí la pestaña oculta, otro paso o el visor
   *  desmontado): entonces no se entrega nada. Rechaza si se cancela a medias. */
  preparar: (alCancelar?: () => void, version?: VersionVideo) => Promise<VideoListo>;
  fuente: (v: VideoListo, t0: number) => FrameSource;
  /** Enseña los avisos en la capa del modo vídeo (el topbar está oculto) y
   *  resuelve true con «Grabar igualmente», false con «Volver y arreglarlo».
   *  Si se cancela o el visor corta con la pregunta abierta, false. */
  confirmar: (avisos: string[]) => Promise<boolean>;
  /** Sale del modo vídeo (al cancelar o al terminar): cámara y capas como estaban. */
  cancelar: () => void;
}

/** La pregunta de antes de grabar, tal como la pinta el visor. */
export interface PreguntaVideo {
  avisos: string[];
  responder: (grabar: boolean) => void;
}

/** «Aneurisma · Tronco basilar»; null si no se eligió (el rótulo dice «Lesión»). */
export function sitioDelVideo(site: string | null): string | null {
  if (!site || site.startsWith("Desconocida") || site === "Otra localización") return null;
  return `Aneurisma · ${site === LEGACY_BASILAR ? "Basilar" : site}`;
}

/** La caja 16:9 más grande que cabe en la celda, en múltiplos de 16 (proporción exacta). */
export function cajaDelVideo(anchoCelda: number, altoCelda: number): { w: number; h: number } {
  const w = Math.max(16, Math.floor(Math.min(anchoCelda, (altoCelda * 16) / 9) / 16) * 16);
  return { w, h: (w / 16) * 9 };
}

/** Los modos del visor que estorban al vídeo: el oblicuo, el recorrido del
 *  vaso, la vista por el tubo y el marcado (`pickMode`). */
export interface ModosDelVisor<M> { oblicuo: boolean; recorrido: boolean; tubo: boolean; marcado: M | null }
export interface CambiarModos<M> {
  oblicuo: (v: boolean) => void; recorrido: (v: boolean) => void; tubo: (v: boolean) => void; marcado: (m: M | null) => void;
}

/** Apaga los modos encendidos y devuelve cómo reponerlos al salir del vídeo. */
export function apartarModos<M>(m: ModosDelVisor<M>, set: CambiarModos<M>): () => void {
  if (m.oblicuo) set.oblicuo(false);
  if (m.recorrido) set.recorrido(false);
  if (m.tubo) set.tubo(false);
  if (m.marcado !== null) set.marcado(null);
  return () => {
    if (m.oblicuo) set.oblicuo(true);
    if (m.recorrido) set.recorrido(true);
    if (m.tubo) set.tubo(true);
    if (m.marcado !== null) set.marcado(m.marcado);
  };
}

/** Un dispositivo del vídeo: su entrada en el caso, sus capas y cómo moverlo. */
interface Pieza {
  d: DispositivoVideo;
  capas: MeshLayer[];
  /** Los fotogramas del saco constreñido (los del clip). */
  capasSaco: MeshLayer[];
  /** Con las capas ya cargadas: cómo ponerla en `u` (0..1), o null si va quieta.
   *  El clip devuelve qué fotograma del saco toca (−1, ninguno). */
  animar: (p: PartsHandle) => ((u: number) => number | void) | null;
}

const p3 = (v: Vec3 | null) => (v ? { x: v[0], y: v[1], z: v[2] } : null);

/** Mueve los puntos de una capa con `mover(pts, u, salida)`, partiendo siempre de los del fichero. */
function porPuntos(id: string, preparar: (p: PartsHandle, pts: Float32Array) => (pts: Float32Array, u: number, out: Float32Array) => void) {
  return (p: PartsHandle) => {
    const pts = p.getPoints(id);
    if (!pts) return null;
    const mover = preparar(p, pts);
    const out = new Float32Array(pts.length);
    return (u: number) => { mover(pts, u, out); p.setPoints(id, out); };
  };
}

/** Lo que se sabe del WEB elegido: la talla con su pieza, o que no se pudo leer. */
type WebLeido = { ok: true; chosen: WebChoice | null } | { ok: false };

/** Las piezas del vídeo, en su orden: primero los endovasculares (stent,
 *  coils, WEB) y después los clips, como pide el diseño. */
function piezasDelVideo(
  summary: DeviceSummaryItem[], anims: (ClipAnimationResult | null)[], web: WebLeido | null, datos: DatosVideo,
): Pieza[] {
  const out: Pieza[] = [];
  const base = (it: DeviceSummaryItem, tipo: DispositivoVideo["tipo"], ids: string[], duracionMs: number): DispositivoVideo => ({
    tipo, label: it.label, enPlan: it.en_plan, idsCapas: ids, duracionMs,
    atraviesaVaso: false, ilustrativo: tipo === "coils" || tipo === "web",
  });

  // Modelo, forma y longitud de pala del clip para la ficha del vídeo Navarro.
  // El clip guardado (`PlacedClipState`) solo trae su nombre, el mismo del
  // resumen: no hay forma ni longitud aparte que tenga prioridad sobre él.
  const datosFicha = (nombre: string) => partirNombreClip(nombre);

  // Sin malla en la escena (no se cargó, o se quitó) no hay nada que
  // enseñar: va en el resumen, sin una escena vacía.
  const sinMalla = (url: string | null) => (url ? {} : { sinColocar: true });

  const stent = summary.find((s) => s.kind === "stent" || s.kind === "stent_cl");
  if (stent) {
    const id = "device-stent";
    const url = datos.mallas.stent;
    out.push({
      d: { ...base(stent, "stent", url ? [id] : [], DURACION_COLOCACION_MS.stent), ...sinMalla(url) },
      capas: url ? [{ url, color: datos.colores.stent, opacity: 1, id }] : [], capasSaco: [],
      // El eje: la línea central si la malla la sigue (el de la línea central,
      // o el recto si queda a su radio de ella); si no, su eje principal. El
      // sentido, los clics proximal y distal si están; si no, ver
      // `parametrizarStent` (sin línea ni clics no sabe de anatomía).
      animar: porPuntos(id, (_p, pts) => {
        const param = parametrizarStentDelCaso(pts, {
          linea: datos.linea, sobreLinea: stent.kind === "stent_cl",
          radioMm: stent.diameter_mm ? stent.diameter_mm / 2 : null, clics: datos.extremosStent,
        });
        return (q, u, o) => stentEn(param, q, u, o);
      }),
    });
  }

  // Los coils son una sola malla: una sola escena, con todos sus nombres.
  const coils = summary.filter((s) => s.kind === "coils");
  if (coils.length) {
    const id = "device-coils";
    const url = datos.mallas.coils;
    out.push({
      d: { ...base(coils[0], "coils", url ? [id] : [], DURACION_COLOCACION_MS.coils), label: agruparNombres(coils.map((c) => c.label)), ...sinMalla(url) },
      capas: url ? [{ url, color: datos.colores.coils, opacity: 1, id }] : [], capasSaco: [],
      // Sin `orden` ni `centro` (mallas antiguas) quedan enteros desde el principio de su escena.
      animar: porPuntos(id, (p) => {
        const orden = p.getPointArray(id, "orden"), centro = p.getPointArray(id, "centro");
        return (q, u, o) => { coilsEn(q, orden, centro, u, o); };
      }),
    });
  }

  const webItem = summary.find((s) => s.kind === "web");
  if (webItem) {
    const id = "device-web";
    const m = datos.morphometry;
    // Con el cuello sin medir el WEB no tiene dónde apoyarse (punto de
    // atención 1), aunque quede una pieza de antes: sin escena.
    const cuelloMedido = m?.neck_valid !== false;
    const url = web?.ok && cuelloMedido ? web.chosen?.mesh_url ?? null : null;
    const plano = m?.plane_origin && m.plane_normal
      ? { o: [m.plane_origin.x, m.plane_origin.y, m.plane_origin.z] as Vec3, n: [m.plane_normal.x, m.plane_normal.y, m.plane_normal.z] as Vec3 }
      : null;
    // Sin pieza no hay escena: solo va en el resumen, con el porqué. Si no se
    // pudo leer el WEB elegido (red, o falta la morfometría que el
    // dimensionado necesita) no se sabe si hay plano: se dice eso.
    const nota = web && !web.ok ? "no se pudo leer el WEB elegido" : "sin plano del cuello";
    out.push({
      d: { ...base(webItem, "web", url ? [id] : [], DURACION_COLOCACION_MS.web), ...(url ? {} : { sinColocar: true, nota }) },
      capas: url ? [{ url, color: COLOR_WEB, opacity: 1, id }] : [], capasSaco: [],
      animar: plano ? porPuntos(id, () => (q, u, o) => webEn(q, plano.o, plano.n, u, o)) : () => null,
    });
  }

  summary.filter((s) => s.kind === "clips").forEach((it, k) => {
    const anim = anims[k] ?? null;
    // Sin animación (un 422, o más clips de los que caben) no hay piezas de ESE
    // clip: la malla cocida los lleva todos juntos y el diseño la deja fuera.
    // Sin escena; va en el resumen.
    if (!anim) {
      out.push({ d: { ...base(it, "clip", [], DURACION_MS.quieto), ...datosFicha(it.label), sinColocar: true }, capas: [], capasSaco: [], animar: () => null });
      return;
    }
    const i = out.length;
    const ids = [`video-clip-${k}-cuerpo`, `video-clip-${k}-hoja-a`, `video-clip-${k}-hoja-b`];
    const urls = [anim.body_url, anim.blade_a_url, anim.blade_b_url];
    // Los fotogramas del saco constreñido, como el saco (sin saco no hay qué deformar).
    const saco = datos.saco;
    const capasSaco: MeshLayer[] = saco ? anim.sac_frames.map((url, f) => ({ ...saco, url, id: `video-saco-${i}-${f}` })) : [];
    out.push({
      d: { ...base(it, "clip", ids, duracionDelEnsayoMs(anim)), ...datosFicha(it.label), atraviesaVaso: (anim.path_hits?.length ?? 0) > 0 },
      capas: ids.map((id, j) => ({ url: urls[j], color: datos.colores.clip, opacity: 1, id })),
      capasSaco,
      // Las matrices del ensayo son de gl-matrix (por columnas): van tal cual,
      // como las pone el panel del ensayo.
      animar: (p) => (u) => {
        const pose = poseDelEnsayo(anim, u);
        p.setMatrix(ids[0], pose.cuerpo);
        p.setMatrix(ids[1], pose.hojaA);
        p.setMatrix(ids[2], pose.hojaB);
        return pose.fotogramaSaco;
      },
    });
  });
  return out;
}

/** Lo que conviene arreglar antes de grabar: cada clip con escena cuyo ensayo
 *  atraviesa un vaso y, si hay alguno con escena, que el caso no tenga Entrada
 *  y Diana (entonces el clip entra por un abordaje calculado). */
export function avisosDelVideo(dispositivos: DispositivoVideo[], hayAbordaje: boolean): string[] {
  const clips = dispositivos.filter((d) => d.tipo === "clip" && !d.sinColocar);
  const avisos = clips.filter((d) => d.atraviesaVaso).map((d) =>
    `El clip «${d.label}» atraviesa un vaso. Alinéalo con el abordaje y vuelve a colocarlo para que el vídeo lo enseñe limpio.`);
  if (clips.length && !hayAbordaje) {
    avisos.push("El caso no tiene Entrada ni Diana: el clip entra por un abordaje calculado, no por la ruta del profesional.");
  }
  return avisos;
}

function casoDelVideo(datos: DatosVideo, estrategia: CasoVideo["estrategia"], dispositivos: DispositivoVideo[]): CasoVideo {
  const { morphometry: m, candidato: c } = datos;
  return {
    lesion: m || c ? { sitio: sitioDelVideo(datos.sitio), cifras: cifrasClave(m, c) } : null,
    hayAbordaje: !!datos.entrada && !!datos.diana,
    cuelloMedido: m?.neck_valid !== false,
    estrategia,
    dispositivos,
  };
}

const leer = (cam: CameraController): CameraState => {
  const s = cam.getState();
  if (!s) throw new Error("La escena 3D no está lista.");
  return s;
};

const claveVisibles = (v: FotogramaVideo["visibles"]) => `${v.saco ? 1 : 0}:${v.dispositivos.join(",")}`;

/** El caso, o una versión suya: con `familias` solo se prepara lo de esas
 *  familias (el vídeo Navarro, solo clips), y con `neutro` el guion no habla
 *  de estrategia. Sin versión, el vídeo del caso de siempre. */
export async function prepararVideo(deps: DepsVideo, version: VersionVideo = VERSION_CASO): Promise<VideoListo> {
  const { datos, api } = deps;
  const sid = datos.sessionId;
  const seguir = () => { if (deps.vivo && !deps.vivo()) throw new Error("Vídeo del caso cancelado."); };
  const inicial = deps.camara()?.getState() ?? null;
  let montado = false;
  try {
    const res = await api.placedDevices(sid);
    seguir();
    // Antes de nada: así los índices de piezas, animadores, poses y capas
    // coinciden, y no se pide nada de otras familias (webSizing, mallas).
    const familias = version.familias;
    const summary = (res.summary ?? []).filter((s) => !familias || familias.includes(s.kind));
    // Los clips, de la misma respuesta que sus nombres (el resumen sale de esa
    // lista guardada, en su orden): nombre, sitio, informe y vídeo, de una fuente.
    const guardados = res.placed_clips?.clips ?? [];
    const colocaciones: (ClipPlacement | null)[] = guardados.map((g) => {
      const c = fromStoredClip(g);
      return c ? toPlacement(datos.morphometry, c) : null;
    });
    // Una animación por clip, una tras otra (el servidor la calcula), cada una
    // en su hueco: el vídeo monta la escena después, con todas. Un 422 (sin
    // abordaje, por ejemplo) deja ese clip quieto en su sitio.
    const anims: (ClipAnimationResult | null)[] = [];
    const nClips = summary.filter((s) => s.kind === "clips").length;
    for (let k = 0; k < Math.min(nClips, MAX_CLIPS); k++) {
      const pl = colocaciones[k] ?? null;
      anims.push(pl ? await api.clipAnimation(sid, {
        session_id: sid, placements: [pl], trajectory_entry: p3(datos.entrada), trajectory_target: p3(datos.diana),
      }, { videoSlot: k }).catch(() => null) : null);
      seguir();
    }
    const web: WebLeido | null = summary.some((s) => s.kind === "web")
      ? await api.webSizing(sid).then((r): WebLeido => ({ ok: true, chosen: r.chosen ?? null }), (): WebLeido => ({ ok: false }))
      : null;
    seguir();

    // Las mallas de stent y coils, de esta misma respuesta (en el paso de
    // Morfometría el visor no las carga); las del visor, de respaldo.
    const mallas = { stent: res.mesh_urls?.stent ?? datos.mallas.stent, coils: res.mesh_urls?.coils ?? datos.mallas.coils };
    const piezas = piezasDelVideo(summary, anims, web, { ...datos, mallas });
    if (version.id === "navarro" && !piezas.some((p) => p.d.tipo === "clip" && !p.d.sinColocar)) {
      throw new Error("Ningún clip se pudo animar: guarda el plan de clips y vuelve a intentarlo.");
    }
    const caso = casoDelVideo(datos, res.strategy ?? null, piezas.map((p) => p.d));
    const guion = guionDelVideo(caso, { neutro: version.neutro });
    const avisos = avisosDelVideo(caso.dispositivos, caso.hayAbordaje);
    montado = true;
    const partes = await conPlazo(
      deps.montar({ vasos: datos.vasos, saco: datos.saco, anilloCuello: null, dispositivos: piezas.map((p) => p.capas), sacoFotogramas: piezas.map((p) => p.capasSaco) }),
      PLAZO_MONTAR_MS, "La escena del vídeo no terminó de cargar. Vuelve a intentarlo.");
    seguir();

    // Todo en su sitio final antes de encuadrar: así ninguna pieza (las del
    // clip vienen en su sistema local) estira el encuadre de «fit».
    const animadores = piezas.map((p) => p.animar(partes));
    // El fotograma del saco que dejó la última llamada de cada clip.
    const sacoDe = animadores.map((a) => { const r = a?.(1); return typeof r === "number" ? r : -1; });

    const cam = deps.camara();
    if (!cam) throw new Error("La escena 3D no está lista.");
    cam.setView("fit");
    const arbol = leer(cam);
    let lesion: CameraState | undefined;
    if (datos.lesion) {
      cam.frame(datos.lesion.centro, datos.lesion.radioMm);
      lesion = leer(cam);
    }
    let abordaje: CameraState | undefined;
    const dir = datos.entrada && datos.diana ? direccion(datos.entrada, datos.diana) : null;
    if (dir && datos.diana) {
      const r = datos.lesion?.radioMm ?? lesionFrameRadiusMm(0);
      cam.lookAlong(dir, datos.diana, r);
      // Con su recorte de delante: `setState` lo repite. Sin él, el clip que
      // baja por el corredor pasaría entre la cámara y la diana y llenaría la
      // imagen (auditoría F3), y los vasos de delante taparían la lesión.
      abordaje = { ...leer(cam), cercaMm: r };
    }
    // El clip, con el corredor de lado: se le ve bajar por él, entero (ver
    // videoCorredor). De las vistas casi igual de despejadas, una en la que
    // entre por la izquierda, que a la derecha va la ficha del resumen.
    let deLado: CameraState | undefined;
    if (dir && datos.entrada && datos.diana && piezas.some((p) => p.d.tipo === "clip")) {
      const vistas = vistasDeLado(datos.entrada, datos.diana, partes.getPoints(ID_VASOS_VIDEO));
      const foco = focoDeLado(datos.entrada, datos.diana);
      for (const v of vistas.filter((x) => x.estorbo <= vistas[0].estorbo * 1.5 + 100)) {
        cam.lookAlong(v.dir, foco, RADIO_DE_LADO_MM);
        const pose: CameraState = { ...leer(cam), cercaMm: CERCA_DE_LADO_MM };
        deLado ??= pose;
        if (entraPorLaIzquierda(datos.entrada, datos.diana, v.dir, pose.viewUp as Vec3)) { deLado = pose; break; }
      }
    }
    // Stent, coils y WEB, desde la lesión; el clip, con el corredor de lado si lo hay.
    const colocacion = piezas.map((p) => (p.d.tipo === "clip" ? deLado ?? lesion : lesion) ?? arbol);
    const poses: PosesVideo = { arbol, lesion, abordaje, colocacion };

    const totalMs = duracionTotalMs(guion);
    const ultimoU = animadores.map(() => 1);
    let clave = "";
    const aplicar = (f: FotogramaVideo, tMs?: number) => {
      for (const i of f.visibles.dispositivos) {
        const a = animadores[i];
        const u = f.dispositivo?.indice === i ? f.dispositivo.u : 1;
        if (!a || ultimoU[i] === u) continue;
        ultimoU[i] = u;
        const r = a(u);
        sacoDe[i] = typeof r === "number" ? r : -1;
      }
      // El saco constreñido: el del clip de la escena mientras aprieta; si no,
      // el del último clip ya visible, cerrado (su último fotograma): un clip
      // colocado sigue cerrado hasta el final del vídeo.
      const d = f.dispositivo?.indice;
      let sacoDeformado: SacoDeformado | null = d !== undefined && sacoDe[d] >= 0 && piezas[d].capasSaco[sacoDe[d]]
        ? { dispositivo: d, fotograma: sacoDe[d] } : null;
      if (!sacoDeformado) {
        const previo = [...f.visibles.dispositivos].reverse().find((i) => i !== d && piezas[i].capasSaco.length > 0);
        if (previo !== undefined) sacoDeformado = { dispositivo: previo, fotograma: piezas[previo].capasSaco.length - 1 };
      }
      // Sin volar: escribe la cámara y pinta (con las piezas ya movidas).
      deps.camara()?.setState(f.camara);
      // Al visor solo lo que cambia (escena, segundo del reloj, capas): un
      // aviso por fotograma rehará el visor treinta veces por segundo. El
      // grabador sigue un poco después del final: el reloj se queda en el total.
      const t = Math.min(Math.max(0, tMs ?? 0), totalMs);
      const k = `${f.escena}|${Math.floor(t / 1000)}|${claveVisibles(f.visibles)}|${sacoDeformado ? `${sacoDeformado.dispositivo}:${sacoDeformado.fotograma}` : ""}`;
      if (k !== clave) {
        clave = k;
        deps.publicar({ rotulo: f.rotulo, tMs: t, totalMs, visibles: f.visibles, sacoDeformado });
      }
    };
    return { guion, poses, aplicar, avisos, version, totalMs: duracionConMarcaMs(version, totalMs) };
  } catch (e) {
    if (montado) deps.salir();
    throw e;
  } finally {
    if (inicial) deps.camara()?.setState(inicial);
  }
}

/** `p`, o un error con `mensaje` si no se resuelve en `ms`. */
function conPlazo<T>(p: Promise<T>, ms: number, mensaje: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = setTimeout(() => reject(new Error(mensaje)), ms);
    p.then((v) => { clearTimeout(id); resolve(v); }, (e) => { clearTimeout(id); reject(e); });
  });
}

function direccion(a: Vec3, b: Vec3): Vec3 | null {
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const l = Math.hypot(d[0], d[1], d[2]);
  return l < 1e-6 ? null : [d[0] / l, d[1] / l, d[2] / l];
}

/** El trazo de los logos en el navegador. Constante de módulo: `pintarLogo`
 *  guarda los `Path2D` por esta función, y una nueva por fotograma los reharía. */
const TRAZO_NAVEGADOR: CrearTrazo = (d) => new Path2D(d);

/** El `FrameSource` del vídeo: solo la escena 3D, a su tamaño, y el rótulo del
 *  instante; con versión, los logos de entrada y salida sobre el fondo. */
export function fuenteDelVideo(
  v: VideoListo, t0: number, leerEscena: () => EscenaGrabable | null, now: () => number, trazo: CrearTrazo = TRAZO_NAVEGADOR,
): FrameSource {
  const casoMs = duracionTotalMs(v.guion);
  const version = v.version ?? VERSION_CASO;
  const finEntrada = duracionMarcaMs(version.entrada);
  // Qué fase de logos se aplicó ya al visor: durante ella queda quieto.
  let fijada: "entrada" | "salida" | null = null;
  return {
    read: () => {
      const escena = leerEscena();
      if (!escena) return null;
      const t = now() - t0;
      const { width: w, height: h, colores: c } = escena;
      const m = momentoDelVideo(version, casoMs, t);
      if (m.fase === "marca") {
        const fase = t < finEntrada ? "entrada" : "salida";
        if (fijada !== fase) {
          fijada = fase;
          const tCaso = fase === "entrada" ? 0 : casoMs;
          v.aplicar(fotograma(v.guion, v.poses, tCaso), tCaso);
        }
        const { tramo, tLocalMs } = m;
        const layout: FrameLayout & { grabs: (GrabFn | null)[] } = {
          width: w, height: h,
          panes: [],
          colors: { hud: c.texto, dim: c.tenue, gap: c.fondo },
          fontFamily: c.mono,
          hudLevel: "limpio",
          marca: (ctx, ww, hh) => pintarLogo(ctx as unknown as CtxMarca, tramo.logo, tLocalMs, tramo.duracionMs, ww, hh, { rapido: tramo.rapido, trazo }),
          grabs: [],
        };
        return layout;
      }
      fijada = null;
      const f = fotograma(v.guion, v.poses, m.tCasoMs);
      v.aplicar(f, m.tCasoMs);
      const layout: FrameLayout & { grabs: (GrabFn | null)[] } = {
        width: w, height: h,
        panes: [{ id: "scene", rect: { x: 0, y: 0, w, h } }],
        colors: { hud: c.texto, dim: c.tenue, gap: c.fondo },
        fontFamily: c.mono,
        // «limpio»: sin rótulos de panel, lecturas ni banda; solo la escena y el rótulo del vídeo.
        hudLevel: "limpio",
        rotulo: { r: f.rotulo, c },
        grabs: [escena.grab],
      };
      return layout;
    },
  };
}

/** Lo justo de `document` para enterarse de que la pestaña se oculta. */
export interface DocVisible {
  hidden: boolean;
  addEventListener: (tipo: "visibilitychange", f: () => void) => void;
  removeEventListener: (tipo: "visibilitychange", f: () => void) => void;
}

export interface EntornoVideo {
  /** Las dependencias, leídas al pulsar (el visor las arma con lo vigente). */
  deps: () => DepsVideo;
  leerEscena: () => EscenaGrabable | null;
  now?: () => number;
  doc?: DocVisible | null;
  /** Pinta (o, con null, quita) la pregunta de antes de grabar en la capa del modo vídeo. */
  preguntar?: (p: PreguntaVideo | null) => void;
  /** Cómo se crea un trazo de logo; por defecto `new Path2D(d)`. Las pruebas ponen uno propio. */
  trazo?: CrearTrazo;
}

/** El vídeo del caso con su cierre. `cortar` es el cierre que manda el visor
 *  (otro paso, desmontado): como `cancelar`, y además avisa a quien graba. */
export function crearVideoCaso(e: EntornoVideo): CaseVideo & { cortar: () => void } {
  const now = e.now ?? (() => performance.now());
  const doc = e.doc !== undefined ? e.doc : typeof document !== "undefined" ? document : null;
  type Sesion = { deps: DepsVideo; inicial: CameraState | null; alCancelar?: () => void; responder?: (grabar: boolean) => void };
  let sesion: Sesion | null = null;

  const cerrar = (avisar: boolean) => {
    const s = sesion;
    if (!s) return;
    sesion = null;
    s.responder?.(false);
    doc?.removeEventListener("visibilitychange", alOcultar);
    if (s.inicial) s.deps.camara()?.setState(s.inicial);
    s.deps.salir();
    if (avisar) s.alCancelar?.();
  };
  // Una pestaña oculta deja de pintar (vtk.js no dibuja sin rAF): el vídeo saldría a saltos.
  function alOcultar() { if (doc?.hidden) cerrar(true); }

  return {
    async preparar(alCancelar, version = VERSION_CASO) {
      cerrar(false);
      const deps = e.deps();
      const s = { deps, inicial: deps.camara()?.getState() ?? null, alCancelar };
      sesion = s;
      doc?.addEventListener("visibilitychange", alOcultar);
      try {
        return await prepararVideo({ ...deps, vivo: () => sesion === s }, version);
      } catch (err) {
        if (sesion === s) cerrar(false);
        throw err;
      }
    },
    confirmar(avisos) {
      const s = sesion;
      if (!s) return Promise.resolve(false);
      s.responder?.(false);
      return new Promise<boolean>((resolve) => {
        const responder = (grabar: boolean) => {
          if (s.responder !== responder) return;   // ya respondida
          s.responder = undefined;
          e.preguntar?.(null);
          resolve(grabar && sesion === s);
        };
        s.responder = responder;
        e.preguntar?.({ avisos, responder });
      });
    },
    fuente(v, t0) {
      const s = sesion;
      return fuenteDelVideo(v, t0, () => (s && sesion === s ? e.leerEscena() : null), now, e.trazo);
    },
    cancelar: () => cerrar(false),
    cortar: () => cerrar(true),
  };
}
