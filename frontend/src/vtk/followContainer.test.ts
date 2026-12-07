/* La escena 3D sigue al tamaño de su recuadro, no solo al de la ventana. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { followContainer, pixelesDelLienzo } from "./followContainer";

class FakeRO {
  static last: FakeRO | null = null;
  cb: () => void;
  disconnected = false;
  constructor(cb: () => void) { this.cb = cb; FakeRO.last = this; }
  observe() {}
  disconnect() { this.disconnected = true; }
}

afterEach(() => vi.unstubAllGlobals());

function conTamaño(width: number, height: number): HTMLElement {
  const el = document.createElement("div");
  el.getBoundingClientRect = () => ({ width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0, toJSON() {} });
  return el;
}

describe("followContainer", () => {
  it("redimensiona y repinta cuando cambia el recuadro (p. ej. al ocultar los cortes)", () => {
    vi.stubGlobal("ResizeObserver", FakeRO);
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => { f(); return 1; });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const render = vi.fn();
    const fsrw = { resize: vi.fn(), getRenderWindow: () => ({ render }) };
    const stop = followContainer(conTamaño(800, 600), fsrw);

    FakeRO.last!.cb();
    expect(fsrw.resize).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledTimes(1);

    stop();
    expect(FakeRO.last!.disconnected).toBe(true);
  });

  it("avisa del tamaño nuevo antes de redimensionar y pintar: lo que dependa de la proporción se corrige en el mismo cuadro", () => {
    vi.stubGlobal("ResizeObserver", FakeRO);
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => { f(); return 1; });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const orden: string[] = [];
    const fsrw = { resize: () => { orden.push("resize"); }, getRenderWindow: () => ({ render: () => { orden.push("render"); } }) };
    followContainer(conTamaño(500, 800), fsrw, (r) => { orden.push(`aviso ${r.width}x${r.height}`); });
    FakeRO.last!.cb();
    expect(orden).toEqual(["aviso 500x800", "resize", "render"]);
  });

  it("con el recuadro a 0 tampoco avisa: no hay proporción que leer", () => {
    vi.stubGlobal("ResizeObserver", FakeRO);
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => { f(); return 1; });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const aviso = vi.fn();
    followContainer(conTamaño(0, 600), { resize: vi.fn(), getRenderWindow: () => ({ render: vi.fn() }) }, aviso);
    FakeRO.last!.cb();
    expect(aviso).not.toHaveBeenCalled();
  });

  it("no rompe si la ventana ya se borró", () => {
    vi.stubGlobal("ResizeObserver", FakeRO);
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => { f(); return 1; });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const fsrw = { resize: () => { throw new Error("deleted"); }, getRenderWindow: () => ({ render() {} }) };
    followContainer(conTamaño(800, 600), fsrw);
    expect(() => FakeRO.last!.cb()).not.toThrow();
  });

  it("no redimensiona con el recuadro a 0, que deja la cámara en NaN", () => {
    // Al desplegar el stent la escena se rehace y el recuadro pasa por 0:
    // vtk.js calculaba el aspecto 0/0 y la pantalla se quedaba negra.
    vi.stubGlobal("ResizeObserver", FakeRO);
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => { f(); return 1; });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const fsrw = { resize: vi.fn(), getRenderWindow: () => ({ render: vi.fn() }) };
    followContainer(conTamaño(800, 0), fsrw);
    FakeRO.last!.cb();
    expect(fsrw.resize).not.toHaveBeenCalled();
  });
});

describe("pixelesDelLienzo", () => {
  it("el recuadro por la densidad; con un ancho mínimo, al menos ese ancho", () => {
    expect(pixelesDelLienzo(800, 600, 2)).toEqual({ w: 1600, h: 1200 });
    expect(pixelesDelLienzo(992, 558, 1, 1920)).toEqual({ w: 1920, h: 1080 });
    expect(pixelesDelLienzo(1600, 900, 1, 1920)).toEqual({ w: 1920, h: 1080 });
    // Una pantalla densa que ya pasa del mínimo no baja.
    expect(pixelesDelLienzo(1600, 900, 2, 1920)).toEqual({ w: 3200, h: 1800 });
  });
});
