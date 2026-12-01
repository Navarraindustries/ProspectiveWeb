/* Vía rápida de urgencia: esqueleto de la pantalla. Las tres etapas (subida,
   confirmar, resumen) viven aquí como estado; su contenido real llega después.
   Comparte el store de planificación con el quirófano completo, por eso
   «Seguir en planificación completa» no reinicia nada. */
import { useState } from "react";
import { AppShell } from "../components/shell/AppShell";
import { usePlanning } from "../store/planning";

export type EtapaUrgencia = "subida" | "confirmar" | "resumen";

export function UrgenciaPage({ onContinuar, onSalir }: {
  onContinuar: () => void;
  onSalir: () => void;
  onReanudar: (sessionId: string) => void;
}) {
  const planning = usePlanning();
  // Con sesión en el store (volver desde el quirófano completo) se deduce la etapa.
  const [etapa] = useState<EtapaUrgencia>(() =>
    !planning.sessionId ? "subida"
      : planning.treatment ? "resumen"
      : planning.candidates.length > 0 ? "confirmar"
      : "subida");

  return (
    <AppShell crumbs={[{ label: "Pacientes", onClick: onSalir }, { label: "Urgencia" }]}>
      <div data-testid="etapa-urgencia" hidden>{etapa}</div>
      {etapa === "subida" && <p>Sube el estudio del paciente para empezar.</p>}
      {etapa === "confirmar" && <p>Confirma la lesión y márcala.</p>}
      {etapa === "resumen" && (
        <button type="button" onClick={onContinuar}>Seguir en planificación completa</button>
      )}
    </AppShell>
  );
}
