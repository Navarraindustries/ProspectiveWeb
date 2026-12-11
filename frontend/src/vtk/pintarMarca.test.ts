/* Pruebas de pintarLogo con un doble de contexto que anota las llamadas y el
   alfa vigente en cada relleno o trazo. */
import { describe, expect, it } from "vitest";
import { FIRMA_D, MARCA_D } from "../components/shell/marcaSkullApp";
import { NAVARRO_LETRAS_D, NAVARRO_OVALO_D } from "../components/shell/marcaNavarro";
import { FUNDIDO_MARCA_MS, pintarLogo, type CtxMarca, type LogoMarca } from "./pintarMarca";

interface Registro {
  rellenos: { d: string | undefined; alfa: number }[];
  trazos: { d: string | undefined; alfa: number; dash: number[] }[];
  rects: number[][];
}

function doble(): { ctx: CtxMarca; reg: Registro } {
  const reg: Registro = { rellenos: [], trazos: [], rects: [] };
  let dash: number[] = [];
  const pila: number[] = [];
  const grad = { addColorStop() {} };
  const ctx = {
    globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1, lineCap: "butt", lineJoin: "miter",
    save(this: { globalAlpha: number }) { pila.push(this.globalAlpha); },
    restore(this: { globalAlpha: number }) { this.globalAlpha = pila.pop() ?? 1; },
    translate() {}, scale() {}, beginPath() {},
    rect(x: number, y: number, w: number, h: number) { reg.rects.push([x, y, w, h]); },
    fillRect() {},
    setLineDash(d: number[]) { dash = d; },
    fill(this: { globalAlpha: number }, p?: unknown) { reg.rellenos.push({ d: (p as { d?: string } | undefined)?.d, alfa: this.globalAlpha }); },
    stroke(this: { globalAlpha: number }, p?: unknown) { reg.trazos.push({ d: (p as { d?: string } | undefined)?.d, alfa: this.globalAlpha, dash: dash.slice() }); },
    clip() {},
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
  } as unknown as CtxMarca;
  return { ctx, reg };
}

const trazo = (d: string) => ({ d });
function pinta(logo: LogoMarca, t: number, dur = 4000, h = 1080, rapido = false) {
  const { ctx, reg } = doble();
  pintarLogo(ctx, logo, t, dur, (h * 16) / 9, h, { rapido, trazo });
  return reg;
}

describe("pintarLogo", () => {
  it("fundido de salida de 450 ms", () => expect(FUNDIDO_MARCA_MS).toBe(450));

  it("skullapp en t=0 no traza ningún tramo con largo > 0", () => {
    expect(pinta("skullapp", 0).trazos.filter((s) => s.dash[0] > 0)).toHaveLength(0);
  });
  it("skullapp en t=750 traza algunos tramos pero no rellena la firma", () => {
    const r = pinta("skullapp", 750);
    expect(r.trazos.filter((s) => s.dash[0] > 0).length).toBeGreaterThan(0);
    expect(r.rellenos.some((f) => f.d === FIRMA_D)).toBe(false);
  });
  it("skullapp en t=2000 rellena la firma con alfa 1", () => {
    const f = pinta("skullapp", 2000).rellenos.find((x) => x.d === FIRMA_D);
    expect(f?.alfa).toBeCloseTo(1, 5);
  });
  it("skullapp en t = duracionMs − 200 no traza tramos y rellena MARCA_D una vez con alfa < 1", () => {
    const r = pinta("skullapp", 3800);
    expect(r.trazos).toHaveLength(0);
    const f = r.rellenos.filter((x) => x.d === MARCA_D);
    expect(f).toHaveLength(1);
    expect(f[0].alfa).toBeLessThan(1);
    expect(f[0].alfa).toBeGreaterThan(0);
  });
  it("skullapp en t=2000 (pincelada completa) tampoco traza tramos", () => {
    const r = pinta("skullapp", 2000);
    expect(r.trazos).toHaveLength(0);
    expect(r.rellenos.filter((x) => x.d === MARCA_D)).toHaveLength(1);
  });
  it("navarro en t=0 no rellena ninguna letra", () => {
    expect(pinta("navarro", 0).rellenos.filter((f) => NAVARRO_LETRAS_D.includes(f.d as string))).toHaveLength(0);
  });
  it("navarro en t=2000 rellena las 7 letras y el óvalo", () => {
    const r = pinta("navarro", 2000);
    expect(r.rellenos.filter((f) => NAVARRO_LETRAS_D.includes(f.d as string))).toHaveLength(7);
    expect(r.rellenos.some((f) => f.d === NAVARRO_OVALO_D)).toBe(true);
  });
  it("navarro rapido en t=1400 ya tiene las 7 letras", () => {
    const r = pinta("navarro", 1400, 4000, 1080, true);
    const ls = r.rellenos.filter((f) => NAVARRO_LETRAS_D.includes(f.d as string));
    expect(ls).toHaveLength(7);
    expect(ls.every((f) => f.alfa > 0.99)).toBe(true);
  });
  it.each<LogoMarca>(["skullapp", "navarro"])("%s en t=duracionMs−1 pinta con alfa < 0.05", (logo) => {
    const r = pinta(logo, 3999);
    const alfas = [...r.rellenos.map((f) => f.alfa), ...r.trazos.map((s) => s.alfa)];
    expect(alfas.length).toBeGreaterThan(0);
    expect(Math.max(...alfas)).toBeLessThan(0.05);
  });
  it("escala con h: el recorte del óvalo es la mitad de ancho con h=540", () => {
    const a = pinta("navarro", 2000, 4000, 1080).rects[0][2];
    const b = pinta("navarro", 2000, 4000, 540).rects[0][2];
    expect(b).toBeCloseTo(a / 2, 5);
  });
});
