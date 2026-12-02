import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HudPuerto } from "./HudPuerto";

const base = { pxPorMm: 4, centro: { x: 120, y: 80 }, radioInteriorMm: 6.75, radioExteriorMm: 7.75, visible: true };

describe("HudPuerto", () => {
  it("dibuja el interior y el exterior a escala, centrados en el eje", () => {
    const { container } = render(<HudPuerto {...base} />);
    const c = [...container.querySelectorAll("circle")];
    expect(c).toHaveLength(2);
    expect(c.map((e) => Number(e.getAttribute("r")))).toEqual([27, 31]);
    for (const e of c) {
      expect(Number(e.getAttribute("cx"))).toBe(120);
      expect(Number(e.getAttribute("cy"))).toBe(80);
    }
  });
  it("sigue la escala: al doble de píxeles por mm, el doble de radio", () => {
    const { container } = render(<HudPuerto {...base} pxPorMm={8} />);
    expect([...container.querySelectorAll("circle")].map((e) => Number(e.getAttribute("r")))).toEqual([54, 62]);
  });
  it("fuera del tubo (visible=false) no dibuja nada", () => {
    const { container } = render(<HudPuerto {...base} visible={false} />);
    expect(container.querySelector("circle")).toBeNull();
    expect(container.firstChild).toBeNull();
  });
  it("sin escala medida todavía no dibuja círculos de radio 0", () => {
    const { container } = render(<HudPuerto {...base} pxPorMm={0} />);
    expect(container.querySelector("circle")).toBeNull();
  });
  it("no recoge el ratón: los gestos del corte siguen llegando al lienzo", () => {
    const { container } = render(<HudPuerto {...base} />);
    expect((container.firstChild as SVGElement).style.pointerEvents).toBe("none");
  });
  it("junto a los círculos enseña la profundidad real del corte con un decimal y «mm»", () => {
    const { container } = render(<HudPuerto {...base} profundidadMm={12.34} />);
    expect(container.querySelector("text")?.textContent).toBe("12,3 mm");
  });
  it("sin profundidad no escribe ninguna cifra", () => {
    const { container } = render(<HudPuerto {...base} />);
    expect(container.querySelector("text")).toBeNull();
  });
  it("la cifra no aparece si no hay círculos", () => {
    const { container } = render(<HudPuerto {...base} visible={false} profundidadMm={5} />);
    expect(container.querySelector("text")).toBeNull();
  });
});
