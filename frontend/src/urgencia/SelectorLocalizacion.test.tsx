/* La localización con pastillas: las opciones de Morfometría, «Desconocida»
   elegible y distinta de «sin elegir», y el mismo guardado. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const planning = vi.hoisted(() => ({
  sessionId: "s1",
  aneurysmSite: null as string | null,
  setAneurysmSite: vi.fn(),
  setTreatment: vi.fn(),
}));
const api = vi.hoisted(() => ({ setClinicalSite: vi.fn() }));
vi.mock("../store/planning", () => ({ usePlanning: () => planning }));
vi.mock("../api/client", () => ({ api }));

import { SelectorLocalizacion, sitioCorto } from "./SelectorLocalizacion";

const pulsadas = () => screen.getAllByRole("button").filter((b) => b.getAttribute("aria-pressed") === "true");

beforeEach(() => {
  planning.aneurysmSite = null;
  planning.setAneurysmSite.mockClear();
  planning.setTreatment.mockClear();
  api.setClinicalSite.mockReset().mockResolvedValue({ cleared: [], recalculated: [], pending: [] });
});

describe("sitioCorto", () => {
  it("se queda con la sigla de antes de la raya", () => {
    expect(sitioCorto("ACA / ACoA — Arteria Comunicante Anterior")).toBe("ACA / ACoA");
    expect(sitioCorto("Punta basilar")).toBe("Punta basilar");
    expect(sitioCorto("Desconocida / No especificada")).toBe("Desconocida / No especificada");
  });
  it("sin raya, lo de antes del paréntesis (las de la ACI no caben en 360 px)", () => {
    expect(sitioCorto("ACI proximal (segm. cavernoso / clinoideo)")).toBe("ACI proximal");
    expect(sitioCorto("ACI distal (PCOM / oftálmica)")).toBe("ACI distal");
  });
});

describe("SelectorLocalizacion", () => {
  it("una pastilla por opción de Morfometría, en un grupo «Localización»", () => {
    render(<SelectorLocalizacion />);
    const grupo = screen.getByRole("group", { name: "Localización" });
    expect(grupo.querySelectorAll("button")).toHaveLength(11);
    expect(screen.getByRole("button", { name: "ACM" })).toBeTruthy();
  });
  it("las de paréntesis van con el rótulo corto, la etiqueta entera en el title y el valor completo al guardar", async () => {
    render(<SelectorLocalizacion />);
    const aci = screen.getByRole("button", { name: "ACI proximal" });
    expect(aci).toHaveAttribute("title", "ACI proximal (segm. cavernoso / clinoideo)");
    expect(screen.getByRole("button", { name: "ACI distal" })).toHaveAttribute("title", "ACI distal (PCOM / oftálmica)");
    // Ninguna pastilla lleva ya un rótulo de más de 30 caracteres.
    for (const b of screen.getAllByRole("button")) expect((b.textContent ?? "").length).toBeLessThanOrEqual(30);
    fireEvent.click(aci);
    await waitFor(() => expect(api.setClinicalSite).toHaveBeenCalledWith("s1", "ACI proximal (segm. cavernoso / clinoideo)"));
  });
  it("la basilar antigua, elegida, dice que está sin precisar", () => {
    planning.aneurysmSite = "Basilar (punta, tronco o AICA)";
    render(<SelectorLocalizacion />);
    expect(pulsadas().map((b) => b.textContent)).toEqual(["Basilar sin precisar"]);
    expect(pulsadas()[0]).toHaveAttribute("title", "Basilar (sin precisar: elige punta, tronco o AICA)");
  });
  it("sin elegir no hay ninguna pulsada (tampoco «Desconocida»)", () => {
    render(<SelectorLocalizacion />);
    expect(pulsadas()).toHaveLength(0);
  });
  it("«Desconocida» guardada vuelve pulsada", () => {
    planning.aneurysmSite = "Desconocida / No especificada";
    render(<SelectorLocalizacion />);
    expect(pulsadas().map((b) => b.textContent)).toEqual(["Desconocida / No especificada"]);
  });
  it("pulsar una la guarda como Morfometría y avisa", async () => {
    const onCambiada = vi.fn();
    render(<SelectorLocalizacion onCambiada={onCambiada} />);
    fireEvent.click(screen.getByRole("button", { name: "Desconocida / No especificada" }));
    await waitFor(() => expect(planning.setAneurysmSite).toHaveBeenCalledWith("Desconocida / No especificada"));
    expect(api.setClinicalSite).toHaveBeenCalledWith("s1", "Desconocida / No especificada");
    expect(onCambiada).toHaveBeenCalledWith("Desconocida / No especificada");
  });
  it("mientras guarda no se puede pulsar otra; si borra la decisión, la quita", async () => {
    let responder!: (r: unknown) => void;
    api.setClinicalSite.mockReturnValue(new Promise((r) => { responder = r; }));
    render(<SelectorLocalizacion />);
    fireEvent.click(screen.getByRole("button", { name: "ACM" }));
    const fs = screen.getByRole("group", { name: "Localización" }).closest("fieldset") as HTMLFieldSetElement;
    expect(fs.disabled).toBe(true);
    responder({ cleared: ["Decisión"], recalculated: [], pending: [] });
    await waitFor(() => expect(fs.disabled).toBe(false));
    expect(planning.setTreatment).toHaveBeenCalledWith(null);
  });
  it("si falla, lo dice", async () => {
    api.setClinicalSite.mockRejectedValue(new Error("Sin conexión"));
    render(<SelectorLocalizacion />);
    fireEvent.click(screen.getByRole("button", { name: "ACM" }));
    expect(await screen.findByText("Sin conexión")).toBeTruthy();
  });
});
