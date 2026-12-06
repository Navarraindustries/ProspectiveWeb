/* Por dónde va el clip durante el ensayo cuando hay una trayectoria marcada.
   Puro: solo puntos y milímetros, sin React ni vtk.

   El ensayo iba en línea recta de la entrada a la posición del clip. Un clip
   colocado fuera del eje del corredor —lo normal: la diana se marca sobre el
   aneurisma y el clip va en el cuello— bajaba entonces en diagonal, cruzando la
   pared del corredor dibujado, y parecía que no lo seguía. Ahora son dos
   tramos: por el eje hasta la altura del clip y de ahí al cuello.

   Es el camino que se enseña, no uno que se haya comprobado: nada aquí dice que
   el aplicador quepa por el corredor ni que el segundo tramo esté libre. */
import type { Vec3 } from "../../vtk/geometry";

const resta = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const largo = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
const entre = (a: Vec3, b: Vec3, t: number): Vec3 =>
  [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** El punto del segmento entrada → diana más cercano a `posicion`: donde el
 *  clip deja el eje del corredor. Acotado al segmento: un clip más allá de la
 *  diana baja hasta ella, y uno por detrás de la entrada no retrocede. */
export function pieDelRecorrido(entrada: Vec3, diana: Vec3, posicion: Vec3): Vec3 {
  const eje = resta(diana, entrada);
  const l2 = eje[0] * eje[0] + eje[1] * eje[1] + eje[2] * eje[2];
  // Entrada y diana en el mismo punto: no hay eje, y el pie es ese punto.
  if (!(l2 > 1e-12)) return [...entrada];
  const p = resta(posicion, entrada);
  const t = (p[0] * eje[0] + p[1] * eje[1] + p[2] * eje[2]) / l2;
  return entre(entrada, diana, Math.max(0, Math.min(1, t)));
}

/** Los dos tramos, medidos: el del eje (entrada → pie) y el lateral (pie → clip). */
export function tramosDelRecorrido(entrada: Vec3, diana: Vec3, posicion: Vec3): { pie: Vec3; ejeMm: number; lateralMm: number } {
  const pie = pieDelRecorrido(entrada, diana, posicion);
  return { pie, ejeMm: largo(resta(pie, entrada)), lateralMm: largo(resta(posicion, pie)) };
}

/** Dónde está el clip cuando lleva la fracción `u` (0 a 1) del recorrido,
 *  repartida por longitud: a mitad de `u`, mitad de los milímetros. */
export function puntoDelRecorrido(entrada: Vec3, diana: Vec3, posicion: Vec3, u: number): Vec3 {
  const { pie, ejeMm, lateralMm } = tramosDelRecorrido(entrada, diana, posicion);
  const total = ejeMm + lateralMm;
  if (!(total > 1e-9)) return [...posicion];
  // `u > 0` también deja fuera un NaN: se queda en la entrada en vez de
  // mandar el clip a ninguna parte.
  const andado = (u > 0 ? Math.min(1, u) : 0) * total;
  if (andado <= ejeMm) return entre(entrada, pie, ejeMm > 1e-9 ? andado / ejeMm : 0);
  return entre(pie, posicion, lateralMm > 1e-9 ? (andado - ejeMm) / lateralMm : 1);
}

/* ── El camino que manda el servidor ───────────────────────────────────────
   Desde el 05-12-2026 el servidor calcula el recorrido (`path` del ensayo):
   por el eje del corredor y los últimos milímetros con las puntas por delante,
   y lo prueba contra los vasos. Aquí solo se recorre. Las funciones de arriba
   quedan para un ensayo sin `path` (un servidor anterior). */

/** Lo que mide la polilínea, en mm. */
export function largoDePolilinea(puntos: readonly Vec3[]): number {
  let total = 0;
  for (let i = 1; i < puntos.length; i++) total += largo(resta(puntos[i], puntos[i - 1]));
  return total;
}

/** En qué tramo y a qué fracción de él cae la fracción `u` del recorrido. */
function enPolilinea(puntos: readonly Vec3[], u: number): { i: number; t: number } {
  const total = largoDePolilinea(puntos);
  const andado = (u > 0 ? Math.min(1, u) : 0) * total;
  let acumulado = 0;
  for (let i = 1; i < puntos.length; i++) {
    const l = largo(resta(puntos[i], puntos[i - 1]));
    if (andado <= acumulado + l || i === puntos.length - 1) {
      return { i: i - 1, t: l > 1e-9 ? Math.min(1, Math.max(0, (andado - acumulado) / l)) : 1 };
    }
    acumulado += l;
  }
  return { i: 0, t: 0 };
}

/** Dónde está el clip con la fracción `u` (0 a 1) del recorrido, repartida por longitud. */
export function puntoEnPolilinea(puntos: readonly Vec3[], u: number): Vec3 {
  if (puntos.length === 0) return [0, 0, 0];
  if (puntos.length === 1) return [...puntos[0]];
  if (!(u > 0)) return [...puntos[0]];
  if (u >= 1) return [...puntos[puntos.length - 1]];
  const { i, t } = enPolilinea(puntos, u);
  return entre(puntos[i], puntos[i + 1], t);
}

/** El índice del tramo por el que va el clip con la fracción `u` del recorrido. */
export function tramoEnPolilinea(puntos: readonly Vec3[], u: number): number {
  if (puntos.length < 2) return 0;
  return enPolilinea(puntos, u).i;
}

/** Lo que dura el viaje de siempre (el corredor por defecto, de 20 a 30 mm). */
export const VIAJE_MIN_SEG = 2.4;
/** Tope: con el cierre, el vídeo de un ensayo no pasa de seis segundos. */
export const VIAJE_MAX_SEG = 5;
const VELOCIDAD_MM_S = 10;

/** Cuánto dura el viaje según lo que mide. Un corredor marcado puede medir 15
 *  mm o 80: con el tiempo fijo, el largo iba tan deprisa que en el vídeo no se
 *  veía bajar. A 10 mm/s de media, sin bajar de lo que duraba ni pasar del tope. */
export function segundosDeViaje(longitudMm: number): number {
  const s = longitudMm / VELOCIDAD_MM_S;
  return s > VIAJE_MIN_SEG ? Math.min(VIAJE_MAX_SEG, s) : VIAJE_MIN_SEG;
}
