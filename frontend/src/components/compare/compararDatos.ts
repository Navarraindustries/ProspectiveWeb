/* Comparar dispositivos lado a lado: lo que el modo pide al servidor. Sin React:
   el API y el estado del plan llegan como dependencias, y así se prueba sin
   montar nada.

   Nada de aquí cambia el plan. Solo lee (selección de clips, dimensionados,
   dispositivos colocados) o dibuja en los huecos de la comparación
   (`anim_c{k}_*`, `cl_stent_cmp_{k}.vtp`, `web_cmp_{k}.vtp`, k = 0 para A y 1
   para B). Las rutas que guardan (`planClips`, `deployClStent`, `elegirWeb`)
   solo las llama «Usar en el plan», confirmado, a través de `accionesPlan.ts`.

   Al salir del modo no se llama a ninguna ruta de limpieza (no la hay): el
   cliente suelta sus referencias y los ficheros de comparación se sobrescriben
   al volver a comparar y se borran con las invalidaciones del servidor, las
   mismas que borran sus equivalentes del plan. */

import type { api } from "../../api/client";
import type {
  ClipCandidateOut, ClipPlanResult, ClipSelectionResult, ClStentResult, DeviceKind, MorphometryResult, WebSizingResult,
} from "../../api/types";
import type { PlacedClip } from "../../store/planning";
import type { Vec3 } from "../../vtk/geometry";
import { poseMatrix } from "../../vtk/clipPose";
import {
  candidatosDe, porDefecto, type Candidato, type DatosCandidatos, type Familia, type PlanParaComparar,
} from "../../vtk/compararCandidatos";
import type { ExtrasTabla } from "../../vtk/compararTabla";
import { poseInicialClip, tramoDeOpcion, type PoseClip } from "../planning/accionesPlan";
import { clipNormal } from "../planning/placedClips";

type Api = typeof api;

/** Las rutas que usa la comparación: ninguna guarda nada. */
export type ApiComparar = Pick<
  Api, "clipSelection" | "fdSizing" | "webSizing" | "placedDevices" | "clipAnimation" | "vistaPreviaFd" | "vistaPreviaWeb"
>;

export type Lado = 0 | 1;

/** Lo que el modo lee del plan (del store) para pedir y colocar. */
export interface ContextoComparar {
  sid: string;
  caseId?: number | null;
  morphometry: MorphometryResult | null;
  placedClips: PlacedClip[];
  clipPlan: ClipPlanResult | null;
  trajEntry: Vec3 | null;
  trajTarget: Vec3 | null;
  /** La selección de clips que ya cargó el panel en esta sesión, si la hay. */
  clipSelection: ClipSelectionResult | null;
  /** Guarda en el store la selección recién pedida, para la próxima vez. */
  alCargarSeleccion?: (r: ClipSelectionResult) => void;
}

/** Lo que la tabla, las escenas y la confirmación necesitan de la familia. */
export interface CargaCandidatos {
  candidatos: Candidato[];
  porDefecto: [number, number];
  extras: Pick<ExtrasTabla, "webGlobal" | "planClips">;
  /** Las mallas del plan, para la familia «colocados». */
  mallasColocadas: { clips: string | null; stent: string | null; web: string | null };
  /** «Colocados» con un WEB elegido cuyo dimensionado no se pudo leer: no se
   *  sabe si hay pieza, y su escena lo dice (no «sin plano del cuello»). */
  webSinLeer?: boolean;
  /** Lo que «Usar en el plan» sustituiría, por familia, para la confirmación. */
  enPlan: { fd: string | null; web: string | null };
}

const SIN_MALLAS = { clips: null, coils: null, stent: null, web: null };

/** Pide los candidatos de una familia y decide los dos de partida. Lanza con
 *  el motivo del servidor si no se pueden leer (la selección de clips sin
 *  plano del cuello, por ejemplo). */
export async function cargarCandidatos(
  api: ApiComparar, familia: Familia, ctx: ContextoComparar,
): Promise<CargaCandidatos> {
  const datos: DatosCandidatos = {};
  const plan: PlanParaComparar = {};
  const extras: CargaCandidatos["extras"] = {};
  const mallas: CargaCandidatos["mallasColocadas"] = { clips: null, stent: null, web: null };
  const enPlan: CargaCandidatos["enPlan"] = { fd: null, web: null };
  let webSinLeer = false;

  if (familia === "clips") {
    let sel = ctx.clipSelection;
    if (!sel) {
      sel = await api.clipSelection(ctx.sid, ctx.caseId);
      ctx.alCargarSeleccion?.(sel);
    }
    datos.clips = sel.recommended;
    datos.clipsColocados = ctx.placedClips;
    if (ctx.clipPlan) extras.planClips = ctx.clipPlan;
  } else if (familia === "fd") {
    const [dim, colocados] = await Promise.all([api.fdSizing(ctx.sid), api.placedDevices(ctx.sid)]);
    datos.fd = dim.options;
    const stent = colocados.summary?.find((s) => s.kind === "stent_cl") ?? null;
    if (stent) plan.fdDesplegado = { diameter_mm: stent.diameter_mm, length_mm: stent.length_mm, name: stent.label };
    // Desplegar sobre la línea central ocupa el sitio de cualquier stent del plan.
    enPlan.fd = colocados.summary?.find((s) => s.kind === "stent_cl" || s.kind === "stent")?.label ?? null;
  } else if (familia === "web") {
    const dim = await api.webSizing(ctx.sid);
    datos.web = dim.options;
    plan.webElegido = dim.chosen ?? null;
    extras.webGlobal = dim;
    enPlan.web = dim.chosen?.label ?? null;
  } else {
    const res = await api.placedDevices(ctx.sid);
    const summary = res.summary ?? [];
    datos.colocados = summary;
    plan.estrategia = res.strategy ?? null;
    const urls = { ...SIN_MALLAS, ...res.mesh_urls } as Record<DeviceKind, string | null>;
    mallas.clips = urls.clips ?? null;
    mallas.stent = urls.stent ?? null;
    const planClips = res.placed_clips?.plan ?? ctx.clipPlan;
    if (planClips) extras.planClips = planClips;
    if (summary.some((s) => s.kind === "web")) {
      // La pieza del WEB elegido viaja con el dimensionado; si no se puede leer,
      // su escena lo dice y la tabla sigue.
      const dim: WebSizingResult | null = await api.webSizing(ctx.sid).catch(() => null);
      if (dim) {
        extras.webGlobal = dim;
        mallas.web = dim.chosen?.mesh_url ?? null;
      } else {
        webSinLeer = true;
      }
    }
  }
  const candidatos = candidatosDe(familia, datos);
  return { candidatos, porDefecto: porDefecto(familia, candidatos, plan), extras, mallasColocadas: mallas, enPlan, webSinLeer };
}

/* ── La escena de cada candidato ───────────────────────────────────────── */

export type TipoPieza = "clip" | "stent" | "web";

/** Una malla del dispositivo en la escena. `userMatrix` por filas, como `MeshLayer`. */
export interface PiezaComparar {
  id: string;
  url: string;
  tipo: TipoPieza;
  userMatrix?: number[];
}

/** Rótulo sobre la escena: el choque en rojo del HUD, lo demás atenuado. */
export interface RotuloEscena {
  texto: string;
  tono: "err" | "dim";
}

export interface EscenaDispositivo {
  piezas: PiezaComparar[];
  /** El último fotograma del saco cerrado por el clip (sustituye al saco). */
  sacoUrl?: string | null;
  /** La vista previa del flow diverter: la tabla lee de aquí la aposición. */
  previa?: ClStentResult;
  rotulo?: RotuloEscena;
  /** Por qué no hay pieza o falló la vista previa: la escena lo dice. */
  motivo?: string;
}

export const SIN_COMPROBAR = "sin comprobar";
export const CHOQUE = "Choque fuera del cuello";
export const ILUSTRATIVO = "Ilustrativo";
export const NO_SE_LEYO_EL_WEB = "No se pudo leer el WEB elegido";

const motivoDe = (err: unknown, porDefecto: string) => (err instanceof Error && err.message ? err.message : porDefecto);
const p3 = (v: Vec3 | null) => (v ? { x: v[0], y: v[1], z: v[2] } : null);

/** El choque tiene una sola fuente: la comprobación geométrica de la selección
 *  (`fit.collision`), la misma cifra que la tabla. Un candidato sin ella dice
 *  «sin comprobar». Un clip colocado sin candidato usa la verificación del plan,
 *  como su columna. */
export function rotuloDeClip(c: Extract<Candidato, { tipo: "clip" }>, planClips?: ClipPlanResult | null): RotuloEscena | undefined {
  const clip: ClipCandidateOut | null = c.clip;
  if (clip?.fit) return clip.fit.collision ? { texto: CHOQUE, tono: "err" } : undefined;
  if (!clip && planClips) return planClips.collision_detected ? { texto: CHOQUE, tono: "err" } : undefined;
  return { texto: SIN_COMPROBAR, tono: "dim" };
}

/** Dónde va el clip candidato: el colocado, en su pose guardada; uno nuevo, en
 *  la pose de partida del panel (centro del cuello subido lo que baja su hoja,
 *  palas a lo largo de la arteria madre). */
export function poseDelCandidato(c: Extract<Candidato, { tipo: "clip" }>, m: MorphometryResult | null): PoseClip {
  if (c.colocado) {
    return { position: [...c.colocado.position], normal: clipNormal(m, c.colocado), rotation_deg: c.colocado.rotation_deg };
  }
  return poseInicialClip(m, c.clip?.blade_drop_mm ?? 0);
}

/** Las mallas del candidato, en el hueco `lado`. Nunca lanza: lo que falle
 *  vuelve como `motivo` y la escena enseña los vasos y el saco sin pieza. */
export async function escenaDe(
  api: ApiComparar, c: Candidato, lado: Lado, ctx: ContextoComparar,
  carga: Pick<CargaCandidatos, "mallasColocadas" | "extras" | "webSinLeer">,
): Promise<EscenaDispositivo> {
  switch (c.tipo) {
    case "clip": {
      const rotulo = rotuloDeClip(c, carga.extras.planClips ?? null);
      const clipId = c.clip?.clip_id ?? c.colocado?.clip_id;
      if (!clipId) return { piezas: [], rotulo, motivo: "Sin clip que dibujar." };
      const pose = poseDelCandidato(c, ctx.morphometry);
      const [x, y, z] = pose.position;
      try {
        const anim = await api.clipAnimation(ctx.sid, {
          session_id: ctx.sid,
          placements: [{ clip_id: clipId, position: { x, y, z }, normal: [...pose.normal], rotation_deg: pose.rotation_deg }],
          trajectory_entry: p3(ctx.trajEntry), trajectory_target: p3(ctx.trajTarget),
        }, { compararSlot: lado });
        // Las mallas vienen en el marco del clip: en su pose final, cerrado, el
        // cuerpo y las dos hojas llevan la misma matriz.
        const m = poseMatrix([anim.position.x, anim.position.y, anim.position.z], anim.normal as Vec3, anim.rotation_deg);
        const piezas: PiezaComparar[] = [
          { id: "cmp-clip-cuerpo", url: anim.body_url, tipo: "clip", userMatrix: m },
          { id: "cmp-clip-hoja-a", url: anim.blade_a_url, tipo: "clip", userMatrix: m },
          { id: "cmp-clip-hoja-b", url: anim.blade_b_url, tipo: "clip", userMatrix: m },
        ];
        const frames = anim.sac_frames ?? [];
        return { piezas, sacoUrl: frames.length ? frames[frames.length - 1] : null, rotulo };
      } catch (err) {
        return { piezas: [], rotulo, motivo: motivoDe(err, "No se pudo dibujar el clip.") };
      }
    }
    case "fd": {
      const o = c.opcion;
      const [inicio, fin] = tramoDeOpcion(o.deploy_arc_mm);
      try {
        const previa = await api.vistaPreviaFd(ctx.sid, {
          device_id: o.device_id, diameter_mm: o.diameter_mm, length_mm: o.length_mm,
          start_arc_mm: inicio, end_arc_mm: fin, slot: lado,
        });
        return { piezas: [{ id: "cmp-stent", url: previa.stent_mesh_url, tipo: "stent" }], previa };
      } catch (err) {
        return { piezas: [], motivo: motivoDe(err, "No se pudo dibujar el flow diverter.") };
      }
    }
    case "web": {
      const rotulo: RotuloEscena = { texto: ILUSTRATIVO, tono: "dim" };
      try {
        const r = await api.vistaPreviaWeb(ctx.sid, {
          shape: c.opcion.shape, width_mm: c.opcion.width_mm, height_mm: c.opcion.height_mm, slot: lado,
        });
        if (!r.mesh_url) return { piezas: [], rotulo, motivo: r.reason || "Sin plano del cuello." };
        return { piezas: [{ id: "cmp-web", url: r.mesh_url, tipo: "web" }], rotulo };
      } catch (err) {
        return { piezas: [], rotulo, motivo: motivoDe(err, "No se pudo dibujar el WEB.") };
      }
    }
    case "colocado": {
      const m = carga.mallasColocadas;
      if (c.familia === "clips") {
        const planClips = carga.extras.planClips ?? null;
        const rotulo: RotuloEscena | undefined = planClips
          ? (planClips.collision_detected ? { texto: CHOQUE, tono: "err" } : undefined)
          : { texto: SIN_COMPROBAR, tono: "dim" };
        return m.clips
          ? { piezas: [{ id: "cmp-clips", url: m.clips, tipo: "clip" }], rotulo }
          : { piezas: [], rotulo, motivo: "La malla de los clips no está en el plan." };
      }
      if (c.familia === "stent") {
        return m.stent
          ? { piezas: [{ id: "cmp-stent", url: m.stent, tipo: "stent" }] }
          : { piezas: [], motivo: "La malla del stent no está en el plan." };
      }
      const rotulo: RotuloEscena = { texto: ILUSTRATIVO, tono: "dim" };
      if (m.web) return { piezas: [{ id: "cmp-web", url: m.web, tipo: "web" }], rotulo };
      return { piezas: [], rotulo, motivo: carga.webSinLeer ? NO_SE_LEYO_EL_WEB : "Sin plano del cuello." };
    }
  }
}

/* ── Un hueco, una petición a la vez ───────────────────────────────────── */

/** Las vistas previas de un hueco van de una en una y solo cuenta la última.
 *  Dos peticiones a la vez escribirían el mismo fichero (`anim_c0_*`), y la que
 *  acabara después podría dejar en disco la pieza del candidato anterior bajo
 *  la URL del nuevo. Devuelve null si mientras esperaba se pidió otra. */
export function crearColaHueco() {
  let cola: Promise<unknown> = Promise.resolve();
  let turno = 0;
  return {
    pedir<T>(fn: () => Promise<T>): Promise<T | null> {
      const yo = ++turno;
      const paso = cola.then(async () => (yo === turno ? fn() : null));
      cola = paso.catch(() => undefined);
      // La respuesta de una petición que ya no es la última no se pinta.
      return paso.then((r) => (yo === turno ? r : null));
    },
    /** Lo que esté en vuelo ya no se pinta (al salir del modo). */
    soltar() { turno += 1; },
  };
}

/* ── El plan, mientras se compara ──────────────────────────────────────── */

/** Lo que, si cambia mientras se compara, deja la comparación desfasada: las
 *  mallas colocadas, la estrategia del equipo y la talla de WEB elegida (que
 *  no es una malla del visor: va por su contador). */
export function huellaDelPlan(
  deviceMeshes: Record<DeviceKind, string | null>, cambiosEstrategia: number, cambiosWeb: number,
): string {
  return `${deviceMeshes.clips ?? ""}|${deviceMeshes.coils ?? ""}|${deviceMeshes.stent ?? ""}|${cambiosEstrategia}|${cambiosWeb}`;
}

export const PLAN_CAMBIADO = "El plan ha cambiado: vuelve a abrir la comparación";
