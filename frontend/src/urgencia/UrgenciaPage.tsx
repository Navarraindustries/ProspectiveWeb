/* Vía rápida de urgencia: esqueleto de la pantalla. Las tres etapas (subida,
   confirmar, resumen) viven aquí como estado; su contenido real llega después.
   Comparte el store de planificación con el quirófano completo, por eso
   «Seguir en planificación completa» no reinicia nada. */
import { useEffect, useState } from "react";
import { AppShell } from "../components/shell/AppShell";
import { usePlanning } from "../store/planning";
import { EtapaSubida } from "./EtapaSubida";
import { useUrgencia } from "./useUrgencia";

export type EtapaUrgencia = "subida" | "confirmar" | "resumen";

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
  const [iniciada, setIniciada] = useState(false);
  // Al terminar la cadena (candidatos ya en el store) se pasa a confirmar.
  useEffect(() => {
    if (etapa === "subida" && iniciada && trabajo.paso === "listo") setEtapa("confirmar");
  }, [etapa, iniciada, trabajo.paso]);

  return (
    <AppShell crumbs={[{ label: "Pacientes", onClick: onSalir }, { label: "Urgencia" }]}>
      <div data-testid="etapa-urgencia" hidden>{etapa}</div>
      {etapa === "subida" && (
        <EtapaSubida
          paso={iniciada ? trabajo.paso : null}
          error={trabajo.error}
          subida={trabajo.subida}
          onEmpezar={(files) => { setIniciada(true); void trabajo.empezar(files); }}
          onAbrirCompleta={onContinuar}
        />
      )}
      {etapa === "confirmar" && <p>Confirma la lesión y márcala.</p>}
      {etapa === "resumen" && (
        <button type="button" onClick={onContinuar}>Seguir en planificación completa</button>
      )}
    </AppShell>
  );
}
