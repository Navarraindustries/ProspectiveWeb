/* «¿Cuál es la lesión?» — el profesional lo dice y eso mide al detector.

   El detector se ajustó con dos casos con diagnóstico. Cada confirmación es
   uno más, recogido donde ya se está mirando el caso. No cambia el plan: la
   morfometría sigue midiendo el candidato elegido. Ver
   backend/routers/ground_truth.py. */

import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type {
  AneurysmCandidate, LesionConfirmation, LesionConfirmIn, LesionSummary,
} from "../../api/types";
import { Button } from "../Button";
import { ConfirmDialog } from "../ConfirmDialog";
import { usePlanning, type Vec3 } from "../../store/planning";
import { registerLesionMarker } from "./lesionMarker";
import { MANUAL_CHANNEL, MANUAL_HINT, UNARCHIVED_NOTE, candidateName, candidateNameAt, isManual } from "./detectCopy";

/** *accepted* y *rejected*: las dos listas del panel, para nombrar el
 *  candidato como lo nombran el panel, el visor y el registro
 *  (`candidateNameAt`), con puesto o sin él (F1-145/F1-146, A65). */
function describe(
  c: LesionConfirmation, accepted: readonly AneurysmCandidate[], rejected: readonly AneurysmCandidate[],
): string {
  if (c.source === "no_lesion") return "Sin aneurisma en este estudio.";
  const cands = [...accepted, ...rejected];
  const idx = c.candidate_id ? cands.findIndex((x) => x.id === c.candidate_id) : -1;
  const cand = idx >= 0 ? cands[idx] : undefined;
  // Solo se dice «descartó» de lo que está en la lista de descartados: un
  // aceptado de una sesión antigua (sin rank ni candidate_rank) no lo es.
  const descartado = !!cand && rejected.some((r) => r.id === cand.id);
  const nombre = cand
    ? (candidateNameAt(accepted, rejected, idx) ?? candidateName(cand, descartado))
    : c.candidate_rank != null ? candidateName({ id: c.candidate_id ?? "", rank: c.candidate_rank }) : null;
  const coletilla = descartado ? ", que el detector descartó" : "";
  if (c.source === "candidate") {
    if (cand && isManual(cand)) return "La lesión es un punto marcado a mano.";
    if (nombre) return `La lesión es «${nombre}»${coletilla}.`;
    return "La lesión es un candidato de una detección anterior.";
  }
  if (cand && !isManual(cand) && nombre) return `Marcada a mano; coincide con «${nombre}»${coletilla}.`;
  if (!cand && nombre) return `Marcada a mano; coincide con «${nombre}».`;
  return `Marcada a mano; no estaba entre los ${c.n_candidates} candidatos.`;
}

/** La cifra que sustituye a «en los dos casos que tenemos». */
export function summaryText(s: LesionSummary): string | null {
  if (s.confirmed === 0) return null;
  const n = s.confirmed;
  return `Con ${n} ${n === 1 ? "lesión confirmada" : "lesiones confirmadas"}, el detector la puso 1.ª en ${s.first}, `
    + `entre las 3 primeras en ${s.top3} y no la encontró en ${s.missed}.`;
}

/** `onConfirmacion` avisa de la confirmación vigente (la vía rápida de urgencia
 *  la necesita para habilitar «Continuar»). */
export function LesionConfirm({ onConfirmacion }: { onConfirmacion?: (c: LesionConfirmation | null) => void } = {}) {
  const {
    sessionId, imagingStudyId, candidates, rejectedCandidates, allCandidates, selectedCandidate,
    setCandidates, setSelectedCandidate, clearMorphometry, morphometry, treatment,
    pickMode, setPickMode, lesionMark, setLesionMark,
  } = usePlanning();
  const [current, setCurrent] = useState<LesionConfirmation | null>(null);
  const [summary, setSummary] = useState<LesionSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // F1-147: «No hay aneurisma» quedaba registrado a tu nombre al primer clic,
  // y cuenta en la estadística del detector.
  const [askingNone, setAskingNone] = useState(false);
  // Un punto marcado desde fuera (un sitio de la IA) que espera a que se acepte
  // perder la medida: aquí no se ve venir, como al marcar y confirmar a mano.
  const [pendingMark, setPendingMark] = useState<Vec3 | null>(null);
  const markRef = useRef<((p: Vec3) => void) | null>(null);
  useEffect(() => {
    registerLesionMarker((p) => markRef.current?.(p));
    return () => registerLesionMarker(null);
  }, []);

  useEffect(() => { onConfirmacion?.(current); }, [current]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!sessionId) return;
    let vivo = true;
    api.currentLesion(sessionId, imagingStudyId)
      .then((c) => { if (vivo) setCurrent(c); })
      .catch(() => { /* sin confirmación previa visible: no bloquea nada */ });
    api.lesionSummary()
      .then((s) => { if (vivo) setSummary(s); })
      .catch(() => {});
    return () => { vivo = false; };
  }, [sessionId, imagingStudyId]);

  if (!sessionId) return null;
  const marking = pickMode === "lesion_mark";
  // F1-145: la lista combinada, como el panel. Con `candidates` a secas, un
  // descartado elegido no tenía botón de confirmar.
  const cand = allCandidates[selectedCandidate];
  // Ya confirmado: el botón pasa a estado hecho en vez de ofrecerlo otra vez.
  const done = !!cand && current != null && current.source !== "no_lesion"
    && current.candidate_id === cand.id;

  const send = async (body: Omit<LesionConfirmIn, "session_id" | "imaging_study_id">) => {
    setBusy(true);
    setError(null);
    try {
      const c = await api.confirmLesion({ session_id: sessionId, imaging_study_id: imagingStudyId, ...body });
      setCurrent(c);
      setLesionMark(null);
      // F1-146: un punto que no era ningún candidato vuelve como uno nuevo,
      // «marcado a mano». Va con los aceptados (delante de los descartados,
      // como lo lista el backend) y queda elegido: si no, en un fallo del
      // detector no había nada que llevar a Morfometría.
      const pos = c.position;
      if (c.candidate_id && pos && !allCandidates.some((x) => x.id === c.candidate_id)) {
        const manual: AneurysmCandidate = {
          id: c.candidate_id, center_mm: pos, max_diameter_mm: 0, confidence: 0,
          dome_mesh_url: "", selected: false, channels: [MANUAL_CHANNEL],
          patch_kind: "manual", rank: 0, veto: null,
        };
        setCandidates([...candidates, manual]);
        setSelectedCandidate(candidates.length);
        // Explícito: el nuevo ocupa el índice del primer descartado, y si ese
        // era el elegido el índice no cambia y `setSelectedCandidate` no
        // limpia nada. Las cifras de aquel sitio quedaban bajo este.
        clearMorphometry();
      }
      api.lesionSummary().then(setSummary).catch(() => {});
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar la confirmación. Vuelve a intentarlo.");
    } finally {
      setBusy(false);
    }
  };

  const sendMark = (p: Vec3) => void send({ source: "marked", position: { x: p[0], y: p[1], z: p[2] } });
  markRef.current = (p) => {
    if (busy) return;
    if (morphometry !== null || treatment !== null) setPendingMark(p);
    else sendMark(p);
  };

  const retract = async () => {
    if (!current) return;
    setBusy(true);
    setError(null);
    try {
      await api.retractLesion(current.id);
      setCurrent(null);
      api.lesionSummary().then(setSummary).catch(() => {});
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo retirar. Vuelve a intentarlo.");
    } finally {
      setBusy(false);
    }
  };

  const resumen = summary ? summaryText(summary) : null;

  return (
    <section
      className="tarjeta-lente"
      aria-label="Confirmar lesión"
      style={{
        marginTop: 14, padding: "12px 14px", borderRadius: "var(--radius-lg)",
        border: "var(--glass-rim) solid var(--glass-border)", background: "var(--glass)",
      }}
    >
      <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>¿Cuál es la lesión?</div>
      <div style={{ fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.5, marginBottom: 10 }}>
        Si lo sabes, dilo: no cambia el plan, sirve para medir cómo acierta el detector.
        Queda registrado a tu nombre.
      </div>

      {current && (
        <div role="status" style={{
          fontSize: 12, marginBottom: 10, padding: "8px 10px", borderRadius: "var(--radius-md)",
          background: "var(--brand-subtle)", display: "flex", alignItems: "center", gap: 8,
        }}>
          <span style={{ flex: 1 }}>
            <b>Confirmado:</b> {describe(current, candidates, rejectedCandidates)}
            {current.created_by ? <span style={{ color: "var(--muted-foreground)" }}> · {current.created_by}</span> : null}
          </span>
          <Button size="sm" variant="ghost" onClick={() => void retract()} disabled={busy}>Retirar</Button>
        </div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {/* F1-145: «Es el #1» numeraba por la posición en la lista, que no
            es el id que se ve en la tarjeta. */}
        {cand && (done
          ? <Button size="sm" variant="outline" disabled>Confirmada</Button>
          : (
            <Button size="sm" disabled={busy}
                    onClick={() => void send({ source: "candidate", candidate_id: cand.id })}>
              {`Confirmar «${candidateNameAt(candidates, rejectedCandidates, selectedCandidate) ?? candidateName(cand)}» como la lesión`}
            </Button>
          ))}
        <Button size="sm" variant="outline" disabled={busy}
                onClick={() => setPickMode(marking ? null : "lesion_mark")}>
          {marking ? "Marcando… (clic en la malla)" : lesionMark ? "Volver a marcar" : "Marcar en la malla"}
        </Button>
        {lesionMark && (
          <Button size="sm" disabled={busy} onClick={() => sendMark(lesionMark)}>
            Confirmar el punto marcado
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy}
                onClick={() => setAskingNone(true)}>
          No hay aneurisma
        </Button>
      </div>
      <ConfirmDialog
        open={askingNone}
        title="¿No hay aneurisma en este estudio?"
        confirmLabel="Registrar sin aneurisma"
        onCancel={() => setAskingNone(false)}
        onConfirm={() => { setAskingNone(false); void send({ source: "no_lesion" }); }}
      >
        Queda registrado a tu nombre que este estudio no tiene aneurisma, y cuenta para medir
        cómo acierta el detector. Puedes retirarlo después con «Retirar».
      </ConfirmDialog>
      <ConfirmDialog
        open={pendingMark !== null}
        title="¿Marcar este sitio como la lesión?"
        confirmLabel="Marcar y descartar la medida"
        destructive
        onCancel={() => setPendingMark(null)}
        onConfirm={() => { const p = pendingMark; setPendingMark(null); if (p) sendMark(p); }}
      >
        La morfometría y la recomendación de tratamiento son del candidato actual: se descartan y
        habrá que medir el nuevo.
      </ConfirmDialog>

      <div style={{ fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.5, marginTop: 8 }}>
        {MANUAL_HINT}
      </div>

      {/* F1-148: «no se podrá volver a pasar el detector» no decía qué se pierde. */}
      {imagingStudyId == null && (
        <div style={{ fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.5, marginTop: 8 }}>
          {UNARCHIVED_NOTE}
        </div>
      )}
      {error && <div style={{ fontSize: 12, color: "var(--destructive)", marginTop: 8 }}>{error}</div>}
      {resumen && (
        <div style={{ fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.5, marginTop: 10 }}>
          {resumen}
        </div>
      )}
    </section>
  );
}
