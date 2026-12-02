/* Geometría del puerto tubular en el navegador: el cilindro a partir de los
   puntos marcados, su sección por cada corte y las formas que se dibujan encima.
   Puro (sin React ni vtk.js): lo pintan los visores y lo prueba vitest. */
import type { PortPlanRequest, VolumeMeta } from "../api/types";
import type { Box, Shape } from "./annotationOverlay";
import type { Plane, Vec3 } from "./geometry";
import { mmToUv, PLANE_AXIS } from "./sliceCoords";

export interface PuertoLocal {
  a: Vec3 | null; b: Vec3 | null
  distanciaAcopleMm: number | null; origenAcople: "manual" | "hueso"
  diametroInteriorMm: number; paredMm: number
}

export const PUERTO_VACIO: PuertoLocal = {
  a: null, b: null, distanciaAcopleMm: null, origenAcople: "hueso", diametroInteriorMm: 13.5, paredMm: 1,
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
// El azul claro del corredor quirúrgico (TRAJ_LINE_COLOR en Viewer): ningún tipo de
// anotación lo usa, así que el puerto no se confunde con ellas; el relleno va al 20 %.
export const PUERTO_HEX = "#8cd9ff";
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

/** El plan que guarda el servidor, de vuelta a lo que edita el panel. */
export function puertoDesdePlan(plan: PortPlanRequest): PuertoLocal {
  return {
    a: [plan.a.x, plan.a.y, plan.a.z], b: [plan.b.x, plan.b.y, plan.b.z],
    distanciaAcopleMm: plan.dock_distance_mm ?? null,
    origenAcople: plan.dock_source ?? "manual",
    diametroInteriorMm: plan.inner_diameter_mm ?? PUERTO_VACIO.diametroInteriorMm,
    paredMm: plan.wall_mm ?? PUERTO_VACIO.paredMm,
  };
}
