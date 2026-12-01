/* Etapa 3 de la vía rápida: todo en una pantalla. Visor del aneurisma
   confirmado a la izquierda; medidas, datos clínicos, localización y
   recomendación a la derecha. Cada cambio clínico o de localización recalcula
   la recomendación con la misma llamada que el paso de Decisión. Sin
   puntuaciones ni cifras de riesgo: recomendación y motivos. */
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { AttachResult, TreatmentDecisionRequest } from "../api/types";
import { AttachCaseSheet } from "../components/AttachCaseSheet";
import { Button } from "../components/Button";
import { Metric } from "../components/Metric";
import { ErrorNote } from "../components/PanelHead";
import { TeamDecisionCard } from "../components/planning/TeamDecisionCard";
import { margenTexto } from "../components/morphometry/MorphometryPanel";
import { capturaVisorB64 } from "../components/planning/capturaVisor";
import { abrirPdfEnPestana } from "../lib/abrirPdf";
import { diaYHora } from "../lib/fecha";
import { cifra } from "../lib/numero";
import { usePlanning } from "../store/planning";
import { ViewerWorkspace } from "../vtk/Viewer";
import { FormularioClinico, type DatosClinicos } from "./FormularioClinico";
import { RecomendacionUrgencia } from "./RecomendacionUrgencia";
import { peticionTratamiento } from "./peticionTratamiento";
import { SelectorLocalizacion } from "./SelectorLocalizacion";
import type { ExtraGuardado } from "./useUrgencia";

/** La edad se teclea: el recálculo espera a que se deje de escribir. */
const ESPERA_EDAD_MS = 400;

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
  const { sessionId, patient, series, morphometry: m, treatment, aneurysmSite, treatmentInputs, urgenciaAbiertaEn } = planning;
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
      const captura = await capturaVisorB64(planning.captureViewport, planning.sceneFramer);
      setEnlaceInforme(await abrirPdfEnPestana(async () => (await (captura ? api.shortReport(sessionId, captura) : api.shortReport(sessionId))).pdf_url));
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo generar el informe corto. Vuelve a intentarlo.");
    } finally {
      setInforme(false);
    }
  };

  // La hora en que se abrió la urgencia (no la de adquisición del DICOM).
  const cuando = diaYHora(urgenciaAbiertaEn);
  const calidad = series?.calidad?.nivel;
  const cabecera = [
    "Urgencia",
    patient?.full_name ?? "Paciente sin identificar",
    cuando,
    series?.modality,
    calidad ? `calidad: ${calidad}` : null,
  ].filter(Boolean).join(" · ");

  // El informe corto dice lo mismo que la pantalla: solo con la recomendación a la vista.
  const recomendacionVisible = datos.roto !== null && !calculando && !fallo && !!treatment;
  const mg = m?.margen;
  const cuelloOk = m ? (m.neck_valid ?? m.reliable) : false;

  return (
    <div style={{ display: "grid", gap: 12 }}>
      {!patient && (
        <div role="status" style={{
          fontSize: 13, padding: "8px 12px", borderRadius: "var(--radius-md)",
          background: "var(--brand-subtle)", color: "var(--brand-subtle-foreground)",
        }}>
          Paciente sin identificar: asígnalo cuando puedas.
        </div>
      )}
      <div style={{ fontSize: 15, fontWeight: 600 }}>{cabecera}</div>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 420px", gap: 16, minHeight: "65vh" }}>
        <div style={{ position: "relative", minHeight: 480, borderRadius: "var(--radius-lg)", overflow: "hidden" }}>
          {/* El visor mide su altura con height: 100 %: sin una caja de tamaño
              fijo (absoluta, a todo el hueco) se quedaba en 0 px y no se veía
              nada; el ancho 0 además llevaba Infinity a la cinta de rumbo. */}
          <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column" }}>
            <ViewerWorkspace step="morpho" />
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
          {m && (
            <div>
              <Metric label="Ø máx" value={cifra(m.max_diameter_mm, 1)} unit=" mm"
                      margin={margenTexto(mg?.lineal_mm, 1)} />
              <Metric label="Cuello" value={cuelloOk ? cifra(m.neck_mm, 1) : "—"} unit={cuelloOk ? " mm" : ""}
                      margin={cuelloOk ? margenTexto(mg?.lineal_mm, 1) : undefined} />
              <Metric label="DNR" value={cuelloOk ? cifra(m.dnr, 2) : "—"}
                      margin={cuelloOk ? margenTexto(mg?.dnr, 2) : undefined} />
              <Metric label="AR" value={cuelloOk ? cifra(m.ar, 2) : "—"}
                      margin={cuelloOk ? margenTexto(mg?.ar, 2) : undefined} />
            </div>
          )}
          <SelectorLocalizacion />
          <FormularioClinico valor={datos} onCambio={onDatos} />
          {datos.roto === null && (
            <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
              Indica si el aneurisma está roto para ver la recomendación.
            </div>
          )}
          {datos.roto !== null && calculando && (
            <div role="status" style={{ fontSize: 12, color: "var(--muted-foreground)" }}>Recalculando…</div>
          )}
          {datos.roto !== null && fallo && (
            <div role="alert" style={{ fontSize: 12, color: "var(--destructive)", display: "flex", gap: 8, alignItems: "center" }}>
              <span>{fallo}</span>
              <Button size="sm" variant="outline" onClick={() => setReintento((n) => n + 1)}>Reintentar</Button>
            </div>
          )}
          {recomendacionVisible && treatment && <RecomendacionUrgencia t={treatment} />}
          <div style={{ fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.5 }}>
            Se ha confirmado una lesión; si sospechas más de un aneurisma, revísalo en el flujo completo.
          </div>
          {/* El mismo componente que el paso de Decisión: «quién decide» se escribe, no se rellena con el usuario (F1-176). */}
          <TeamDecisionCard onGuardada={onDecisionEquipo} />
          <ErrorNote>{error}</ErrorNote>
          {avisoAdjunto && <div role="status" style={{ fontSize: 12, color: "var(--warning)" }}>{avisoAdjunto}</div>}
          {guardadoFallido && (
            <div role="status" style={{ fontSize: 12, color: "var(--warning)" }}>
              No se pudo guardar el último cambio; se volverá a intentar con el siguiente.
            </div>
          )}
          {enlaceInforme && (
            <a href={enlaceInforme} target="_blank" rel="noreferrer" style={{ fontSize: 13 }}>Abrir informe corto</a>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: "auto" }}>
            {!patient && <Button variant="outline" onClick={() => setAdjuntando(true)}>Asignar paciente</Button>}
            <Button variant="outline" onClick={() => void informeCorto()} disabled={informe || !recomendacionVisible}>
              {informe ? "Generando…" : "Informe corto PDF"}
            </Button>
            <Button onClick={onContinuar}>Seguir en planificación completa →</Button>
          </div>
        </div>
      </div>
      {sessionId && (
        <AttachCaseSheet open={adjuntando} onClose={() => setAdjuntando(false)} sessionId={sessionId}
                         onAttached={(r) => void alAdjuntar(r)} />
      )}
    </div>
  );
}
