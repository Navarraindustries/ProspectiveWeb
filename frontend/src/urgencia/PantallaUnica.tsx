/* Etapa 3 de la vía rápida: todo en una pantalla. Visor del aneurisma
   confirmado a la izquierda; medidas, datos clínicos, localización y
   recomendación a la derecha. Cada cambio clínico o de localización recalcula
   la recomendación con la misma llamada que el paso de Decisión. Sin
   puntuaciones ni cifras de riesgo: recomendación y motivos.

   Con las piezas de la app: las medidas en tarjetas `Metric` (cifra grande y
   margen; la que falta dice por qué y cómo medirla), los datos clínicos y la
   localización en una `Card` como en la espera, la recomendación destacada en
   cristal y la franja «Paciente sin identificar» con su botón dentro. */
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { AttachResult, TreatmentDecisionRequest } from "../api/types";
import { AttachCaseSheet } from "../components/AttachCaseSheet";
import { Button } from "../components/Button";
import { Metric } from "../components/Metric";
import { Card, ErrorNote, SectionLabel } from "../components/PanelHead";
import { TeamDecisionCard } from "../components/planning/TeamDecisionCard";
import { margenTexto } from "../components/morphometry/MorphometryPanel";
import { extrasInformeCorto } from "../components/planning/capturaVisor";
import { abrirPdfEnPestana } from "../lib/abrirPdf";
import { useTableta } from "../hooks/useEstrecho";
import { cifra } from "../lib/numero";
import { usePlanning } from "../store/planning";
import { ViewerWorkspace } from "../vtk/Viewer";
import { FormularioClinico, type DatosClinicos } from "./FormularioClinico";
import { RecomendacionUrgencia } from "./RecomendacionUrgencia";
import { peticionTratamiento } from "./peticionTratamiento";
import { SelectorLocalizacion, sitioCorto } from "./SelectorLocalizacion";
import type { ExtraGuardado } from "./useUrgencia";

/** La edad se teclea: el recálculo espera a que se deje de escribir. */
const ESPERA_EDAD_MS = 400;

const TEXTO = { fontSize: "var(--text-desc)", color: "var(--muted-foreground)", lineHeight: 1.5, margin: 0 } as const;
/** El cuello no se mide solo en la vía rápida: se marca a mano en Morfometría. */
const NO_MEDIDO = { value: "No medido", nota: "Márcalo en el flujo completo" } as const;

export function PantallaUnica({ datos, onDatos, onContinuar, guardar, onRecomendacion, onDecisionEquipo, guardadoFallido = false }: {
  /** Los datos clínicos viven en la página y sobreviven al cambio de etapa. */
  datos: DatosClinicos;
  onDatos: (d: DatosClinicos) => void;
  onContinuar: () => void;
  /** El guardado de la urgencia (en fila con los demás). */
  guardar: (paso: number, extra?: ExtraGuardado) => Promise<void>;
  /** Llegó una recomendación nueva (ya escrita en la sesión viva): la página la guarda. */
  onRecomendacion: (pedido: TreatmentDecisionRequest) => void;
  /** Se registró la decisión del equipo en la sesión viva: la página la guarda. */
  onDecisionEquipo: () => void;
  /** El último guardado automático falló. */
  guardadoFallido?: boolean;
}) {
  const planning = usePlanning();
  const { sessionId, patient, series, morphometry: m, treatment, aneurysmSite, treatmentInputs } = planning;
  const tableta = useTableta();
  const [adjuntando, setAdjuntando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [informe, setInforme] = useState(false);
  const [enlaceInforme, setEnlaceInforme] = useState<string | null>(null);
  const [avisoAdjunto, setAvisoAdjunto] = useState<string | null>(null);
  // Mientras se recalcula, o si falla, la recomendación anterior no se enseña:
  // ya no corresponde a lo que hay en el formulario.
  const [calculando, setCalculando] = useState(false);
  const [fallo, setFallo] = useState<string | null>(null);
  const [reintento, setReintento] = useState(0);
  const edadEnviada = useRef(datos.edad);

  // Recalcula con cada cambio clínico o de localización. Hace falta saber si
  // está roto y dónde está: sin eso no hay recomendación. Una respuesta tardía
  // de un cambio anterior no pisa la última.
  useEffect(() => {
    if (!sessionId || !aneurysmSite || datos.roto === null) return;
    const pedido = peticionTratamiento(
      sessionId, { ...datos, roto: datos.roto }, aneurysmSite, treatmentInputs);
    let viva = true;
    setCalculando(true);
    setFallo(null);
    const espera = datos.edad !== edadEnviada.current ? ESPERA_EDAD_MS : 0;
    const timer = setTimeout(() => {
      edadEnviada.current = datos.edad;
      api.treatmentDecision(pedido)
        .then((res) => {
          if (!viva) return;
          planning.setTreatmentInputs(pedido);
          planning.setTreatment(res);
          setCalculando(false);
          onRecomendacion(pedido);
        })
        .catch((e) => {
          if (!viva) return;
          planning.setTreatment(null);
          setFallo(e instanceof Error ? e.message : "No se pudo calcular la recomendación.");
          setCalculando(false);
        });
    }, espera);
    return () => { viva = false; clearTimeout(timer); };
    // Solo lo clínico y la localización lanzan el cálculo; el resto del store lo escribe él mismo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, aneurysmSite, datos, reintento]);

  const alAdjuntar = async (r: AttachResult) => {
    planning.setPatient(r.patient);
    planning.setCase(r.case_id, r.case_label);
    planning.setImagingStudyId(r.imaging_study_id);
    if (!sessionId) return;
    try {
      await guardar(4, { patient_id: r.patient.id, study_id: r.case_id, imaging_study_id: r.imaging_study_id });
    } catch {
      setAvisoAdjunto("El paciente quedó asignado, pero no se pudo guardar la sesión. Se guardará al seguir en la planificación completa.");
    }
  };

  const informeCorto = async () => {
    if (!sessionId) return;
    setInforme(true);
    setError(null);
    setEnlaceInforme(null);
    try {
      const extra = await extrasInformeCorto(planning);
      setEnlaceInforme(await abrirPdfEnPestana(async () => (await api.shortReport(sessionId, extra)).pdf_url));
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo generar el informe corto. Vuelve a intentarlo.");
    } finally {
      setInforme(false);
    }
  };

  // «Urgencia», el paciente y la hora de apertura van en la cabecera de la
  // página (CabeceraUrgencia); aquí queda lo del estudio.
  const calidad = series?.calidad?.nivel;
  const estudio = [series?.modality, calidad ? `calidad: ${calidad}` : null].filter(Boolean).join(" · ");

  // El informe corto dice lo mismo que la pantalla: solo con la recomendación a la vista.
  const recomendacionVisible = datos.roto !== null && !calculando && !fallo && !!treatment;
  const mg = m?.margen;
  const cuelloOk = m ? (m.neck_valid ?? m.reliable) : false;

  return (
    <div style={{ display: "grid", gap: 12 }}>
      {!patient && (
        // El aviso de la app (Morfometría, el acceso), con la acción dentro.
        <div role="status" style={{
          display: "flex", alignItems: "center", gap: "8px 12px", flexWrap: "wrap",
          padding: "8px 8px 8px 14px", borderRadius: "var(--radius-md)",
          fontSize: "var(--text-body)", color: "var(--warning)", background: "var(--warning-bg)",
          border: "1px solid color-mix(in srgb, var(--warning) 40%, transparent)",
        }}>
          <span style={{ flex: "1 1 220px", minWidth: 0 }}>Paciente sin identificar: asígnalo cuando puedas.</span>
          <Button size="sm" variant="outline" onClick={() => setAdjuntando(true)}>Asignar paciente</Button>
        </div>
      )}
      {estudio && <div style={TEXTO}>{estudio}</div>}
      <div style={{
        display: "grid", gap: 16, alignItems: "stretch",
        gridTemplateColumns: tableta ? "minmax(0, 1fr)" : "minmax(0, 1.65fr) minmax(320px, 1fr)",
      }}>
        <section aria-label="Visor" style={{
          position: "relative", minHeight: tableta ? 380 : 520, borderRadius: "var(--radius-lg)", overflow: "hidden",
        }}>
          {/* El visor mide su altura con height: 100 %: sin una caja de tamaño
              fijo (absoluta, a todo el hueco) se quedaba en 0 px y no se veía
              nada; el ancho 0 además llevaba Infinity a la cinta de rumbo. */}
          <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column" }}>
            <ViewerWorkspace step="morpho" />
          </div>
        </section>
        <aside aria-label="Resumen" style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
          {m && (
            <Card>
              <SectionLabel>Medidas</SectionLabel>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
                <Metric tarjeta label="Ø máx" value={cifra(m.max_diameter_mm, 1)} unit=" mm"
                        margin={margenTexto(mg?.lineal_mm, 1)} />
                {cuelloOk
                  ? <Metric tarjeta label="Cuello" value={cifra(m.neck_mm, 1)} unit=" mm" margin={margenTexto(mg?.lineal_mm, 1)} />
                  : <Metric tarjeta sinDato label="Cuello" {...NO_MEDIDO} />}
                {cuelloOk
                  ? <Metric tarjeta label="DNR" value={cifra(m.dnr, 2)} margin={margenTexto(mg?.dnr, 2)} />
                  : <Metric tarjeta sinDato label="DNR" value="Sin cuello" />}
                {cuelloOk
                  ? <Metric tarjeta label="AR" value={cifra(m.ar, 2)} margin={margenTexto(mg?.ar, 2)} />
                  : <Metric tarjeta sinDato label="AR" value="Sin cuello" />}
              </div>
            </Card>
          )}
          <Card>
            <SectionLabel>Datos clínicos</SectionLabel>
            <FormularioClinico valor={datos} onCambio={onDatos} />
            <div style={{ marginTop: 14 }}>
              <SelectorLocalizacion />
            </div>
          </Card>
          {datos.roto === null && (
            <p style={TEXTO}>Indica si el aneurisma está roto para ver la recomendación.</p>
          )}
          {datos.roto !== null && calculando && (
            <div role="status" style={{ ...TEXTO, fontFamily: "var(--font-mono)" }}>Recalculando…</div>
          )}
          {datos.roto !== null && fallo && (
            <div role="alert" style={{ ...TEXTO, color: "var(--destructive-text)", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span>{fallo}</span>
              <Button size="sm" variant="outline" onClick={() => setReintento((n) => n + 1)}>Reintentar</Button>
            </div>
          )}
          {recomendacionVisible && treatment && (
            <RecomendacionUrgencia t={treatment} sitio={aneurysmSite ? sitioCorto(aneurysmSite) : null} roto={datos.roto} />
          )}
          <p style={TEXTO}>
            Se ha confirmado una lesión; si sospechas más de un aneurisma, revísalo en el flujo completo.
          </p>
          {/* El mismo componente que el paso de Decisión: «quién decide» se escribe, no se rellena con el usuario (F1-176). */}
          <TeamDecisionCard onGuardada={onDecisionEquipo} />
          <ErrorNote>{error}</ErrorNote>
          {avisoAdjunto && <div role="status" style={{ ...TEXTO, color: "var(--warning)" }}>{avisoAdjunto}</div>}
          {guardadoFallido && (
            <div role="status" style={{ ...TEXTO, color: "var(--warning)" }}>
              No se pudo guardar el último cambio; se volverá a intentar con el siguiente.
            </div>
          )}
          {enlaceInforme && (
            <a href={enlaceInforme} target="_blank" rel="noreferrer" style={{ fontSize: "var(--text-desc)", color: "var(--data)" }}>Abrir informe corto</a>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: "auto" }}>
            <Button variant="outline" onClick={() => void informeCorto()} disabled={informe || !recomendacionVisible}>
              {informe ? "Generando…" : "Informe corto PDF"}
            </Button>
            <Button onClick={onContinuar}>Seguir en planificación completa →</Button>
          </div>
        </aside>
      </div>
      {sessionId && (
        <AttachCaseSheet open={adjuntando} onClose={() => setAdjuntando(false)} sessionId={sessionId}
                         onAttached={(r) => void alAdjuntar(r)} />
      )}
    </div>
  );
}
