/* «Decisión del equipo» de la pantalla única: opcional, no bloquea nada. Misma
   llamada y mismos rótulos que el paso de Decisión; aquí se registra a nombre
   del usuario que la anota. */
import { useState } from "react";
import { api } from "../api/client";
import type { TeamDecision, TeamDecisionKey } from "../api/types";
import { ErrorNote } from "../components/PanelHead";
import { Select } from "../components/Select";
import { usePlanning } from "../store/planning";
import { useAuth } from "../store/auth";

const OPCIONES = [
  { value: "", label: "Sin registrar" },
  { value: "clipaje", label: "Clipaje" },
  { value: "endovascular", label: "Endovascular" },
  { value: "otra", label: "Otra" },
];

export function DecisionEquipoUrgencia() {
  const planning = usePlanning();
  const { user } = useAuth();
  const { sessionId, treatment } = planning;
  const [elegida, setElegida] = useState<string>(treatment?.team?.team_decision ?? "");
  const [error, setError] = useState<string | null>(null);

  const elegir = async (valor: string) => {
    if (!sessionId) return;
    setElegida(valor);
    setError(null);
    const equipo: TeamDecision = {
      team_decision: (valor || null) as TeamDecisionKey | null,
      decided_by: valor ? (user?.full_name ?? "") : "",
      other_text: "",
    };
    try {
      const res = await api.setTeamDecision(sessionId, equipo);
      // La recomendación del store la lleva, para el informe y la planificación completa.
      if (treatment) planning.setTreatment({ ...treatment, team: res.team_decision ? res : null });
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar la decisión del equipo. Vuelve a intentarlo.");
    }
  };

  return (
    <div>
      <Select label="Decisión del equipo" options={OPCIONES} value={elegida}
              onChange={(e) => void elegir(e.target.value)} />
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}
