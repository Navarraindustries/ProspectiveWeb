/** Comparar dispositivos lado a lado: qué candidatos puede mostrar cada
 *  columna y cuáles van por defecto. Puro: sin red, sin store, sin DOM. */
import type {
  ClipCandidateOut,
  DeviceStrategy,
  DeviceSummaryItem,
  FdOption,
  WebChoice,
  WebOption,
} from "../api/types";
import type { PlacedClip } from "../store/planning";
import { cifraCorta } from "../lib/numero";
import { tramoDeOpcion } from "../components/planning/accionesPlan";

export type Familia = "clips" | "fd" | "web" | "colocados";

export type Candidato =
  | { tipo: "clip"; clip: ClipCandidateOut | null; colocado: PlacedClip | null }
  | { tipo: "fd"; opcion: FdOption }
  | { tipo: "web"; opcion: WebOption }
  | {
      tipo: "colocado";
      familia: "clips" | "stent" | "web";
      label: string;
      /** Solo el stent: lo guardado del plan (nunca una vista previa). */
      diameter_mm?: number | null;
      length_mm?: number | null;
      coverage_pct?: number | null;
      /** Qué magnitud lleva `coverage_pct`: «stent_cl» = Ø stent / Ø vaso; «stent» = cuello cruzado (%). */
      kindStent?: "stent" | "stent_cl";
    };

/** Lo que el modo ya tiene cargado de cada familia (todo opcional). */
export interface DatosCandidatos {
  /** La selección por criterios (`fit` solo en los cinco primeros). */
  clips?: ClipCandidateOut[];
  /** Los clips colocados, en orden de colocación. */
  clipsColocados?: PlacedClip[];
  /** Las tallas del dimensionado de flow diverter. */
  fd?: FdOption[];
  /** Las tallas del dimensionado de WEB. */
  web?: WebOption[];
  /** Los dispositivos colocados del plan. */
  colocados?: DeviceSummaryItem[];
}

/** El estado del plan que decide los valores por defecto. */
export interface PlanParaComparar {
  /** El flow diverter desplegado, tal como lo guarda el plan (resumen de `stent_cl`). */
  fdDesplegado?: {
    diameter_mm?: number | null;
    /** Longitud guardada: la desplegada, no la de catálogo. */
    length_mm?: number | null;
    /** El nombre guardado o el rótulo del resumen («FD · 4,25 × 18,4 mm»). */
    name?: string | null;
  } | null;
  /** La talla de WEB elegida, si la hay. */
  webElegido?: WebChoice | null;
  /** La familia marcada como estrategia. */
  estrategia?: DeviceStrategy | null;
}

const FAMILIA_DE_KIND: Partial<Record<DeviceStrategy, "clips" | "stent" | "web">> = {
  clips: "clips",
  stent: "stent",
  stent_cl: "stent",
  web: "web",
};

export function candidatosDe(familia: Familia, datos: DatosCandidatos): Candidato[] {
  switch (familia) {
    case "clips": {
      const lista = datos.clips ?? [];
      const colocados = datos.clipsColocados ?? [];
      const usados = new Set<string>();
      const salida: Candidato[] = [];
      // Los colocados primero (con su candidato, si la selección lo trae).
      for (const colocado of colocados) {
        const clip = lista.find((c) => c.clip_id === colocado.clip_id) ?? null;
        if (clip) usados.add(clip.clip_id);
        salida.push({ tipo: "clip", clip, colocado });
      }
      for (const clip of lista) {
        if (usados.has(clip.clip_id)) continue;
        salida.push({ tipo: "clip", clip, colocado: null });
      }
      return salida;
    }
    case "fd": {
      // Primero las que caben; el orden del dimensionado se conserva dentro de cada grupo.
      const lista = datos.fd ?? [];
      return [...lista.filter((o) => o.fits), ...lista.filter((o) => !o.fits)].map(
        (opcion): Candidato => ({ tipo: "fd", opcion }),
      );
    }
    case "web":
      return (datos.web ?? []).map((opcion): Candidato => ({ tipo: "web", opcion }));
    case "colocados": {
      const vistas = new Set<string>();
      const salida: Candidato[] = [];
      for (const it of datos.colocados ?? []) {
        const familia = FAMILIA_DE_KIND[it.kind];
        if (!familia || vistas.has(familia)) continue;
        vistas.add(familia);
        if (familia === "clips") {
          // La columna es el conjunto de clips colocados.
          const n = (datos.colocados ?? []).filter((x) => x.kind === "clips").length;
          salida.push({ tipo: "colocado", familia, label: n === 1 ? it.label : `${n} clips` });
        } else if (familia === "stent") {
          salida.push({
            tipo: "colocado", familia, label: it.label,
            diameter_mm: it.diameter_mm, length_mm: it.length_mm, coverage_pct: it.coverage_pct,
            kindStent: it.kind === "stent_cl" ? "stent_cl" : "stent",
          });
        } else {
          salida.push({ tipo: "colocado", familia, label: it.label });
        }
      }
      return salida;
    }
  }
}

/** El primer índice distinto de `a`: hacia delante primero, luego hacia atrás.
 *  Con un solo candidato repite `a`. */
function siguienteDistinto(n: number, a: number, vale: (i: number) => boolean): number {
  for (let i = a + 1; i < n; i++) if (vale(i)) return i;
  for (let i = 0; i < a; i++) if (vale(i)) return i;
  if (n > 1) return a + 1 < n ? a + 1 : 0;
  return a;
}

/** Hasta dónde puede diferir la longitud guardada de la del tramo de una talla. */
const TOLERANCIA_LARGO_MM = 0.5;

/** Las longitudes con que el plan guarda una talla desplegada: la del tramo
 *  redondeado hacia fuera (su «Aplicar» y «Usar en el plan», ver
 *  `tramoDeOpcion`) y la del tramo tal cual (el despliegue en tres clics). El
 *  plan guarda la longitud del tramo dibujado, no la desplegada estimada ni la
 *  etiquetada. */
function largosGuardados(o: FdOption): number[] {
  if (!o.deploy_arc_mm) return [];
  const [inicio, fin] = tramoDeOpcion(o.deploy_arc_mm);
  return [fin - inicio, o.deploy_arc_mm[1] - o.deploy_arc_mm[0]];
}

/** La talla que es el flow diverter guardado: mismo Ø (±0,05 mm) y la longitud
 *  guardada a menos de 0,5 mm de la de su tramo. Si casan varias, la del mismo
 *  nombre (el guardado suele ser el genérico, y entonces la primera). -1 si
 *  ninguna. */
function indiceDelDesplegado(
  candidatos: Candidato[],
  diametro: number,
  largo: number | null | undefined,
  nombre: string | null | undefined,
): number {
  const mismoD: number[] = [];
  candidatos.forEach((c, i) => {
    if (c.tipo === "fd" && Math.abs(c.opcion.diameter_mm - diametro) <= 0.05) mismoD.push(i);
  });
  const distancia = (i: number): number => {
    const c = candidatos[i];
    if (c.tipo !== "fd" || largo == null) return Infinity;
    return Math.min(Infinity, ...largosGuardados(c.opcion).map((l) => Math.abs(l - largo)));
  };
  const casan = largo == null ? mismoD : mismoD.filter((i) => distancia(i) <= TOLERANCIA_LARGO_MM);
  const n = nombre?.trim().toLowerCase();
  if (n) {
    const porNombre = casan.find((i) => {
      const c = candidatos[i];
      const o = c.tipo === "fd" ? c.opcion.name.toLowerCase() : "";
      return o !== "" && (n === o || n.startsWith(`${o} ·`));
    });
    if (porNombre !== undefined) return porNombre;
  }
  if (largo == null) return -1;
  return casan.reduce((mejor, i) => (mejor < 0 || distancia(i) < distancia(mejor) ? i : mejor), -1);
}

export function porDefecto(
  familia: Familia,
  candidatos: Candidato[],
  plan: PlanParaComparar,
): [number, number] {
  const n = candidatos.length;
  if (n === 0) return [0, 0];
  switch (familia) {
    case "clips": {
      const a = Math.max(0, candidatos.findIndex((c) => c.tipo === "clip" && c.colocado));
      // B: el primer candidato que no es un clip colocado.
      const b = siguienteDistinto(n, a, (i) => {
        const c = candidatos[i];
        return c.tipo === "clip" && !c.colocado;
      });
      return [a, b];
    }
    case "fd": {
      const d = plan.fdDesplegado;
      let a = -1;
      if (d?.diameter_mm != null) a = indiceDelDesplegado(candidatos, d.diameter_mm, d.length_mm, d.name);
      if (a < 0) a = Math.max(0, candidatos.findIndex((c) => c.tipo === "fd" && c.opcion.fits));
      return [a, siguienteDistinto(n, a, (i) => {
        const c = candidatos[i];
        return c.tipo === "fd" && c.opcion.fits;
      })];
    }
    case "web": {
      const e = plan.webElegido;
      const a = e
        ? Math.max(
            0,
            candidatos.findIndex(
              (c) =>
                c.tipo === "web" &&
                c.opcion.shape === e.shape &&
                c.opcion.width_mm === e.width_mm &&
                c.opcion.height_mm === e.height_mm,
            ),
          )
        : 0;
      return [a, siguienteDistinto(n, a, () => true)];
    }
    case "colocados": {
      const estrategia = plan.estrategia ? FAMILIA_DE_KIND[plan.estrategia] : undefined;
      const a = Math.max(
        0,
        candidatos.findIndex((c) => c.tipo === "colocado" && c.familia === estrategia),
      );
      return [a, siguienteDistinto(n, a, () => true)];
    }
  }
}

export function nombreDe(c: Candidato): string {
  switch (c.tipo) {
    case "clip":
      return c.clip?.clip_name ?? c.colocado?.name ?? "—";
    case "fd":
      return `${c.opcion.name} ${cifraCorta(c.opcion.diameter_mm)} × ${cifraCorta(c.opcion.length_mm)} mm`;
    case "web":
      return c.opcion.label;
    case "colocado":
      return c.label;
  }
}
