/* Confirmar la lesión: sin confirmación con candidato y localización no se avanza. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const planning = vi.hoisted(() => ({
  sessionId: "s1",
  aneurysmSite: null as string | null,
  candidates: [
    { id: "cand-001", rank: 1, max_diameter_mm: 11.84 },
    { id: "cand-002", rank: 2, max_diameter_mm: 4.1 },
  ] as Record<string, unknown>[],
  rejectedCandidates: [{ id: "cand-009", rank: 1, max_diameter_mm: 2.2 }] as Record<string, unknown>[],
  allCandidates: [] as Record<string, unknown>[],
  selectedCandidate: 0,
  showRejectedIn3d: false,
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
import { cajaVisor } from "./estiloUrgencia";

const montar = (extra: Partial<Parameters<typeof EtapaConfirmar>[0]> = {}) =>
  render(<EtapaConfirmar guardar={trabajo.guardar} onConfirmada={vi.fn()} onAbrirCompleto={vi.fn()} {...extra} />);
const continuar = () => screen.getByRole("button", { name: "Continuar" }) as HTMLButtonElement;

const TODOS = () => [...planning.candidates, ...planning.rejectedCandidates];

beforeEach(() => {
  planning.aneurysmSite = null;
  planning.allCandidates = TODOS();
  planning.selectedCandidate = 0;
  planning.showRejectedIn3d = false;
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
  it("en escritorio, la caja del visor es la compartida: arriba y pegada, sin estirarse con la columna", () => {
    montar();
    const seccion = screen.getByRole("region", { name: "Visor" });
    expect(seccion.style.position).toBe("sticky");
    expect(seccion.style.alignSelf).toBe("start");
    expect(seccion.style.minHeight).toBe("520px");
    expect(seccion.style.maxHeight).toBe(`${cajaVisor(false).maxHeight as number}px`);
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
    planning.allCandidates = [planning.candidates[0]!];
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
  it("si la confirmación cambia mientras se guarda, tampoco avanza", async () => {
    // La medida ya llegó y es del candidato de antes: con otra confirmación
    // (desde el visor) durante el guardado, el resumen enseñaría la de otro.
    planning.aneurysmSite = "AComA";
    let guardado!: () => void;
    trabajo.guardar.mockReturnValue(new Promise<void>((r) => { guardado = r; }));
    const onConfirmada = vi.fn();
    montar({ onConfirmada });
    fireEvent.click(screen.getByText("conf-2"));
    fireEvent.click(continuar());
    await waitFor(() => expect(trabajo.guardar).toHaveBeenCalled());
    confirmarFuera!({ source: "candidate", candidate_id: "cand-001" });
    await act(async () => { guardado(); });
    await waitFor(() => expect(screen.getByText(/La confirmación cambió mientras se medía/)).toBeTruthy());
    expect(onConfirmada).not.toHaveBeenCalled();
  });
  it("los candidatos van como botones sobre el visor, «n · Ø mm», con el elegido resaltado", () => {
    montar();
    const grupo = screen.getByRole("group", { name: "Candidatos del detector" });
    const botones = Array.from(grupo.querySelectorAll("button"));
    expect(botones.map((b) => b.textContent)).toEqual(["1 · 11,8 mm", "2 · 4,1 mm"]);
    expect(botones.map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    // Los descartados, como en el visor, solo si se enseñan en el 3D.
    expect(grupo.textContent).not.toContain("D1");
  });
  it("la barra de candidatos es una sola fila que se desplaza: con muchos no tapa el visor", () => {
    montar();
    const grupo = screen.getByRole("group", { name: "Candidatos del detector" });
    expect(grupo.style.flexWrap).toBe("nowrap");
    expect(grupo.style.overflowX).toBe("auto");
    // Botones pequeños, que no se encogen ni parten el texto al faltar sitio.
    const botones = Array.from(grupo.querySelectorAll("button"));
    expect(botones.every((b) => b.dataset.size === "sm")).toBe(true);
    expect(botones.every((b) => b.style.flexShrink === "0" && b.style.whiteSpace === "nowrap")).toBe(true);
  });
  it("el candidato elegido se lleva a la vista dentro de la barra", () => {
    const alaVista = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = alaVista;
    try {
      planning.selectedCandidate = 1;
      montar();
      expect(alaVista).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
      expect((alaVista.mock.contexts[0] as HTMLElement).textContent).toBe("2 · 4,1 mm");
    } finally {
      Element.prototype.scrollIntoView = original;
      planning.selectedCandidate = 0;
    }
  });
  it("con los descartados a la vista, también ellos", () => {
    planning.showRejectedIn3d = true;
    montar();
    expect(screen.getByRole("button", { name: /D1 · 2,2 mm/ })).toBeTruthy();
  });
  it("pulsar un candidato lo elige en el store como el visor, sin confirmarlo", () => {
    planning.aneurysmSite = "AComA";
    const onConfirmada = vi.fn();
    montar({ onConfirmada });
    fireEvent.click(screen.getByRole("button", { name: /2 · 4,1 mm/ }));
    expect(planning.setSelectedCandidate).toHaveBeenCalledWith(1);
    // Elegir no es confirmar: sin la confirmación no se avanza.
    expect(continuar().disabled).toBe(true);
    expect(onConfirmada).not.toHaveBeenCalled();
    expect(api.morphometry).not.toHaveBeenCalled();
  });
  it("pulsar el que ya está elegido no hace nada", () => {
    montar();
    fireEvent.click(screen.getByRole("button", { name: /1 · 11,8 mm/ }));
    expect(planning.setSelectedCandidate).not.toHaveBeenCalled();
  });
  it("un punto marcado a mano se nombra así, sin Ø", () => {
    planning.candidates = [...planning.candidates, { id: "cand-m", rank: 0, max_diameter_mm: 0, patch_kind: "manual", channels: ["manual"] }];
    planning.allCandidates = TODOS();
    try {
      montar();
      expect(screen.getByRole("button", { name: "Marcado a mano" })).toBeTruthy();
    } finally {
      planning.candidates = planning.candidates.slice(0, 2);
    }
  });
  it("mientras mide no se cambia de candidato", async () => {
    planning.aneurysmSite = "AComA";
    api.morphometry.mockReturnValue(new Promise(() => {}));
    montar();
    fireEvent.click(screen.getByText("conf-2"));
    fireEvent.click(continuar());
    await waitFor(() => expect(api.morphometry).toHaveBeenCalled());
    expect((screen.getByRole("button", { name: /1 · 11,8 mm/ }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("la localización se elige con pastillas, «Desconocida» incluida", () => {
    montar();
    expect(screen.getByRole("group", { name: "Localización" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Desconocida / No especificada" })).toBeTruthy();
  });
});
