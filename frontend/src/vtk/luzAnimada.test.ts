import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { animarLuz, apagadoDelTejido, brilloDelTumor, mezcla, suave } from "./luzAnimada";

describe("las curvas de la luz", () => {
  it("el tejido llega a apagarse antes de que el tumor llegue a brillar entero", () => {
    expect(apagadoDelTejido(0)).toBe(0);
    expect(apagadoDelTejido(0.7)).toBe(1);
    expect(brilloDelTumor(0.45)).toBe(0);
    expect(brilloDelTumor(1)).toBe(1);
    expect(brilloDelTumor(Number.NaN)).toBe(0);
  });
  it("suave empieza y acaba en sus extremos", () => {
    expect(suave(0)).toBe(0);
    expect(suave(1)).toBe(1);
    expect(suave(0.5)).toBeCloseTo(0.5);
  });
  it("mezcla va de un color al otro", () => {
    expect(mezcla([0, 0, 0], [1, 1, 1], 0.25)).toEqual([0.25, 0.25, 0.25]);
  });
});

describe("animarLuz", () => {
  let ahora = 0;
  let pendientes: FrameRequestCallback[] = [];
  const avanzar = (ms: number) => { ahora += ms; const p = pendientes; pendientes = []; p.forEach((f) => f(ahora)); };
  beforeEach(() => {
    ahora = 0; pendientes = [];
    vi.spyOn(performance, "now").mockImplementation(() => ahora);
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => { pendientes.push(f); return pendientes.length; });
    vi.stubGlobal("cancelAnimationFrame", () => { pendientes = []; });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("pasa por valores intermedios y acaba exactamente en el destino", () => {
    const vistos: number[] = [];
    const fin = vi.fn();
    animarLuz(0, 1, (v) => vistos.push(v), fin, 1000);
    for (let i = 0; i < 30 && pendientes.length; i++) avanzar(50);
    expect(vistos.some((v) => v > 0 && v < 1)).toBe(true);
    expect(vistos.at(-1)).toBe(1);
    expect(fin).toHaveBeenCalledOnce();
  });
  it("parada a medias no llama al final", () => {
    const fin = vi.fn();
    const parar = animarLuz(1, 0, () => undefined, fin, 1000);
    avanzar(100);
    parar();
    avanzar(2000);
    expect(fin).not.toHaveBeenCalled();
  });
});
