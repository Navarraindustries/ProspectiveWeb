/* La vista del clip bajando por el corredor, en el vídeo del caso.

   Se grababa mirando A LO LARGO del corredor: el clip venía hacia la cámara
   (no se veía que siguiera el abordaje) y el recorte de delante, el que quita
   los vasos que tapan la lesión, lo partía por la mitad. Ahora se mira casi DE
   LADO: el corredor cruza la imagen y el clip baja por dentro, entero. */
import type { Vec3 } from "./geometry";
import type { MeshLine } from "./MeshView";
import type { EntradaCapasVideo } from "./videoCapas";
import type { FotogramaVideo } from "./videoDirector";
import type { Vector3 } from "@kitware/vtk.js/types";

/** Cuánto se aparta la cámara del eje del corredor: 90 sería de perfil. */
export const ANGULO_DE_LADO_DEG = 65;
/** El medio lado de lo que se encuadra: el cuello, el clip puesto y lo que le queda por bajar. */
export const RADIO_DE_LADO_MM = 17;
/** Cuánto hacia fuera del corredor, desde la diana, se centra la imagen. */
export const FOCO_FUERA_MM = 7;
/** Lo de delante que no se pinta empieza a esta distancia del foco. A 65° el
 *  clip sale de la imagen mucho antes de llegar a ella: nunca lo corta. */
export const CERCA_DE_LADO_MM = 30;

const DIRECCIONES = 24;
/** Lo que se mira entre la cámara y el foco para saber cuánto estorba. */
const TUBO_DE_MIRADA_MM = 11;

export interface VistaDeLado {
  /** Hacia dónde mira la cámara. */
  dir: Vec3;
  /** Puntos del árbol que quedan por delante de lo que se quiere ver. */
  estorbo: number;
}

const unit = (v: Vec3): Vec3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cruz = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** El foco de la vista: un poco hacia fuera de la diana, por el corredor. */
export function focoDeLado(entrada: Vec3, diana: Vec3): Vec3 {
  const f = unit([entrada[0] - diana[0], entrada[1] - diana[1], entrada[2] - diana[2]]);
  return [diana[0] + f[0] * FOCO_FUERA_MM, diana[1] + f[1] * FOCO_FUERA_MM, diana[2] + f[2] * FOCO_FUERA_MM];
}

/** Las vistas de lado alrededor del corredor, la más despejada primero.
 *  `puntos`, los del árbol (x, y, z seguidos); sin ellos, todas empatan. */
export function vistasDeLado(entrada: Vec3, diana: Vec3, puntos: Float32Array | null): VistaDeLado[] {
  const fuera = unit([entrada[0] - diana[0], entrada[1] - diana[1], entrada[2] - diana[2]]);
  const ref: Vec3 = Math.abs(fuera[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1];
  const p = unit(cruz(fuera, ref)), q = cruz(fuera, p);
  const foco = focoDeLado(entrada, diana);
  const co = Math.cos((ANGULO_DE_LADO_DEG * Math.PI) / 180), si = Math.sin((ANGULO_DE_LADO_DEG * Math.PI) / 180);
  const haciaCamara = Array.from({ length: DIRECCIONES }, (_, k): Vec3 => {
    const a = (2 * Math.PI * k) / DIRECCIONES, c = si * Math.cos(a), s = si * Math.sin(a);
    return [fuera[0] * co + p[0] * c + q[0] * s, fuera[1] * co + p[1] * c + q[1] * s, fuera[2] * co + p[2] * c + q[2] * s];
  });
  const cuenta = new Array<number>(DIRECCIONES).fill(0);
  const r2 = TUBO_DE_MIRADA_MM * TUBO_DE_MIRADA_MM, lejos2 = r2 + CERCA_DE_LADO_MM * CERCA_DE_LADO_MM;
  for (let i = 0; puntos && i + 2 < puntos.length; i += 3) {
    const x = puntos[i] - foco[0], y = puntos[i + 1] - foco[1], z = puntos[i + 2] - foco[2];
    const d2 = x * x + y * y + z * z;
    if (d2 > lejos2) continue;
    for (let k = 0; k < DIRECCIONES; k++) {
      const c = haciaCamara[k], t = x * c[0] + y * c[1] + z * c[2];
      if (t > 3 && t < CERCA_DE_LADO_MM && d2 - t * t < r2) cuenta[k]++;
    }
  }
  return haciaCamara
    .map((c, k): VistaDeLado => ({ dir: [-c[0], -c[1], -c[2]], estorbo: cuenta[k] }))
    .sort((a, b) => a.estorbo - b.estorbo);
}

/** Si con esa mirada y ese «arriba» el corredor entra por la izquierda: a la
 *  derecha va la ficha del resumen. */
export function entraPorLaIzquierda(entrada: Vec3, diana: Vec3, dir: Vec3, arriba: Vec3): boolean {
  const derecha = cruz(dir, arriba);
  const fuera = unit([entrada[0] - diana[0], entrada[1] - diana[1], entrada[2] - diana[2]]);
  return fuera[0] * derecha[0] + fuera[1] * derecha[1] + fuera[2] * derecha[2] <= 0.1;
}

/** El corredor, dibujado mientras se ve algún clip. */
export function corredorDelVideo(
  capas: Pick<EntradaCapasVideo, "dispositivos">, f: Pick<FotogramaVideo, "visibles">,
  entrada: Vec3 | null, diana: Vec3 | null, aspecto: { color: Vector3; radiusMm: number; opacity: number },
): MeshLine[] {
  if (!entrada || !diana) return [];
  const hayClip = f.visibles.dispositivos.some((i) => capas.dispositivos[i]?.some((c) => c.id?.startsWith("video-clip-")));
  return hayClip ? [{ a: entrada, b: diana, beads: false, ...aspecto }] : [];
}
