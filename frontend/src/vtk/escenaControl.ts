/* Control de las arterias, lo que se pinta en el 3D: un tubo de color por cada
   arteria marcada, por el que corre la sangre; el clip temporal en su sitio,
   que se cierra y aplasta el vaso; y el oscurecimiento, que avanza desde el
   clip hasta donde deja de llegar la sangre.

   Vive fuera de React: MeshView lo monta sobre la escena y aquí cada fotograma
   reescribe los colores de unos miles de vértices. Qué recibe sangre lo decide
   flujoArterias.ts. */
import vtkPolyData from "@kitware/vtk.js/Common/DataModel/PolyData";
import vtkDataArray from "@kitware/vtk.js/Common/Core/DataArray";
import vtkActor from "@kitware/vtk.js/Rendering/Core/Actor";
import vtkMapper from "@kitware/vtk.js/Rendering/Core/Mapper";
import type { ArteriaControl } from "../api/types";
import { arco, calcularFlujo, coloresDeControl, distanciaAlClip, type Riego } from "./flujoArterias";
import { hexToRgb01 } from "./planeColors";
import { LADOS, carasDeTubo, marcoEn, marcos, normalesDeTubo, radiosDePintar, verticesDeTubo, verticesPorTubo, type Marco } from "./tuboArteria";

type Rgb = [number, number, number];

/** Sin sangre. Gris azulado oscuro: se sigue viendo el vaso, apagado. */
const SIN_RIEGO: Rgb = [0.27, 0.31, 0.39];
/** El aneurisma lleno. */
export const SACO_LLENO: Rgb = [1, 0.27, 0.27];
/** Los clips temporales de verdad son dorados. */
const ORO: Rgb = [0.95, 0.77, 0.3];
/** Lo que se ve de la sangre que vuelve por las ramas: menos que la directa. */
const FUERZA: Record<Riego, number> = { directo: 1, retorno: 0.5, nada: 0 };
/** Pulsos de luz que recorren el vaso: cada cuánto y a qué velocidad (mm, mm/s). */
const PULSO_MM = 9, PULSO_V = 16;
/** A qué velocidad se apaga (mm/s) y cuánto tarda cada punto (s). */
const OLA_V = 26, OLA_S = 0.35;
/** Media anchura de la banda que marca el sitio del clip. */
const BANDA_MM = 0.4;
/** Lo que tarda el clip en cerrarse (s). */
const CLIP_S = 0.45;
/** Pintadas por segundo: de sobra para ver correr la sangre. */
const FPS = 30;

export interface EstadoControl { arterias: ArteriaControl[]; cerradas: string[]; retorno: boolean }

/** Lo que MeshView presta para pintar sobre la escena ya montada. */
export interface EscenaPrestada {
  renderer: { addActor(a: vtkActor): void; removeActor(a: vtkActor): void };
  /** El actor de una capa con nombre. */
  capa: (id: string) => vtkActor | undefined;
  /** Pinta, si la escena sigue siendo la misma. */
  pintar: () => void;
}

/** Algo que se monta sobre la escena del 3D; `montar` devuelve cómo quitarlo. */
export interface MontajeEnEscena { montar(e: EscenaPrestada): () => void }

interface Vaso {
  art: ArteriaControl;
  color: Rgb;
  s: number[];
  marcos: Marco[];
  radios: number[];
  poly: ReturnType<typeof vtkPolyData.newInstance>;
  puntos: Float32Array;
  normales: Float32Array;
  colores: Uint8Array;
  actor: vtkActor;
  hojas: vtkActor[];
  /** Por punto: cuánta sangre se ve ahora, de dónde parte, a dónde va y cuándo le toca. */
  nivel: Float32Array; de: Float32Array; a: Float32Array; espera: Float32Array;
  recorrido: number[];
  /** Cómo de cerrado se ve el clip (-1: aún sin pintar) y en qué milímetro. */
  clip: number;
  sitio: number;
}

const suave = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
const mezcla = (a: Rgb, b: Rgb, f: number): Rgb => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];

/** Un cilindro de radio 1 y de -1 a 1 en x: las hojas del clip. */
function cilindro() {
  const L = 12, p: number[] = [], c: number[] = [];
  for (const x of [-1, 1]) for (let j = 0; j < L; j++) p.push(x, Math.cos((2 * Math.PI * j) / L), Math.sin((2 * Math.PI * j) / L));
  p.push(-1, 0, 0, 1, 0, 0);
  for (let j = 0; j < L; j++) {
    const k = (j + 1) % L;
    c.push(3, j, k, j + L, 3, k, k + L, j + L, 3, 2 * L, k, j, 3, 2 * L + 1, j + L, k + L);
  }
  const poly = vtkPolyData.newInstance();
  poly.getPoints().setData(Float32Array.from(p), 3);
  poly.getPolys().setData(Uint32Array.from(c));
  return poly;
}

const sinMovimiento = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function crearVaso(art: ArteriaControl, color: Rgb, hoja: ReturnType<typeof cilindro>): Vaso {
  const n = art.puntos.length, total = verticesPorTubo(n) * 3;
  const puntos = new Float32Array(total), colores = new Uint8Array(total);
  const poly = vtkPolyData.newInstance();
  poly.getPoints().setData(puntos, 3);
  poly.getPolys().setData(carasDeTubo(n));
  poly.getPointData().setScalars(vtkDataArray.newInstance({ name: "sangre", numberOfComponents: 3, values: colores }));
  const normales = new Float32Array(total);
  poly.getPointData().setNormals(vtkDataArray.newInstance({ name: "Normals", numberOfComponents: 3, values: normales }));
  const mapper = vtkMapper.newInstance();
  mapper.setInputData(poly);
  mapper.setColorModeToDirectScalars();
  mapper.setScalarModeToUsePointData();
  mapper.setScalarVisibility(true);
  const actor = vtkActor.newInstance();
  actor.setMapper(mapper);
  actor.setPickable(false);
  const p = actor.getProperty();
  p.setInterpolationToPhong();
  p.setAmbient(0.35); p.setDiffuse(0.75); p.setSpecular(0.25); p.setSpecularPower(20);
  const hojas = [0, 1].map(() => {
    const m = vtkMapper.newInstance();
    m.setInputData(hoja);
    m.setScalarVisibility(false);
    const h = vtkActor.newInstance();
    h.setMapper(m);
    h.setPickable(false);
    const hp = h.getProperty();
    hp.setColor(...ORO);
    hp.setAmbient(0.3); hp.setSpecular(0.6); hp.setSpecularPower(30);
    return h;
  });
  const serie = () => new Float32Array(n);
  return {
    art, color, s: arco(art.puntos), marcos: marcos(art.puntos), radios: radiosDePintar(art.radios), poly, puntos, normales, colores, actor, hojas,
    nivel: serie(), de: serie(), a: serie(), espera: serie(), recorrido: [], clip: -1, sitio: -1,
  };
}

/** El tubo con su clip a `clip` de cerrado (0–1). */
function moverClip(v: Vaso, clip: number) {
  v.clip = clip;
  v.sitio = v.art.cierre_mm;
  const c = suave(clip);
  verticesDeTubo(v.marcos, v.radios, v.s, v.sitio, c, v.puntos);
  normalesDeTubo(v.marcos, v.puntos, v.normales);
  v.poly.getPoints().modified();
  v.poly.getPointData().getNormals().modified();
  const en = marcoEn(v.marcos, v.radios, v.s, v.sitio);
  const largo = en.radio * 1.15 + 0.9, grueso = 0.42, hueco = grueso + 0.08 + (1 - c) * (en.radio + 0.7);
  v.hojas.forEach((h, k) => {
    const lado = k === 0 ? 1 : -1, q = en.centro.map((x, i) => x + lado * hueco * en.b[i]);
    // Por columnas, como las lee vtk.js: la hoja va a lo largo de n.
    h.setUserMatrix([
      en.n[0] * largo, en.n[1] * largo, en.n[2] * largo, 0,
      en.b[0] * grueso, en.b[1] * grueso, en.b[2] * grueso, 0,
      en.t[0] * grueso, en.t[1] * grueso, en.t[2] * grueso, 0,
      q[0], q[1], q[2], 1,
    ]);
    // Abierto no se ve: su sitio lo dice la banda dorada del vaso.
    h.setVisibility(c > 0.01);
    h.getProperty().setOpacity(Math.min(1, c * 2));
  });
}

/** Los colores del tubo en este instante: lo que hay de sangre y los pulsos que pasan. */
function colorear(v: Vaso, segundos: number, quieto: boolean) {
  const base: Rgb = [v.color[0] * 0.78, v.color[1] * 0.78, v.color[2] * 0.78];
  const anillo = (i: number): Rgb => {
    const nivel = v.nivel[i], mm = v.recorrido[i];
    let cresta = 0;
    if (!quieto && Number.isFinite(mm)) {
      const fase = ((((mm - segundos * PULSO_V) % PULSO_MM) + PULSO_MM) % PULSO_MM) / PULSO_MM;
      cresta = Math.exp(-(((fase - 0.5) / 0.16) ** 2));
    }
    const c = mezcla(SIN_RIEGO, mezcla(base, [1, 1, 1], cresta * 0.5 * nivel), nivel);
    // Dónde iría el clip.
    return Math.abs(v.s[i] - v.sitio) < BANDA_MM ? ORO : c;
  };
  let k = 0;
  const n = v.nivel.length;
  const poner = (c: Rgb) => { v.colores[k++] = c[0] * 255; v.colores[k++] = c[1] * 255; v.colores[k++] = c[2] * 255; };
  for (let i = 0; i < n; i++) { const c = anillo(i); for (let j = 0; j < LADOS; j++) poner(c); }
  poner(anillo(0));
  poner(anillo(n - 1));
  v.poly.getPointData().getScalars().modified();
  v.poly.modified();
}

export interface EscenaControl extends MontajeEnEscena {
  /** Otro estado de las MISMAS arterias (cerrar, abrir, mover un clip): sin rehacer nada. */
  poner(e: EstadoControl): void;
  /** Las mismas arterias por el mismo sitio: basta con `poner`. */
  mismas(e: EstadoControl): boolean;
}

export function crearEscenaControl(inicial: EstadoControl): EscenaControl {
  let estado = inicial;
  let alPoner: (() => void) | null = null;
  // Sobrevive a que la escena se rehaga: lo que ya estaba apagado no se vuelve a apagar.
  let cerradasAntes: string[] | null = null;

  const montar = (e: EscenaPrestada) => {
    const color = coloresDeControl(estado.arterias), hoja = cilindro(), quieto = sinMovimiento();
    const vasos = estado.arterias.filter((a) => a.puntos.length >= 2).map((a) => crearVaso(a, hexToRgb01(color.get(a.id)!) as Rgb, hoja));
    for (const v of vasos) for (const x of [v.actor, ...v.hojas]) e.renderer.addActor(x);
    const saco = { nivel: 0, de: 0, a: 0, espera: 0 };
    let cambio = 0, primera = true;

    /** Un estado nuevo: a dónde va cada punto y cuándo le toca. */
    const actualizar = () => {
      const { arterias, cerradas, retorno } = estado;
      const f = calcularFlujo(arterias, new Set(cerradas), retorno);
      const antes = cerradasAntes;
      const tocadas = primera || antes === null ? [] : [...cerradas.filter((x) => !antes.includes(x)), ...antes.filter((x) => !cerradas.includes(x))];
      cerradasAntes = [...cerradas];
      const d = tocadas.length ? distanciaAlClip(arterias, tocadas) : null;
      const cuando = (mm: number) => (Number.isFinite(mm) ? CLIP_S * 0.6 + mm / OLA_V : 0);
      for (const v of vasos) {
        v.art = arterias.find((a) => a.id === v.art.id) ?? v.art;
        const r = f.riego.get(v.art.id) ?? [], lejos = d?.puntos.get(v.art.id);
        v.recorrido = f.recorrido.get(v.art.id) ?? [];
        for (let i = 0; i < v.nivel.length; i++) {
          v.a[i] = FUERZA[r[i] ?? "nada"];
          if (primera) v.nivel[i] = v.a[i];
          v.de[i] = v.nivel[i];
          v.espera[i] = lejos ? cuando(lejos[i]) : 0;
        }
      }
      // Sin ninguna que llegue todavía no se sabe: se ve lleno.
      saco.a = arterias.some((a) => a.papel === "entrada") ? FUERZA[f.saco] : 1;
      if (primera) saco.nivel = saco.a;
      saco.de = saco.nivel;
      saco.espera = d ? cuando(d.saco) : 0;
      cambio = performance.now();
      primera = false;
    };

    const fotograma = (ahora: number, dt: number) => {
      const t = quieto ? 99 : (ahora - cambio) / 1000;
      const avance = (espera: number) => suave((t - espera) / OLA_S);
      for (const v of vasos) {
        const meta = estado.cerradas.includes(v.art.id) ? 1 : 0;
        const paso = quieto ? 1 : dt / CLIP_S;
        const clip = v.clip < 0 ? meta : v.clip + Math.max(-paso, Math.min(paso, meta - v.clip));
        if (clip !== v.clip || v.art.cierre_mm !== v.sitio) moverClip(v, clip);
        for (let i = 0; i < v.nivel.length; i++) v.nivel[i] = v.de[i] + (v.a[i] - v.de[i]) * avance(v.espera[i]);
        colorear(v, ahora / 1000, quieto);
      }
      saco.nivel = saco.de + (saco.a - saco.de) * avance(saco.espera);
      const a = e.capa("ctl-saco");
      if (a) {
        const late = quieto ? 0 : 0.12 * (0.5 + 0.5 * Math.sin(ahora / 260)) * saco.nivel;
        a.getProperty().setColor(...mezcla(SIN_RIEGO, mezcla(SACO_LLENO, [1, 1, 1], late), saco.nivel));
      }
    };

    actualizar();
    alPoner = actualizar;
    let raf = 0, ultimo = 0;
    const bucle = (ahora: number) => {
      raf = requestAnimationFrame(bucle);
      if (ahora - ultimo < 1000 / FPS - 2) return;
      const dt = Math.min(0.1, (ahora - ultimo) / 1000);
      ultimo = ahora;
      fotograma(ahora, dt);
      e.pintar();
    };
    raf = requestAnimationFrame(bucle);
    return () => {
      cancelAnimationFrame(raf);
      alPoner = null;
      for (const v of vasos) for (const x of [v.actor, ...v.hojas]) e.renderer.removeActor(x);
    };
  };

  return {
    montar,
    poner: (e) => { estado = e; alPoner?.(); },
    mismas: (e) => e.arterias.length === estado.arterias.length && e.arterias.every((a, i) => {
      const b = estado.arterias[i];
      return a.id === b.id && a.papel === b.papel && a.largo_mm === b.largo_mm && a.puntos.length === b.puntos.length;
    }),
  };
}
