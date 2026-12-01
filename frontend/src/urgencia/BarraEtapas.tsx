/* Barra de etapas de la vía rápida: Subida → Segmentación → Detección →
   Confirmar → Resumen, con el aspecto del carril de pasos del quirófano
   (`StepDock`): el mismo círculo por paso (hecho ✓ en verde, en curso con el
   aro de su tramo, pendiente en cristal), sobre una pastilla de cristal.

   Cada etapa lleva una línea corta de estado en mono («En cola»,
   «Segmentando…», «30 de 120») y la que está en curso, su barra de progreso:
   la de la subida avanza con los ficheros enviados; las del servidor, que no
   dicen cuánto les falta, son indeterminadas. «En cola» no lleva barra: no
   avanza nada hasta que le toque. */
import type { CSSProperties } from "react";
import { Icon } from "../components/Icon";
import { ProgressBar } from "../components/ProgressBar";
import { estiloPaso, type AspectoPaso } from "../components/stepper/StepDock";
import { useMovil, useTableta } from "../hooks/useEstrecho";
import { tramoDePaso } from "../lib/pacientes";
import { glass } from "../styles/glass";
import type { EtapaUrgencia } from "./UrgenciaPage";
import type { PasoTrabajo } from "./useUrgencia";

export type EstadoEtapa = "hecha" | "en_curso" | "pendiente" | "fallo";

export interface Etapa {
  clave: string;
  rotulo: string;
  estado: EstadoEtapa;
  /** Línea corta bajo el rótulo. */
  linea: string;
  /** Porcentaje (0–100), indeterminado o sin barra. */
  progreso: number | "indeterminado" | null;
}

export interface EntradaEtapas {
  /** La etapa de la página. */
  etapa: EtapaUrgencia;
  /** El paso de la cadena, o null si no se ha lanzado en esta visita. */
  paso: PasoTrabajo | null;
  subida: { enviados: number; total: number } | null;
  /** La urgencia ya tiene el estudio subido (serie en el store). */
  conEstudio: boolean;
  /** Y la malla de vasos. */
  conMalla: boolean;
}

/** Las cinco etapas: rótulo, lo que hacen (la línea cuando no están en curso)
 *  y el paso del flujo completo al que equivalen, que da el color de su tramo. */
const ETAPAS = [
  { clave: "subida", rotulo: "Subida", que: "Estudio DICOM", pasoFlujo: 1 },
  { clave: "segmentacion", rotulo: "Segmentación", que: "Vasos", pasoFlujo: 2 },
  { clave: "deteccion", rotulo: "Detección", que: "Busca el saco", pasoFlujo: 3 },
  { clave: "confirmar", rotulo: "Confirmar", que: "Candidato y sitio", pasoFlujo: 3 },
  { clave: "resumen", rotulo: "Resumen", que: "Medidas y vía", pasoFlujo: 5 },
] as const;

const SUBIDA = 0, SEGMENTACION = 1, DETECCION = 2, CONFIRMAR = 3, RESUMEN = 4;

/** Cuántas etapas van hechas, cuál está en curso (o ninguna) y si esa falló. */
function situacion({ etapa, paso, conEstudio, conMalla }: EntradaEtapas): { hechas: number; actual: number | null; fallo: boolean } {
  if (etapa === "resumen") return { hechas: RESUMEN, actual: RESUMEN, fallo: false };
  if (etapa === "confirmar") return { hechas: CONFIRMAR, actual: CONFIRMAR, fallo: false };
  // Lo que ya tiene la urgencia (reabierta, o la cadena a medias).
  const hechasPorDatos = !conEstudio ? 0 : conMalla ? DETECCION : SEGMENTACION;
  switch (paso) {
    case null:
      // Sin estudio, se espera la subida; reabierta, nada está en curso hasta
      // que el médico decida seguir.
      return conEstudio ? { hechas: hechasPorDatos, actual: null, fallo: false } : { hechas: 0, actual: SUBIDA, fallo: false };
    case "subiendo":
    case "guardando":
      return { hechas: 0, actual: SUBIDA, fallo: false };
    case "en_cola":
    case "segmentando":
      return { hechas: SEGMENTACION, actual: SEGMENTACION, fallo: false };
    case "detectando":
      return { hechas: DETECCION, actual: DETECCION, fallo: false };
    case "listo":
      return { hechas: CONFIRMAR, actual: CONFIRMAR, fallo: false };
    case "sin_candidatos":
      return { hechas: DETECCION, actual: DETECCION, fallo: true };
    case "error":
      // Falla la etapa a la que le falta su resultado.
      return { hechas: hechasPorDatos, actual: hechasPorDatos, fallo: true };
  }
}

/** La línea de la etapa en curso (o la que falló). */
function lineaActual(i: number, { etapa, paso, subida }: EntradaEtapas, fallo: boolean): Pick<Etapa, "linea" | "progreso"> {
  if (fallo) return { linea: paso === "sin_candidatos" ? "Sin candidatos" : "Falló", progreso: null };
  if (i === SUBIDA) {
    if (paso === "subiendo") {
      return subida && subida.total > 0
        ? { linea: `${subida.enviados} de ${subida.total}`, progreso: Math.round((subida.enviados / subida.total) * 100) }
        : { linea: "Subiendo…", progreso: "indeterminado" };
    }
    if (paso === "guardando") return { linea: "Guardando…", progreso: "indeterminado" };
    return { linea: "Esperando el estudio", progreso: null };
  }
  if (i === SEGMENTACION) {
    return paso === "en_cola" ? { linea: "En cola", progreso: null } : { linea: "Segmentando…", progreso: "indeterminado" };
  }
  if (i === DETECCION) return { linea: "Buscando el saco…", progreso: "indeterminado" };
  if (i === CONFIRMAR) return { linea: "Elige el candidato", progreso: null };
  return { linea: etapa === "resumen" ? "Revisa y decide" : ETAPAS[i].que, progreso: null };
}

export function etapasUrgencia(e: EntradaEtapas): Etapa[] {
  const { hechas, actual, fallo } = situacion(e);
  return ETAPAS.map((x, i) => {
    const estado: EstadoEtapa = i < hechas ? "hecha" : i === actual ? (fallo ? "fallo" : "en_curso") : "pendiente";
    const enCurso = estado === "en_curso" || estado === "fallo";
    return {
      clave: x.clave, rotulo: x.rotulo, estado,
      ...(enCurso ? lineaActual(i, e, fallo) : { linea: x.que, progreso: null }),
    };
  });
}

const ASPECTO: Record<EstadoEtapa, AspectoPaso> = {
  hecha: "hecho", en_curso: "activo", pendiente: "pendiente", fallo: "fallo",
};
const PARA_LECTOR: Record<EstadoEtapa, string> = {
  hecha: "hecha", en_curso: "en curso", pendiente: "pendiente", fallo: "falló",
};
/** Solo para el lector de pantalla (el círculo ya lo dice a la vista). */
const SOLO_LECTOR: CSSProperties = {
  position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap",
};
/** El lado del círculo: el del dock compacto (no se pulsa, no necesita 44 px). */
const LADO = 36;

/** La línea de estado y la barra de progreso de una etapa. */
function Detalle({ etapa }: { etapa: Etapa }) {
  return (
    <>
      <span className="truncate" style={{
        fontFamily: "var(--font-mono)", fontSize: "var(--text-micro)", minWidth: 0,
        color: etapa.estado === "fallo" ? "var(--destructive-text)" : "var(--muted-foreground)",
      }}>
        {etapa.linea}
      </span>
      {etapa.progreso !== null && <ProgressBar value={etapa.progreso === "indeterminado" ? undefined : etapa.progreso} />}
    </>
  );
}

const ROTULO: CSSProperties = { fontSize: 13, fontWeight: 600, color: "var(--foreground)", minWidth: 0 };

export function BarraEtapas(props: EntradaEtapas) {
  const etapas = etapasUrgencia(props);
  // En tableta solo la etapa en curso conserva su línea. En móvil las cinco
  // columnas no dan para rótulos: quedan los círculos, y la etapa en curso
  // (rótulo, línea y barra) va debajo, a todo el ancho.
  const tableta = useTableta();
  const movil = useMovil();
  const actual = etapas.find((x) => x.estado === "en_curso" || x.estado === "fallo");
  return (
    <nav
      aria-label="Etapas de la urgencia"
      data-glass
      style={{ ...glass("normal"), borderRadius: "var(--radius-xl)", padding: 8 }}
    >
      <ol style={{
        listStyle: "none", margin: 0, padding: 0,
        display: "grid", gridTemplateColumns: `repeat(${etapas.length}, minmax(0, 1fr))`, gap: 6,
      }}>
        {etapas.map((x, i) => {
          const enCurso = x.estado === "en_curso" || x.estado === "fallo";
          return (
            <li
              key={x.clave}
              data-estado={x.estado}
              aria-current={x.estado === "en_curso" ? "step" : undefined}
              style={{
                position: "relative", minWidth: 0,
                display: "flex", flexDirection: "column", gap: 6,
                alignItems: movil ? "center" : "stretch",
                padding: movil ? 6 : "8px 10px", borderRadius: "var(--radius-lg)",
                // La etapa en curso se levanta como el paso activo del dock.
                background: enCurso ? "var(--glass-hover)" : "transparent",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <span aria-hidden style={estiloPaso(ASPECTO[x.estado], {
                  lado: LADO, acento: `var(--tramo-${tramoDePaso(ETAPAS[i].pasoFlujo)})`, cifraActiva: 14,
                })}>
                  {x.estado === "hecha" ? <Icon name="STATUS_OK" size={16} />
                    : x.estado === "fallo" ? <Icon name="STATUS_FAIL" size={16} />
                    : i + 1}
                </span>
                {movil
                  ? <span style={SOLO_LECTOR}>{x.rotulo}</span>
                  : <span className="truncate" style={ROTULO}>{x.rotulo}</span>}
                {/* En móvil la línea de la etapa en curso se ve debajo (oculta al lector): aquí se le dice. */}
                <span style={SOLO_LECTOR}>{PARA_LECTOR[x.estado]}{movil && enCurso ? `: ${x.linea}` : ""}</span>
              </div>
              {!movil && (!tableta || enCurso) && <Detalle etapa={x} />}
            </li>
          );
        })}
      </ol>
      {movil && actual && (
        <div aria-hidden style={{ display: "grid", gap: 6, padding: "8px 10px 4px" }}>
          <span style={ROTULO}>{actual.rotulo}</span>
          <Detalle etapa={actual} />
        </div>
      )}
    </nav>
  );
}
