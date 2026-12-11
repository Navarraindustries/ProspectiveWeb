import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EstadoHudDeteccion, Guion, SitioDeteccion } from "../secuenciaDeteccion";
import { HudDeteccion } from "./HudDeteccion";

const sitio = (clave: string, tipo: SitioDeteccion["tipo"]): SitioDeteccion => ({ clave, capa: null, rotulo: clave, p: [0, 0, 0], radioMm: 16, tipo, indice: null });
const GUION: Guion = { conIa: true, sitios: [sitio("a", "ambos"), sitio("b", "ia"), sitio("c", "geo")] };
const visita = (n: number): EstadoHudDeteccion => ({ fase: "visita", titulo: null, cuenta: null, sitio: n });

function montar(estado: EstadoHudDeteccion, extra: { guion?: Guion; elegido?: boolean } = {}) {
  const f = { onSaltar: vi.fn(), onMover: vi.fn(), onElegir: vi.fn(), onSalir: vi.fn() };
  render(<HudDeteccion guion={extra.guion ?? GUION} estado={estado} elegido={extra.elegido ?? false} {...f} />);
  return f;
}

describe("HudDeteccion", () => {
  it("en las partes 1 y 2: el título, saltar y salir; siempre rotulada como investigación", () => {
    const f = montar({ fase: "barrido", titulo: "La IA recorre la cabeza corte a corte", cuenta: null, sitio: 0 });
    expect(screen.getByRole("heading")).toHaveTextContent("La IA recorre la cabeza corte a corte");
    expect(screen.getByText("IA en pruebas · solo investigación")).toBeInTheDocument();
    expect(screen.queryByRole("navigation")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /SALTAR/ }));
    fireEvent.click(screen.getByRole("button", { name: /SALIR/ }));
    expect(f.onSaltar).toHaveBeenCalledTimes(1);
    expect(f.onSalir).toHaveBeenCalledTimes(1);
    // Las flechas son de la visita.
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(f.onMover).not.toHaveBeenCalled();
  });

  it("la cuenta, cuando toca; sin IA no lleva su rótulo", () => {
    montar({ fase: "dos", titulo: "x", cuenta: "3 coinciden · 2 solo geometría · 0 solo IA", sitio: 0 }, { guion: { ...GUION, conIa: false } });
    expect(screen.getByRole("status")).toHaveTextContent("3 coinciden · 2 solo geometría · 0 solo IA");
    expect(screen.queryByText(/solo investigación/)).toBeNull();
  });

  it.each([[0, "IA y geometría coinciden"], [1, "Solo la IA"], [2, "Solo la geometría"]])("la visita, sitio %i: «%s»", (n, quien) => {
    montar(visita(n));
    expect(screen.getByText(`Sitio ${n + 1} de 3`)).toBeInTheDocument();
    expect(screen.getByText(quien)).toBeInTheDocument();
  });

  it("‹, › y las flechas cambian de sitio; Esc sale; nada llega al visor", () => {
    const f = montar(visita(0));
    const visor = vi.fn();
    window.addEventListener("keydown", visor);
    fireEvent.click(screen.getByRole("button", { name: "Sitio siguiente (→)" }));
    fireEvent.click(screen.getByRole("button", { name: "Sitio anterior (←)" }));
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(f.onMover.mock.calls.map((c) => c[0])).toEqual([1, -1, 1, -1]);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(f.onSalir).toHaveBeenCalledTimes(1);
    expect(visor).not.toHaveBeenCalled();
    window.removeEventListener("keydown", visor);
  });

  it("«Elegir como lesión»; el que ya lo es lo dice; con uno solo no hay adónde pasar", () => {
    const f = montar(visita(0));
    fireEvent.click(screen.getByRole("button", { name: "Elegir como lesión" }));
    expect(f.onElegir).toHaveBeenCalledTimes(1);
    montar(visita(0), { elegido: true, guion: { conIa: false, sitios: [sitio("a", "geo")] } });
    expect(screen.getByRole("button", { name: "Ya es el elegido" })).toBeDisabled();
    expect(screen.getAllByRole("button", { name: /Sitio siguiente/ })[1]).toBeDisabled();
  });
});
