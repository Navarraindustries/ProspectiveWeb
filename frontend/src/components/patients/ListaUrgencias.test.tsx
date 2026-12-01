import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { UrgenciaItem } from "../../api/types";

const urgencias = vi.fn();
const deleteSavedSession = vi.fn();
vi.mock("../../api/client", () => ({
  api: {
    urgencias: () => urgencias(),
    deleteSavedSession: (id: string) => deleteSavedSession(id),
  },
}));

import { ListaUrgencias } from "./ListaUrgencias";

const item = (extra: Partial<UrgenciaItem> = {}): UrgenciaItem => ({
  session_id: "u-1", created_at: "2026-11-30T09:05:00", abierta_en: "2026-11-30T09:05:00", estado: "sin_segmentar",
  calidad: null, max_diameter_mm: null, recomendacion: null, ref: "u1ref000", ...extra,
});

beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

describe("ListaUrgencias", () => {
  it("sin urgencias no pinta nada", async () => {
    urgencias.mockResolvedValue([]);
    const { container } = render(<ListaUrgencias onAbrir={vi.fn()} />);
    await waitFor(() => expect(urgencias).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });

  it("si la carga falla no pinta nada", async () => {
    urgencias.mockRejectedValue(new Error("x"));
    const { container } = render(<ListaUrgencias onAbrir={vi.fn()} />);
    await waitFor(() => expect(urgencias).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });

  it("enseña estado, calidad, Ø y recomendación, y «Abrir» avisa con el id", async () => {
    urgencias.mockResolvedValue([
      item(),
      item({ session_id: "u-2", estado: "lista", calidad: "Buena", max_diameter_mm: 7.4, recomendacion: "Clipaje" }),
    ]);
    const onAbrir = vi.fn();
    render(<ListaUrgencias onAbrir={onAbrir} />);
    expect(await screen.findByText("Sin segmentar")).toBeTruthy();
    expect(screen.getByText("Lista")).toBeTruthy();
    expect(screen.getByText(/Buena/)).toBeTruthy();
    expect(screen.getByText(/Clipaje/)).toBeTruthy();
    expect(screen.getAllByText(/^\d{2}\/\d{2} \d{2}:\d{2}$/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Abrir" })[1]);
    expect(onAbrir).toHaveBeenCalledWith("u-2");
  });

  it("enseña la hora de apertura, no la del primer guardado", async () => {
    const { diaYHora } = await import("../../lib/fecha");
    urgencias.mockResolvedValue([item({ created_at: "2026-11-30T22:52:00", abierta_en: "2026-11-30T22:48:00" })]);
    render(<ListaUrgencias onAbrir={vi.fn()} />);
    expect(await screen.findByText(diaYHora("2026-11-30T22:48:00")!)).toBeTruthy();
    expect(screen.queryByText(diaYHora("2026-11-30T22:52:00")!)).toBeNull();
  });

  it("cada fila lleva la referencia del informe corto, en mono", async () => {
    urgencias.mockResolvedValue([item({ ref: "ab12cd34" })]);
    render(<ListaUrgencias onAbrir={vi.fn()} />);
    const ref = await screen.findByText("ref ab12cd34");
    expect(ref).toHaveStyle({ fontFamily: "var(--font-mono)" });
  });

  it("al descartar avisa con el id", async () => {
    urgencias.mockResolvedValue([item()]);
    deleteSavedSession.mockResolvedValue({ vivas_cerradas: ["viva-1"] });
    const onDescartada = vi.fn();
    render(<ListaUrgencias onAbrir={vi.fn()} onDescartada={onDescartada} />);
    fireEvent.click(await screen.findByRole("button", { name: "Descartar" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Descartar" }).at(-1)!);
    await waitFor(() => expect(onDescartada).toHaveBeenCalledWith("u-1", ["viva-1"]));
  });

  it("si descartar falla no avisa y el error se enseña", async () => {
    urgencias.mockResolvedValue([item()]);
    deleteSavedSession.mockRejectedValue(new Error("La está usando otra persona"));
    const onDescartada = vi.fn();
    render(<ListaUrgencias onAbrir={vi.fn()} onDescartada={onDescartada} />);
    fireEvent.click(await screen.findByRole("button", { name: "Descartar" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Descartar" }).at(-1)!);
    expect(await screen.findByText("La está usando otra persona")).toBeTruthy();
    expect(onDescartada).not.toHaveBeenCalled();
  });

  it("«Descartar» pide confirmación antes de borrar", async () => {
    urgencias.mockResolvedValue([item({ estado: "sin_confirmar" }), item({ session_id: "u-2" })]);
    deleteSavedSession.mockResolvedValue(undefined);
    render(<ListaUrgencias onAbrir={vi.fn()} />);
    expect(await screen.findByText("Sin confirmar")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Descartar" })[0]);
    expect(screen.getByText("Se borrará esta urgencia sin asignar. No se puede deshacer.")).toBeTruthy();
    expect(deleteSavedSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("confirmar borra y quita la fila; un 409 se muestra tal cual", async () => {
    urgencias.mockResolvedValue([item({ session_id: "u-1" }), item({ session_id: "u-2", estado: "lista" })]);
    deleteSavedSession.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Es el origen de tu sesión abierta"));
    render(<ListaUrgencias onAbrir={vi.fn()} />);
    await screen.findByText("Sin segmentar");
    fireEvent.click(screen.getAllByRole("button", { name: "Descartar" })[0]);
    fireEvent.click(within_dialog());
    await waitFor(() => expect(deleteSavedSession).toHaveBeenCalledWith("u-1"));
    await waitFor(() => expect(screen.queryByText("Sin segmentar")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Descartar" }));
    fireEvent.click(within_dialog());
    expect(await screen.findByText("Es el origen de tu sesión abierta")).toBeTruthy();
    expect(screen.getByText("Lista")).toBeTruthy();
  });
});

function within_dialog(): HTMLElement {
  const dlg = screen.getByRole("alertdialog");
  return Array.from(dlg.querySelectorAll("button")).find((b) => b.textContent?.startsWith("Descartar"))!;
}
