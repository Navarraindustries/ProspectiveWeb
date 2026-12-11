/* Control de las arterias: qué recibe sangre y qué no según los clips puestos.

   Un grafo de puntos (el eje de cada arteria marcada, unidas en el cuello o
   donde una desemboca en otra) con cortes donde hay clip. La sangre entra por
   las arterias «que llegan»; lo que no se alcanza desde ninguna se queda sin
   ella. Es conectividad, no hidráulica: ni presiones ni caudales.

   Con `retorno`, las ramas cuyo riego se ha cortado pueden recibir sangre por
   su otro extremo (colaterales) y devolverla hacia el aneurisma: por eso a
   veces no basta con cerrar la arteria principal.

   Sin vtk ni React, para poder probarlo. */
import type { ArteriaControl } from "../api/types";

/** Cómo le llega la sangre a un punto. */
export type Riego = "directo" | "retorno" | "nada";

export interface Flujo {
  saco: Riego;
  /** Por arteria y punto, en el orden de `puntos`. */
  riego: Map<string, Riego[]>;
  /** mm que ha recorrido la sangre hasta cada punto (Infinity sin riego): da el sentido. */
  recorrido: Map<string, number[]>;
  recorridoSaco: number;
  /** Ramas que pierden el riego directo en todo su tramo de fuera del clip. */
  sinRiego: string[];
}

/** mm desde el primer punto de la arteria. */
export function arco(puntos: readonly (readonly number[])[]): number[] {
  const s = [0];
  for (let i = 1; i < puntos.length; i++) {
    const a = puntos[i - 1], b = puntos[i];
    s.push(s[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  return s;
}

const indiceEn = (s: readonly number[], mm: number) => {
  let k = 0;
  while (k < s.length - 1 && s[k] < mm) k++;
  return k;
};

interface Grafo { vecinos: { a: number; mm: number }[][]; desde: Map<string, number>; s: Map<string, number[]> }

/** El nodo 0 es el cuello; después, los puntos de cada arteria. `cortadas`: las que llevan clip cerrado. */
function grafo(arterias: readonly ArteriaControl[], cortadas: ReadonlySet<string>): Grafo {
  const vecinos: { a: number; mm: number }[][] = [[]];
  const desde = new Map<string, number>(), s = new Map<string, number[]>();
  const unir = (a: number, b: number, mm: number) => { vecinos[a].push({ a: b, mm }); vecinos[b].push({ a, mm }); };
  for (const art of arterias) {
    const base = vecinos.length, arc = arco(art.puntos);
    desde.set(art.id, base);
    s.set(art.id, arc);
    art.puntos.forEach(() => vecinos.push([]));
    for (let i = 1; i < art.puntos.length; i++) {
      const clip = cortadas.has(art.id) && arc[i - 1] < art.cierre_mm && arc[i] >= art.cierre_mm;
      if (!clip) unir(base + i - 1, base + i, arc[i] - arc[i - 1]);
    }
  }
  for (const art of arterias) {
    const base = desde.get(art.id)!;
    const otra = art.une_a === null ? undefined : desde.get(art.une_a);
    if (otra === undefined) unir(0, base, 0);
    else unir(otra + indiceEn(s.get(art.une_a!)!, art.une_mm), base, 0);
  }
  return { vecinos, desde, s };
}

/** mm desde el más cercano de `origenes`. Los grafos son de unos cientos de nodos. */
function distancias(g: Grafo, origenes: readonly number[]): number[] {
  const d = new Array<number>(g.vecinos.length).fill(Infinity), hecho = new Array<boolean>(d.length).fill(false);
  for (const o of origenes) d[o] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < d.length; i++) if (!hecho[i] && d[i] < Infinity && (u < 0 || d[i] < d[u])) u = i;
    if (u < 0) return d;
    hecho[u] = true;
    for (const v of g.vecinos[u]) if (d[u] + v.mm < d[v.a]) d[v.a] = d[u] + v.mm;
  }
}

/** Las que ya están trazadas: una recién marcada aún no tiene puntos. */
const trazadas = (arterias: readonly ArteriaControl[]) => arterias.filter((a) => a.puntos.length > 1);

export function calcularFlujo(todas: readonly ArteriaControl[], cerradas: ReadonlySet<string>, retorno: boolean): Flujo {
  const arterias = trazadas(todas);
  const g = grafo(arterias, cerradas);
  const punta = (a: ArteriaControl) => g.desde.get(a.id)! + a.puntos.length - 1;
  const directo = distancias(g, arterias.filter((a) => a.papel === "entrada").map(punta));
  const ramasCortadas = arterias.filter((a) => a.papel === "rama" && directo[punta(a)] === Infinity);
  const vuelta = distancias(g, retorno ? ramasCortadas.map(punta) : []);
  const de = (n: number): Riego => (directo[n] < Infinity ? "directo" : vuelta[n] < Infinity ? "retorno" : "nada");
  const mm = (n: number) => (directo[n] < Infinity ? directo[n] : vuelta[n]);
  const riego = new Map<string, Riego[]>(), recorrido = new Map<string, number[]>();
  for (const a of arterias) {
    const base = g.desde.get(a.id)!;
    riego.set(a.id, a.puntos.map((_, i) => de(base + i)));
    recorrido.set(a.id, a.puntos.map((_, i) => mm(base + i)));
  }
  return {
    saco: de(0), recorridoSaco: mm(0), riego, recorrido,
    sinRiego: ramasCortadas.map((a) => a.id),
  };
}

/** mm por dentro de los vasos desde el sitio del clip de `ids` hasta cada punto:
 *  cuánto tarda en llegar allí el cambio. Con los clips sin contar. */
export function distanciaAlClip(todas: readonly ArteriaControl[], ids: readonly string[]): { saco: number; puntos: Map<string, number[]> } {
  const arterias = trazadas(todas);
  const g = grafo(arterias, new Set());
  const origenes = arterias.filter((a) => ids.includes(a.id)).map((a) => g.desde.get(a.id)! + indiceEn(g.s.get(a.id)!, a.cierre_mm));
  const d = distancias(g, origenes);
  const puntos = new Map<string, number[]>();
  for (const a of arterias) {
    const base = g.desde.get(a.id)!;
    puntos.set(a.id, a.puntos.map((_, i) => d[base + i]));
  }
  return { saco: d[0], puntos };
}

/** El color de cada arteria: cálidos las que llegan, fríos las que salen. */
const ENTRADAS = ["#FF6B57", "#FFB454", "#FF8FB1", "#F2D14E"], RAMAS = ["#4FC3F7", "#3DDC97", "#7C9CFF", "#2DD4BF"];
export function coloresDeControl(arterias: readonly Pick<ArteriaControl, "id" | "papel">[]): Map<string, string> {
  const out = new Map<string, string>();
  let e = 0, r = 0;
  for (const a of arterias) out.set(a.id, a.papel === "entrada" ? ENTRADAS[e++ % ENTRADAS.length] : RAMAS[r++ % RAMAS.length]);
  return out;
}

/** Cómo se llama en pantalla: el nombre puesto, o lo que es. */
export function nombreDeArteria(a: Pick<ArteriaControl, "nombre" | "papel">, n: number): string {
  return a.nombre || `${a.papel === "entrada" ? "Entrada" : "Rama"} ${n}`;
}
