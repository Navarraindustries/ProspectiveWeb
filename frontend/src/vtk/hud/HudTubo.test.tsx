import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PUERTO_HEX } from "../puerto";
import { HEADING_ROW_TOP_PX } from "./headingPlacement";
import { HudTubo, ROTULO_BAJO_AVISO_PX, ROTULO_TOP_PX } from "./HudTubo";

const base = { profundidadMm: 23, largoMm: 73, diametroInteriorMm: 13.5, onSalir: () => {} };

describe("HudTubo", () => {
  it("rotula la vista con la profundidad, la longitud y el Ø interior, con coma decimal", () => {
    render(<HudTubo {...base} />);
    expect(screen.getByText("POR EL TUBO · 23 mm de 73 mm · Ø int. 13,5 mm")).toBeInTheDocument();
  });

  it("los medios milímetros del deslizador se leen, y las longitudes no arrastran decimales de sobra", () => {
    render(<HudTubo {...base} profundidadMm={23.5} largoMm={72.96} diametroInteriorMm={12} />);
    expect(screen.getByText("POR EL TUBO · 23,5 mm de 73 mm · Ø int. 12 mm")).toBeInTheDocument();
  });

  it("dice cómo se sale", () => {
    render(<HudTubo {...base} />);
    expect(screen.getByText("ESC · SALIR")).toBeInTheDocument();
  });

  it("el rótulo va arriba y centrado, bajo la cinta de rumbo: abajo lo tapaba la barra de pasos", () => {
    render(<HudTubo {...base} />);
    const rotulo = screen.getByText("ESC · SALIR").parentElement!;
    expect(rotulo.style.top).toBe(`${ROTULO_TOP_PX}px`);
    expect(rotulo.style.bottom).toBe("");
    expect(rotulo.style.left).toBe("50%");
    expect(rotulo.style.transform).toBe("translateX(-50%)");
    // La cinta de rumbo ocupa de 24 a 46 px (headingPlacement + HudHeadingTape).
    expect(ROTULO_TOP_PX).toBeGreaterThanOrEqual(HEADING_ROW_TOP_PX + 22);
    // Como los avisos de marcado: una instrucción, que se lee también en limpio.
    expect(rotulo.className).toBe("hud-readout hud-prompt");
  });

  it("con un aviso de marcado en pantalla (A o B del puerto) baja debajo de él, sin pisarlo", () => {
    render(<HudTubo {...base} bajoAviso />);
    const rotulo = screen.getByText("ESC · SALIR").parentElement!;
    expect(rotulo.style.top).toBe(`${ROTULO_BAJO_AVISO_PX}px`);
    // El aviso va a 40 px y son dos líneas de 12 px × 1,5 (Viewer): acaba en 76.
    expect(ROTULO_BAJO_AVISO_PX).toBeGreaterThanOrEqual(40 + 2 * 12 * 1.5);
  });

  it("si las lecturas de arriba a la izquierda bajan más, va debajo de ellas: en una celda estrecha llegan al centro", () => {
    const top = (props: object) => {
      const { unmount } = render(<HudTubo {...base} {...props} />);
      const t = screen.getByText("ESC · SALIR").parentElement!.style.top;
      unmount();
      return t;
    };
    // Una sola línea de lectura (acaba antes de la cinta): el sitio de siempre.
    expect(top({ lecturasHastaPx: 46 })).toBe(`${ROTULO_TOP_PX}px`);
    expect(top({ lecturasHastaPx: 78 })).toBe("78px");
    expect(top({ lecturasHastaPx: 62, bajoAviso: true })).toBe(`${ROTULO_BAJO_AVISO_PX}px`);
    expect(top({ lecturasHastaPx: 110, bajoAviso: true })).toBe("110px");
  });

  it("el círculo mide lo que el lado menor de la celda: llena un lienzo cuadrado que se ajusta dentro de ella", () => {
    const { container } = render(<HudTubo {...base} />);
    const svg = container.querySelector("svg")!;
    // «meet» encaja el cuadrado [-1, 1]² entero y centrado: su lado es el lado menor de la celda.
    expect(svg.getAttribute("viewBox")).toBe("-1 -1 2 2");
    expect(svg.getAttribute("preserveAspectRatio")).toBe("xMidYMid meet");
    const aro = container.querySelector("circle")!;
    expect([aro.getAttribute("cx"), aro.getAttribute("cy"), aro.getAttribute("r")]).toEqual(["0", "0", "1"]);
    expect(aro.getAttribute("stroke")).toBe(PUERTO_HEX);
    expect(aro.getAttribute("fill")).toBe("none");
  });

  it("oscurece lo de fuera del círculo y deja el interior sin tocar", () => {
    const { container } = render(<HudTubo {...base} />);
    const velo = container.querySelector("path")!;
    // Un rectángulo que desborda la celda con un agujero de radio 1 (regla par-impar).
    expect(velo.getAttribute("fill-rule")).toBe("evenodd");
    expect(velo.getAttribute("d")).toContain("A1 1");
    expect(Number(velo.getAttribute("fill-opacity"))).toBeGreaterThanOrEqual(0.7);
  });

  it("no recoge el ratón", () => {
    const { container } = render(<HudTubo {...base} />);
    expect((container.firstChild as HTMLElement).style.pointerEvents).toBe("none");
  });

  it("Esc sale, también con el foco en el deslizador de profundidad", () => {
    const onSalir = vi.fn();
    render(<><input type="range" aria-label="prof" /><HudTubo {...base} onSalir={onSalir} /></>);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onSalir).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole("slider"), { key: "Escape" });
    expect(onSalir).toHaveBeenCalledTimes(2);
  });

  it("Esc no sale mientras se escribe en un campo, ni si otro ya se quedó la tecla, ni desde una hoja abierta", () => {
    const onSalir = vi.fn();
    render(
      <>
        <input type="text" aria-label="campo" />
        <div role="dialog"><button>dentro</button></div>
        <button onKeyDown={(e) => e.preventDefault()}>menú</button>
        <HudTubo {...base} onSalir={onSalir} />
      </>,
    );
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    fireEvent.keyDown(screen.getByRole("button", { name: "dentro" }), { key: "Escape" });
    fireEvent.keyDown(screen.getByRole("button", { name: "menú" }), { key: "Escape" });
    fireEvent.keyDown(document.body, { key: "a" });
    expect(onSalir).not.toHaveBeenCalled();
  });

  it("al desmontarse deja de escuchar", () => {
    const onSalir = vi.fn();
    const { unmount } = render(<HudTubo {...base} onSalir={onSalir} />);
    unmount();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onSalir).not.toHaveBeenCalled();
  });
});
