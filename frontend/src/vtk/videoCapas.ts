/* Las capas de la escena del vídeo del caso.

   El vídeo tiene su propia lista: no depende del paso en que se pulse ni de lo
   que esté encendido en «Capas». Siempre los vasos; el saco (y el anillo del
   cuello) desde la escena de la lesión; cada dispositivo desde su escena de
   colocación hasta el final. Mientras cierra un clip, el saco es el fotograma
   constreñido de su ensayo, como en el panel. Nunca la piel ni el hueso (la piel es la cara del
   paciente), ni candidatos, mapa de calor, calibre, red, línea central o cortes.

   La lista es SIEMPRE la misma y en el mismo orden: lo que aún no toca va a
   opacidad 0. Una capa que entra o sale rehace la escena de vtk.js (recarga el
   árbol y tira las piezas con nombre: `sceneKeys.ts`); la opacidad cambia el
   actor en sitio. Sin React ni vtk.js: se prueba con datos. */
import type { Vector3 } from "@kitware/vtk.js/types";
import type { MorphometryResult } from "../api/types";
import type { MeshLayer, MeshLine } from "./MeshView";
import type { FotogramaVideo } from "./videoDirector";

/** Lo que el visor le da al vídeo; `dispositivos[i]` son las capas de `caso.dispositivos[i]`. */
export interface EntradaCapasVideo {
  vasos: MeshLayer;
  saco: MeshLayer | null;
  anilloCuello: MeshLayer | null;
  dispositivos: MeshLayer[][];
  /** Los fotogramas del saco constreñido de cada dispositivo (los del clip; [] los demás). */
  sacoFotogramas?: MeshLayer[][];
}

/** Qué fotograma del saco toca: el del clip cuya escena está en marcha. */
export interface SacoDeformado { dispositivo: number; fotograma: number }

/** Lo que cambia escena a escena: qué se ve y, si un clip cierra, su saco. */
export type VisibleVideo = Pick<FotogramaVideo, "visibles"> & { sacoDeformado?: SacoDeformado | null };

/** El nombre de la capa de los vasos en el vídeo: con nombre, la escena del
 *  vídeo nunca coincide con la de trabajo (se rehace al entrar y al salir) y
 *  su carga se puede esperar como la de las demás. */
export const ID_VASOS_VIDEO = "video-vasos";

/** Como en el visor: con un dispositivo dentro, el vaso se atenúa y el saco se aclara. */
const VASOS_CON_DISPOSITIVO = 0.45;
const SACO_CON_DISPOSITIVO = 0.5;

/** Una capa tal cual, sin lo que el vídeo nunca lleva (escalares, entorno). */
function limpia(c: MeshLayer): MeshLayer {
  const { scalars: _s, entorno: _e, frame: _f, ...resto } = c;
  return resto;
}

export function capasDelVideo(entrada: EntradaCapasVideo, f: VisibleVideo): MeshLayer[] {
  const conDispositivo = f.visibles.dispositivos.some((i) => (entrada.dispositivos[i]?.length ?? 0) > 0);
  const vasos = limpia(entrada.vasos);
  // El calibre se lee de una copia del árbol (`…#calibre`): el vídeo, el de siempre.
  vasos.url = vasos.url.replace(/#calibre$/, "");
  const out: MeshLayer[] = [{ ...vasos, id: ID_VASOS_VIDEO, opacity: conDispositivo ? VASOS_CON_DISPOSITIVO : 1 }];
  const saco = f.visibles.saco ? (conDispositivo ? SACO_CON_DISPOSITIVO : 1) : 0;
  // Los fotogramas del saco van siempre, a 0 salvo el que toca: cambiar de
  // fichero a mitad del vídeo lo descargaría mientras se graba.
  const def = f.sacoDeformado;
  const deformado = !!def && !!entrada.sacoFotogramas?.[def.dispositivo]?.[def.fotograma];
  if (entrada.saco) out.push({ ...limpia(entrada.saco), opacity: deformado ? 0 : saco });
  (entrada.sacoFotogramas ?? []).forEach((capas, i) => capas.forEach((c, k) => {
    out.push({ ...limpia(c), opacity: deformado && def!.dispositivo === i && def!.fotograma === k ? saco : 0 });
  }));
  if (entrada.anilloCuello) out.push({ ...limpia(entrada.anilloCuello), opacity: f.visibles.saco ? 1 : 0 });
  entrada.dispositivos.forEach((capas, i) => {
    const visible = f.visibles.dispositivos.includes(i);
    // La piel y el hueso son capas de entorno: aunque llegaran aquí, no entran.
    for (const c of capas) if (!c.entorno) out.push({ ...limpia(c), opacity: visible ? (c.opacity ?? 1) : 0 });
  });
  return out;
}

const ANILLO_SEGMENTOS = 28;

/** El anillo del cuello medido (el mismo que dibuja la morfometría en el 3D),
 *  como líneas: con el saco y solo si el cuello se pudo medir. */
export function anilloDelVideo(
  m: Pick<MorphometryResult, "neck_valid" | "neck_mm" | "plane_origin" | "plane_normal"> | null,
  color: Vector3,
  f: Pick<FotogramaVideo, "visibles">,
): MeshLine[] {
  if (!f.visibles.saco || !m || m.neck_valid === false || !m.plane_origin || !m.plane_normal) return [];
  const r = (m.neck_mm || 0) / 2;
  if (r <= 0.05) return [];
  const o: Vector3 = [m.plane_origin.x, m.plane_origin.y, m.plane_origin.z];
  const ln = Math.hypot(m.plane_normal.x, m.plane_normal.y, m.plane_normal.z) || 1;
  const n: Vector3 = [m.plane_normal.x / ln, m.plane_normal.y / ln, m.plane_normal.z / ln];
  // Dos ejes en el plano del cuello.
  const ref: Vector3 = Math.abs(n[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1];
  const cruz = (a: Vector3, b: Vector3): Vector3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unit = (a: Vector3): Vector3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const u = unit(cruz(n, ref));
  const v = unit(cruz(n, u));
  const p = (k: number): [number, number, number] => {
    const t = (2 * Math.PI * k) / ANILLO_SEGMENTOS, c = r * Math.cos(t), s = r * Math.sin(t);
    return [o[0] + u[0] * c + v[0] * s, o[1] + u[1] * c + v[1] * s, o[2] + u[2] * c + v[2] * s];
  };
  return Array.from({ length: ANILLO_SEGMENTOS }, (_, k) => ({ a: p(k), b: p(k + 1), color }));
}
