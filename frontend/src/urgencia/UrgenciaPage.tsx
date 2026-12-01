/* Vía rápida de urgencia: esqueleto de la pantalla. Las tres etapas (subida,
   confirmar, resumen) viven aquí como estado; su contenido real llega después.
   Comparte el store de planificación con el quirófano completo, por eso
   «Seguir en planificación completa» no reinicia nada. */
import { useEffect, useRef, useState } from "react";
import { AppShell } from "../components/shell/AppShell";
import { usePlanning } from "../store/planning";
import { api } from "../api/client";
import type { AneurysmLocation } from "../api/types";
import { EtapaConfirmar } from "./EtapaConfirmar";
import { EtapaSubida } from "./EtapaSubida";
import { PantallaUnica } from "./PantallaUnica";
import { peticionTratamiento } from "./peticionTratamiento";
import type { DatosClinicos } from "./FormularioClinico";
import { useUrgencia } from "./useUrgencia";

export type EtapaUrgencia = "subida" | "confirmar" | "resumen";

const SIN_LOCALIZAR: AneurysmLocation = "Desconocida / No especificada";

/** Edad en años desde la fecha de nacimiento de la cabecera (AAAAMMDD o AAAA-MM-DD). */
export function edadDesdeNacimiento(dob: string, hoy = new Date()): number | null {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec((dob ?? "").trim());
  if (!m) return null;
  const [a, mes, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  let edad = hoy.getFullYear() - a;
  if (hoy.getMonth() + 1 < mes || (hoy.getMonth() + 1 === mes && hoy.getDate() < d)) edad--;
  return edad >= 0 && edad <= 120 ? edad : null;
}

export function UrgenciaPage({ onContinuar, onSalir }: {
  onContinuar: () => void;
  onSalir: () => void;
  onReanudar: (sessionId: string) => void;
}) {
  const planning = usePlanning();
  // Con sesión en el store (volver desde el quirófano completo) se deduce la etapa.
  const [etapa, setEtapa] = useState<EtapaUrgencia>(() =>
    !planning.sessionId ? "subida"
      : planning.treatment ? "resumen"
      : planning.candidates.length > 0 ? "confirmar"
      : "subida");
  const trabajo = useUrgencia();
  // Los datos clínicos viven aquí, no en la etapa: sobreviven al cambio de
  // etapa (el resumen reutilizará este mismo estado).
  // Si la página arranca ya en el resumen (volver desde el quirófano completo),
  // se parte de lo evaluado y no de un formulario vacío.
  const [datos, setDatos] = useState<DatosClinicos>(() => {
    const t = planning.treatment ? planning.treatmentInputs : null;
    return t
      ? { roto: t.is_ruptured, wfns: t.wfns_grade, fisher: t.fisher_grade, edad: t.patient_age }
      : { roto: null, wfns: null, fisher: null, edad: null };
  });
  const { sessionId, treatmentInputs, setTreatmentInputs } = planning;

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

  // Al entrar en el resumen por primera vez queda guardado el paso 4.
  const guardadoResumen = useRef(false);
  useEffect(() => {
    if (etapa !== "resumen" || guardadoResumen.current) return;
    guardadoResumen.current = true;
    void trabajo.guardar(4).catch(() => { /* «Guardar progreso» lo reintenta en la planificación completa */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [etapa]);

  return (
    <AppShell crumbs={[{ label: "Pacientes", onClick: onSalir }, { label: "Urgencia" }]}>
      <div data-testid="etapa-urgencia" hidden>{etapa}</div>
      {etapa === "subida" && (
        <EtapaSubida
          paso={iniciada ? trabajo.paso : null}
          error={trabajo.error}
          subida={trabajo.subida}
          datos={datos}
          onDatos={setDatos}
          onEmpezar={(files) => { setIniciada(true); void trabajo.empezar(files); }}
          onAbrirCompleta={onContinuar}
        />
      )}
      {etapa === "confirmar" && (
        <EtapaConfirmar
          guardar={trabajo.guardar}
          onConfirmada={() => setEtapa("resumen")}
          onAbrirCompleto={onContinuar}
        />
      )}
      {etapa === "resumen" && <PantallaUnica datos={datos} onDatos={setDatos} onContinuar={onContinuar} />}
    </AppShell>
  );
}
