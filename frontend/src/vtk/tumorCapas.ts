// frontend/src/vtk/tumorCapas.ts
/* El tumor en el 3D y las dos luces del retractor.

   Con luz blanca el tumor se ve como tejido; con la luz azul de la cirugía
   guiada por fluorescencia (5-ALA) brilla en rosa la parte que la capta. Aquí
   «la que la capta» es la que capta contraste en la T1 (services/tumor.py): en
   un glioma de alto grado se parecen, pero no son lo mismo, y el panel lo dice.
   Con luz azul todo lo demás se apaga a un azul oscuro, como se ve en quirófano. */
import type { TumorOut } from "../api/types";
import { apagadoDelTejido, brilloDelTumor, mezcla } from "./luzAnimada";
import type { MeshLayer } from "./MeshView";
import { ID_MODELO_PUERTO } from "./puertoModelo";

type Rgb = [number, number, number];

export const ID_TUMOR = "tumor";
export const ID_TUMOR_REALCE = "tumor-realce";
export const ID_CEREBRO = "cerebro";

/** Luz blanca: el tumor, tejido rosado apagado; lo que capta, algo más rojo. */
export const TUMOR_BLANCA: Rgb = [0.80, 0.60, 0.55];
export const REALCE_BLANCA: Rgb = [0.86, 0.44, 0.44];
/** Luz azul: el tumor que no capta casi no se ve; lo que capta, rosa encendido. */
export const TUMOR_AZUL: Rgb = [0.20, 0.17, 0.38];
export const REALCE_AZUL: Rgb = [1.0, 0.30, 0.66];
/** Todo lo que no es tumor con luz azul. */
export const TEJIDO_AZUL: Rgb = [0.10, 0.15, 0.36];
/** El cerebro con luz blanca: gris rosado, translúcido; deja ver el tumor dentro. */
export const CEREBRO_BLANCA: Rgb = [0.88, 0.80, 0.78];
export const CEREBRO_OPACIDAD = 0.15;
/** Luz propia de lo que brilla con luz azul (ambiente; el material normal es 0,15). */
export const BRILLO_REALCE = 0.9;
const BRILLO_NORMAL = 0.15;
/** La pieza del puerto con luz azul: su material conduce la luz, así que no se
 *  apaga con el tejido sino que se ilumina en azul claro. */
export const PUERTO_AZUL: Rgb = [0.55, 0.75, 1.0];
export const BRILLO_PUERTO = 0.6;

/** Las capas del tumor: el cerebro alrededor (si se cargó), el tumor entero y,
 *  por encima, la parte que capta. `sinCerebro`: dentro de la vista por el tubo
 *  y en la foto del informe el cerebro no se pinta, como la cabeza (cabeza.ts). */
export function capasDelTumor(t: TumorOut | null, luz: number, sinCerebro = false): MeshLayer[] {
  if (!t) return [];
  const out: MeshLayer[] = [];
  if (t.brain_mesh_url) {
    // De entorno: no se pincha ni reencuadra. Con luz azul, aLaLuz lo apaga.
    out.push({ id: ID_CEREBRO, url: t.brain_mesh_url, color: CEREBRO_BLANCA,
               opacity: sinCerebro ? 0 : CEREBRO_OPACIDAD, entorno: true, encuadra: true });
  }
  out.push({
    id: ID_TUMOR, url: t.tumor_mesh_url, color: mezcla(TUMOR_BLANCA, TUMOR_AZUL, apagadoDelTejido(luz)),
    // Con la parte que capta dentro, el tumor se deja ver a través.
    opacity: t.enhancing_mesh_url ? 0.55 : 0.9,
  });
  if (t.enhancing_mesh_url) {
    // Con la luz a medio camino el tumor aún no brilla: se enciende al final.
    const g = brilloDelTumor(luz);
    out.push({
      id: ID_TUMOR_REALCE, url: t.enhancing_mesh_url, color: mezcla(REALCE_BLANCA, REALCE_AZUL, g),
      opacity: 1, ...(g > 0 ? { brillo: BRILLO_NORMAL + (BRILLO_REALCE - BRILLO_NORMAL) * g } : {}),
    });
  }
  return out;
}

/** Con luz azul, lo que no es tumor pasa a azul oscuro; con blanca, tal cual;
 *  a medio camino, a medio apagar. */
export function aLaLuz(capas: MeshLayer[], luz: number): MeshLayer[] {
  const k = apagadoDelTejido(luz);
  if (!(k > 0)) return capas;
  return capas.map((c) => (c.id === ID_TUMOR || c.id === ID_TUMOR_REALCE
    ? c
    : c.id === ID_MODELO_PUERTO
      ? { ...c, color: mezcla(c.color, PUERTO_AZUL, k), brillo: BRILLO_NORMAL + (BRILLO_PUERTO - BRILLO_NORMAL) * k }
      // El color por vértice (calor, calibre, red) taparía el azul: se quita.
      : { ...c, color: mezcla(c.color, TEJIDO_AZUL, k), scalars: undefined }));
}

/** El aviso que acompaña a la luz azul: es una ilustración, no la fluorescencia. */
export const AVISO_LUZ_AZUL =
  "Luz azul ilustrativa: brilla lo que capta contraste en la RM, que no es la fluorescencia real";
