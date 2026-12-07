/* Puntos animados del stent, los coils y el WEB para el vídeo del caso.

   Funciones puras: el director del vídeo las llama con el `u` (0..1) de cada
   fotograma y escribe el resultado en la capa con `PartsHandle.setPoints`.
   Siempre parten de los puntos del fichero, nunca del fotograma anterior. */
import type { Vec3 } from "./geometry";

/** Radio del catéter: el dispositivo plegado cabe en este tubo. */
export const RADIO_CATETER_MM = 0.5;
/** Anchura de la rampa del frente del stent al abrirse. */
export const TRANSICION_STENT_MM = 2;
/** Lo que el stent sube plegado, como mucho, antes de abrirse (y nunca más que su largo). */
export const VIAJE_STENT_MM = 15;
/** La colocación del stent: primero el viaje, después la apertura de distal a proximal. */
export const VIAJE_STENT_MS = 1500;
export const APERTURA_STENT_MS = 4000;
/** La parte de `u` que se lleva el viaje. */
export const FRACCION_VIAJE_STENT = VIAJE_STENT_MS / (VIAJE_STENT_MS + APERTURA_STENT_MS);
/** Anchura (en orden 0..1) con la que crece cada esfera de coil. */
const VENTANA_COILS = 0.2;

/** Cuántos radios del stent puede quedar su malla de la línea central para seguirla. */
const RADIOS_SOBRE_LA_LINEA = 2;

export type EjeStent = { points: Vec3[]; arcMm: number[] };
/** `puntoEn`: el punto del eje a un arco dado; `sMin`..`sMax`, el tramo del eje
 *  que hay (la línea central entera; el eje principal no se acaba). */
export type ParamStent = {
  s: Float32Array; c: Float32Array; sDistal: number; sProximal: number;
  puntoEn: (sv: number) => Vec3; sMin: number; sMax: number;
};
/** Lo que dice qué extremo del stent es el distal, de más a menos fiable. */
export interface PistasStent {
  /** Los clics proximal y distal (origen y destino de la línea central), si están. */
  clics?: { proximal: Vec3; distal: Vec3 } | null;
  /** Por el eje principal: el origen del vaso padre (el principio de la línea central), si se conoce. */
  origen?: Vec3 | null;
}

const suave = (t: number) => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x); };

/** Eje principal (mayor varianza) de los puntos, con signo estable: su mayor componente es positiva. */
function ejePrincipal(pts: Float32Array): { media: Vec3; eje: Vec3 } {
  const n = pts.length / 3;
  const m: Vec3 = [0, 0, 0];
  for (let i = 0; i < n; i++) { m[0] += pts[3 * i]; m[1] += pts[3 * i + 1]; m[2] += pts[3 * i + 2]; }
  m[0] /= n; m[1] /= n; m[2] /= n;
  const c = [0, 0, 0, 0, 0, 0];   // xx xy xz yy yz zz
  for (let i = 0; i < n; i++) {
    const x = pts[3 * i] - m[0], y = pts[3 * i + 1] - m[1], z = pts[3 * i + 2] - m[2];
    c[0] += x * x; c[1] += x * y; c[2] += x * z; c[3] += y * y; c[4] += y * z; c[5] += z * z;
  }
  let v: Vec3 = [1, 0.7, 0.3];
  for (let it = 0; it < 60; it++) {
    const w: Vec3 = [c[0] * v[0] + c[1] * v[1] + c[2] * v[2], c[1] * v[0] + c[3] * v[1] + c[4] * v[2], c[2] * v[0] + c[4] * v[1] + c[5] * v[2]];
    const l = Math.hypot(w[0], w[1], w[2]) || 1;
    v = [w[0] / l, w[1] / l, w[2] / l];
  }
  const k = [0, 1, 2].reduce((a, b) => (Math.abs(v[b]) > Math.abs(v[a]) ? b : a), 0);
  if (v[k] < 0) v = [-v[0], -v[1], -v[2]];
  return { media: m, eje: v };
}

/** El punto de la línea central más cercano a (x, y, z): su arco, el punto y la distancia². */
function sobreLaLinea(eje: EjeStent, x: number, y: number, z: number): { s: number; p: Vec3; d2: number } {
  const P = eje.points, A = eje.arcMm;
  let mejor = Infinity, bs = A[0], bp: Vec3 = [P[0][0], P[0][1], P[0][2]];
  for (let j = 0; j < P.length - 1; j++) {
    const a = P[j], b = P[j + 1];
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const l2 = dx * dx + dy * dy + dz * dz;
    const t = l2 < 1e-12 ? 0 : Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy + (z - a[2]) * dz) / l2));
    const px = a[0] + t * dx, py = a[1] + t * dy, pz = a[2] + t * dz;
    const d = (x - px) ** 2 + (y - py) ** 2 + (z - pz) ** 2;
    if (d < mejor) { mejor = d; bs = A[j] + t * (A[j + 1] - A[j]); bp = [px, py, pz]; }
  }
  return { s: bs, p: bp, d2: mejor };
}

/** El punto de la línea central al arco `sv`, dentro de la línea. */
function puntoDeLaLinea(eje: EjeStent, sv: number): Vec3 {
  const P = eje.points, A = eje.arcMm, n = P.length;
  if (sv <= A[0]) return [P[0][0], P[0][1], P[0][2]];
  if (sv >= A[n - 1]) return [P[n - 1][0], P[n - 1][1], P[n - 1][2]];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (A[m] <= sv) lo = m; else hi = m; }
  const l = A[hi] - A[lo], t = l < 1e-12 ? 0 : (sv - A[lo]) / l;
  const a = P[lo], b = P[hi];
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
}

/** ¿La malla del stent sigue la línea central? El stent de la línea central,
 *  siempre; otro (el recto, que puede seguirla o no), si la distancia mediana
 *  de sus vértices a la línea es del orden de su radio. Sin línea, no. */
export function sigueLaLinea(pts: Float32Array, linea: EjeStent | null, o: { sobreLinea: boolean; radioMm: number | null }): boolean {
  if (!linea || linea.points.length < 2) return false;
  if (o.sobreLinea) return true;
  if (!o.radioMm || o.radioMm <= 0) return false;
  const n = pts.length / 3;
  if (n === 0) return false;
  // Una muestra basta para la mediana: hasta ~2000 vértices.
  const paso = Math.max(1, Math.floor(n / 2000));
  const d: number[] = [];
  for (let i = 0; i < n; i += paso) d.push(Math.sqrt(sobreLaLinea(linea, pts[3 * i], pts[3 * i + 1], pts[3 * i + 2]).d2));
  d.sort((a, b) => a - b);
  return d[Math.floor(d.length / 2)] <= RADIOS_SOBRE_LA_LINEA * o.radioMm;
}

/** Cada vértice del stent: su posición a lo largo del eje (`s`, mm) y el punto
 *  del eje que le corresponde (`c`). El eje es la línea central si se da y,
 *  si no, el eje principal de la malla.
 *
 *  El extremo distal: el del clic distal si están los clics; si no, con línea
 *  central, el de mayor arco (la línea va del origen al destino); por el eje
 *  principal, el más alejado del origen del vaso padre si se conoce. Sin nada
 *  de eso, el del sentido del eje principal (su componente mayor positiva):
 *  un sentido que no sabe de anatomía. */
export function parametrizarStent(pts: Float32Array, eje: EjeStent | null, pistas: PistasStent = {}): ParamStent {
  const n = pts.length / 3;
  const s = new Float32Array(n), c = new Float32Array(n * 3);
  /** El arco de un punto cualquiera y el punto del eje a un arco dado. */
  let arcoDe: (q: Vec3) => number;
  let puntoEn: (sv: number) => Vec3;
  let sMin = -Infinity, sMax = Infinity;
  const conLinea = !!eje && eje.points.length >= 2;
  if (conLinea) {
    for (let i = 0; i < n; i++) {
      const r = sobreLaLinea(eje!, pts[3 * i], pts[3 * i + 1], pts[3 * i + 2]);
      s[i] = r.s; c[3 * i] = r.p[0]; c[3 * i + 1] = r.p[1]; c[3 * i + 2] = r.p[2];
    }
    arcoDe = (q) => sobreLaLinea(eje!, q[0], q[1], q[2]).s;
    puntoEn = (sv) => puntoDeLaLinea(eje!, sv);
    sMin = eje!.arcMm[0]; sMax = eje!.arcMm[eje!.arcMm.length - 1];
  } else {
    const { media, eje: e } = ejePrincipal(pts);
    const s0 = media[0] * e[0] + media[1] * e[1] + media[2] * e[2];
    for (let i = 0; i < n; i++) {
      const t = (pts[3 * i] - media[0]) * e[0] + (pts[3 * i + 1] - media[1]) * e[1] + (pts[3 * i + 2] - media[2]) * e[2];
      s[i] = s0 + t;
      c[3 * i] = media[0] + t * e[0]; c[3 * i + 1] = media[1] + t * e[1]; c[3 * i + 2] = media[2] + t * e[2];
    }
    arcoDe = (q) => q[0] * e[0] + q[1] * e[1] + q[2] * e[2];
    puntoEn = (sv) => [media[0] + (sv - s0) * e[0], media[1] + (sv - s0) * e[1], media[2] + (sv - s0) * e[2]];
  }
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { if (s[i] < lo) lo = s[i]; if (s[i] > hi) hi = s[i]; }

  let distalArriba = true;
  const sd = pistas.clics ? arcoDe(pistas.clics.distal) : 0, sp = pistas.clics ? arcoDe(pistas.clics.proximal) : 0;
  if (pistas.clics && Math.abs(sd - sp) > 1e-6) distalArriba = sd > sp;
  else if (!conLinea && pistas.origen) {
    const o = pistas.origen, a = puntoEn(hi), b = puntoEn(lo);
    distalArriba = Math.hypot(a[0] - o[0], a[1] - o[1], a[2] - o[2]) >= Math.hypot(b[0] - o[0], b[1] - o[1], b[2] - o[2]);
  }
  const comun = { s, c, puntoEn, sMin, sMax };
  return distalArriba ? { ...comun, sDistal: hi, sProximal: lo } : { ...comun, sDistal: lo, sProximal: hi };
}

/** El stent del caso: la línea central si la sigue (`sigueLaLinea`) y, si no,
 *  su eje principal orientado con el principio de la línea (el origen del vaso padre). */
export function parametrizarStentDelCaso(
  pts: Float32Array,
  o: { linea: EjeStent | null; sobreLinea: boolean; radioMm: number | null; clics: PistasStent["clics"] },
): ParamStent {
  if (sigueLaLinea(pts, o.linea, o)) return parametrizarStent(pts, o.linea, { clics: o.clics });
  return parametrizarStent(pts, null, { clics: o.clics, origen: o.linea?.points[0] ?? null });
}

/** Lleva cada vértice hacia su centro `c` a la fracción `f(i)` de su radio, sin bajar del catéter. */
function plegar(pts: Float32Array, c: Float32Array, f: (i: number) => number, out: Float32Array): void {
  const n = pts.length / 3;
  for (let i = 0; i < n; i++) {
    const vx = pts[3 * i] - c[3 * i], vy = pts[3 * i + 1] - c[3 * i + 1], vz = pts[3 * i + 2] - c[3 * i + 2];
    const d = Math.hypot(vx, vy, vz);
    const k = d < 1e-9 ? 1 : Math.min(1, Math.max(f(i), RADIO_CATETER_MM / d));
    if (k >= 1) { out[3 * i] = pts[3 * i]; out[3 * i + 1] = pts[3 * i + 1]; out[3 * i + 2] = pts[3 * i + 2]; continue; }
    out[3 * i] = c[3 * i] + vx * k; out[3 * i + 1] = c[3 * i + 1] + vy * k; out[3 * i + 2] = c[3 * i + 2] + vz * k;
  }
}

/** El stent a la fracción `u` de su colocación. Primero el viaje
 *  (`FRACCION_VIAJE_STENT`): entero y plegado al catéter, sube por su eje desde
 *  más allá del extremo proximal hasta su sitio; con línea central, por su
 *  curva. Lo que sube: `VIAJE_STENT_MM`, su largo o lo que quede de eje por el
 *  lado proximal, lo menor. Después el frente abre de distal a proximal. */
export function stentEn(p: ParamStent, pts: Float32Array, u: number, out: Float32Array): void {
  const uu = Math.min(1, Math.max(0, u));
  const largo = Math.abs(p.sProximal - p.sDistal);
  // Sentido del arco de distal a proximal.
  const dir = p.sProximal >= p.sDistal ? 1 : -1;
  if (uu < FRACCION_VIAJE_STENT) {
    const queda = dir > 0 ? p.sMax - p.sProximal : p.sProximal - p.sMin;
    const atras = Math.max(0, Math.min(VIAJE_STENT_MM, largo, queda)) * (1 - suave(uu / FRACCION_VIAJE_STENT));
    plegar(pts, p.c, () => 0, out);
    if (atras <= 0) return;
    const n = pts.length / 3;
    for (let i = 0; i < n; i++) {
      // Cada vértice plegado, al punto del eje de su arco desplazado hacia el lado proximal.
      const q = p.puntoEn(Math.min(p.sMax, Math.max(p.sMin, p.s[i] + dir * atras)));
      for (let a = 0; a < 3; a++) out[3 * i + a] += q[a] - p.c[3 * i + a];
    }
    return;
  }
  const v = (uu - FRACCION_VIAJE_STENT) / (1 - FRACCION_VIAJE_STENT);
  const frente = v * (largo + TRANSICION_STENT_MM);
  plegar(pts, p.c, (i) => suave((frente - (p.s[i] - p.sDistal) * dir) / TRANSICION_STENT_MM), out);
}

/** Los coils a la fracción `u`: cada esfera crece desde su centro cuando le toca por `orden`.
 *  Sin `orden` o `centro` (mallas antiguas) los puntos quedan como están y el conjunto se funde con `opacidad = u`. */
export function coilsEn(pts: Float32Array, orden: Float32Array | null, centro: Float32Array | null, u: number, out: Float32Array): { opacidad: number } {
  const uu = Math.min(1, Math.max(0, u));
  if (!orden || !centro) { out.set(pts); return { opacidad: uu }; }
  const v = -VENTANA_COILS / 2 + uu * (1 + VENTANA_COILS);
  const n = pts.length / 3;
  for (let i = 0; i < n; i++) {
    const k = suave((v - orden[i]) / VENTANA_COILS + 0.5);
    for (let a = 0; a < 3; a++) out[3 * i + a] = centro[3 * i + a] + (pts[3 * i + a] - centro[3 * i + a]) * k;
  }
  return { opacidad: 1 };
}

/** El WEB a la fracción `u`: se abre por igual alrededor del eje que pasa por `origen` con dirección `normal`. */
export function webEn(pts: Float32Array, origen: Vec3, normal: Vec3, u: number, out: Float32Array): void {
  const l = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const e: Vec3 = [normal[0] / l, normal[1] / l, normal[2] / l];
  const n = pts.length / 3;
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const t = (pts[3 * i] - origen[0]) * e[0] + (pts[3 * i + 1] - origen[1]) * e[1] + (pts[3 * i + 2] - origen[2]) * e[2];
    c[3 * i] = origen[0] + t * e[0]; c[3 * i + 1] = origen[1] + t * e[1]; c[3 * i + 2] = origen[2] + t * e[2];
  }
  const f = Math.min(1, Math.max(0, u));
  plegar(pts, c, () => f, out);
}
