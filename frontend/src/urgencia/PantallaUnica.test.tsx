/* La pantalla única: medidas con margen, recomendación sin números, aviso sin paciente. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const planning = vi.hoisted(() => ({
  sessionId: "s1",
  patient: null as unknown,
  aneurysmSite: "AComA" as string | null,
  series: { modality: "CT", acquisition_date: "2026-11-30", acquisition_time: "14:05", calidad: { nivel: "bueno" } },
  morphometry: {
    max_diameter_mm: 7.2, neck_mm: 3.1, dnr: 1.9, ar: 2.1, neck_valid: true, reliable: true,
    margen: { lineal_mm: 0.5, volumen_mm3: null, area_mm2: null, dnr: 0.4, ar: 0.4, bf: null },
  },
  treatment: null as unknown,
  treatmentInputs: null as unknown,
  setTreatment: vi.fn(),
  setTreatmentInputs: vi.fn(),
  setPatient: vi.fn(),
  setCase: vi.fn(),
  setImagingStudyId: vi.fn(),
  setAneurysmSite: vi.fn(),
  marcarCambios: vi.fn(),
}));
const api = vi.hoisted(() => ({
  treatmentDecision: vi.fn(),
  shortReport: vi.fn(),
  setTeamDecision: vi.fn(),
  getTeamDecision: vi.fn(),
  setClinicalSite: vi.fn(),
  saveSession: vi.fn(),
}));
vi.mock("../store/planning", () => ({ usePlanning: () => planning }));
vi.mock("../store/auth", () => ({ useAuth: () => ({ user: { full_name: "Dra. Prueba" } }) }));
vi.mock("../api/client", () => ({ api }));
vi.mock("../vtk/Viewer", () => ({ ViewerWorkspace: () => <div data-testid="visor" /> }));
vi.mock("../components/AttachCaseSheet", () => ({
  AttachCaseSheet: ({ open }: { open: boolean }) => (open ? <div>hoja-adjuntar</div> : null),
}));

import { PantallaUnica } from "./PantallaUnica";
import type { DatosClinicos } from "./FormularioClinico";

const RESULTADO = {
  recommendation: "Tratamiento endovascular", recommendation_key: "endo", confidence: "Alta",
  coverage_pct: 90, notes: [], clip_factors: [], endo_factors: [], missing_inputs: [],
  factors: [
    { name: "Factor de localización", detail: "AComA", votes: true, direction: "clip", source: "x" },
    { name: "Factor descriptivo", detail: "64 años", votes: false, direction: "neutral", source: "" },
  ],
  team: null,
};
const datos = (d: Partial<DatosClinicos> = {}): DatosClinicos => ({ roto: true, wfns: 2, fisher: 3, edad: 64, ...d });
const montar = (d = datos(), onDatos = vi.fn()) =>
  render(<PantallaUnica datos={d} onDatos={onDatos} onContinuar={vi.fn()} />);

beforeEach(() => {
  planning.patient = null;
  planning.treatment = null;
  Object.values(planning).forEach((f) => typeof f === "function" && (f as ReturnType<typeof vi.fn>).mockClear());
  api.treatmentDecision.mockReset().mockResolvedValue(RESULTADO);
  api.shortReport.mockReset().mockResolvedValue({ pdf_url: "/api/files/informe.pdf" });
  api.getTeamDecision.mockReset().mockResolvedValue({ team_decision: null, decided_by: "", other_text: "" });
  api.setTeamDecision.mockReset().mockImplementation(async (_s: string, t: unknown) => t);
  vi.stubGlobal("open", vi.fn());
});

describe("PantallaUnica", () => {
  it("el Ø máximo lleva su margen", () => {
    const { container } = montar();
    expect(container.textContent).toContain("± 0,5");
  });
  it("no enseña porcentajes ni PHASES, ni con recomendación", () => {
    planning.treatment = RESULTADO;
    const { container } = montar();
    expect(screen.getByText(/Tratamiento endovascular/)).toBeTruthy();
    expect(screen.getByText(/Factor de localización/)).toBeTruthy();
    expect(screen.queryByText(/Factor descriptivo/)).toBeNull();
    expect(container.textContent).not.toContain("%");
    expect(container.textContent).not.toContain("PHASES");
    expect(container.textContent).toContain(
      "Se ha confirmado una lesión; si sospechas más de un aneurisma, revísalo en el flujo completo.");
  });
  it("pasar a no roto recalcula sin WFNS ni Fisher", async () => {
    const onDatos = vi.fn();
    const { rerender } = montar(datos(), onDatos);
    await waitFor(() => expect(api.treatmentDecision).toHaveBeenCalled());
    api.treatmentDecision.mockClear();
    rerender(<PantallaUnica datos={datos({ roto: false, wfns: null, fisher: null })} onDatos={onDatos} onContinuar={vi.fn()} />);
    await waitFor(() => expect(api.treatmentDecision).toHaveBeenCalled());
    const pedido = api.treatmentDecision.mock.calls[0]![0];
    expect(pedido).toMatchObject({ session_id: "s1", location: "AComA", is_ruptured: false, wfns_grade: null, fisher_grade: null });
    expect(pedido).not.toHaveProperty("team_decision");
  });
  it("sin «roto» respondido pide ese dato en vez de la recomendación", () => {
    planning.treatment = RESULTADO;
    montar(datos({ roto: null, wfns: null, fisher: null }));
    expect(screen.getByText("Indica si el aneurisma está roto para ver la recomendación.")).toBeTruthy();
    expect(screen.queryByText(/Tratamiento endovascular/)).toBeNull();
  });
  it("sin paciente: aviso y «Asignar paciente»", () => {
    montar();
    expect(screen.getByText("Paciente sin identificar: asígnalo cuando puedas.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Asignar paciente" }));
    expect(screen.getByText("hoja-adjuntar")).toBeTruthy();
  });
  it("con paciente no hay aviso ni botón", () => {
    planning.patient = { id: 1, full_name: "Ana Prueba" };
    const { container } = montar();
    expect(screen.queryByText("Paciente sin identificar: asígnalo cuando puedas.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Asignar paciente" })).toBeNull();
    expect(container.textContent).toContain("Ana Prueba");
  });
  it("«Informe corto PDF» pide el informe de la sesión", async () => {
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Informe corto PDF" }));
    await waitFor(() => expect(api.shortReport).toHaveBeenCalledWith("s1"));
  });
  it("la decisión del equipo se guarda sin rellenar «quién decide» con el usuario", async () => {
    montar();
    fireEvent.change(screen.getByLabelText("Decisión del equipo"), { target: { value: "clipaje" } });
    await waitFor(() => expect(api.setTeamDecision).toHaveBeenCalledWith(
      "s1", { team_decision: "clipaje", decided_by: "", other_text: "" }));
  });
});
