/* El puerto tubular como piezas de dibujo de la escena 3D: el cilindro
   translúcido, los puntos A, B y C, el punto de menor holgura y el contorno del
   acople. Puro (sin React ni vtk.js); Viewer lo pasa a MeshView. En los cortes
   se dibuja con `formasDelPuerto`. */
import type { PortState } from "../api/types";
import type { Vec3 } from "./geometry";
import type { MeshLine, MeshMarker } from "./MeshView";
import { calculadoPara, cilindroDe, PUERTO_HEX, type PuertoLocal } from "./puerto";
import { hexToRgb01 } from "./planeColors";

const COLOR = hexToRgb01(PUERTO_HEX);
// Translúcido como el corredor: si no, el tubo tapa la malla que hay dentro.
const OPACIDAD = 0.22;
const LADOS_ACOPLE = 48;
/** El punto de menor holgura es una medida, no un punto del plan: con el color de
 *  A, B y C se confundía con ellos. Blanco, como el punto medido de la bifurcación;
 *  no rojo, porque no es una alerta. */
export const HOLGURA_RGB: [number, number, number] = [1, 1, 1];

export interface EscenaPuerto { lines: MeshLine[]; markers: MeshMarker[]; contornoAcople: Vec3[] | null }

const SIN_ESCENA: EscenaPuerto = { lines: [], markers: [], contornoAcople: null };

/** Dos vectores unitarios perpendiculares al eje (Gram-Schmidt desde el eje de coordenadas menos alineado). */
function baseDe(eje: Vec3): [Vec3, Vec3] {
  const k = Math.abs(eje[0]) <= Math.abs(eje[1]) && Math.abs(eje[0]) <= Math.abs(eje[2]) ? 0 : Math.abs(eje[1]) <= Math.abs(eje[2]) ? 1 : 2;
  const dot = eje[k];
  const u0: Vec3 = [-dot * eje[0], -dot * eje[1], -dot * eje[2]];
  u0[k] += 1;
  const n = Math.hypot(...u0);
  const u: Vec3 = [u0[0] / n, u0[1] / n, u0[2] / n];
  const v: Vec3 = [eje[1] * u[2] - eje[2] * u[1], eje[2] * u[0] - eje[0] * u[2], eje[0] * u[1] - eje[1] * u[0]];
  return [u, v];
}

export function escenaDelPuerto(p: PuertoLocal, estado: PortState | null): EscenaPuerto {
  const cil = cilindroDe(p);
  if (!cil) return SIN_ESCENA;
  const markers: MeshMarker[] = [{ pos: cil.a, color: COLOR }, { pos: p.b!, color: COLOR }];
  if (cil.c) markers.push({ pos: cil.c, color: COLOR });
  // Solo si el resultado es el del plan que se ve: el de otro plan señala otro sitio.
  const r = calculadoPara(estado, p) ? estado!.result : null;
  if (r?.vessels_evaluated && r.clearance_point) {
    markers.push({ pos: [r.clearance_point.x, r.clearance_point.y, r.clearance_point.z], color: HOLGURA_RGB });
  }
  let contornoAcople: Vec3[] | null = null;
  if (cil.c) {
    const [u, v] = baseDe(cil.eje);
    const c = cil.c;
    contornoAcople = Array.from({ length: LADOS_ACOPLE }, (_, k) => {
      const t = (2 * Math.PI * k) / LADOS_ACOPLE;
      const co = cil.radioExteriorMm * Math.cos(t), si = cil.radioExteriorMm * Math.sin(t);
      return [c[0] + co * u[0] + si * v[0], c[1] + co * u[1] + si * v[1], c[2] + co * u[2] + si * v[2]] as Vec3;
    });
  }
  return {
    lines: [{ a: cil.inicio, b: cil.fin, color: COLOR, radiusMm: cil.radioExteriorMm, opacity: OPACIDAD, beads: false }],
    markers,
    contornoAcople,
  };
}
