/* El guion del vídeo del caso: qué escenas lleva, en qué orden, cuánto duran
   y qué dice el rótulo de cada una. Función pura; el director consume el
   resultado. Nada del paciente: solo lo que viene en `CasoVideo`. */
import type { DeviceStrategy } from "../api/types";
import { ETIQUETA_CUELLO, ETIQUETA_DIAMETRO, type CifraClave } from "./presentation";
import { APERTURA_STENT_MS, VIAJE_STENT_MS } from "./videoColocacion";

export const DURACION_MS = { arbol: 6000, lesion: 8000, abordaje: 5000, resumen: 4000, quieto: 1000, vuelo: 1000 } as const;
export const TOPE_MS = 75000;
export const MAX_CLIPS = 4;
/** Lo que dura la animación de cada familia; la de los clips la calcula quien llama.
 *  La del stent: su viaje y su apertura (videoColocacion.ts). */
export const DURACION_COLOCACION_MS = { stent: VIAJE_STENT_MS + APERTURA_STENT_MS, coils: 4000, web: 3000 } as const;

const MIN_GIRO_MS = 1000;
const CAUTELA = "Distancias estimadas sobre imagen previa a la cirugía";

export interface DispositivoVideo {
  tipo: "clip" | "stent" | "coils" | "web";
  label: string;
  /** true en la familia de la estrategia, false en una alternativa, null sin estrategia. */
  enPlan: boolean | null;
  idsCapas: string[];
  /** Largo de la animación (sin el segundo quieto). */
  duracionMs: number;
  atraviesaVaso: boolean;
  ilustrativo: boolean;
  /** Sin pieza que enseñar en 3D: no tiene escena, solo se lista. El WEB
   *  elegido sin plano del cuello lo lleva (y el resumen lo dice), y el clip
   *  cuya animación no se pudo pedir (la malla cocida no entra en el vídeo). */
  sinColocar?: boolean;
  /** Lo que el resumen añade entre paréntesis. El WEB sin colocar, si no se
   *  da, dice «sin plano del cuello». */
  nota?: string;
  /** Solo en clips: lo que la ficha del resumen neutro enseña. Si faltan, se
   *  parten de `label` (`partirNombreClip`). */
  modelo?: string;
  forma?: string;
  medidaMm?: number;
}

export interface CasoVideo {
  lesion: { sitio: string | null; cifras: CifraClave[] } | null;
  hayAbordaje: boolean;
  cuelloMedido: boolean;
  estrategia: DeviceStrategy | null;
  dispositivos: DispositivoVideo[];
}

/** Un clip de la ficha lateral del resumen del vídeo Navarro. */
export interface ClipFicha { modelo: string; forma?: string; medidaMm?: number }

/** La ficha lateral del resumen neutro: ceja y un bloque por clip. */
export interface FichaResumen { ceja: string; clips: ClipFicha[] }

/** Parte «NAVARRO™ T3 Angulado 30° 10,0 mm» en modelo (las dos primeras
 *  palabras), forma (lo que queda) y medida (el número final antes de «mm»,
 *  con coma o punto). Sin medida, el nombre entero es el modelo. */
export function partirNombreClip(nombre: string): ClipFicha {
  const limpio = nombre.trim();
  const m = /^(.*?)\s+(\d+(?:[.,]\d+)?)\s*mm$/i.exec(limpio);
  if (!m) return { modelo: limpio };
  const palabras = m[1].split(/\s+/).filter(Boolean);
  const modelo = palabras.slice(0, 2).join(" ");
  const forma = palabras.slice(2).join(" ");
  return { modelo, ...(forma ? { forma } : {}), medidaMm: parseFloat(m[2].replace(",", ".")) };
}

export interface RotuloVideo {
  ceja: string;
  titulo: string;
  cifras: CifraClave[];
  aviso?: { texto: string; tono: "rojo" };
  esquina?: string;
  lineas?: string[];
  /** Resumen neutro (vídeo Navarro): la ficha lateral en lugar de `lineas`. */
  ficha?: FichaResumen;
  pie?: string;
}

export interface EscenaVideo {
  id: "arbol" | "lesion" | "abordaje" | "colocacion" | "resumen";
  inicioMs: number;
  duracionMs: number;
  /** Índice en `caso.dispositivos` (el arreglo de entrada, no el orden del guion). */
  dispositivo?: number;
  rotulo: RotuloVideo;
}

const NOMBRE_ESTRATEGIA: Record<DeviceStrategy, string> = {
  clips: "Clips",
  coils: "Coils",
  stent: "Stent recto",
  stent_cl: "Stent sobre la línea central",
  web: "WEB",
};

/** `neutro`: el vídeo Navarro no habla de estrategia ni de alternativas. */
const cejaDe = (d: DispositivoVideo, neutro = false): string =>
  neutro ? "VÍDEO DEL CASO" : d.enPlan === true ? "EN EL PLAN" : d.enPlan === false ? "ALTERNATIVA EVALUADA" : "EVALUADO";

const soloMedidas = (cifras: CifraClave[], cuelloMedido: boolean): CifraClave[] =>
  cuelloMedido ? cifras : cifras.filter((c) => c.etiqueta === ETIQUETA_DIAMETRO);

/** El plan primero; dentro de cada grupo, el orden de entrada. */
function ordenar(ds: DispositivoVideo[], neutro = false): { d: DispositivoVideo; idx: number }[] {
  const con = ds.map((d, idx) => ({ d, idx }));
  if (neutro) return con;
  return [...con.filter((x) => x.d.enPlan === true), ...con.filter((x) => x.d.enPlan !== true)];
}

/** Los nombres iguales, juntos y con cuántos van, en el orden en que aparecen:
 *  «Coil A ×2 + Coil B». Con muchos coils el rótulo y el resumen no cabían. */
export function agruparNombres(nombres: string[]): string {
  return contarIguales(nombres).map(([n, k]) => (k > 1 ? `${n} ×${k}` : n)).join(" + ");
}

function contarIguales(nombres: string[]): [string, number][] {
  const cuenta = new Map<string, number>();
  for (const n of nombres) cuenta.set(n, (cuenta.get(n) ?? 0) + 1);
  return [...cuenta];
}

function lineasResumen(caso: CasoVideo, ds: DispositivoVideo[]): string[] {
  const nombre = (d: DispositivoVideo) => {
    const nota = d.nota ?? (d.sinColocar && d.tipo === "web" ? "sin plano del cuello" : undefined);
    return `${d.label}${nota ? ` (${nota})` : ""}`;
  };
  // Dos clips iguales son una línea «×2», como los coils de una misma talla.
  const lista = (g: DispositivoVideo[]) => contarIguales(g.map(nombre)).map(([n, k]) => `· ${n}${k > 1 ? ` ×${k}` : ""}`);
  const out: string[] = [
    `Estrategia: ${caso.estrategia ? NOMBRE_ESTRATEGIA[caso.estrategia] : "sin estrategia marcada"}`,
  ];
  const plan = ds.filter((d) => d.enPlan === true);
  const otros = ds.filter((d) => d.enPlan !== true);
  if (ds.length === 0 || (caso.estrategia && plan.length === 0)) out.push("Sin dispositivo en el plan");
  if (plan.length) out.push("En el plan", ...lista(plan));
  if (otros.length) out.push(caso.estrategia ? "Alternativas evaluadas" : "Evaluados", ...lista(otros));
  return out;
}

function fichaResumen(ds: DispositivoVideo[]): FichaResumen {
  const clips = ds.map((d): ClipFicha => {
    const p = partirNombreClip(d.label);
    const forma = d.forma ?? p.forma, medidaMm = d.medidaMm ?? p.medidaMm;
    return { modelo: d.modelo ?? p.modelo, ...(forma ? { forma } : {}), ...(medidaMm !== undefined ? { medidaMm } : {}) };
  });
  return { ceja: clips.length > 1 ? "CLIPS COLOCADOS" : "CLIP COLOCADO", clips };
}

export function guionDelVideo(caso: CasoVideo, opciones?: { neutro?: boolean }): EscenaVideo[] {
  const neutro = opciones?.neutro ?? false;
  const ordenados = ordenar(caso.dispositivos, neutro);
  let clips = 0;
  const conEscena: { d: DispositivoVideo; idx: number }[] = [];
  ordenados.forEach(({ d, idx }) => {
    if (d.sinColocar) return;
    if (d.tipo === "clip" && ++clips > MAX_CLIPS) return;
    conEscena.push({ d, idx });
  });

  type Borrador = Omit<EscenaVideo, "inicioMs"> & { giro: boolean };
  const bs: Borrador[] = [
    { id: "arbol", duracionMs: DURACION_MS.arbol, giro: true, rotulo: { ceja: "VÍDEO DEL CASO", titulo: "Árbol vascular", cifras: [] } },
  ];
  if (caso.lesion) {
    bs.push({
      id: "lesion", duracionMs: DURACION_MS.lesion, giro: true,
      rotulo: { ceja: "VÍDEO DEL CASO", titulo: caso.lesion.sitio ?? "Lesión", cifras: soloMedidas(caso.lesion.cifras, caso.cuelloMedido) },
    });
  }
  if (caso.hayAbordaje) {
    bs.push({
      id: "abordaje", duracionMs: DURACION_MS.abordaje, giro: true,
      rotulo: { ceja: "VÍDEO DEL CASO", titulo: "Abordaje · mirando por el corredor hacia la diana", cifras: [] },
    });
  }
  for (const { d, idx } of conEscena) {
    const rotulo: RotuloVideo = { ceja: cejaDe(d, neutro), titulo: d.label, cifras: [] };
    if (d.atraviesaVaso) rotulo.aviso = { texto: "Atraviesa un vaso", tono: "rojo" };
    if (d.ilustrativo) rotulo.esquina = "ILUSTRATIVO";
    bs.push({ id: "colocacion", dispositivo: idx, duracionMs: d.duracionMs + DURACION_MS.quieto, giro: false, rotulo });
  }
  const resumenCifras = caso.lesion ? soloMedidas(caso.lesion.cifras, caso.cuelloMedido).filter((c) => c.etiqueta === ETIQUETA_DIAMETRO || c.etiqueta === ETIQUETA_CUELLO) : [];
  bs.push({
    id: "resumen", duracionMs: DURACION_MS.resumen, giro: false,
    rotulo: {
      ceja: "VÍDEO DEL CASO", titulo: "Resumen", cifras: resumenCifras,
      // El vídeo Navarro enseña la ficha lateral; el del caso, las líneas de siempre.
      ...(neutro
        ? (ordenados.length ? { ficha: fichaResumen(ordenados.map((x) => x.d)) } : { lineas: ["Clips colocados"] })
        : { lineas: lineasResumen(caso, ordenados.map((x) => x.d)) }),
      pie: CAUTELA,
    },
  });

  // Tope: se acortan las escenas de giro (repartido, con un mínimo), nunca las de colocación.
  const total = () => bs.reduce((s, b) => s + b.duracionMs, 0) + DURACION_MS.vuelo * (bs.length - 1);
  const exceso = total() - TOPE_MS;
  if (exceso > 0) {
    // Reparto proporcional con mínimo: lo que un mínimo no deja bajar se
    // reparte entre las demás hasta que todo cabe (o todas están al mínimo).
    let libres = bs.filter((b) => b.giro);
    let objetivo = libres.reduce((s, b) => s + b.duracionMs, 0) - exceso;
    for (;;) {
      const base = libres.reduce((s, b) => s + b.duracionMs, 0);
      const fijas = libres.filter((b) => (b.duracionMs * objetivo) / base < MIN_GIRO_MS);
      if (fijas.length === 0) break;
      for (const b of fijas) { b.duracionMs = MIN_GIRO_MS; objetivo -= MIN_GIRO_MS; }
      libres = libres.filter((b) => !fijas.includes(b));
      if (libres.length === 0) break;
    }
    const baseLibres = libres.reduce((s, b) => s + b.duracionMs, 0);
    for (const b of libres) b.duracionMs = Math.floor((b.duracionMs * objetivo) / baseLibres);
  }

  let t = 0;
  return bs.map(({ giro: _giro, ...b }, i) => {
    const e: EscenaVideo = { ...b, inicioMs: t };
    t += b.duracionMs + (i < bs.length - 1 ? DURACION_MS.vuelo : 0);
    return e;
  });
}
