import { describe, expect, it } from "vitest";
import type { Vec3 } from "./geometry";
import { ANGULO_DE_LADO_DEG, CERCA_DE_LADO_MM, corredorDelVideo, entraPorLaIzquierda, focoDeLado, RADIO_DE_LADO_MM, vistasDeLado } from "./videoCorredor";

const ENTRADA: Vec3 = [0, 0, 100], DIANA: Vec3 = [0, 0, 0];
const menos = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
const punto = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe("la vista del clip con el corredor de lado", () => {
  it("todas se apartan lo mismo del eje del corredor, desde fuera", () => {
    for (const v of vistasDeLado(ENTRADA, DIANA, null)) {
      expect(Math.hypot(...v.dir)).toBeCloseTo(1);
      expect(punto(menos(v.dir), [0, 0, 1])).toBeCloseTo(Math.cos((ANGULO_DE_LADO_DEG * Math.PI) / 180));
    }
  });

  it("el recorte de delante no alcanza al clip dentro de la imagen", () => {
    // Un clip a `d` mm por el corredor está a d·cos hacia la cámara y d·sen hacia
    // un lado. Cuando llega al recorte ya ha salido por el borde (16:9).
    const a = (ANGULO_DE_LADO_DEG * Math.PI) / 180;
    const d = CERCA_DE_LADO_MM / Math.cos(a);
    expect(d * Math.sin(a)).toBeGreaterThan(RADIO_DE_LADO_MM * (16 / 9) * 1.5);
  });

  it("elige primero el lado sin vasos por delante", () => {
    // Un manojo de vasos por el lado +x, cerca del foco.
    const foco = focoDeLado(ENTRADA, DIANA);
    const pts = new Float32Array(Array.from({ length: 300 }, (_, i) => [8 + (i % 10), (i % 7) - 3, foco[2] + (i % 12)]).flat());
    const vistas = vistasDeLado(ENTRADA, DIANA, pts);
    expect(vistas[0].estorbo).toBe(0);
    expect(menos(vistas[0].dir)[0]).toBeLessThan(0.3);
    expect(vistas.at(-1)!.estorbo).toBeGreaterThan(100);
    expect(menos(vistas.at(-1)!.dir)[0]).toBeGreaterThan(0.3);
  });

  it("sabe por qué lado de la imagen entra", () => {
    const entrada: Vec3 = [-50, 0, 0];
    expect(entraPorLaIzquierda(entrada, DIANA, [0, 1, 0], [0, 0, 1])).toBe(true);
    expect(entraPorLaIzquierda(entrada, DIANA, [0, -1, 0], [0, 0, 1])).toBe(false);
  });

  it("el corredor se dibuja solo mientras se ve un clip, y con Entrada y Diana", () => {
    const capas = { dispositivos: [[{ url: "u", color: [1, 1, 1] as Vec3, id: "stent" }], [{ url: "u", color: [1, 1, 1] as Vec3, id: "video-clip-0-cuerpo" }]] };
    const asp = { color: [0, 1, 1] as Vec3, radiusMm: 5, opacity: 0.3 };
    const con = (dispositivos: number[]) => corredorDelVideo(capas, { visibles: { saco: true, dispositivos } }, ENTRADA, DIANA, asp);
    expect(con([])).toEqual([]);
    expect(con([0])).toEqual([]);
    expect(con([0, 1])).toEqual([{ a: ENTRADA, b: DIANA, beads: false, ...asp }]);
    expect(corredorDelVideo(capas, { visibles: { saco: true, dispositivos: [1] } }, null, DIANA, asp)).toEqual([]);
  });
});
