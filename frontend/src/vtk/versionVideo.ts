/* Describe cada versión del vídeo del caso: el del caso (sin cambios) y el
   Navarro (solo clips, neutro, con logos antes y después). Reparte el tiempo
   de la grabación entre los tramos de logo y el caso. Funciones puras, sin
   navegador: quien graba (viewerRecorder, el director) pregunta aquí qué
   pintar en cada instante.

   - Antes de la entrada todo es marca; el instante de frontera pertenece al
     tramo siguiente.
   - Sin salida (VERSION_CASO), el tiempo pasa sin recortar, como hoy.
   - Con salida, pasado el final se queda en el último fotograma de la última
     salida (duración − 1 ms). */
import type { DeviceStrategy } from "../api/types";
import type { IconName } from "../components/Icon";
import type { LogoMarca } from "./pintarMarca";

export interface TramoMarca {
  logo: LogoMarca;
  duracionMs: number;
  /** Logo de salida más corto y rápido, como la despedida Navarro. */
  rapido?: boolean;
}

export interface VersionVideo {
  id: "caso" | "navarro";
  /** Familias de dispositivos que admite; null si no filtra por familia. */
  familias: DeviceStrategy[] | null;
  /** Si la versión quita del guion la estrategia, el plan y la etiqueta
      «alternativa» (el paciente no sale en ningún vídeo). */
  neutro: boolean;
  entrada: TramoMarca[];
  salida: TramoMarca[];
  prefijoFichero: string;
  nombre: string;
  /** Icono del botón (nombre de Icon.tsx). */
  icono: IconName;
}

export type MomentoVideo =
  | { fase: "caso"; tCasoMs: number }
  | { fase: "marca"; tramo: TramoMarca; tLocalMs: number };

export const VERSION_CASO: VersionVideo = {
  id: "caso",
  familias: null,
  neutro: false,
  entrada: [],
  salida: [],
  prefijoFichero: "prospective",
  nombre: "Vídeo del caso",
  icono: "VIDEO",
};

export const VERSION_NAVARRO: VersionVideo = {
  id: "navarro",
  familias: ["clips"],
  neutro: true,
  entrada: [
    { logo: "skullapp", duracionMs: 3200 },
    { logo: "navarro", duracionMs: 2800 },
  ],
  salida: [
    { logo: "navarro", duracionMs: 2200, rapido: true },
    { logo: "skullapp", duracionMs: 3000 },
  ],
  prefijoFichero: "prospective-navarro",
  nombre: "Vídeo Navarro",
  icono: "SPARKLE",
};

/** Suma de la duración de los tramos de marca. */
export function duracionMarcaMs(tramos: TramoMarca[]): number {
  return tramos.reduce((suma, tramo) => suma + tramo.duracionMs, 0);
}

/** Duración total de la grabación: entrada + caso + salida. */
export function duracionConMarcaMs(v: VersionVideo, casoMs: number): number {
  return duracionMarcaMs(v.entrada) + casoMs + duracionMarcaMs(v.salida);
}

/** Qué se ve en el instante `tMs` de la grabación completa. */
export function momentoDelVideo(v: VersionVideo, casoMs: number, tMs: number): MomentoVideo {
  const t = Math.max(0, tMs);
  const finEntrada = duracionMarcaMs(v.entrada);
  if (t < finEntrada) return enTramos(v.entrada, t);

  const tCasoMs = t - finEntrada;
  if (v.salida.length === 0) return { fase: "caso", tCasoMs };
  if (tCasoMs < casoMs) return { fase: "caso", tCasoMs };

  const enSalida = t - finEntrada - casoMs;
  const finSalida = duracionMarcaMs(v.salida);
  if (enSalida >= finSalida) {
    const ultimo = v.salida[v.salida.length - 1];
    return { fase: "marca", tramo: ultimo, tLocalMs: ultimo.duracionMs - 1 };
  }
  return enTramos(v.salida, enSalida);
}

/** Busca el tramo que contiene `t` (0 <= t < suma de duraciones). */
function enTramos(tramos: TramoMarca[], t: number): MomentoVideo {
  let inicio = 0;
  for (const tramo of tramos) {
    if (t < inicio + tramo.duracionMs) return { fase: "marca", tramo, tLocalMs: t - inicio };
    inicio += tramo.duracionMs;
  }
  const ultimo = tramos[tramos.length - 1];
  return { fase: "marca", tramo: ultimo, tLocalMs: ultimo.duracionMs - 1 };
}
