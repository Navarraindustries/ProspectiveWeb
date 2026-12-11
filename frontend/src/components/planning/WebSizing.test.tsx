/* Dimensionado de WEB: lo que enseña. */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { WebSizingResult } from "../../api/types";

vi.mock("../../api/client", () => ({ api: { webSizing: vi.fn(), elegirWeb: vi.fn(), quitarWeb: vi.fn() } }));

import { api } from "../../api/client";
import { WebSizing } from "./WebSizing";

const base: WebSizingResult = {
  dims: { width_mm: 6, width_max_mm: 6.4, width_min_mm: 5.6, height_mm: 6, source: "sac" },
  neck_mm: 4.5, dnr: 1.33, volume_mm3: 113, within_indication: true, fill_ratio: 1,
  options: [
    { shape: "SL", width_mm: 7, height_mm: 5, added_mm: 1, target_height_mm: 5, dav: 1.7, label: "WEB SL 7×5", note: "" },
    { shape: "SL", width_mm: 8, height_mm: 4, added_mm: 2, target_height_mm: 4, dav: 1.78, label: "WEB SL 8×4", note: "Solo 0,8 mm más ancho que el aneurisma: por debajo del +1 de la regla." },
  ],
  warnings: [], notes: ["nota"], sources: ["fuente"], chosen: null,
};

describe("dimensionado de WEB", () => {
  it("enseña las medidas del saco y las opciones del catálogo", async () => {
    vi.mocked(api.webSizing).mockResolvedValue(base);
    render(<WebSizing sessionId="s1" />);
    fireEvent.click(screen.getByText("Dimensionar"));
    expect(await screen.findByText("WEB SL 7×5")).toBeInTheDocument();
    expect(screen.getByText("WEB SL 8×4")).toBeInTheDocument();
    expect(screen.getByText("Dentro de la indicación aprobada")).toBeInTheDocument();
    expect(screen.getByText("DAV 1,70")).toBeInTheDocument();
    expect(screen.getByText(/por debajo del \+1 de la regla/)).toBeInTheDocument();
  });

  it("dice cuándo está fuera de la indicación y por qué, sin DAV", async () => {
    vi.mocked(api.webSizing).mockResolvedValue({
      ...base, within_indication: false, fill_ratio: 0.37,
      options: [{ ...base.options[0]!, dav: null }],
      warnings: ["El saco aislado no es un domo lleno"],
    });
    render(<WebSizing sessionId="s1" />);
    fireEvent.click(screen.getByText("Dimensionar"));
    expect(await screen.findByText("Fuera de la indicación aprobada")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("no es un domo lleno");
    expect(screen.queryByText(/^DAV/)).toBeNull();
  });

  it("el domo lleva su definición y la indicación dice qué rango usa (F1-209)", async () => {
    vi.mocked(api.webSizing).mockResolvedValue({ ...base, within_indication: false,
      warnings: ["Domo de 11.7 mm: fuera de los 3–10 mm de la indicación aprobada."] });
    render(<WebSizing sessionId="s1" />);
    fireEvent.click(screen.getByText("Dimensionar"));
    expect(await screen.findByText(/anchura máxima en el plano del cuello, no el Ø máximo del saco/)).toBeInTheDocument();
    const linea = screen.getByText("Fuera de la indicación aprobada");
    expect(linea.getAttribute("title")).toMatch(/domo de 3 a 10 mm/);
    expect(linea.getAttribute("title")).toMatch(/cuello ≥ 4 mm/);
  });

  it("cada talla tiene «Usar en el plan»", async () => {
    vi.mocked(api.webSizing).mockResolvedValue(base);
    render(<WebSizing sessionId="s1" />);
    fireEvent.click(screen.getByText("Dimensionar"));
    await screen.findByText("WEB SL 7×5");
    expect(screen.getAllByRole("button", { name: "Usar en el plan" })).toHaveLength(2);
  });

  it("al elegir llama a elegirWeb y marca la talla como elegida", async () => {
    vi.mocked(api.webSizing).mockResolvedValue(base);
    vi.mocked(api.elegirWeb).mockResolvedValue({ shape: "SL", width_mm: 7, height_mm: 5, label: "WEB SL 7×5", mesh_url: "/m.stl" });
    const alCambiarPlan = vi.fn();
    render(<WebSizing sessionId="s1" alCambiarPlan={alCambiarPlan} />);
    fireEvent.click(screen.getByText("Dimensionar"));
    await screen.findByText("WEB SL 7×5");
    fireEvent.click(screen.getAllByRole("button", { name: "Usar en el plan" })[0]!);
    expect(await screen.findByText("En el plan")).toBeInTheDocument();
    expect(api.elegirWeb).toHaveBeenCalledWith("s1", { shape: "SL", width_mm: 7, height_mm: 5 });
    expect(screen.getAllByRole("button", { name: "Usar en el plan" })).toHaveLength(1);
    expect(alCambiarPlan).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Sin plano del cuello/)).toBeNull();
  });

  it("la elegida tiene «Quitar del plan», que llama a quitarWeb", async () => {
    vi.mocked(api.webSizing).mockResolvedValue({
      ...base, chosen: { shape: "SL", width_mm: 7, height_mm: 5, label: "WEB SL 7×5", mesh_url: "/m.stl" },
    });
    vi.mocked(api.quitarWeb).mockResolvedValue(undefined);
    const alCambiarPlan = vi.fn();
    render(<WebSizing sessionId="s1" alCambiarPlan={alCambiarPlan} />);
    fireEvent.click(screen.getByText("Dimensionar"));
    fireEvent.click(await screen.findByRole("button", { name: "Quitar del plan" }));
    await waitFor(() => expect(api.quitarWeb).toHaveBeenCalledWith("s1"));
    await waitFor(() => expect(screen.queryByText("En el plan")).toBeNull());
    expect(alCambiarPlan).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("button", { name: "Usar en el plan" })).toHaveLength(2);
  });

  it("si el servidor dice que no hay plano del cuello, lo dice", async () => {
    vi.mocked(api.webSizing).mockResolvedValue(base);
    vi.mocked(api.elegirWeb).mockResolvedValue({ shape: "SL", width_mm: 7, height_mm: 5, label: "WEB SL 7×5", mesh_url: null });
    render(<WebSizing sessionId="s1" />);
    fireEvent.click(screen.getByText("Dimensionar"));
    await screen.findByText("WEB SL 7×5");
    fireEvent.click(screen.getAllByRole("button", { name: "Usar en el plan" })[0]!);
    expect(await screen.findByText("Sin plano del cuello: no se verá en el vídeo")).toBeInTheDocument();
  });

  it("muestra el error del servidor si la talla no está en el catálogo", async () => {
    vi.mocked(api.webSizing).mockResolvedValue(base);
    vi.mocked(api.elegirWeb).mockRejectedValue(new Error("Talla fuera del catálogo"));
    render(<WebSizing sessionId="s1" />);
    fireEvent.click(screen.getByText("Dimensionar"));
    await screen.findByText("WEB SL 7×5");
    fireEvent.click(screen.getAllByRole("button", { name: "Usar en el plan" })[0]!);
    expect(await screen.findByText("Talla fuera del catálogo")).toBeInTheDocument();
  });

  it("una elegida que ya no está entre las opciones se ve y se puede quitar", async () => {
    vi.mocked(api.webSizing).mockResolvedValue({
      ...base, chosen: { shape: "SL", width_mm: 9, height_mm: 6, label: "WEB SL 9×6", mesh_url: null },
    });
    vi.mocked(api.quitarWeb).mockResolvedValue(undefined);
    render(<WebSizing sessionId="s1" />);
    fireEvent.click(screen.getByText("Dimensionar"));
    expect(await screen.findByText("WEB SL 9×6")).toBeInTheDocument();
    expect(screen.getByText("En el plan")).toBeInTheDocument();
    expect(screen.getByText("Sin plano del cuello: no se verá en el vídeo")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Quitar del plan" }));
    await waitFor(() => expect(api.quitarWeb).toHaveBeenCalledWith("s1"));
    await waitFor(() => expect(screen.queryByText("WEB SL 9×6")).toBeNull());
  });

  it("mientras se elige o se quita no se puede pulsar nada más", async () => {
    vi.mocked(api.webSizing).mockResolvedValue(base);
    let fin!: (v: { shape: "SL"; width_mm: number; height_mm: number; label: string; mesh_url: string }) => void;
    vi.mocked(api.elegirWeb).mockReturnValue(new Promise((res) => { fin = res; }));
    render(<WebSizing sessionId="s1" />);
    fireEvent.click(screen.getByText("Dimensionar"));
    await screen.findByText("WEB SL 7×5");
    fireEvent.click(screen.getAllByRole("button", { name: "Usar en el plan" })[0]!);
    await waitFor(() => expect(screen.getByRole("button", { name: "Volver a medir" })).toBeDisabled());
    for (const b of screen.getAllByRole("button", { name: "Usar en el plan" })) expect(b).toBeDisabled();
    fin({ shape: "SL", width_mm: 7, height_mm: 5, label: "WEB SL 7×5", mesh_url: "/m.stl" });
    await screen.findByText("En el plan");
    expect(screen.getByRole("button", { name: "Volver a medir" })).toBeEnabled();
  });

  it("mientras mide, las tallas no se pueden usar, y al terminar se resincroniza lo elegido", async () => {
    let fin!: (v: WebSizingResult) => void;
    vi.mocked(api.webSizing).mockResolvedValueOnce(base);
    render(<WebSizing sessionId="s1" />);
    fireEvent.click(screen.getByText("Dimensionar"));
    await screen.findByText("WEB SL 7×5");
    vi.mocked(api.webSizing).mockReturnValueOnce(new Promise((res) => { fin = res; }));
    fireEvent.click(screen.getByText("Volver a medir"));
    for (const b of screen.getAllByRole("button", { name: "Usar en el plan" })) expect(b).toBeDisabled();
    fin({ ...base, chosen: { shape: "SL", width_mm: 8, height_mm: 4, label: "WEB SL 8×4", mesh_url: "/m.stl" } });
    expect(await screen.findByText("En el plan")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Usar en el plan" })).toHaveLength(1);
  });
});
