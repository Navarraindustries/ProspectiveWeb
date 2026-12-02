/* Vía rápida de urgencia: la pantalla y sus tres etapas (subida, confirmar,
   resumen), que viven aquí como estado. Comparte el store de planificación con
   el quirófano completo, por eso «Seguir en planificación completa» no reinicia
   nada. Arriba, en todas las etapas, la cabecera (paciente, hora de apertura
   y tiempo transcurrido) y la barra de etapas.

   Solo adopta la sesión del store si es una urgencia (la marca `urgencia` del
   store): volver aquí con «Atrás» desde una sesión normal empieza otra urgencia
   con el store limpio, y nunca guarda sobre aquella. Guarda el paso 4 al pasar
   de confirmar al resumen y tras cada cambio del resumen (recomendación nueva o
   decisión del equipo), nunca al montar.

   Al cambiar de etapa el botón pulsado desaparece con la etapa anterior y el
   foco caía al body: se lleva a la etapa nueva (una región con su nombre, que
   el lector de pantalla anuncia). Al entrar en la página no se mueve. */
import { useEffect, useRef, useState } from "react";
import { AppShell } from "../components/shell/AppShell";
import { PageBody } from "../components/shell/PageBody";
import { usePlanning } from "../store/planning";
import { api } from "../api/client";
import type { AneurysmLocation, TreatmentDecisionRequest } from "../api/types";
import { BarraEtapas } from "./BarraEtapas";
import { CabeceraUrgencia } from "./CabeceraUrgencia";
import { EtapaConfirmar } from "./EtapaConfirmar";
import { EtapaSubida } from "./EtapaSubida";
import { PantallaUnica } from "./PantallaUnica";
import { peticionTratamiento } from "./peticionTratamiento";
import type { DatosClinicos } from "./FormularioClinico";
import { useUrgencia } from "./useUrgencia";

export type EtapaUrgencia = "subida" | "confirmar" | "resumen";

const SIN_LOCALIZAR: AneurysmLocation = "Desconocida / No especificada";
/** El nombre de cada etapa para el lector (el rótulo de la barra de etapas). */
const NOMBRE_ETAPA: Record<EtapaUrgencia, string> = {
  subida: "Etapa: Subida", confirmar: "Etapa: Confirmar", resumen: "Etapa: Resumen",
};
/** El paso que se guarda desde el resumen: Decisión (pipeline/steps.ts). */
const PASO_RESUMEN = 4;

/** Edad en años desde la fecha de nacimiento de la cabecera (AAAAMMDD o AAAA-MM-DD). */
export function edadDesdeNacimiento(dob: string, hoy = new Date()): number | null {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec((dob ?? "").trim());
  if (!m) return null;
  const [a, mes, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  let edad = hoy.getFullYear() - a;
  if (hoy.getMonth() + 1 < mes || (hoy.getMonth() + 1 === mes && hoy.getDate() < d)) edad--;
  return edad >= 0 && edad <= 120 ? edad : null;
}

/** ¿Dos pedidos de la decisión dicen lo mismo? (lo que cambia la recomendación) */
function mismoPedido(a: TreatmentDecisionRequest, b: TreatmentDecisionRequest): boolean {
  return a.location === b.location && a.is_ruptured === b.is_ruptured
    && (a.wfns_grade ?? null) === (b.wfns_grade ?? null)
    && (a.fisher_grade ?? null) === (b.fisher_grade ?? null)
    && (a.patient_age ?? null) === (b.patient_age ?? null)
    && (a.has_comorbidities ?? false) === (b.has_comorbidities ?? false)
    && (a.prior_stroke ?? null) === (b.prior_stroke ?? null);
}

export function UrgenciaPage({ onContinuar, onAbrirCompleto, onSalir }: {
  /** «Seguir en planificación completa»: el quirófano en Dispositivos. */
  onContinuar: () => void;
  /** Las salidas por fallo: el quirófano en ese paso (Segmentación o Detección). */
  onAbrirCompleto: (paso: number) => void;
  onSalir: () => void;
}) {
  const planning = usePlanning();
  // La sesión del store es de esta pantalla solo si es una urgencia.
  const propia = planning.urgencia && !!planning.sessionId;
  // Con una urgencia en el store (restaurada, o de vuelta del quirófano) se deduce la etapa.
  const [etapa, setEtapa] = useState<EtapaUrgencia>(() =>
    !propia ? "subida"
      : planning.treatment ? "resumen"
      : planning.candidates.length > 0 ? "confirmar"
      : "subida");
  // Sin urgencia en el store, se empieza una con el store limpio: lo que hubiera
  // (una sesión normal, de otro paciente) no es de esta pantalla.
  useEffect(() => {
    if (planning.urgencia) return;
    planning.reset();
    // Sin hora todavía: la urgencia se abre al soltar el estudio (useUrgencia).
    planning.marcarUrgencia(null);
    // Solo al entrar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const trabajo = useUrgencia();
  // Los datos clínicos viven aquí, no en la etapa: sobreviven al cambio de
  // etapa (el resumen reutiliza este mismo estado).
  // Si la página arranca ya en el resumen, se parte de lo evaluado y no de un
  // formulario vacío.
  const evaluadoAlEntrar = propia && planning.treatment ? planning.treatmentInputs : null;
  const [datos, setDatos] = useState<DatosClinicos>(() => {
    const t = evaluadoAlEntrar;
    return t
      ? { roto: t.is_ruptured, wfns: t.wfns_grade ?? null, fisher: t.fisher_grade ?? null, edad: t.patient_age ?? null }
      : { roto: null, wfns: null, fisher: null, edad: null };
  });
  const { treatmentInputs, setTreatmentInputs } = planning;
  const sessionId = planning.urgencia ? planning.sessionId : null;

  // La edad se propone una vez, solo si la cabecera DICOM la trae, y no pisa
  // lo que el médico ya haya escrito.
  useEffect(() => {
    if (!sessionId) return;
    let viva = true;
    api.sessionIdentity(sessionId)
      .then((id) => {
        const edad = edadDesdeNacimiento(id.suggestion?.dob ?? "");
        if (viva && edad != null) setDatos((d) => (d.edad == null ? { ...d, edad } : d));
      })
      .catch(() => { /* sin identidad: la edad se queda vacía */ });
    return () => { viva = false; };
  }, [sessionId]);

  // Al store de planificación (lo lee la decisión). Se reescribe al cambiar el
  // paso de la cadena porque resetDownstream lo vacía al guardar la malla, y no
  // pisa una localización ya elegida.
  useEffect(() => {
    if (!sessionId || datos.roto === null) return;
    const pedido = peticionTratamiento(
      sessionId, { ...datos, roto: datos.roto }, treatmentInputs?.location ?? SIN_LOCALIZAR, treatmentInputs);
    setTreatmentInputs(pedido);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datos, sessionId, trabajo.paso]);
  const [iniciada, setIniciada] = useState(false);
  // Al terminar la cadena (candidatos ya en el store) se pasa a confirmar.
  useEffect(() => {
    if (etapa === "subida" && iniciada && trabajo.paso === "listo") setEtapa("confirmar");
  }, [etapa, iniciada, trabajo.paso]);

  // Arrancando en el resumen, lo evaluado ya está guardado: el recálculo de lo
  // mismo al montar no es nada nuevo. Tras el primer guardado, todo cuenta.
  const pedidoGuardado = useRef<TreatmentDecisionRequest | null>(evaluadoAlEntrar);
  const guardarCambio = () => {
    pedidoGuardado.current = null;
    trabajo.programarGuardado(PASO_RESUMEN);
  };
  const alRecomendar = (pedido: TreatmentDecisionRequest) => {
    if (pedidoGuardado.current && mismoPedido(pedidoGuardado.current, pedido)) return;
    guardarCambio();
  };
  const alConfirmar = () => {
    setEtapa("resumen");
    // Un fallo lo dice el resumen (`guardadoFallido`) y el siguiente cambio lo reintenta.
    void trabajo.guardar(PASO_RESUMEN).catch(() => undefined);
  };

  // El foco a la etapa nueva al cambiar (no al montar).
  const regionEtapa = useRef<HTMLElement>(null);
  const etapaAnterior = useRef(etapa);
  useEffect(() => {
    if (etapaAnterior.current === etapa) return;
    etapaAnterior.current = etapa;
    regionEtapa.current?.focus({ preventScroll: true });
  }, [etapa]);

  // El paso de la cadena solo cuenta si se lanzó en esta visita (el hook
  // arranca en «subiendo»).
  const pasoVisible = iniciada ? trabajo.paso : null;

  return (
    <AppShell crumbs={[{ label: "Pacientes", onClick: onSalir }, { label: "Urgencia" }]}>
      <PageBody className="fade-rise">
        <div data-testid="etapa-urgencia" hidden>{etapa}</div>
        <div style={{ display: "grid", gap: 14, marginBottom: 16 }}>
          {/* Cabecera y etapas, en todas las etapas de la página. */}
          <CabeceraUrgencia
            nombre={planning.urgencia ? planning.patient?.full_name : null}
            abiertaEn={planning.urgenciaAbiertaEn}
            // Recién abierta, el primer guardado apunta como referencia el principio de su sesión.
            referencia={planning.urgenciaRef ?? sessionId?.slice(0, 8)}
          />
          <BarraEtapas
            etapa={etapa}
            paso={pasoVisible}
            subida={trabajo.subida}
            conEstudio={!!sessionId && !!planning.series}
            conMalla={!!sessionId && !!planning.segmentation}
          />
        </div>
        {/* La etapa en curso, en una región que recibe el foco al cambiar (tabIndex -1:
            no entra en el orden del tabulador). Sin contorno: no es un control. */}
        <section ref={regionEtapa} tabIndex={-1} aria-label={NOMBRE_ETAPA[etapa]} style={{ outline: "none" }}>
          {etapa === "subida" && (
            <EtapaSubida
              paso={pasoVisible}
              error={trabajo.error}
              subida={trabajo.subida}
              datos={datos}
              onDatos={setDatos}
              onEmpezar={(files) => { setIniciada(true); void trabajo.empezar(files); }}
              onContinuarEstudio={() => { setIniciada(true); void trabajo.continuar(); }}
              onAbrirCompleta={onAbrirCompleto}
            />
          )}
          {etapa === "confirmar" && (
            <EtapaConfirmar
              guardar={trabajo.guardar}
              onConfirmada={alConfirmar}
              onAbrirCompleto={onAbrirCompleto}
            />
          )}
          {etapa === "resumen" && (
            <PantallaUnica
              datos={datos}
              onDatos={setDatos}
              onContinuar={onContinuar}
              guardar={trabajo.guardar}
              onRecomendacion={alRecomendar}
              onDecisionEquipo={guardarCambio}
              guardadoFallido={trabajo.guardadoFallido}
            />
          )}
        </section>
      </PageBody>
    </AppShell>
  );
}
