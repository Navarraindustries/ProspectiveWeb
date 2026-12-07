/* El director del vídeo del caso: dadas las escenas y las poses de cámara,
   `fotograma` devuelve todo lo que hay que dibujar en el instante t. Función
   pura de t (sin estado), para poder pedir fotogramas sin orden.

   - Árbol y lesión giran a 9°/s (azimut alrededor del foco sobre el
     «arriba» de su pose); la colocación y el resumen no.
   - Entre escenas hay un vuelo: de la pose en que acabó la anterior a la de
     la siguiente, con la curva del visor. Durante el vuelo el rótulo y el
     índice de escena son los de la SIGUIENTE.
   - El vuelo hacia el resumen y el resumen mantienen la última pose.
   - El recorte de delante de la vista de abordaje (`cercaMm`) viaja con la
     pose y, en un vuelo hacia o desde una pose sin él, se abre poco a poco. */
import { cubicBezier, EASE_EN_MOVIMIENTO } from "../motion";
import { interpolateCamera } from "./cameraFlight";
import type { Vec3 } from "./geometry";
import type { CameraState } from "./MeshView";
import { GIRO_PRESENTACION_GRADOS_S } from "./presentation";
import { DURACION_MS, type EscenaVideo, type RotuloVideo } from "./videoGuion";

export interface PosesVideo {
  arbol: CameraState;
  lesion?: CameraState;
  abordaje?: CameraState;
  /** Una pose por dispositivo, con el índice de `caso.dispositivos`. */
  colocacion: CameraState[];
}

export interface FotogramaVideo {
  camara: CameraState;
  rotulo: RotuloVideo;
  escena: number;
  /** Índice en `caso.dispositivos` y avance 0–1 de su animación; null fuera de su escena. */
  dispositivo: { indice: number; u: number } | null;
  visibles: { saco: boolean; dispositivos: number[] };
}

const curvaVuelo = cubicBezier(...EASE_EN_MOVIMIENTO);

export function duracionTotalMs(guion: EscenaVideo[]): number {
  const u = guion[guion.length - 1];
  return u.inicioMs + u.duracionMs;
}

/** La pose con la que empieza una escena. */
function poseDe(e: EscenaVideo, p: PosesVideo): CameraState {
  if (e.id === "lesion") return p.lesion ?? p.arbol;
  if (e.id === "abordaje") return p.abordaje ?? p.lesion ?? p.arbol;
  if (e.id === "colocacion") return p.colocacion[e.dispositivo ?? -1] ?? p.lesion ?? p.arbol;
  return p.arbol;
}

const gira = (e: EscenaVideo) => e.id === "arbol" || e.id === "lesion";

/** Azimut de `ms` de giro: la posición da vueltas alrededor del foco sobre el viewUp. */
function girada(c: CameraState, ms: number): CameraState {
  const a = (GIRO_PRESENTACION_GRADOS_S * ms * Math.PI) / 180000;
  const l = Math.hypot(...c.viewUp);
  if (a === 0 || l < 1e-12) return c;
  const k: Vec3 = [c.viewUp[0] / l, c.viewUp[1] / l, c.viewUp[2] / l];
  const v: Vec3 = [c.position[0] - c.focalPoint[0], c.position[1] - c.focalPoint[1], c.position[2] - c.focalPoint[2]];
  const co = Math.cos(a), si = Math.sin(a);
  const kv: Vec3 = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]];
  const d = (k[0] * v[0] + k[1] * v[1] + k[2] * v[2]) * (1 - co);
  const r: Vec3 = [v[0] * co + kv[0] * si + k[0] * d, v[1] * co + kv[1] * si + k[1] * d, v[2] * co + kv[2] * si + k[2] * d];
  return { ...c, position: [c.focalPoint[0] + r[0], c.focalPoint[1] + r[1], c.focalPoint[2] + r[2]] };
}

/** El recorte de delante a la fracción `k` de un vuelo de `a` a `b`. Entre dos
 *  poses con recorte, el radio intermedio; si solo una lo tiene, el radio crece
 *  hacia la otra punta (r / peso): el plano cercano se acerca a la cámara hasta
 *  que el recorte deja de actuar, sin que lo de delante aparezca de golpe. */
export function cercaEnVuelo(a: number | undefined, b: number | undefined, k: number): number | undefined {
  if (a !== undefined && b !== undefined) return a + (b - a) * k;
  const r = a ?? b;
  if (r === undefined) return undefined;
  const peso = a !== undefined ? 1 - k : k;
  return peso < 0.01 ? undefined : r / peso;
}

/** La pose de la escena `i` en `ms` desde su inicio. */
function poseEn(guion: EscenaVideo[], poses: PosesVideo, i: number, ms: number): CameraState {
  const e = guion[i];
  const base = poseDe(e, poses);
  return gira(e) ? girada(base, ms) : base;
}

/** La pose con la que acaba la escena `i` (la del resumen, la última anterior). */
function poseFinal(guion: EscenaVideo[], poses: PosesVideo, i: number): CameraState {
  if (guion[i].id === "resumen" && i > 0) return poseFinal(guion, poses, i - 1);
  return poseEn(guion, poses, i, guion[i].duracionMs);
}

export function fotograma(guion: EscenaVideo[], poses: PosesVideo, tMs: number): FotogramaVideo {
  const t = Math.max(0, Math.min(tMs, duracionTotalMs(guion)));
  // Última escena empezada (la primera, si t < inicio de la segunda).
  let i = 0;
  while (i + 1 < guion.length && guion[i + 1].inicioMs <= t) i++;
  const e = guion[i];
  const finEscena = e.inicioMs + e.duracionMs;
  const enVuelo = t > finEscena && i + 1 < guion.length;

  const visibles = {
    saco: guion.some((x) => x.id === "lesion" && x.inicioMs <= t),
    dispositivos: guion.filter((x) => x.id === "colocacion" && x.dispositivo !== undefined && x.inicioMs <= t).map((x) => x.dispositivo as number),
  };

  if (enVuelo) {
    const sig = guion[i + 1];
    const salida = poseFinal(guion, poses, i);
    let camara = salida;
    if (sig.id !== "resumen") {
      const llegada = poseEn(guion, poses, i + 1, 0);
      const k = curvaVuelo((t - finEscena) / DURACION_MS.vuelo);
      const { cercaMm: _c, ...interpolada } = interpolateCamera(salida, llegada, k);
      const cercaMm = cercaEnVuelo(salida.cercaMm, llegada.cercaMm, k);
      camara = cercaMm === undefined ? interpolada : { ...interpolada, cercaMm };
    }
    return { camara, rotulo: sig.rotulo, escena: i + 1, dispositivo: null, visibles };
  }

  const camara = e.id === "resumen" ? poseFinal(guion, poses, i) : poseEn(guion, poses, i, t - e.inicioMs);
  let dispositivo: FotogramaVideo["dispositivo"] = null;
  if (e.id === "colocacion" && e.dispositivo !== undefined) {
    const anim = e.duracionMs - DURACION_MS.quieto;
    dispositivo = { indice: e.dispositivo, u: anim > 0 ? Math.min(1, (t - e.inicioMs) / anim) : 1 };
  }
  return { camara, rotulo: e.rotulo, escena: i, dispositivo, visibles };
}
