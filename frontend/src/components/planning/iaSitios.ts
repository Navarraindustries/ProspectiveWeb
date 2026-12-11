/* La IA de la detección, de lo que responde el servidor a lo que se enseña: qué
   sitios coinciden con la lista geométrica, cuáles ve solo ella y con qué
   palabras se cuenta. Puro: lo comparten el panel y la escena 3D, para que
   «Sitio 1» de la lista sea siempre el «IA 1» del árbol.

   Ni el tamaño ni la confianza salen de aquí a propósito: el modelo aprende
   esferas de 8 mm (el volumen no mide nada) y su probabilidad no está calibrada
   (las falsas alarmas también salen a 0,99). */
import type { AneurysmCandidate, IaCandidato, IaDeteccion } from "../../api/types";
import { isManual } from "./detectCopy";

/** La misma siempre: los efectos que dependen de ella no se disparan sin IA. */
const NINGUNO: IaCandidato[] = [];

/** Los sitios de un resultado listo; en cualquier otro estado, ninguno. */
export function candidatosIa(ia: IaDeteccion | null): IaCandidato[] {
  return ia?.estado === "listo" ? ia.candidatos : NINGUNO;
}

/** Ids de los candidatos geométricos que la IA también señala. Solo cuentan los
 *  que siguen en la lista: una coincidencia con uno que ya no está no dice nada. */
export function coincidentesIa(ia: readonly IaCandidato[], aceptados: readonly AneurysmCandidate[]): Set<string> {
  const ids = new Set(aceptados.map((c) => c.id));
  return new Set(ia.map((c) => c.coincide_con).filter((id): id is string => id !== null && ids.has(id)));
}

/** Un sitio que solo ve la IA: su número («Sitio 1», «IA 1») y si ya se marcó
 *  como lesión, que entonces está en la lista como «marcado a mano». */
export interface SitioIa { c: IaCandidato; n: number; enLista: boolean }

/** El punto marcado vuelve del servidor tal cual: el margen es solo por el redondeo. */
const MISMO_PUNTO_MM = 0.1;

export function sitiosSoloIa(ia: readonly IaCandidato[], aceptados: readonly AneurysmCandidate[]): SitioIa[] {
  const coinciden = coincidentesIa(ia, aceptados);
  const marcados = aceptados.filter(isManual);
  return ia
    .filter((c) => c.coincide_con === null || !coinciden.has(c.coincide_con))
    .map((c, i) => ({
      c,
      n: i + 1,
      enLista: marcados.some((m) => Math.hypot(
        m.center_mm.x - c.center_mm.x, m.center_mm.y - c.center_mm.y, m.center_mm.z - c.center_mm.z,
      ) < MISMO_PUNTO_MM),
    }));
}

/** Otra lista geométrica: las coincidencias eran con la de antes, y los ids
 *  («cand-001») se repiten de una a otra. Hasta que el servidor responda, ninguna. */
export function sinCoincidencias(ia: IaDeteccion | null): IaDeteccion | null {
  if (!ia) return ia;
  return { ...ia, candidatos: ia.candidatos.map((c) => ({ ...c, coincide_con: null, distancia_mm: null })) };
}

/** «La IA señala 3 sitios · 1 coincide con la geometría». `coinciden` a null
 *  mientras no hay lista geométrica con que comparar: un 0 sería mentira. */
export function resumenIa(sitios: number, coinciden: number | null): string {
  if (sitios === 0) return "La IA no señala ningún sitio.";
  const base = `La IA señala ${sitios} ${sitios === 1 ? "sitio" : "sitios"}`;
  if (coinciden === null) return base;
  const cuantos = sitios === 1
    ? (coinciden === 1 ? "coincide" : "no coincide")
    : coinciden === 0 ? "ninguno coincide" : `${coinciden} ${coinciden === 1 ? "coincide" : "coinciden"}`;
  return `${base} · ${cuantos} con la geometría`;
}

/** Lo que le queda al cálculo; null si aún no se sabe. */
export function quedaTexto(segundos: number | null): string | null {
  if (segundos === null) return null;
  const min = Math.round(segundos / 60);
  if (min < 1) return "queda menos de un minuto";
  return min === 1 ? "queda 1 minuto" : `quedan unos ${min} minutos`;
}

/** «Calculado el 10-12-2026»: el día escrito. La fecha del cálculo llega en hora
 *  local, no en UTC como las demás: `lib/fecha` la correría de día. */
export function calculadoEl(iso: string | null): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `Calculado el ${m[3]}-${m[2]}-${m[1]}` : null;
}
