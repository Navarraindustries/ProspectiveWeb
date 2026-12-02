/* «Seguir en planificación completa»: el quirófano recibe el store tal como lo
   dejó la pantalla única (App.tsx no lo reinicia: solo cambia de pantalla y
   abre el paso 5). Los pasos 0-4 tienen que contar como hechos y Decisión tiene
   que enseñar lo tecleado en urgencia, no un formulario en blanco. */
import { render, screen } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { MorphometryResult, TreatmentDecisionResult } from "../api/types";

vi.mock("../api/client", () => ({
  api: {
    treatmentDecision: vi.fn(), clearTreatment: vi.fn(),
    setTeamDecision: vi.fn(), getTeamDecision: vi.fn().mockResolvedValue({ team_decision: null, decided_by: "", other_text: "" }),
  },
  ApiError: class ApiError extends Error {},
}));

import { stepDone } from "../pipeline/stepGate";
import { TreatmentPanel } from "../components/planning/TreatmentPanel";
import { PlanningProvider, usePlanning } from "../store/planning";

const decision = {
  etiqueta: "Clipaje", motivos: [], recommendation: "CLIPAJE", recommendation_key: "clip",
  confidence: "Moderada", confidence_reason: "", coverage_pct: 100, missing_inputs: [], notes: [],
  endovascular: null, jsdb: null, perforators: null, factors: [], clip_factors: [], endo_factors: [],
} as unknown as TreatmentDecisionResult;
const morpho = { candidate_id: "cand-001", max_diameter_mm: 6, neck_mm: 3, site: "ACoP — Arteria Comunicante Posterior" } as unknown as MorphometryResult;
const cand = { id: "cand-001", rank: 1 } as never;

let estado: ReturnType<typeof usePlanning> | null = null;

/** Deja el store como lo deja la pantalla única al terminar. */
function Sembrar({ children }: { children: ReactNode }) {
  const p = usePlanning();
  estado = p;
  useEffect(() => {
    if (p.sessionId) return;
    p.setSession("u1");
    p.setSeries({ modality: "CT" } as never);
    p.setSegmentation({ mesh_url: "/m.vtp" } as never);
    p.setCandidates([cand]);
    p.setMorphometry(morpho);
    p.setTreatmentInputs({
      session_id: "u1", location: "ACoP — Arteria Comunicante Posterior",
      is_ruptured: true, patient_age: 63, has_comorbidities: true,
    } as never);
    p.setTreatment(decision);
  }, [p]);
  return p.sessionId ? <>{children}</> : null;
}

describe("seguir en la planificación completa desde la pantalla única", () => {
  it("los pasos 0-4 están hechos y Decisión enseña lo tecleado", async () => {
    render(<PlanningProvider><Sembrar><TreatmentPanel onNext={() => {}} onChangeSite={() => {}} /></Sembrar></PlanningProvider>);
    const p = estado!;
    expect([0, 1, 2, 3, 4].map((i) => stepDone(i, p))).toEqual([true, true, true, true, true]);
    expect(stepDone(5, p)).toBe(false);
    expect(await screen.findByLabelText("Edad del paciente")).toHaveValue(63);
    expect(screen.getByLabelText("Estado")).toHaveValue("si");
  });
});
