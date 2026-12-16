/* «Cabeza»: la piel y el cráneo de la TC como contexto translúcido del 3D.

   El puerto tubular y los vasos se dibujaban flotando: faltaba la cabeza que
   atraviesan. Un solo deslizador recorre piel → hueso → solo vasos; de
   entrada está en «solo vasos», que es la escena de siempre.

   Es contexto, no una medida: no entra en el plan ni en el informe, y la
   posición del deslizador no se guarda con la sesión (como «Capas», ver
   capas.ts). Por eso el estado vive en el visor, y se olvida al cambiar de
   sesión o de volumen: las mallas son de ESE volumen. Las mallas sí quedan en
   la carpeta de mallas de la sesión, y un guardado se las lleva.

   Las saca el servidor la primera vez que se piden (segundos en una TC real),
   así que no se piden hasta que alguien baja el deslizador (useCabeza.ts).
   Aquí, lo que se calcula sin servidor ni React. */

import type { HeadSurfacesOut } from "../api/types";
import type { MeshLayer } from "./MeshView";
import { HUESO_COLOR, PIEL_COLOR } from "./markerColors";

export const ID_PIEL = "cabeza-piel";
export const ID_HUESO = "cabeza-hueso";

/** El mismo texto que `MOTIVO_NO_TC` de backend/services/cabeza.py: aquí se
 *  sabe por la modalidad, sin preguntar. */
export const MOTIVO_NO_TC = "Solo en TC: esta imagen no contiene piel ni cráneo";
/** `MOTIVO_CAMBIO` de backend/routers/cabeza.py: el volumen cambió mientras se
 *  calculaba y el servidor no guardó nada. Se vuelve a pedir una vez. */
export const MOTIVO_VOLUMEN_CAMBIO = "El volumen cambió mientras se calculaban la piel y el hueso: vuelve a pedirlos";

/** La regla del servidor (`es_tc`): la modalidad empieza por CT. */
export function esTc(modalidad: string | null | undefined): boolean {
  return (modalidad ?? "").trim().toUpperCase().startsWith("CT");
}

export function esRm(modalidad: string | null | undefined): boolean {
  return (modalidad ?? "").trim().toUpperCase().startsWith("MR");
}

/** TC (piel y hueso) o RM (solo la piel: el hueso no se distingue del aire). */
export function conCabeza(modalidad: string | null | undefined): boolean {
  return esTc(modalidad) || esRm(modalidad);
}

/** Opacidad de cada capa para la posición `t` del deslizador (0 a 1):
 *  0 = la piel al 50 % con el hueso al 25 % debajo; 0,5 = solo el hueso, al
 *  35 %; 1 = nada (solo vasos). Lineal entre esos tres puntos. */
export function opacidadesCabeza(t: number): { piel: number; hueso: number } {
  if (!(t < 1)) return { piel: 0, hueso: 0 };          // 1, más de 1 o NaN
  const x = Math.max(0, t);
  if (x >= 0.5) return { piel: 0, hueso: 0.35 * (1 - x) / 0.5 };
  return { piel: 0.5 * (0.5 - x) / 0.5, hueso: 0.25 + 0.10 * x / 0.5 };
}

/** Lo que se ve en esa posición, en palabras (la lectura del control). */
export function textoCabeza(t: number): string {
  return !(t < 1) ? "solo vasos" : t >= 0.5 ? "hueso" : "piel y hueso";
}

/** Las capas de la escena 3D. Son de `entorno` (ver MeshLayer): ni se pinchan,
 *  ni reencuadran, ni rehacen la escena al llegar.
 *
 *  Una vez descargadas no salen de la escena aunque no se vean: a opacidad 0
 *  MeshView no las pinta, y al volver a bajar el deslizador no hay que
 *  descargarlas otra vez. `ocultas` las lleva a 0 sin mover el deslizador:
 *  dentro de la vista por el tubo (taparían justo lo que se mira) y para la
 *  foto del informe (no entran en él). */
/** Sin hueso debajo (una RM: solo la piel) la piel es todo lo que se interpone
 *  entre la cámara y el tumor: va a la mitad de su opacidad. */
export const PIEL_SOLA_FACTOR = 0.5;

export function capasCabeza(superficies: HeadSurfacesOut | null, t: number, ocultas: boolean): MeshLayer[] {
  if (!superficies?.available) return [];
  const o = ocultas ? { piel: 0, hueso: 0 } : opacidadesCabeza(t);
  if (!superficies.bone_url) o.piel *= PIEL_SOLA_FACTOR;
  const out: MeshLayer[] = [];
  if (superficies.bone_url) out.push({ id: ID_HUESO, url: superficies.bone_url, color: HUESO_COLOR, opacity: o.hueso, entorno: true });
  if (superficies.skin_url) out.push({ id: ID_PIEL, url: superficies.skin_url, color: PIEL_COLOR, opacity: o.piel, entorno: true });
  return out;
}

/** Lo que el control de la cabecera necesita pintar. */
export interface EstadoCabeza {
  /** 0 = piel · 0,5 = hueso · 1 = solo vasos. */
  t: number;
  /** false: el deslizador queda apagado y `motivo` dice por qué. */
  disponible: boolean;
  motivo: string;
  /** El servidor está sacando las mallas. */
  calculando: boolean;
  /** Algo que decir con el control vivo: falta una de las dos mallas, o no se pudieron pedir. */
  aviso: string;
}
