/* El puerto tubular como piezas de dibujo de la escena 3D: el cilindro
   translúcido, los puntos A, B y C con su rótulo, el punto de menor holgura y
   los aros del acople y de la boca. Puro (sin React ni vtk.js); Viewer lo pasa
   a MeshView. En los cortes se dibuja con `formasDelPuerto`. Con un modelo
   elegido, la malla de la pieza sustituye al cilindro (puertoModelo.ts). */
import type { PortState } from "../api/types";
import type { Vec3 } from "./geometry";
import type { MeshLabel, MeshLine, MeshMarker } from "./MeshView";
import { calculadoPara, cilindroDe, PUERTO_HEX, type PuertoLocal } from "./puerto";
import { hexToRgb01 } from "./planeColors";

const COLOR = hexToRgb01(PUERTO_HEX);
// Translúcido: si no, el tubo tapa la malla que hay dentro. Algo más que el
// corredor (CORRIDOR_OPACITY): sobre una angio-TC, con hueso y vasos detrás, casi no se veía.
// Lo que lo delimita son los aros de los extremos, que sí son opacos.
export const OPACIDAD_PUERTO = 0.3;
// Dentro de la vista por el tubo es al revés: la cámara va por dentro y con la
// pared translúcida se veía a través de ella todo lo de fuera, teñido de lima,
// sin poder decir qué estaba dentro de la luz del tubo. Casi opaca, solo se lee
// lo de dentro y lo que hay pasada la boca.
export const OPACIDAD_PARED_EN_TUBO = 0.85;
const LADOS_ARO = 48;
/** El punto de menor holgura es una medida, no un punto del plan: con el color de
 *  A, B y C se confundía con ellos. Blanco, como el punto medido de la bifurcación;
 *  no rojo, porque no es una alerta. */
export const HOLGURA_RGB: [number, number, number] = [1, 1, 1];

export interface EscenaPuerto {
  lines: MeshLine[];
  markers: MeshMarker[];
  /** «A», «B» y «C» junto a su marcador, como en los cortes: tres bolas del mismo
   *  color no decían cuál era la entrada y cuál la boca. */
  labels: MeshLabel[];
  /** Aro en el extremo de fuera del cilindro: el acople (C). Sin acople no hay. */
  contornoAcople: Vec3[] | null;
  /** Aro en la boca distal (B): con él el cilindro se lee como un tubo con dos
   *  extremos y no como una mancha translúcida. */
  contornoBoca: Vec3[] | null;
}

const SIN_ESCENA: EscenaPuerto = { lines: [], markers: [], labels: [], contornoAcople: null, contornoBoca: null };

function aro(centro: Vec3, u: Vec3, v: Vec3, radio: number): Vec3[] {
  return Array.from({ length: LADOS_ARO }, (_, k) => {
    const t = (2 * Math.PI * k) / LADOS_ARO;
    const co = radio * Math.cos(t), si = radio * Math.sin(t);
    return [centro[0] + co * u[0] + si * v[0], centro[1] + co * u[1] + si * v[1], centro[2] + co * u[2] + si * v[2]] as Vec3;
  });
}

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

/** El cilindro tal como se pinta dentro de la vista por el tubo: la pared casi
 *  opaca y sin tapas (la de la boca sería un velo lima sobre lo que se mira). */
export function cilindroPorElTubo(lines: MeshLine[]): MeshLine[] {
  return lines.map((l) => ({ ...l, opacity: OPACIDAD_PARED_EN_TUBO, tapas: false }));
}

/** El cilindro que toca pintar: dentro de la vista por el tubo, su túnel (también
 *  con un modelo elegido: la pieza real taparía la vista y ahí no se pinta);
 *  fuera, el translúcido de siempre, salvo que la pieza del modelo esté a la
 *  vista en su lugar (`piezaALaVista`, en puertoModelo: en la foto del informe
 *  no lo está). Las letras, los aros y la holgura no cambian. */
export function cilindroEnEscena(lines: MeshLine[], porElTubo: boolean, conPieza: boolean): MeshLine[] {
  if (porElTubo) return cilindroPorElTubo(lines);
  return conPieza ? [] : lines;
}

export function escenaDelPuerto(p: PuertoLocal, estado: PortState | null): EscenaPuerto {
  const cil = cilindroDe(p);
  if (!cil) return SIN_ESCENA;
  const markers: MeshMarker[] = [{ pos: cil.a, color: COLOR }, { pos: p.b!, color: COLOR }];
  const labels: MeshLabel[] = [{ pos: cil.a, text: "A", color: PUERTO_HEX }, { pos: p.b!, text: "B", color: PUERTO_HEX }];
  if (cil.c) {
    markers.push({ pos: cil.c, color: COLOR });
    labels.push({ pos: cil.c, text: "C", color: PUERTO_HEX });
  }
  // Solo si el resultado es el del plan que se ve: el de otro plan señala otro sitio.
  const r = calculadoPara(estado, p) ? estado!.result : null;
  if (r?.vessels_evaluated && r.clearance_point) {
    markers.push({ pos: [r.clearance_point.x, r.clearance_point.y, r.clearance_point.z], color: HOLGURA_RGB });
  }
  const [u, v] = baseDe(cil.eje);
  return {
    lines: [{ a: cil.inicio, b: cil.fin, color: COLOR, radiusMm: cil.radioExteriorMm, opacity: OPACIDAD_PUERTO, beads: false }],
    markers,
    labels,
    contornoAcople: cil.c ? aro(cil.c, u, v, cil.radioExteriorMm) : null,
    contornoBoca: aro(cil.fin, u, v, cil.radioExteriorMm),
  };
}
