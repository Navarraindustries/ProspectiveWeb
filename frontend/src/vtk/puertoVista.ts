/* Vista por el tubo del puerto tubular: dónde va la cámara 3D para mirar de la
   entrada (A) a la boca (B) desde dentro del tubo, a una profundidad dada.
   Puro (sin React ni vtk.js): MeshView coloca la cámara y lo prueba vitest. */
import type { Vec3 } from "./geometry";

/** Ángulo de visión de la vista. Con el plano cercano a `radio / tan(30°)` de la
 *  cámara, el círculo interior del tubo a la profundidad pedida ocupa justo el
 *  lado menor de la celda. */
export const ANGULO_TUBO_DEG = 60;
/** Más cerca que esto de la vertical (±z), el eje craneal proyectado es casi
 *  nulo y su dirección baila con el ruido del eje: el «arriba» sale de +y. */
const CASI_VERTICAL_DEG = 10;
/** Un diámetro tecleado a medias («0») no puede dejar el plano cercano sobre la cámara. */
const RADIO_MIN_MM = 0.5;
const EPS = 1e-9;

export interface CamaraTubo {
  position: Vec3;
  focalPoint: Vec3;
  viewUp: Vec3;
  viewAngleDeg: number;
  /** Plano cercano, en mm desde la cámara: cae a la profundidad pedida, así que
   *  lo que queda antes (hueso, vasos de fuera, el propio tramo recorrido) no se pinta. */
  cercaMm: number;
  /** La profundidad ya acotada a [0, longitud A→B]: la que se rotula. */
  profundidadMm: number;
  largoMm: number;
}

const rad = (g: number) => (g * Math.PI) / 180;
const dot = (p: Vec3, q: Vec3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const suma = (p: Vec3, q: Vec3, k: number): Vec3 => [p[0] + k * q[0], p[1] + k * q[1], p[2] + k * q[2]];

/** `v` sin su componente sobre el eje (unitario), normalizado; null si `v` va por el eje. */
function perpendicular(v: Vec3, eje: Vec3): Vec3 | null {
  const p = suma(v, eje, -dot(v, eje));
  const n = Math.hypot(p[0], p[1], p[2]);
  return n > EPS ? [p[0] / n, p[1] / n, p[2] / n] : null;
}

/** La cámara sobre el eje A→B, mirando a la boca, con el plano cercano a
 *  `profundidadMm` de A. La profundidad se acota al tubo: antes de A no hay
 *  tubo que mirar y pasada la boca ya no se ve por él. */
export function camaraPorElTubo(a: Vec3, b: Vec3, profundidadMm: number, radioInteriorMm: number): CamaraTubo {
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const largoMm = Math.hypot(d[0], d[1], d[2]);
  // Con A = B no hay eje: se mira hacia +z en vez de dar NaN (el visor no llega
  // a pedirlo, `cilindroDe` exige 1 mm entre los dos).
  const eje: Vec3 = largoMm > EPS ? [d[0] / largoMm, d[1] / largoMm, d[2] / largoMm] : [0, 0, 1];
  const profundidad = Number.isFinite(profundidadMm) ? Math.min(largoMm, Math.max(0, profundidadMm)) : 0;
  const radio = Number.isFinite(radioInteriorMm) ? Math.max(RADIO_MIN_MM, radioInteriorMm) : RADIO_MIN_MM;
  const cercaMm = radio / Math.tan(rad(ANGULO_TUBO_DEG / 2));
  const casiVertical = Math.abs(eje[2]) > Math.cos(rad(CASI_VERTICAL_DEG));
  const viewUp = perpendicular(casiVertical ? [0, 1, 0] : [0, 0, 1], eje) ?? perpendicular([1, 0, 0], eje) ?? [0, 1, 0];
  return {
    position: suma(a, eje, profundidad - cercaMm),
    focalPoint: [b[0], b[1], b[2]],
    viewUp,
    viewAngleDeg: ANGULO_TUBO_DEG,
    cercaMm,
    profundidadMm: profundidad,
    largoMm,
  };
}
