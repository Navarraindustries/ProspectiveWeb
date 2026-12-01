/* Etapa 2 de la vía rápida: el médico confirma cuál es la lesión y la
   localiza. El candidato confirmado es el que se mide: aquí van juntos. */
import { useRef, useState } from "react";
import { api } from "../api/client";
import type { LesionConfirmation } from "../api/types";
import { Button } from "../components/Button";
import { ErrorNote } from "../components/PanelHead";
import { LesionConfirm } from "../components/planning/LesionConfirm";
import { usePlanning } from "../store/planning";
import { ViewerWorkspace } from "../vtk/Viewer";
import { SelectorLocalizacion } from "./SelectorLocalizacion";

/** Detección en el flujo completo (pipeline/steps.ts): la malla ya está hecha. */
const PASO_DETECCION = 2;

export function EtapaConfirmar({ guardar, onConfirmada, onAbrirCompleto }: {
  guardar: (paso: number) => Promise<void>;
  onConfirmada: () => void;
  /** Lleva a la planificación completa, en ese paso. */
  onAbrirCompleto: (paso: number) => void;
}) {
  const planning = usePlanning();
  const { sessionId, aneurysmSite, allCandidates } = planning;
  const [confirmacion, setConfirmacion] = useState<LesionConfirmation | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fueraDeLista, setFueraDeLista] = useState(false);
  // La confirmación vigente, leída al acabar de medir: si cambió mientras se
  // medía, la medida es de otro candidato y no se avanza con ella.
  const vigente = useRef<LesionConfirmation | null>(null);

  // Vale cualquier confirmación que traiga candidato (también una marca a
  // mano, que crea uno manual); «sin aneurisma» no dice qué medir.
  const idConfirmado = confirmacion?.candidate_id ?? null;
  const sinCandidato = confirmacion != null && !idConfirmado;
  const salidaAlCompleto = sinCandidato || fueraDeLista;
  const puede = !!sessionId && !!idConfirmado && !!aneurysmSite && !ocupado;

  const continuar = async () => {
    if (!sessionId || !idConfirmado) return;
    setOcupado(true);
    setError(null);
    try {
      // Elegirlo en el store antes de medir: cambiar la elección vacía la
      // morfometría, y la medida de este candidato llega después.
      const idx = allCandidates.findIndex((c) => c.id === idConfirmado);
      if (idx < 0) {
        setFueraDeLista(true);
        return;
      }
      planning.setSelectedCandidate(idx);
      const m = await api.morphometry(sessionId, idConfirmado);
      if ((vigente.current?.candidate_id ?? null) !== idConfirmado) {
        setError("La confirmación cambió mientras se medía: vuelve a pulsar «Continuar».");
        return;
      }
      planning.setMorphometry(m);
      await guardar(2);
      onConfirmada();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo medir la lesión. Vuelve a intentarlo.");
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 380px", gap: 16, minHeight: "70vh" }}>
      <div style={{ position: "relative", minHeight: 480, borderRadius: "var(--radius-lg)", overflow: "hidden" }}>
        {/* El visor mide su altura con height: 100 %: sin una caja de tamaño
            fijo (absoluta, a todo el hueco) se quedaba en 0 px y no se veía
            nada; el ancho 0 además llevaba Infinity a la cinta de rumbo. */}
        <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column" }}>
          <ViewerWorkspace step="detect" />
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ fontSize: 15, fontWeight: 600 }}>Confirma la lesión</div>
        <div style={{ fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.5 }}>
          Elige el candidato que es el aneurisma y márcalo; sin las dos cosas no se avanza.
        </div>
        {/* Mientras se mide no se cambia la confirmación: el candidato medido es el confirmado. */}
        <fieldset disabled={ocupado} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <LesionConfirm onConfirmacion={(c) => { vigente.current = c; setConfirmacion(c); setFueraDeLista(false); }} />
        </fieldset>
        <SelectorLocalizacion />
        <ErrorNote>{error}</ErrorNote>
        {salidaAlCompleto && (
          <div role="status" style={{ fontSize: 12, color: "var(--warning)", lineHeight: 1.5 }}>
            {fueraDeLista
              ? "El candidato confirmado no está en la lista de esta sesión: no se puede medir aquí."
              : "La confirmación no señala ningún candidato que medir: sigue en la planificación completa."}
          </div>
        )}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: "auto" }}>
          <Button onClick={() => void continuar()} disabled={!puede}>
            {ocupado ? "Midiendo…" : "Continuar"}
          </Button>
          <Button variant="ghost" onClick={() => onAbrirCompleto(PASO_DETECCION)}>Ninguno es el aneurisma</Button>
          {salidaAlCompleto && (
            <Button variant="outline" onClick={() => onAbrirCompleto(PASO_DETECCION)}>Abrir en planificación completa</Button>
          )}
        </div>
      </div>
    </div>
  );
}
