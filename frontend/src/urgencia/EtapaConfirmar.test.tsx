/* Confirmar la lesión: sin confirmación con candidato y localización no se avanza. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const planning = vi.hoisted(() => ({
  sessionId: "s1",
  aneurysmSite: null as string | null,
  allCandidates: [{ id: "cand-001" }, { id: "cand-002" }] as { id: string }[],
  setAneurysmSite: vi.fn(),
  setTreatment: vi.fn(),
  setMorphometry: vi.fn(),
  setSelectedCandidate: vi.fn(),
}));
const trabajo = vi.hoisted(() => ({ guardar: vi.fn() }));
const api = vi.hoisted(() => ({
  morphometry: vi.fn(),
  setClinicalSite: vi.fn(),
}));
vi.mock("../store/planning", () => ({ usePlanning: () => planning }));
vi.mock("../api/client", () => ({ api }));
vi.mock("../vtk/Viewer", () => ({ ViewerWorkspace: () => <div data-testid="visor" /> }));
let confirmarFuera: ((c: unknown) => void) | undefined;
vi.mock("../components/planning/LesionConfirm", () => ({
  LesionConfirm: ({ onConfirmacion }: { onConfirmacion?: (c: unknown) => void }) => (
    confirmarFuera = (c) => act(() => onConfirmacion?.(c)),
    <div>
      <button onClick={() => onConfirmacion?.({ source: "candidate", candidate_id: "cand-002" })}>conf-2</button>
      <button onClick={() => onConfirmacion?.({ source: "marked", candidate_id: "cand-001" })}>conf-marcada</button>
      <button onClick={() => onConfirmacion?.({ source: "no_lesion", candidate_id: null })}>conf-ninguna</button>
    </div>
  ),
}));

import { EtapaConfirmar } from "./EtapaConfirmar";

const montar = (extra: Partial<Parameters<typeof EtapaConfirmar>[0]> = {}) =>
  render(<EtapaConfirmar guardar={trabajo.guardar} onConfirmada={vi.fn()} onAbrirCompleto={vi.fn()} {...extra} />);
const continuar = () => screen.getByRole("button", { name: "Continuar" }) as HTMLButtonElement;

beforeEach(() => {
  planning.aneurysmSite = null;
  Object.values(planning).forEach((f) => typeof f === "function" && (f as ReturnType<typeof vi.fn>).mockClear());
  trabajo.guardar.mockReset().mockResolvedValue(undefined);
  api.morphometry.mockReset().mockResolvedValue({ max_diameter_mm: 5 });
  api.setClinicalSite.mockReset().mockResolvedValue({ cleared: [], recalculated: [], pending: [] });
});

describe("EtapaConfirmar", () => {
  it("el visor va en una caja absoluta a tamaño completo (si no, mide 0 px de alto)", () => {
    montar();
    const caja = screen.getByTestId("visor").parentElement as HTMLElement;
    expect(caja.style.position).toBe("absolute");
    expect(caja.style.inset).toBe("0");
    expect(caja.style.display).toBe("flex");
    expect(caja.style.flexDirection).toBe("column");
  });
  it("«Continuar» sigue deshabilitado sin confirmación", () => {
    planning.aneurysmSite = "AComA";
    montar();
    expect(continuar().disabled).toBe(true);
  });
  it("deshabilitado con confirmación y sin localización", () => {
    montar();
    fireEvent.click(screen.getByText("conf-2"));
    expect(continuar().disabled).toBe(true);
  });
  it("una marca a mano con candidato habilita «Continuar» y mide ese candidato", async () => {
    planning.aneurysmSite = "AComA";
    montar();
    fireEvent.click(screen.getByText("conf-marcada"));
    expect(continuar().disabled).toBe(false);
    fireEvent.click(continuar());
    await waitFor(() => expect(api.morphometry).toHaveBeenCalledWith("s1", "cand-001"));
  });
  it("una confirmación sin candidato lo deja deshabilitado, con motivo y salida al flujo completo", () => {
    planning.aneurysmSite = "AComA";
    const onAbrirCompleto = vi.fn();
    montar({ onAbrirCompleto });
    fireEvent.click(screen.getByText("conf-ninguna"));
    expect(continuar().disabled).toBe(true);
    expect(screen.getByText(/no señala ningún candidato/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Abrir en planificación completa" }));
    expect(onAbrirCompleto).toHaveBeenCalledWith(2);
  });
  it("un candidato confirmado que no está en la lista no se mide: motivo y salida al flujo completo", async () => {
    planning.aneurysmSite = "AComA";
    planning.allCandidates = [{ id: "cand-001" }];
    const onConfirmada = vi.fn();
    const onAbrirCompleto = vi.fn();
    montar({ onConfirmada, onAbrirCompleto });
    fireEvent.click(screen.getByText("conf-2"));
    fireEvent.click(continuar());
    await waitFor(() => expect(screen.getByText(/no está en la lista/)).toBeTruthy());
    expect(api.morphometry).not.toHaveBeenCalled();
    expect(onConfirmada).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Abrir en planificación completa" }));
    expect(onAbrirCompleto).toHaveBeenCalledWith(2);
    planning.allCandidates = [{ id: "cand-001" }, { id: "cand-002" }];
  });
  it("con ambas, mide el candidato confirmado y guarda el paso 2", async () => {
    planning.aneurysmSite = "AComA";
    const onConfirmada = vi.fn();
    montar({ onConfirmada });
    fireEvent.click(screen.getByText("conf-2"));
    expect(continuar().disabled).toBe(false);
    fireEvent.click(continuar());
    await waitFor(() => expect(onConfirmada).toHaveBeenCalled());
    expect(api.morphometry).toHaveBeenCalledWith("s1", "cand-002");
    expect(planning.setSelectedCandidate).toHaveBeenCalledWith(1);
    expect(planning.setMorphometry).toHaveBeenCalledWith({ max_diameter_mm: 5 });
    expect(trabajo.guardar).toHaveBeenCalledWith(2);
  });
  it("«Ninguno es el aneurisma» abre la planificación completa", () => {
    const onAbrirCompleto = vi.fn();
    montar({ onAbrirCompleto });
    fireEvent.click(screen.getByText("Ninguno es el aneurisma"));
    // A Detección (paso 2), con la malla ya hecha: no a Dispositivos.
    expect(onAbrirCompleto).toHaveBeenCalledWith(2);
  });
  it("mientras mide, la confirmación no se puede cambiar", async () => {
    planning.aneurysmSite = "AComA";
    let medir!: (m: unknown) => void;
    api.morphometry.mockReturnValue(new Promise((r) => { medir = r; }));
    montar();
    fireEvent.click(screen.getByText("conf-2"));
    fireEvent.click(continuar());
    await waitFor(() => expect(api.morphometry).toHaveBeenCalled());
    expect((screen.getByText("conf-marcada") as HTMLButtonElement).closest("fieldset")?.disabled).toBe(true);
    medir({ max_diameter_mm: 5 });
    await waitFor(() => expect((screen.getByText("conf-marcada").closest("fieldset") as HTMLFieldSetElement).disabled).toBe(false));
  });
  it("si la confirmación cambia mientras mide, descarta la medida y no avanza", async () => {
    planning.aneurysmSite = "AComA";
    let medir!: (m: unknown) => void;
    api.morphometry.mockReturnValue(new Promise((r) => { medir = r; }));
    const onConfirmada = vi.fn();
    montar({ onConfirmada });
    fireEvent.click(screen.getByText("conf-2"));
    fireEvent.click(continuar());
    await waitFor(() => expect(api.morphometry).toHaveBeenCalledWith("s1", "cand-002"));
    // Otra confirmación llega igual (p. ej. desde el visor) mientras se mide cand-002.
    confirmarFuera!({ source: "candidate", candidate_id: "cand-001" });
    medir({ max_diameter_mm: 5 });
    await waitFor(() => expect(screen.getByText(/La confirmación cambió mientras se medía/)).toBeTruthy());
    expect(onConfirmada).not.toHaveBeenCalled();
    expect(planning.setMorphometry).not.toHaveBeenCalled();
    expect(trabajo.guardar).not.toHaveBeenCalled();
  });
});
