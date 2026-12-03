/* Geometría del puerto tubular en el navegador: el cilindro a partir de los
   puntos marcados, su sección por cada corte y las formas que se dibujan encima.
   Puro (sin React ni vtk.js): lo pintan los visores y lo prueba vitest. */
import type { PortPlanRequest, PortState, VolumeMeta } from "../api/types";
import type { Box, Shape } from "./annotationOverlay";
import type { Plane, Vec3 } from "./geometry";
import { mmToUv, PLANE_AXIS } from "./sliceCoords";

export interface PuertoLocal {
  a: Vec3 | null; b: Vec3 | null
  distanciaAcopleMm: number | null; origenAcople: "manual" | "hueso"
  diametroInteriorMm: number; paredMm: number
  /** El modelo de la pieza que se pinta en el 3D (un id del catálogo del
   *  servidor); null = el cilindro genérico. Con su giro alrededor del eje se
   *  guarda con el plan, pero no entra en la medida: esa es la del cilindro. */
  modeloId: string | null
  /** Grados, en [0, 360). Solo se ve con un modelo: el cilindro es de revolución. */
  giroGrados: number
}

export const PUERTO_VACIO: PuertoLocal = {
  a: null, b: null, distanciaAcopleMm: null, origenAcople: "hueso", diametroInteriorMm: 13.5, paredMm: 1,
  modeloId: null, giroGrados: 0,
};

/** `inicio` es C si hay acople y A si no; `a` se guarda aparte porque la
 *  profundidad de `puntoEnEje` se cuenta desde A aunque el tubo empiece antes. */
export interface CilindroPuerto {
  inicio: Vec3; fin: Vec3; eje: Vec3; radioExteriorMm: number; radioInteriorMm: number
  a: Vec3; c: Vec3 | null
}

const LARGO_MIN_MM = 1;
// Generatrices con las que se aproxima el cilindro: con 48 el polígono pierde un 0,2 % de área.
const GENERATRICES = 48;
const EPS = 1e-9;
// Lima: el único tono libre de la escena. Empezó con el azul claro del corredor
// quirúrgico, y con los dos a la vista eran dos tubos translúcidos iguales (y el
// stent desplegado, un tercero). Lejos del dorado del clip, del ámbar de los
// avisos y de los verdes del saco y del HUD; el relleno en los cortes va al 20 %.
export const PUERTO_HEX = "#c8f560";
const MARCA_R = 4;
const TEXT_DX = 6, TEXT_DY = -6;

const sub = (p: Vec3, q: Vec3): Vec3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const suma = (p: Vec3, q: Vec3, k: number): Vec3 => [p[0] + k * q[0], p[1] + k * q[1], p[2] + k * q[2]];

export function cilindroDe(p: PuertoLocal): CilindroPuerto | null {
  if (!p.a || !p.b) return null;
  const d = sub(p.b, p.a);
  const largo = Math.hypot(d[0], d[1], d[2]);
  if (largo < LARGO_MIN_MM) return null;
  const eje: Vec3 = [d[0] / largo, d[1] / largo, d[2] / largo];
  const c = p.distanciaAcopleMm == null ? null : suma(p.a, eje, -p.distanciaAcopleMm);
  const radioInteriorMm = p.diametroInteriorMm / 2;
  return { inicio: c ?? p.a, fin: p.b, eje, radioExteriorMm: radioInteriorMm + p.paredMm, radioInteriorMm, a: p.a, c };
}

/** Punto del eje a `profundidadMm` de A: 0 en A, positivo hacia B y negativo hacia C. */
export function puntoEnEje(c: CilindroPuerto, profundidadMm: number): Vec3 {
  return suma(c.a, c.eje, profundidadMm);
}

/** Píxeles por mm de una cámara paralela de vtk.js: `parallelScale` es la mitad de la
 *  altura visible en unidades de mundo (mm), así que el lienzo entero mide 2 × escala.
 *  0 si aún no hay medida (lienzo sin altura o escala no válida). */
export function pxPorMm(parallelScale: number, altoPx: number): number {
  if (!(parallelScale > 0) || !(altoPx > 0)) return 0;
  return altoPx / (2 * parallelScale);
}

/** Más allá de la boca el deslizador de «Ver por el eje» llega 10 mm, para ver qué hay delante. */
const MARGEN_BOCA_MM = 10;

/** Profundidades a las que se puede poner el corte: de C (o A, sin acople) a la boca + margen. */
export function rangoProfundidad(c: CilindroPuerto): { min: number; max: number } {
  const largo = Math.hypot(c.fin[0] - c.a[0], c.fin[1] - c.a[1], c.fin[2] - c.a[2]);
  const dist = c.c ? Math.hypot(c.a[0] - c.c[0], c.a[1] - c.c[1], c.a[2] - c.c[2]) : 0;
  return { min: c.c ? -dist : 0, max: largo + MARGEN_BOCA_MM };
}

/** ¿Hay tubo a esa profundidad? Solo entre el inicio (C o A) y la boca B, con una
 *  tolerancia: el foco se redondea al vóxel, así que el corte que se ve cae hasta
 *  `toleranciaRedondeoMm` del que pidió el deslizador, también en sus topes (B y C). */
export function enTubo(c: CilindroPuerto, profundidadMm: number, toleranciaMm = 0): boolean {
  const { min, max } = rangoProfundidad(c);
  return profundidadMm >= min - toleranciaMm && profundidadMm <= max - MARGEN_BOCA_MM + toleranciaMm;
}

/** Lo máximo que el redondeo del foco al vóxel (`mmToVoxel`, medio vóxel por eje)
 *  mueve el corte a lo largo del eje: media diagonal del vóxel. */
export function toleranciaRedondeoMm(meta: VolumeMeta): number {
  return 0.5 * Math.hypot(meta.spacing[0], meta.spacing[1], meta.spacing[2]);
}

/** Por debajo de este coseno entre el eje y la normal del corte, la sección ya no es
 *  un círculo (con 0,995, 5,7° de inclinación, el eje menor pierde un 0,5 %). */
const COS_PERPENDICULAR = 0.995;

/** Dónde corta el eje al plano de un corte oblicuo: la profundidad desde A y el
 *  desplazamiento en mm, sobre los ejes de pantalla, respecto del origen del plano
 *  (que es el punto al que mira la cámara). `dx` crece hacia la derecha y `dy` hacia
 *  arriba; la derecha es `normal × arriba` porque la cámara mira a lo largo de la normal.
 *  null si el plano no es casi perpendicular al eje: no habría círculos que dibujar. */
export function ejeEnCorte(c: CilindroPuerto, origen: Vec3, normal: Vec3, arriba: Vec3):
  { profundidadMm: number; dx: number; dy: number } | null {
  const cos = c.eje[0] * normal[0] + c.eje[1] * normal[1] + c.eje[2] * normal[2];
  if (Math.abs(cos) < COS_PERPENDICULAR) return null;
  const d = sub(origen, c.a);
  const t = (d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2]) / cos;
  const p = puntoEnEje(c, t);
  const q = sub(p, origen);
  const derecha: Vec3 = [
    normal[1] * arriba[2] - normal[2] * arriba[1],
    normal[2] * arriba[0] - normal[0] * arriba[2],
    normal[0] * arriba[1] - normal[1] * arriba[0],
  ];
  return {
    profundidadMm: t,
    dx: q[0] * derecha[0] + q[1] * derecha[1] + q[2] * derecha[2],
    dy: q[0] * arriba[0] + q[1] * arriba[1] + q[2] * arriba[2],
  };
}

/** Dos vectores unitarios perpendiculares al eje, para barrer las generatrices. */
function baseDe(eje: Vec3): [Vec3, Vec3] {
  // Se parte del eje de coordenadas menos alineado con el del cilindro para no degenerar.
  const k = Math.abs(eje[0]) <= Math.abs(eje[1]) && Math.abs(eje[0]) <= Math.abs(eje[2]) ? 0 : Math.abs(eje[1]) <= Math.abs(eje[2]) ? 1 : 2;
  const e: Vec3 = [0, 0, 0]; e[k] = 1;
  const u0: Vec3 = [eje[1] * e[2] - eje[2] * e[1], eje[2] * e[0] - eje[0] * e[2], eje[0] * e[1] - eje[1] * e[0]];
  const n = Math.hypot(...u0);
  const u: Vec3 = [u0[0] / n, u0[1] / n, u0[2] / n];
  const v: Vec3 = [eje[1] * u[2] - eje[2] * u[1], eje[2] * u[0] - eje[0] * u[2], eje[0] * u[1] - eje[1] * u[0]];
  return [u, v];
}

/** Envolvente convexa (cadena monótona de Andrew) en las coordenadas (i, j), en sentido antihorario. */
function envolvente(pts: Vec3[], i: number, j: number): Vec3[] {
  const s = [...pts].sort((p, q) => p[i] - q[i] || p[j] - q[j]);
  const cruz = (o: Vec3, p: Vec3, q: Vec3) => (p[i] - o[i]) * (q[j] - o[j]) - (p[j] - o[j]) * (q[i] - o[i]);
  const mitad = (lista: Vec3[]) => {
    const h: Vec3[] = [];
    for (const p of lista) {
      while (h.length >= 2 && cruz(h[h.length - 2], h[h.length - 1], p) <= EPS) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  return [...mitad(s), ...mitad([...s].reverse())];
}

/** Polígono convexo (mm, puntos 3D sobre el plano del corte) en que el plano corta
 *  al cilindro; [] si no lo toca. El cilindro es el prisma de 48 caras inscrito. */
export function seccionPorCorte(c: CilindroPuerto, plane: Plane, index: number, meta: VolumeMeta): Vec3[] {
  const axis = PLANE_AXIS[plane];
  const h = index * meta.spacing[2 - axis];
  const [u, v] = baseDe(c.eje);
  const r = c.radioExteriorMm;
  const ini: Vec3[] = [], fin: Vec3[] = [];
  for (let k = 0; k < GENERATRICES; k++) {
    const t = (2 * Math.PI * k) / GENERATRICES;
    const off: Vec3 = [0, 0, 0];
    for (let m = 0; m < 3; m++) off[m] = r * (Math.cos(t) * u[m] + Math.sin(t) * v[m]);
    ini.push(suma(c.inicio, off, 1)); fin.push(suma(c.fin, off, 1));
  }
  const hits: Vec3[] = [];
  const corta = (p: Vec3, q: Vec3) => {
    const dp = p[axis] - h, dq = q[axis] - h;
    if (Math.abs(dp) < EPS) hits.push(p);
    if (Math.abs(dq) < EPS) hits.push(q);
    if ((dp < -EPS && dq > EPS) || (dp > EPS && dq < -EPS)) {
      const f = dp / (dp - dq);
      const pt = suma(p, sub(q, p), f);
      pt[axis] = h;
      hits.push(pt);
    }
  };
  for (let k = 0; k < GENERATRICES; k++) {
    const sig = (k + 1) % GENERATRICES;
    corta(ini[k], fin[k]);
    corta(ini[k], ini[sig]);
    corta(fin[k], fin[sig]);
  }
  if (hits.length < 3) return [];
  const [i, j] = ([0, 1, 2] as const).filter((k) => k !== axis);
  const poly = envolvente(hits, i, j);
  if (poly.length < 3) return [];
  for (const p of poly) p[axis] = h;
  return poly;
}

/** Formas en px de la celda: la sección con relleno translúcido y un círculo con
 *  rótulo por A, B y C cuando están a menos de medio vóxel del corte. */
export function formasDelPuerto(p: PuertoLocal, plane: Plane, index: number, meta: VolumeMeta, box: Box): Shape[] {
  const px = (m: Vec3) => {
    const { u, v } = mmToUv(plane, m, meta);
    return { x: box.left + u * box.w, y: box.top + v * box.h };
  };
  const out: Shape[] = [];
  const cil = cilindroDe(p);
  if (cil) {
    const poly = seccionPorCorte(cil, plane, index, meta);
    if (poly.length >= 3) out.push({ kind: "polygon", points: poly.map(px), color: PUERTO_HEX, fill: `${PUERTO_HEX}33`, closed: true });
  }
  const axis = PLANE_AXIS[plane];
  const paso = meta.spacing[2 - axis];
  const marcas: [string, Vec3 | null][] = [["A", p.a], ["B", p.b], ["C", cil?.c ?? null]];
  for (const [rotulo, pt] of marcas) {
    if (!pt || Math.abs(pt[axis] - index * paso) > 0.5 * paso) continue;
    const q = px(pt);
    out.push({ kind: "circle", x: q.x, y: q.y, r: MARCA_R, color: PUERTO_HEX });
    out.push({ kind: "text", x: q.x + TEXT_DX, y: q.y + TEXT_DY, text: rotulo, color: PUERTO_HEX });
  }
  return out;
}

/** Lo que se escribe en los campos del panel: acepta coma o punto decimal. */
export function aNumero(texto: string): number | null {
  const t = texto.trim().replace(",", ".");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** El giro como lo deja el servidor: una sola vuelta, en [0, 360). */
function unaVuelta(grados: number): number {
  if (!Number.isFinite(grados)) return 0;
  const g = grados % 360;
  // «+ 0» quita el signo a un −0: JSON lo escribe «0», pero así tampoco viaja.
  return (g < 0 ? g + 360 : g) + 0;
}

/** Lo que se MIDE: el cilindro. Dos puertos con lo mismo aquí dan la misma
 *  medida. Con el origen en hueso la distancia la pone el servidor, así que no
 *  cuenta. El modelo y el giro no entran: no cambian el cilindro. */
function loMedido(p: PuertoLocal): unknown[] {
  return [
    p.a, p.b, p.origenAcople, p.origenAcople === "manual" ? p.distanciaAcopleMm : null,
    p.diametroInteriorMm, p.paredMm,
  ];
}

/** Lo mismo, a partir del plan que devolvió el servidor. */
function loMedidoDelPlan(pl: PortPlanRequest): unknown[] {
  const manual = (pl.dock_source ?? "manual") === "manual";
  return [
    [pl.a.x, pl.a.y, pl.a.z], [pl.b.x, pl.b.y, pl.b.z], pl.dock_source ?? "manual",
    manual ? pl.dock_distance_mm ?? null : null, pl.inner_diameter_mm ?? 13.5, pl.wall_mm ?? 1,
  ];
}

/** Identifica lo que se manda al servidor: dos puertos con la misma clave dan el
 *  mismo plan. Es lo medido más el modelo y el giro, que se guardan con el plan
 *  aunque no cambien la medida. */
export function claveDe(p: PuertoLocal): string {
  return JSON.stringify([...loMedido(p), p.modeloId ?? null, unaVuelta(p.giroGrados)]);
}

/** La misma clave, a partir del plan que devolvió el servidor. Un plan de antes
 *  de que hubiera modelo y giro no los trae: es el genérico sin girar. */
function claveDePlan(pl: PortPlanRequest): string {
  return JSON.stringify([...loMedidoDelPlan(pl), pl.model_id ?? null, unaVuelta(pl.roll_deg ?? 0)]);
}

/** ¿El resultado que hay en el store es el de este puerto? Se compara con el plan
 *  que el servidor devolvió junto a él: un resultado de otro plan (o ya quitado
 *  porque cambió la malla) no se enseña como vigente, ni en el panel ni en el 3D.
 *  Solo mira lo que se mide: cambiar de modelo o girarlo no toca el cilindro, y
 *  las cifras que hay siguen siendo las suyas mientras ese cambio se guarda. */
export function calculadoPara(e: PortState | null, p: PuertoLocal): boolean {
  return !!e?.result && !!e.plan && JSON.stringify(loMedidoDelPlan(e.plan)) === JSON.stringify(loMedido(p));
}

/** ¿El plan que el servidor dijo tener es este puerto, con su modelo y su giro?
 *  Sin mirar si hay medida: guardarlo otra vez solo la rehace, no cambia nada
 *  de lo guardado. */
export function planGuardadoEs(e: PortState | null, p: PuertoLocal): boolean {
  return !!e?.plan && claveDePlan(e.plan) === claveDe(p);
}

/** El plan que guarda el servidor, de vuelta a lo que edita el panel. */
export function puertoDesdePlan(plan: PortPlanRequest): PuertoLocal {
  return {
    a: [plan.a.x, plan.a.y, plan.a.z], b: [plan.b.x, plan.b.y, plan.b.z],
    distanciaAcopleMm: plan.dock_distance_mm ?? null,
    origenAcople: plan.dock_source ?? "manual",
    diametroInteriorMm: plan.inner_diameter_mm ?? PUERTO_VACIO.diametroInteriorMm,
    paredMm: plan.wall_mm ?? PUERTO_VACIO.paredMm,
    modeloId: plan.model_id ?? null,
    giroGrados: unaVuelta(plan.roll_deg ?? 0),
  };
}
