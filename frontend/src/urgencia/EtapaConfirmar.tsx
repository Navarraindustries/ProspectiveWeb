/* Etapa 2 de la vía rápida: el médico confirma cuál es la lesión y la
   localiza. El candidato confirmado es el que se mide: aquí van juntos.

   Disposición de la consola, como la espera: el visor a la izquierda y en
   grande, con los candidatos como botones encima («1 · 11,8 mm»); a la
   derecha, la confirmación (`LesionConfirm`, la misma del paso de
   Detección) y la localización con pastillas. Elegir un candidato no lo
   confirma: eso lo hace el botón de `LesionConfirm`. */
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { AneurysmCandidate, LesionConfirmation } from "../api/types";
import { Button } from "../components/Button";
import { Card, ErrorNote, SectionLabel } from "../components/PanelHead";
import { LesionConfirm } from "../components/planning/LesionConfirm";
import { candidateNameAt, isManual } from "../components/planning/detectCopy";
import { useTableta } from "../hooks/useEstrecho";
import { cifra } from "../lib/numero";
import { usePlanning } from "../store/planning";
import { glass } from "../styles/glass";
import { ViewerWorkspace } from "../vtk/Viewer";
import { cajaVisor, TEXTO } from "./estiloUrgencia";
import { SelectorLocalizacion } from "./SelectorLocalizacion";

/** Detección en el flujo completo (pipeline/steps.ts): la malla ya está hecha. */
const PASO_DETECCION = 2;

/** El botón de un candidato: el número con que lo rotulan el visor y el panel
 *  («1», o «D1» si está descartado) y su Ø; uno marcado a mano no tiene Ø. */
export function rotuloCandidato(
  accepted: readonly AneurysmCandidate[], rejected: readonly AneurysmCandidate[], idx: number,
): { texto: string; nombre: string } {
  const c = idx < accepted.length ? accepted[idx] : rejected[idx - accepted.length];
  if (!c || isManual(c)) return { texto: "Marcado a mano", nombre: "Marcado a mano" };
  const nombre = candidateNameAt(accepted, rejected, idx) ?? `Candidato ${idx + 1}`;
  const n = /(D?\d+)$/.exec(nombre)?.[1] ?? String(idx + 1);
  const texto = c.max_diameter_mm > 0 ? `${n} · ${cifra(c.max_diameter_mm, 1)} mm` : n;
  return { texto, nombre: c.max_diameter_mm > 0 ? `${nombre} · ${cifra(c.max_diameter_mm, 1)} mm` : nombre };
}

const CAMBIO_AL_MEDIR = "La confirmación cambió mientras se medía: vuelve a pulsar «Continuar».";

/** El botón del candidato elegido, dentro de la barra. */
const ELEGIDO = "[aria-pressed=true]";

/** Los candidatos sobre el visor. Eligen como un clic en la malla: los que el
 *  visor deja elegir (los descartados solo si se enseñan en 3D), por su
 *  índice en `allCandidates`.
 *
 *  Una sola fila: con una docena de candidatos, la barra en varias filas
 *  tapaba un cuarto del visor. Los que no caben se alcanzan desplazándola, y
 *  el elegido (también si se eligió en la malla) se lleva a la vista. */
function CandidatosVisor({ bloqueado }: { bloqueado: boolean }) {
  const { candidates, rejectedCandidates, allCandidates, selectedCandidate, showRejectedIn3d, setSelectedCandidate } = usePlanning();
  const cuantos = showRejectedIn3d ? allCandidates.length : Math.min(candidates.length, allCandidates.length);
  const barra = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // jsdom y los navegadores antiguos no lo traen.
    barra.current?.querySelector<HTMLElement>(ELEGIDO)
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [selectedCandidate, cuantos]);
  if (cuantos === 0) return null;
  return (
    <div
      ref={barra}
      role="group"
      aria-label="Candidatos del detector"
      data-glass
      style={{
        position: "absolute", left: 12, bottom: 12, maxWidth: "calc(100% - 24px)",
        display: "flex", flexWrap: "nowrap", overflowX: "auto", gap: 6, padding: 6,
        ...glass("viewer"), borderRadius: "var(--radius-xl)",
      }}
    >
      {allCandidates.slice(0, cuantos).map((c, i) => {
        const { texto, nombre } = rotuloCandidato(candidates, rejectedCandidates, i);
        const elegido = i === selectedCandidate;
        return (
          <Button
            key={c.id}
            size="sm"
            variant={elegido ? "default" : "outline"}
            aria-pressed={elegido}
            aria-label={nombre}
            disabled={bloqueado}
            onClick={() => { if (!elegido) setSelectedCandidate(i); }}
            style={{ fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums", flexShrink: 0, whiteSpace: "nowrap" }}
          >
            {texto}
          </Button>
        );
      })}
    </div>
  );
}

export function EtapaConfirmar({ guardar, onConfirmada, onAbrirCompleto }: {
  guardar: (paso: number) => Promise<void>;
  onConfirmada: () => void;
  /** Lleva a la planificación completa, en ese paso. */
  onAbrirCompleto: (paso: number) => void;
}) {
  const planning = usePlanning();
  const { sessionId, aneurysmSite, allCandidates } = planning;
  const tableta = useTableta();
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
        setError(CAMBIO_AL_MEDIR);
        return;
      }
      planning.setMorphometry(m);
      await guardar(2);
      // Lo mismo si cambió mientras se guardaba: el resumen enseñaría la
      // medida de un candidato que ya no es el confirmado.
      if ((vigente.current?.candidate_id ?? null) !== idConfirmado) {
        setError(CAMBIO_AL_MEDIR);
        return;
      }
      onConfirmada();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo medir la lesión. Vuelve a intentarlo.");
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div style={{
      display: "grid", gap: 16, alignItems: "stretch",
      gridTemplateColumns: tableta ? "minmax(0, 1fr)" : "minmax(0, 1.65fr) minmax(320px, 1fr)",
    }}>
      <section aria-label="Visor" style={cajaVisor(tableta)}>
        {/* El visor mide su altura con height: 100 %: sin una caja de tamaño
            fijo (absoluta, a todo el hueco) se quedaba en 0 px y no se veía
            nada; el ancho 0 además llevaba Infinity a la cinta de rumbo.
            `isolation` encierra las capas del HUD: los candidatos van encima. */}
        <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", isolation: "isolate" }}>
          <ViewerWorkspace step="detect" />
        </div>
        <CandidatosVisor bloqueado={ocupado} />
      </section>
      <aside aria-label="Confirmar la lesión" style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
        <Card>
          <SectionLabel>Confirmar la lesión</SectionLabel>
          <p style={TEXTO}>
            Elige en el visor el candidato que es el aneurisma, confírmalo y marca dónde está; sin las dos cosas no se avanza.
          </p>
          {/* Mientras se mide no se cambia la confirmación: el candidato medido es el confirmado. */}
          <fieldset disabled={ocupado} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <LesionConfirm onConfirmacion={(c) => { vigente.current = c; setConfirmacion(c); setFueraDeLista(false); }} />
          </fieldset>
          <div style={{ marginTop: 14 }}>
            <SelectorLocalizacion />
          </div>
        </Card>
        <ErrorNote>{error}</ErrorNote>
        {salidaAlCompleto && (
          <div role="status" style={{ ...TEXTO, color: "var(--warning)" }}>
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
      </aside>
    </div>
  );
}
