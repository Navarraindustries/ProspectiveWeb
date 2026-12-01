import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Pastillas } from "./Pastillas";
import { simularPantalla } from "../test/pantalla";

afterEach(() => vi.unstubAllGlobals());

const opciones = [
  { id: "todos", label: "Todos", cuenta: 3 },
  { id: "firmado", label: "Firmado", cuenta: 0 },
];

describe("Pastillas", () => {
  it("grupo con aria-pressed en la activa, recuento en mono y clic cambia", () => {
    const onCambiar = vi.fn();
    render(<Pastillas rotulo="Filtrar por estado" valor="todos" onCambiar={onCambiar} opciones={opciones} />);
    expect(screen.getByRole("group", { name: "Filtrar por estado" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Todos/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("3")).toHaveStyle({ fontFamily: "var(--font-mono)" });
    fireEvent.click(screen.getByRole("button", { name: /Firmado/ }));
    expect(onCambiar).toHaveBeenCalledWith("firmado");
  });
  it("envuelve en vez de desbordar y mide 44 px en ≤ 1024", () => {
    simularPantalla(390);
    render(<Pastillas rotulo="F" valor="todos" onCambiar={() => {}} opciones={opciones} />);
    expect(screen.getByRole("group")).toHaveStyle({ flexWrap: "wrap" });
    for (const b of screen.getAllByRole("button")) expect(b).toHaveStyle({ minHeight: "44px" });
  });
});

describe("Pastillas: rótulo corto", () => {
  it("una opción con `title` lo lleva en el botón (la etiqueta entera de un rótulo acortado)", () => {
    const ops = [{ id: "largo", label: "Corto", title: "Corto (con todo el detalle)" }, { id: "b", label: "B" }];
    render(<Pastillas rotulo="R" valor="" onCambiar={() => {}} opciones={ops} />);
    expect(screen.getByRole("button", { name: "Corto" })).toHaveAttribute("title", "Corto (con todo el detalle)");
    expect(screen.getByRole("button", { name: "B" })).not.toHaveAttribute("title");
  });
});

describe("Pastillas: tono", () => {
  it("una opción con tono destructivo, pulsada, va en los tokens de ese tono", () => {
    const ops = [{ id: "si", label: "Roto", tono: "destructive" as const }, { id: "no", label: "No roto" }];
    const { rerender } = render(<Pastillas rotulo="R" valor="si" onCambiar={() => {}} opciones={ops} />);
    expect(screen.getByRole("button", { name: "Roto" })).toHaveStyle({
      background: "var(--destructive)", color: "var(--destructive-foreground)",
    });
    rerender(<Pastillas rotulo="R" valor="no" onCambiar={() => {}} opciones={ops} />);
    // Sin pulsar, la de tono destructivo es una pastilla de cristal como las demás.
    expect(screen.getByRole("button", { name: "Roto" })).toHaveAttribute("data-glass", "");
    expect(screen.getByRole("button", { name: "No roto" })).toHaveStyle({ background: "var(--primary)" });
  });
});
