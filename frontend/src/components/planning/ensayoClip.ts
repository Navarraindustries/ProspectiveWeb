/* Pose del ensayo de colocación del clip como función pura.

   El panel del ensayo y el director del vídeo del caso piden la pose para
   cualquier momento `u` (0 = empieza, 1 = colocado) sin compartir estado:
   el resultado depende solo de la animación y de `u`, no del orden de las
   llamadas. */

import { mat4, vec3 } from "gl-matrix";
import type { ClipAnimationResult, Position3D } from "../../api/types";
import type { Vec3 } from "../../vtk/geometry";
import { largoDePolilinea, puntoDelRecorrido, puntoEnPolilinea, segundosDeViaje, tramosDelRecorrido, VIAJE_MIN_SEG } from "./recorridoEnsayo";

const v = (p: Position3D) => vec3.fromValues(p.x, p.y, p.z);
const p3 = (p: Position3D): Vec3 => [p.x, p.y, p.z];

/** Segundos que dura el cierre: un chasquido. Lo largo es el viaje, y cuánto
 *  depende del recorrido (ver `recorrido`). */
export const CLOSE_SEC = 1.0;

/** Suavizado para que la entrada se asiente en vez de parar en seco. */
export const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/** Por dónde va ESTE ensayo y cuánto dura.
 *
 *  Con Entrada y Diana marcadas, dos tramos: por el eje del corredor hasta la
 *  altura del clip y de ahí al cuello, y el viaje dura según lo que mida (un
 *  corredor de 60 mm en los 2,4 s de siempre no se veía bajar). Con el corredor
 *  por defecto nada cambia: recta de la entrada al clip en 2,4 s. La «diana»
 *  es entonces el propio clip, que deja el pie sobre él y un solo tramo. */
export function recorrido(anim: ClipAnimationResult) {
  const entrada = p3(anim.approach_entry);
  const posicion = p3(anim.position);
  const diana = anim.approach_is_default ? posicion : p3(anim.approach_target);
  // El camino del servidor (desde el 05-12-2026): por el eje del corredor y los
  // últimos milímetros con las puntas por delante, probado contra los vasos.
  // Sin él (un servidor anterior), los dos tramos de antes.
  const camino = anim.path && anim.path.length >= 2 ? anim.path.map(p3) : null;
  const { ejeMm, lateralMm } = tramosDelRecorrido(entrada, diana, posicion);
  const total = camino ? largoDePolilinea(camino) : ejeMm + lateralMm;
  const viajeSeg = anim.approach_is_default ? VIAJE_MIN_SEG : segundosDeViaje(total);
  return {
    entrada, diana, posicion, camino, largoMm: total, viajeSeg, totalSeg: viajeSeg + CLOSE_SEC,
    // Fracción del recorrido en la que deja el eje. Un tramo lateral de menos
    // de medio milímetro no se cuenta como tramo: no se vería.
    uPie: total > 1e-9 && lateralMm > 0.5 ? ejeMm / total : 1,
  };
}

/** Dónde va el clip con la fracción `u` del recorrido. */
function puntoDe(r: ReturnType<typeof recorrido>, u: number): Vec3 {
  return r.camino ? puntoEnPolilinea(r.camino, u) : puntoDelRecorrido(r.entrada, r.diana, r.posicion, u);
}

/** La pose que construye `pose_transform` en el backend, como matriz.
 *  El +Z local se gira sobre la normal del cuello, luego se hace rodar y
 *  por último se traslada. */
export function poseMatrix(position: vec3, normal: vec3, rollDeg: number): mat4 {
  const n = vec3.normalize(vec3.create(), normal);
  const m = mat4.create();
  mat4.translate(m, m, position);
  const z = vec3.fromValues(0, 0, 1);
  const axis = vec3.cross(vec3.create(), z, n);
  const len = vec3.length(axis);
  if (len > 1e-9) {
    vec3.scale(axis, axis, 1 / len);
    mat4.rotate(m, m, Math.acos(Math.max(-1, Math.min(1, vec3.dot(z, n)))), axis);
  } else if (n[2] < 0) {
    mat4.rotate(m, m, Math.PI, vec3.fromValues(1, 0, 0));
  }
  mat4.rotateZ(m, m, (rollDeg * Math.PI) / 180);
  return m;
}

/** El giro propio de una hoja sobre la bisagra, en el sistema local del clip. */
export function bladeMatrix(hinge: vec3, axis: vec3, deg: number): mat4 {
  const m = mat4.create();
  mat4.translate(m, m, hinge);
  mat4.rotate(m, m, (deg * Math.PI) / 180, axis);
  mat4.translate(m, m, vec3.negate(vec3.create(), hinge));
  return m;
}

/** Qué fotograma del saco constreñido toca en este momento del cierre.

    `null` mientras el clip baja: durante el recorrido las hojas todavía no
    agarran nada, y enseñar el saco ya deformado diría que el clip aprieta antes
    de llegar. */
export function sacFrameFor(close: number, frames: number): number | null {
  if (frames <= 0 || close <= 0) return null;
  return Math.min(frames - 1, Math.floor(Math.min(1, close) * frames - 1e-6));
}

/** Las tres matrices (16 números POR COLUMNAS, como las de gl-matrix: van tal
 *  cual a `PartsHandle.setMatrix`) y el fotograma del saco. */
export interface PoseEnsayo {
  cuerpo: number[];
  hojaA: number[];
  hojaB: number[];
  /** Índice en `sac_frames`, o -1 si no toca ninguno. */
  fotogramaSaco: number;
}

/** Dónde queda el clip con la fracción `u` (0 a 1) de todo el ensayo. */
export function poseDelEnsayo(anim: ClipAnimationResult, u: number): PoseEnsayo {
  const t = Math.max(0, Math.min(1, u));
  const r = recorrido(anim);
  const travel = Math.min(1, (t * r.totalSeg) / r.viajeSeg);
  const close = Math.max(0, ((t * r.totalSeg) - r.viajeSeg) / CLOSE_SEC);

  // Por el eje del corredor y luego hasta la pose colocada. La orientación es
  // la final todo el rato: solo viaja la posición.
  const here = vec3.fromValues(...puntoDe(r, easeOut(travel)));
  const world = poseMatrix(here, vec3.fromValues(...(anim.normal as [number, number, number])), anim.rotation_deg);

  // Abierta al entrar, cerrada una vez colocada.
  const open = anim.swing_deg * (1 - Math.min(1, close));
  const hinge = v(anim.hinge);
  const axis = vec3.normalize(vec3.create(), vec3.fromValues(...(anim.hinge_axis as [number, number, number])));
  const hoja = (sign: number) =>
    Array.from(mat4.multiply(mat4.create(), world, bladeMatrix(hinge, axis, sign * open)));

  return {
    cuerpo: Array.from(world),
    hojaA: hoja(+1),
    hojaB: hoja(-1),
    fotogramaSaco: sacFrameFor(close, anim.sac_frames.length) ?? -1,
  };
}

/** Cuánto dura el ensayo entero, en milisegundos. */
export const duracionDelEnsayoMs = (anim: ClipAnimationResult) => recorrido(anim).totalSeg * 1000;
