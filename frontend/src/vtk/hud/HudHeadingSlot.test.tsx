import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HudHeadingSlot } from "./HudHeadingSlot";

const TL = ["CANDIDATOS ANEURISMÁTICOS", "Candidato 1 · Ø 11,6 mm"];

function conAncho(w: number) {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(w);
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("HudHeadingSlot", () => {
  it("coloca la cinta a la derecha del rótulo", () => {
    conAncho(800);
    render(<HudHeadingSlot tl={TL} tr={["3D"]} azimuthDeg={0} elevationDeg={0} known />);
    const tape = screen.getByTestId("heading-band").parentElement!;
    expect(tape.style.left).toBe("198px");
    expect(tape.style.top).toBe("24px");
  });
  it("no pinta nada si no cabe", () => {
    conAncho(450);
    render(<HudHeadingSlot tl={TL} tr={["3D"]} azimuthDeg={0} elevationDeg={0} known />);
    expect(screen.getByTestId("heading-slot")).toBeInTheDocument();
    expect(screen.queryByTestId("heading-band")).toBeNull();
  });
  // El primer pintado llega antes que la medida de la celda (el ancho arranca
  // como Infinity). Con el 20 % de ese ancho, React avisaba en la consola:
  // «`Infinity` is an invalid value for the `left` css style property».
  it("el primer pintado, sin medida todavía, no lleva Infinity al estilo", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<HudHeadingSlot tl={TL} tr={["3D"]} azimuthDeg={0} elevationDeg={0} known />);
    const tape = screen.getByTestId("heading-band").parentElement!;
    expect(tape.style.left).toBe("198px");
    expect(tape.style.right).toBe("43px");
    expect(error.mock.calls.filter((c) => c.map(String).join(" ").includes("Infinity"))).toEqual([]);
  });
});
