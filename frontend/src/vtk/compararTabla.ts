/** Las filas de la tabla de diferencias medidas. Solo cifras de los
 *  dispositivos: ningún veredicto global ni «mejor». Puro. */
import type {
  ClipCandidateOut,
  ClipPlanResult,
  ClStentResult,
  FdOption,
  WebOption,
  WebSizingResult,
} from "../api/types";
import { cifra, cifraCorta } from "../lib/numero";
import type { Candidato } from "./compararCandidatos";

export type VeredictoFila = "ok" | "warn" | "fail";

export interface FilaComparacion {
  clave: string;
  etiqueta: string;
  a: string;
  b: string;
  difiere: boolean;
  veredictoA?: VeredictoFila;
  veredictoB?: VeredictoFila;
}

export interface ExtrasTabla {
  /** Solo para la aposición de un flow diverter en las filas de «fd». */
  previaA?: ClStentResult;
  previaB?: ClStentResult;
  webGlobal?: WebSizingResult;
  planClips?: ClipPlanResult;
}

interface Celda {
  etiqueta: string;
  valor: string;
  veredicto?: VeredictoFila;
}

type Celdas = Map<string, Celda>;

const NO_HAY = "—";
const SIN_COMPROBAR = "sin comprobar";
const CHOQUE = "Choque fuera del cuello";

const pct = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? NO_HAY : `${cifra(v, 1)} %`);
const mmTxt = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? NO_HAY : `${cifra(v, 1)} mm`);
const texto = (t: string | null | undefined) => (t && t.trim() ? t : NO_HAY);

function poner(m: Celdas, clave: string, etiqueta: string, valor: string, veredicto?: VeredictoFila) {
  m.set(clave, { etiqueta, valor, veredicto });
}

/** «Choque fuera del cuello» en fallo, o «Sin choque». */
function celdaChoque(m: Celdas, colision: boolean) {
  if (colision) poner(m, "choque", "Choque fuera del cuello", CHOQUE, "fail");
  else poner(m, "choque", "Choque fuera del cuello", "Sin choque");
}

function celdasClip(c: Extract<Candidato, { tipo: "clip" }>, plan?: ClipPlanResult): Celdas {
  const m: Celdas = new Map();
  const clip: ClipCandidateOut | null = c.clip;
  const fit = clip?.fit ?? null;
  const sinComprobar = clip ? SIN_COMPROBAR : NO_HAY;

  if (fit) {
    poner(m, "cubierto", "Cuello cubierto", pct(fit.neck_coverage_pct));
    celdaChoque(m, fit.collision);
    poner(m, "contactos", "Puntos de contacto", String(fit.n_contacts));
    poner(m, "angulos", "Ángulos de entrada libres", `${fit.clean_rolls} de ${fit.n_rolls}`);
  } else if (!clip && plan) {
    // Clip colocado sin candidato: lo único medido es la verificación del plan.
    poner(m, "cubierto", "Cuello cubierto", pct(plan.neck_coverage_pct));
    celdaChoque(m, plan.collision_detected);
    poner(m, "contactos", "Puntos de contacto", NO_HAY);
    poner(m, "angulos", "Ángulos de entrada libres", NO_HAY);
  } else {
    poner(m, "cubierto", "Cuello cubierto", sinComprobar);
    poner(m, "choque", "Choque fuera del cuello", sinComprobar);
    poner(m, "contactos", "Puntos de contacto", sinComprobar);
    poner(m, "angulos", "Ángulos de entrada libres", sinComprobar);
  }

  poner(m, "hoja", "Longitud de hoja", mmTxt(clip?.blade_length_mm));
  poner(m, "caida", "Caída de hoja", mmTxt(clip?.blade_drop_mm));
  if (clip) {
    const banda = `${cifraCorta(clip.closing_force_min_g)}–${cifraCorta(clip.closing_force_max_g)} g`;
    poner(m, "fuerza", "Fuerza de cierre", clip.force_provisional ? `${banda} (provisional)` : banda);
  } else {
    poner(m, "fuerza", "Fuerza de cierre", NO_HAY);
  }
  poner(m, "margen", "Margen de seguridad", mmTxt(clip?.safety_margin_mm));
  for (const cr of clip?.criteria ?? []) {
    poner(m, `criterio:${cr.key}`, cr.label, texto(cr.detail), cr.verdict);
  }
  return m;
}

function celdasFd(o: FdOption, previa?: ClStentResult): Celdas {
  const m: Celdas = new Map();
  poner(m, "cabe", "Si cabe", o.fits ? "Sí" : `No: ${texto(o.reason)}`);
  poner(m, "medida", "Ø × longitud", `${cifraCorta(o.diameter_mm)} × ${cifraCorta(o.length_mm)} mm`);
  poner(m, "desplegada", "Longitud desplegada", mmTxt(o.deployed_length_mm));
  poner(m, "alargamiento", "Alargamiento", pct(o.elongation_pct));
  poner(m, "cobertura", "Cobertura metálica en el cuello", pct(o.neck_coverage_pct));
  poner(m, "porosidad", "Porosidad en el cuello", pct(o.neck_porosity_pct));
  poner(
    m,
    "densidad",
    "Densidad de poros",
    o.neck_pore_density == null ? NO_HAY : `${cifra(o.neck_pore_density, 1)} poros/mm²`,
  );
  filasAposicion(m, previa);
  poner(m, "extremo", "Extremo estrecho", texto(o.narrow_end_note));
  return m;
}

function filasAposicion(m: Celdas, previa?: ClStentResult) {
  const ap = previa?.apposition ?? null;
  poner(m, "apos_area", "Área con hueco", pct(ap?.gap_area_pct));
  poner(m, "apos_max", "Hueco máximo", mmTxt(ap?.max_gap_mm));
  poner(m, "apos_prox", "Hueco proximal", mmTxt(ap?.proximal_gap_mm));
  poner(m, "apos_dist", "Hueco distal", mmTxt(ap?.distal_gap_mm));
}

function celdasWeb(o: WebOption | null, label: string, global?: WebSizingResult): Celdas {
  const m: Celdas = new Map();
  poner(m, "talla", "Forma y talla", texto(label));
  poner(m, "anadidos", "mm añadidos", mmTxt(o?.added_mm));
  poner(m, "objetivo", "Altura objetivo", mmTxt(o?.target_height_mm));
  poner(m, "dav", "DAV", o ? cifra(o.dav, 2) : NO_HAY);
  // `note` vacío = la talla cumple la regla al pie de la letra.
  poner(m, "regla", "Regla +1/−1", o ? (o.note ? o.note : "Cumple") : NO_HAY);
  poner(
    m,
    "indicacion",
    "Dentro de la indicación",
    global ? (global.within_indication ? "Sí" : "No") : NO_HAY,
  );
  return m;
}

function celdasColocado(
  c: Extract<Candidato, { tipo: "colocado" }>,
  extras: ExtrasTabla,
): Celdas {
  if (c.familia === "clips") {
    const m: Celdas = new Map();
    const plan = extras.planClips;
    poner(m, "cubierto", "Cuello cubierto", pct(plan?.neck_coverage_pct));
    if (!plan) poner(m, "choque", "Choque fuera del cuello", NO_HAY);
    else celdaChoque(m, plan.collision_detected);
    return m;
  }
  if (c.familia === "stent") {
    const m: Celdas = new Map();
    // Solo lo guardado en el plan (el resumen de dispositivos), nunca una vista previa.
    const medida =
      c.diameter_mm != null && c.length_mm != null
        ? `${cifraCorta(c.diameter_mm)} × ${cifraCorta(c.length_mm)} mm`
        : NO_HAY;
    poner(m, "medida", "Ø × longitud", medida);
    // `coverage_pct` guardado lleva una magnitud distinta según el tipo (el informe
    // las rotula aparte): en línea central es Ø stent / Ø vaso (razón, como el panel);
    // en el stent recto, el % del cuello cruzado por el dispositivo. Ninguna es la
    // cobertura metálica del cuello, que no se guarda.
    if (c.kindStent === "stent_cl") {
      const razon = c.coverage_pct == null ? NO_HAY : cifra(c.coverage_pct / 100, 2);
      poner(m, "ajuste", "Cobertura (stent/vaso)", razon);
    } else {
      poner(m, "cuello_cruzado", "Cuello cruzado por el dispositivo", pct(c.coverage_pct));
    }
    poner(m, "cobertura", "Cobertura metálica en el cuello", NO_HAY);
    // El tramo desplegado no se guarda: la aposición no se puede dar.
    filasAposicion(m, undefined);
    return m;
  }
  return celdasWeb(null, c.label, extras.webGlobal);
}

function celdasDe(c: Candidato, extras: ExtrasTabla, lado: "a" | "b"): Celdas {
  const previa = lado === "a" ? extras.previaA : extras.previaB;
  switch (c.tipo) {
    case "clip":
      return celdasClip(c, extras.planClips);
    case "fd":
      return celdasFd(c.opcion, previa);
    case "web":
      return celdasWeb(c.opcion, c.opcion.label, extras.webGlobal);
    case "colocado":
      return celdasColocado(c, extras);
  }
}

export function filasDe(a: Candidato, b: Candidato, extras: ExtrasTabla = {}): FilaComparacion[] {
  const ca = celdasDe(a, extras, "a");
  const cb = celdasDe(b, extras, "b");
  // Las filas de A y luego las que solo tiene B; la que falta en una columna, «—».
  const claves = [...ca.keys(), ...[...cb.keys()].filter((k) => !ca.has(k))];
  return claves.map((clave) => {
    const x = ca.get(clave);
    const y = cb.get(clave);
    const va = x?.valor ?? NO_HAY;
    const vb = y?.valor ?? NO_HAY;
    const fila: FilaComparacion = {
      clave,
      etiqueta: x?.etiqueta ?? y?.etiqueta ?? clave,
      a: va,
      b: vb,
      difiere: va !== vb,
    };
    if (x?.veredicto) fila.veredictoA = x.veredicto;
    if (y?.veredicto) fila.veredictoB = y.veredicto;
    return fila;
  });
}
