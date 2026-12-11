import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { HudVideo, HudVideoAvisos, HudVideoPreparando } from "./HudVideo";
import type { RotuloVideo } from "../videoGuion";

const R: RotuloVideo = {
  ceja: "VÍDEO DEL CASO", titulo: "Lesión", esquina: "ILUSTRATIVO",
  aviso: { texto: "Atraviesa un vaso", tono: "rojo" },
  cifras: [{ etiqueta: "Ø", valor: "7,7", unidad: "mm" }],
};

describe("HudVideo", () => {
  it("usa las clases hud-pres y hud-video y muestra el progreso", () => {
    const { container } = render(<HudVideo rotulo={R} progreso={{ t: 23000, total: 48000 }} />);
    expect(container.querySelector(".hud-pres.hud-video")).not.toBeNull();
    expect(container.querySelector(".hud-pres-titulo")?.textContent).toBe("Lesión");
    expect(container.querySelector(".hud-pres-num")?.textContent).toBe("7,7");
    expect(container.querySelector(".hud-video-aviso")?.textContent).toBe("Atraviesa un vaso");
    expect(screen.getByRole("status").textContent).toContain("Grabando vídeo del caso · 0:23 / 0:48 · Esc cancela");
  });
});

describe("HudVideo con ficha", () => {
  it("muestra ceja, modelo, forma y medida en español", () => {
    const ficha = { ceja: "CLIP COLOCADO", clips: [{ modelo: "NAVARRO™ T3", forma: "Angulado 30°", medidaMm: 10 }] };
    const { container } = render(<HudVideo rotulo={{ ...R, ficha }} progreso={{ t: 0, total: 1000 }} />);
    expect(container.querySelector(".hud-video-ficha-ceja")?.textContent).toBe("CLIP COLOCADO");
    expect(container.querySelector(".hud-video-ficha-modelo")?.textContent).toBe("NAVARRO™ T3");
    expect(container.querySelector(".hud-video-ficha-forma")?.textContent).toBe("Angulado 30°");
    expect(container.querySelector(".hud-video-ficha-num")?.textContent).toBe("10,0");
    expect(container.textContent).toContain("LONGITUD DE PALA");
  });
  it("sin ficha no hay ficha", () => {
    const { container } = render(<HudVideo rotulo={R} progreso={{ t: 0, total: 1000 }} />);
    expect(container.querySelector(".hud-video-ficha")).toBeNull();
  });
});

// Revisión final (menor 2): dos líneas iguales (dos coils de la misma talla
// en grupos distintos, p. ej.) chocaban como claves de React.
describe("HudVideo con líneas repetidas", () => {
  it("pinta las dos sin avisos de claves duplicadas", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { container } = render(<HudVideo rotulo={{ ...R, lineas: ["En el plan", "· Coil A", "Evaluados", "· Coil A"] }} progreso={{ t: 0, total: 1000 }} />);
      expect(container.querySelectorAll(".hud-video-lineas li")).toHaveLength(4);
      expect(error.mock.calls.flat().join(" ")).not.toMatch(/same key/);
    } finally { error.mockRestore(); }
  });
});

describe("HudVideo con panel de líneas", () => {
  it("las líneas van dentro de un panel propio", () => {
    const { container } = render(<HudVideo rotulo={{ ...R, lineas: ["En el plan", "· Coil A"] }} progreso={{ t: 0, total: 1000 }} />);
    expect(container.querySelectorAll(".hud-video-panel .hud-video-lineas li")).toHaveLength(2);
  });
  it("sin líneas no hay panel", () => {
    const { container } = render(<HudVideo rotulo={R} progreso={{ t: 0, total: 1000 }} />);
    expect(container.querySelector(".hud-video-panel")).toBeNull();
  });
});

describe("HudVideoPreparando", () => {
  it("dice que se prepara, con las mismas clases", () => {
    const { container } = render(<HudVideoPreparando />);
    expect(container.querySelector(".hud-pres.hud-video .hud-video-estado")).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Preparando vídeo del caso… · Esc cancela");
  });
});

// Petición de Santiago (06-12, S2): con la barra superior oculta, la confirmación va en la capa del vídeo.
describe("HudVideoAvisos", () => {
  it("lista los avisos, uno por línea, con las dos acciones", () => {
    const onGrabar = vi.fn(), onVolver = vi.fn();
    const { container } = render(<HudVideoAvisos avisos={["Aviso uno", "Aviso dos"]} onGrabar={onGrabar} onVolver={onVolver} />);
    expect(container.querySelector(".hud-pres.hud-video")).not.toBeNull();
    expect(Array.from(container.querySelectorAll(".hud-video-avisos li")).map((li) => li.textContent)).toEqual(["Aviso uno", "Aviso dos"]);
    fireEvent.click(screen.getByRole("button", { name: "Grabar igualmente" }));
    expect(onGrabar).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Volver y arreglarlo" }));
    expect(onVolver).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alertdialog").textContent).toContain("Esc vuelve sin grabar");
  });
});
