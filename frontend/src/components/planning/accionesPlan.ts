/* Las acciones que pasan un dispositivo al plan: colocar un clip, desplegar un
   flow diverter sobre la línea central y elegir una talla de WEB. Las usan el
   panel de dispositivos y el modo comparar («Usar en el plan»), que tiene que
   hacer EXACTAMENTE lo mismo que el panel: una sola lógica, no dos copias.

   Sin React: las llamadas al servidor y los setters del store llegan como
   dependencias, y así se prueban sin montar nada. Ninguna lanza: devuelven
   `{ ok: false, motivo }` con el texto del servidor, y entonces el plan no ha
   cambiado. */

import type { api } from "../../api/client";
import type {
  ClipFieldResult, ClipPlacement, ClipPlanResult, ClStentResult, DeviceKind, MorphometryResult, WebChoice, WebChoiceRequest,
} from "../../api/types";
import type { PlacedClip } from "../../store/planning";
import type { Vec3 } from "../../vtk/geometry";
import { neckFrameAngles } from "../../vtk/clipPose";
import { neckAxis, neckPlacement, neckRoll, toPlacement, toStoredClip } from "./placedClips";

type Api = typeof api;

/** `avisoCampo`: el clip quedó colocado, pero el mapa de calor no se pudo
 *  calcular; es el texto que el panel enseña bajo la tarjeta. */
export type ResultadoAccion = { ok: true; avisoCampo?: string } | { ok: false; motivo: string };

/** Dónde va un clip: el centro de su mordaza, su normal y el giro alrededor de ella. */
export type PoseClip = { position: Vec3; normal: Vec3; rotation_deg: number };

/** El texto del servidor (ApiError lleva su `detail`) o, si no hay, el de siempre. */
const motivoDe = (err: unknown, porDefecto: string) => (err instanceof Error ? err.message : porDefecto);

/* ── Clips ─────────────────────────────────────────────────────────────── */

/** Las peticiones de plan de clips en vuelo, vengan del panel o de comparar.
 *  Limpiar los clips las espera antes de mandar el DELETE (ver
 *  `whileClearingClips` en DevicesPanel): si el plan llegaba al servidor
 *  después del borrado, volvía a apuntar el clip con el visor vacío. */
export const planesDeClipsEnVuelo = new Set<Promise<unknown>>();

/** Cuántas veces se han limpiado los clips. Cada limpieza lo sube AL PULSAR
 *  (`clipReplace.clearSeq` en DevicesPanel lee y escribe aquí): una colocación
 *  que empezó antes y contesta después lo encuentra cambiado y no escribe nada,
 *  ni en el store ni la fila guardada, que sobreviviría al borrado. */
export const limpiezaClips = { seq: 0 };

/** La pose de un clip recién añadido: el centro del cuello, subido lo que baja
 *  el canto inferior de su hoja, con las palas a lo largo de la arteria madre. */
export function poseInicialClip(m: MorphometryResult | null, caidaHojaMm = 0): PoseClip {
  const { position, normal } = neckPlacement(m, caidaHojaMm);
  return { position, normal, rotation_deg: neckRoll(m) };
}

/** POST /clips/plan con estas colocaciones, apuntado en vuelo hasta que conteste.
 *  Devuelve la promesa tal cual: quien espera ve el mismo resultado o error. */
export function pedirPlanClips(
  deps: { api: Pick<Api, "planClips"> }, sid: string, placements: ClipPlacement[],
): Promise<ClipPlanResult> {
  const request = deps.api.planClips({ session_id: sid, placements });
  planesDeClipsEnVuelo.add(request);
  const soltar = () => { planesDeClipsEnVuelo.delete(request); };
  request.then(soltar, soltar);
  return request;
}

export interface DepsPlanClips {
  api: Pick<Api, "planClips" | "putPlacedClips">;
  setClipPlan: (p: ClipPlanResult | null) => void;
  setPlannedClips: (p: PlacedClip[] | null) => void;
  setDeviceMesh: (kind: DeviceKind, url: string | null) => void;
}

/** Lo que cambia cuando el servidor ha colocado `clips`: la verificación, la
 *  lista con la que se cocieron las mallas, la malla de clips y la fila
 *  editable guardada con la sesión. */
export function aplicarPlanClips(deps: DepsPlanClips, sid: string, clips: PlacedClip[], res: ClipPlanResult): void {
  deps.setClipPlan(res);
  // Con esta lista se cocieron las mallas que llegan: el visor compara con
  // ella para saber cuánto se ha movido el clip desde entonces.
  deps.setPlannedClips(clips);
  deps.setDeviceMesh("clips", res.clips_mesh_url || null);
  // La fila editable viaja con la sesión: reanudar devolvía el clip como
  // malla, sin poder moverlo ni verificarlo (F1-28). Si no se guarda, el
  // plan sigue en pie; solo se perdería al reanudar.
  deps.api.putPlacedClips(sid, { clips: clips.map(toStoredClip), plan: res }).catch(() => { /* ver arriba */ });
}

export interface DepsColocarClip extends DepsPlanClips {
  api: Pick<Api, "planClips" | "putPlacedClips" | "clipField">;
  morphometry: MorphometryResult | null;
  /** La lista de clips colocados de ahora. */
  placedClips: PlacedClip[];
  epocaActual: () => number;
  setPlacedClips: (p: PlacedClip[]) => void;
  setClipField: (f: ClipFieldResult | null, forClips?: PlacedClip[] | null) => void;
  setSelectedClipKey: (k: number | null) => void;
}

/** La inclinación de una normal en el marco del cuello, como la guarda el store.
 *  A lo largo del eje es 0/0 exacto: el clip queda igual que uno recién añadido. */
function angulosDe(m: MorphometryResult | null, normal: Vec3): { azimuthDeg: number; elevationDeg: number } {
  const ax = neckAxis(m) ?? [0, 0, 1];
  const len = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const cos = (normal[0] * ax[0] + normal[1] * ax[1] + normal[2] * ax[2]) / (len * Math.hypot(ax[0], ax[1], ax[2]));
  if (cos >= 1 - 1e-12) return { azimuthDeg: 0, elevationDeg: 0 };
  return neckFrameAngles(neckAxis(m), normal);
}

/** Coloca un clip en el plan, como «Colocar» en la pestaña de clips: manda la
 *  lista entera, y con su respuesta cambian la verificación, la malla, la lista
 *  guardada y el mapa de calor. «sustituir» cambia el clip de clave `key`;
 *  «anadir» lo pone al final, elegido. Si falla, nada cambia. */
export async function colocarClip(
  deps: DepsColocarClip,
  sid: string,
  clip: { clip_id: string; name: string; pose: PoseClip; bladeDropMm?: number },
  modo: "sustituir" | "anadir",
  key?: number,
): Promise<ResultadoAccion> {
  const actual = deps.placedClips;
  const fila = (k: number): PlacedClip => ({
    key: k, clip_id: clip.clip_id, name: clip.name, position: [...clip.pose.position],
    rotation_deg: clip.pose.rotation_deg, ...angulosDe(deps.morphometry, clip.pose.normal),
    ...(clip.bladeDropMm && clip.bladeDropMm > 0 ? { bladeDropMm: clip.bladeDropMm } : {}),
  });
  let lista: PlacedClip[];
  let nueva: number | null = null;
  if (modo === "sustituir") {
    if (key === undefined || !actual.some((c) => c.key === key)) {
      return { ok: false, motivo: "El clip que se iba a sustituir ya no está colocado." };
    }
    lista = actual.map((c) => (c.key === key ? fila(key) : c));
  } else {
    nueva = Math.max(1, ...actual.map((c) => c.key + 1));
    lista = [...actual, fila(nueva)];
  }

  const placements = lista.map((c) => toPlacement(deps.morphometry, c));
  // FE-4: lo que conteste para otra sesión no se pinta en esta. Tampoco lo que
  // conteste después de limpiar los clips: ya no es del plan.
  const epoca = deps.epocaActual();
  const limpieza = limpiezaClips.seq;
  const limpiado = () => limpiezaClips.seq !== limpieza;
  const vigente = () => deps.epocaActual() === epoca && !limpiado();
  let res: ClipPlanResult;
  try {
    res = await pedirPlanClips(deps, sid, placements);
  } catch (err) {
    return { ok: false, motivo: motivoDe(err, "Error al colocar los clips") };
  }
  if (deps.epocaActual() !== epoca) return { ok: false, motivo: "Se abrió otra sesión mientras se colocaba el clip." };
  if (limpiado()) return { ok: false, motivo: "Se limpiaron los clips mientras se colocaba el clip." };

  deps.setPlacedClips(lista);
  if (nueva !== null) deps.setSelectedClipKey(nueva);
  aplicarPlanClips(deps, sid, lista, res);
  // El mapa de calor va aparte del plan: si falla, el clip sigue colocado, el
  // mapa de la pose anterior se quita (mejor ninguno que uno que no es este) y
  // se devuelve el porqué, el mismo texto que el panel. Si entretanto se limpió
  // o cambió la sesión, no se pinta nada.
  try {
    const campo = await deps.api.clipField(sid, { session_id: sid, placements });
    if (vigente()) deps.setClipField(campo, lista);
  } catch (err) {
    if (vigente()) {
      deps.setClipField(null);
      return { ok: true, avisoCampo: motivoDe(err, "No se pudo calcular el mapa de calor. Vuelve a intentarlo.") };
    }
  }
  return { ok: true };
}

/* ── Flow diverter sobre la línea central ──────────────────────────────── */

/** El tramo de una opción del dimensionado, redondeado hacia fuera: el stent
 *  cubre al menos lo que pide la talla. Es lo que hace su «Aplicar». */
export function tramoDeOpcion(arc: readonly [number, number]): [number, number] {
  return [Math.floor(arc[0]), Math.ceil(arc[1])];
}

export interface DepsDesplegarFd {
  api: Pick<Api, "deployClStent">;
  setDeviceMesh: (kind: DeviceKind, url: string | null) => void;
  /** Lo desplegado, para quien enseña su tarjeta (la pestaña del stent). */
  alDesplegar?: (r: ClStentResult) => void;
}

/** «Desplegar sobre la línea central» con los valores de la pestaña. */
export async function desplegarStentCl(
  deps: DepsDesplegarFd,
  sid: string,
  p: {
    stent_diameter_mm: number; start_arc_mm: number; end_arc_mm: number; braid: boolean; device_id: string | null;
    /** La longitud etiquetada de la talla, si se despliega una del dimensionado. */
    catalogue_length_mm?: number;
  },
): Promise<ResultadoAccion> {
  try {
    const res = await deps.api.deployClStent(sid, {
      session_id: sid,
      stent_diameter_mm: p.stent_diameter_mm,
      start_arc_mm: p.start_arc_mm,
      end_arc_mm: p.end_arc_mm,
      braid: p.braid,
      braid_count: 6,
      device_id: p.device_id,
      ...(p.catalogue_length_mm !== undefined ? { catalogue_length_mm: p.catalogue_length_mm } : {}),
    });
    deps.alDesplegar?.(res);
    deps.setDeviceMesh("stent", res.stent_mesh_url || null);
    return { ok: true };
  } catch (err) {
    return { ok: false, motivo: motivoDe(err, "Error desplegando el stent") };
  }
}

/** Una talla del dimensionado desplegada en su tramo: «Aplicar» y luego
 *  «Desplegar», con la trenza puesta como la deja la pestaña. La longitud
 *  etiquetada viaja como la de catálogo, igual que en la vista previa: el
 *  tramo dice cuánto cubre, y con ella el resumen de cobertura da la de la
 *  talla y no una estimada del tramo. */
export function desplegarFd(
  deps: DepsDesplegarFd,
  sid: string,
  opcion: { device_id: string; diameter_mm: number; length_mm: number; deploy_arc_mm: [number, number] },
): Promise<ResultadoAccion> {
  const [inicio, fin] = tramoDeOpcion(opcion.deploy_arc_mm);
  return desplegarStentCl(deps, sid, {
    stent_diameter_mm: opcion.diameter_mm, start_arc_mm: inicio, end_arc_mm: fin, braid: true, device_id: opcion.device_id,
    catalogue_length_mm: opcion.length_mm,
  });
}

/* ── WEB ───────────────────────────────────────────────────────────────── */

export interface DepsElegirWeb {
  api: Pick<Api, "elegirWeb">;
  /** La talla que queda en el plan, tal como la devuelve el servidor. */
  alElegir?: (c: WebChoice) => void;
  /** Cuenta el cambio de WEB en el store (`contarCambioWeb`): cierra una
   *  comparación abierta y hace releer «Comparar colocados». */
  contarCambioWeb?: () => void;
}

/** «Usar en el plan» de una talla de WEB: la guarda y dibuja su pieza. */
export async function elegirWebEnPlan(deps: DepsElegirWeb, sid: string, talla: WebChoiceRequest): Promise<ResultadoAccion> {
  try {
    const elegida = await deps.api.elegirWeb(sid, { shape: talla.shape, width_mm: talla.width_mm, height_mm: talla.height_mm });
    deps.alElegir?.(elegida);
    deps.contarCambioWeb?.();
    return { ok: true };
  } catch (err) {
    return { ok: false, motivo: motivoDe(err, "No se pudo usar la talla en el plan. Vuelve a intentarlo.") };
  }
}
