/* «Ver la detección»: el guion de la película, puro. Tres partes:
   1 · barrido: el árbol a oscuras y una franja de luz que baja de la cabeza a
       los pies; lo que señala la IA se enciende al pasar;
   2 · dos miradas: entra el detector geométrico y lo que ven los dos se pone verde;
   3 · visita: la cámara va a cada sitio (sin fin, la lleva quien mira).
   Sin sitios de la IA, la 1 enciende los geométricos y se salta la 2.

   Aquí, qué sitios hay y cómo está cada uno en cada instante; quién lo pinta,
   en escenaDeteccion.ts, y quién lleva el reloj, en motorDeteccion.ts. */
import type { AneurysmCandidate, IaCandidato } from "../api/types";
import { isManual } from "../components/planning/detectCopy";
import { coincidentesIa, sitiosSoloIa } from "../components/planning/iaSitios";
import { CANDIDATE_HEX, COINCIDE_HEX, IA_HEX, candidateLabel } from "./candidateOverlay";
import type { Vec3 } from "./geometry";
import { lesionFrameRadiusMm } from "./lesionFrame";
import { hexToRgb01 } from "./planeColors";

export type Rgb = [number, number, number];
type Quien = "ambos" | "ia" | "geo";

/** Lo que tarda la franja en recorrer el árbol. */
export const BARRIDO_MS = 5600;
/** El árbol entero otra vez a la vista, antes de seguir: que se apague la última onda. */
const RESPIRO_MS = 900;
/** El vuelo a cada sitio de la visita. */
export const VUELO_MS = 1500;
/** Lo que tarda una zona en encenderse. */
const ENCENDER_MS = 400;
/** Lo que tarda la onda en abrirse y apagarse. */
const ONDA_MS = 1500;
/** Lo que tarda una zona en cambiar de color. */
const COLOR_MS = 350;
/** Luz del árbol por donde aún no ha pasado la franja. */
export const ARBOL_A_OSCURAS = 0.28;
/** El árbol y los demás sitios, mientras se visita uno. */
const ARBOL_EN_VISITA = 0.5;
const OTROS_EN_VISITA = 0.25;
/** Menos radio dejaría el sitio sin vasos alrededor que digan dónde está. */
const RADIO_VISITA_MM = 16;

export interface SitioDeteccion {
  clave: string;
  /** Su zona en la escena (la capa con nombre de candidateOverlay); null si no tiene malla. */
  capa: string | null;
  rotulo: string;
  p: Vec3;
  radioMm: number;
  tipo: Quien;
  /** Su puesto en la lista de candidatos; null si solo lo ve la IA. */
  indice: number | null;
}

/** Los sitios, en el orden de la visita. */
export interface Guion { conIa: boolean; sitios: SitioDeteccion[] }

const COLOR: Record<Quien, Rgb> = { ambos: hexToRgb01(COINCIDE_HEX), ia: hexToRgb01(IA_HEX), geo: hexToRgb01(CANDIDATE_HEX) };
/** El color de cada sitio, como lo escriben los rótulos y la barra. */
export const HEX: Record<Quien, string> = { ambos: COINCIDE_HEX, ia: IA_HEX, geo: CANDIDATE_HEX };

const punto = (c: { center_mm: { x: number; y: number; z: number } }): Vec3 => [c.center_mm.x, c.center_mm.y, c.center_mm.z];

export function guionDeteccion(candidatos: readonly AneurysmCandidate[], ia: readonly IaCandidato[]): Guion {
  const coinciden = coincidentesIa(ia, candidatos);
  // Los marcados a mano no los señaló ningún detector.
  const geo = candidatos.flatMap((c, indice): SitioDeteccion[] => (isManual(c) ? [] : [{
    clave: `cand:${c.id}`, capa: c.dome_mesh_url ? `cand:${c.id}` : null, rotulo: candidateLabel(c, indice, false), p: punto(c),
    radioMm: Math.max(RADIO_VISITA_MM, lesionFrameRadiusMm(c.max_diameter_mm)), tipo: coinciden.has(c.id) ? "ambos" : "geo", indice,
  }]));
  const soloIa = sitiosSoloIa(ia, candidatos).map(({ c, n }): SitioDeteccion => ({
    clave: `ia:${c.id}`, capa: c.mesh_url ? `ia:${c.id}` : null, rotulo: `IA ${n}`, p: punto(c),
    radioMm: RADIO_VISITA_MM, tipo: "ia", indice: null,
  }));
  return {
    conIa: ia.length > 0,
    sitios: [...geo.filter((s) => s.tipo === "ambos"), ...soloIa, ...geo.filter((s) => s.tipo === "geo")],
  };
}

const cuantos = (g: Guion, q: Quien) => g.sitios.filter((s) => s.tipo === q).length;

export function cuentaTexto(g: Guion): string {
  const n = cuantos(g, "ambos");
  return `${n} ${n === 1 ? "coincide" : "coinciden"} · ${cuantos(g, "geo")} solo geometría · ${cuantos(g, "ia")} solo IA`;
}

export function quienTexto(q: Quien): string {
  return q === "ambos" ? "IA y geometría coinciden" : q === "geo" ? "Solo la geometría" : "Solo la IA";
}

const sat = (x: number) => Math.min(1, Math.max(0, x));
const suave = (x: number) => { const k = sat(x); return k * k * (3 - 2 * k); };
const salida = (x: number) => 1 - Math.pow(1 - sat(x), 3);
// Al llegar, exacto: que el color final sea el de la paleta y no su redondeo.
const mezcla = (a: number, b: number, k: number) => (k >= 1 ? b : a + (b - a) * k);
const mezclaRgb = (a: Rgb, b: Rgb, k: number): Rgb => [mezcla(a[0], b[0], k), mezcla(a[1], b[1], k), mezcla(a[2], b[2], k)];

/** Lo que recorre la franja, sobre el eje que va de la cabeza a los pies (`tramoBarrido`). */
export interface Tramo { desde: number; hasta: number; franja: number }

/** Dónde va el frente a los `t` ms: entra por encima del árbol y sale por debajo. */
export function frenteEn(t: number, tr: Tramo): number {
  return mezcla(tr.desde - tr.franja, tr.hasta + tr.franja, suave(t / BARRIDO_MS));
}

/** Cuándo pasa el frente por `d`. La curva solo avanza: basta con partir por la mitad. */
function cuandoPasa(d: number, tr: Tramo): number {
  if (d <= frenteEn(0, tr)) return 0;
  if (d >= frenteEn(BARRIDO_MS, tr)) return BARRIDO_MS;
  let a = 0, b = BARRIDO_MS;
  for (let i = 0; i < 24; i++) { const m = (a + b) / 2; if (frenteEn(m, tr) < d) a = m; else b = m; }
  return b;
}

/** Los instantes de la película (ms desde que empieza); por sitio, null = nunca. */
export interface Cronologia {
  tramo: Tramo;
  /** Cuándo lo enciende la franja. */
  enciende: (number | null)[];
  finBarrido: number;
  /** Cuándo lo pone (o lo repinta) en ámbar el detector geométrico. */
  geometria: (number | null)[];
  /** Cuándo empiezan a ponerse verdes los que coinciden, y cuándo cada uno. */
  verde: number;
  coincide: (number | null)[];
  cuenta: number;
  /** Aquí empieza la visita. */
  fin: number;
}

/** `sobreElEje`: cada sitio, proyectado sobre el eje del barrido. */
export function cronologia(g: Guion, tramo: Tramo, sobreElEje: readonly number[]): Cronologia {
  const finBarrido = BARRIDO_MS + RESPIRO_MS;
  const enciende = g.sitios.map((s, i) => (g.conIa && s.tipo === "geo" ? null : cuandoPasa(sobreElEje[i], tramo)));
  const nunca = g.sitios.map(() => null);
  // Por su puesto, que no es el orden de la visita.
  const orden = g.sitios.flatMap((s, i) => (s.indice === null ? [] : [{ i, indice: s.indice }])).sort((a, b) => a.indice - b.indice);
  if (!g.conIa || orden.length === 0) {
    return { tramo, enciende, finBarrido, geometria: nunca, verde: finBarrido, coincide: nunca, cuenta: finBarrido, fin: finBarrido };
  }
  const nOk = cuantos(g, "ambos");
  const escalon = Math.min(260, 1500 / orden.length), escalonOk = Math.min(500, 2000 / Math.max(1, nOk));
  const geometria: (number | null)[] = [...nunca], coincide: (number | null)[] = [...nunca];
  orden.forEach(({ i }, j) => { geometria[i] = finBarrido + 200 + j * escalon; });
  const verde = finBarrido + Math.max(2100, 200 + (orden.length - 1) * escalon + ENCENDER_MS + 300);
  orden.filter(({ i }) => g.sitios[i].tipo === "ambos").forEach(({ i }, j) => { coincide[i] = verde + j * escalonOk; });
  const cuenta = verde + Math.max(0, nOk - 1) * escalonOk + 800;
  return { tramo, enciende, finBarrido, geometria, verde, coincide, cuenta, fin: cuenta + 1900 };
}

/** Cómo se ve un sitio: su zona, su rótulo y, mientras dura, su onda (0–1). */
export interface ZonaEnCuadro { color: Rgb; opacidad: number; rotulo: number; onda: number | null }
export interface Fotograma {
  /** El frente de la franja; null: no hay franja, el árbol se ve entero. */
  frente: number | null;
  /** Cuánto se ve el árbol, sobre lo suyo. */
  arbol: number;
  /** En el orden de `Guion.sitios`. */
  zonas: ZonaEnCuadro[];
}
/** Lo que dice el HUD. `sitio`: cuál se visita. */
export interface EstadoHudDeteccion { fase: "barrido" | "dos" | "visita"; titulo: string | null; cuenta: string | null; sitio: number }

/** La película a los `t` ms; null cuando ya toca la visita. */
export function fotograma(g: Guion, c: Cronologia, t: number): { f: Fotograma; hud: EstadoHudDeteccion } | null {
  if (t >= c.fin) return null;
  const onda = (t0: number) => (t >= t0 && t < t0 + ONDA_MS ? (t - t0) / ONDA_MS : null);
  const zonas = g.sitios.map((s, i): ZonaEnCuadro => {
    const te = c.enciende[i], tg = c.geometria[i], tc = c.coincide[i];
    const entra = te ?? tg;
    if (entra === null || t < entra) return { color: g.conIa && s.tipo !== "geo" ? COLOR.ia : COLOR.geo, opacidad: 0, rotulo: 0, onda: null };
    let color = te !== null && g.conIa ? COLOR.ia : COLOR.geo;
    if (tg !== null && t >= tg) color = mezclaRgb(color, COLOR.geo, suave((t - tg) / COLOR_MS));
    if (tc !== null && t >= tc) color = mezclaRgb(color, COLOR.ambos, suave((t - tc) / COLOR_MS));
    const k = salida((t - entra) / ENCENDER_MS);
    // La onda es de lo que se encuentra: al encenderlo la franja y al coincidir.
    const o = tc !== null && t >= tc ? onda(tc) : te !== null ? onda(te) : null;
    return { color, opacidad: k, rotulo: k, onda: o };
  });
  if (t < c.finBarrido) {
    const frente = t < BARRIDO_MS ? frenteEn(t, c.tramo) : null;
    return {
      f: { frente, arbol: 1, zonas },
      hud: { fase: "barrido", titulo: g.conIa ? "La IA recorre la cabeza corte a corte" : "Recorriendo el árbol vascular", cuenta: null, sitio: 0 },
    };
  }
  const titulo = t < c.verde ? "El detector geométrico, por su cuenta"
    : cuantos(g, "ambos") > 0 ? "Dos miradas, los mismos sitios" : "Dos miradas distintas";
  return { f: { frente: null, arbol: 1, zonas }, hud: { fase: "dos", titulo, cuenta: t >= c.cuenta ? cuentaTexto(g) : null, sitio: 0 } };
}

/** El sitio `i` a los `dt` ms de ir a él, saliendo de lo que se veía (`desde`). */
export function fotogramaVisita(g: Guion, desde: Fotograma, i: number, dt: number): Fotograma {
  const k = suave(dt / VUELO_MS);
  const t = dt - VUELO_MS + 100;
  return {
    frente: null,
    // Al saltarse el barrido, el árbol venía a oscuras: no se enciende para atenuarse.
    arbol: mezcla(desde.frente === null ? desde.arbol : ARBOL_A_OSCURAS, ARBOL_EN_VISITA, k),
    zonas: g.sitios.map((s, j): ZonaEnCuadro => {
      const z = desde.zonas[j];
      return {
        color: mezclaRgb(z.color, COLOR[s.tipo], k),
        opacidad: mezcla(z.opacidad, j === i ? 1 : OTROS_EN_VISITA, k),
        rotulo: mezcla(z.rotulo, j === i ? 1 : 0, k),
        onda: j === i && t >= 0 && t < ONDA_MS ? t / ONDA_MS : null,
      };
    }),
  };
}
/** Pasado esto, en la visita ya solo gira la cámara. */
export const VISITA_QUIETA_MS = VUELO_MS + ONDA_MS + 100;
