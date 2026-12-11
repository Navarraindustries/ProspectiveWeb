import { describe, expect, it } from "vitest";
import { arco } from "./flujoArterias";
import { LADOS, carasDeTubo, marcoEn, marcos, radiosDePintar, verticesDeTubo, verticesPorTubo } from "./tuboArteria";

const curva = Array.from({ length: 30 }, (_, i) => [10 * Math.cos(i / 10), 10 * Math.sin(i / 10), i * 0.3]);
const s = arco(curva), radios = curva.map(() => 1);

describe("tubo de una arteria", () => {
  it("los marcos son perpendiculares y no se retuercen", () => {
    const m = marcos(curva);
    m.forEach((f, i) => {
      expect(Math.abs(f.t[0] * f.n[0] + f.t[1] * f.n[1] + f.t[2] * f.n[2])).toBeLessThan(1e-6);
      if (i) expect(f.n[0] * m[i - 1].n[0] + f.n[1] * m[i - 1].n[1] + f.n[2] * m[i - 1].n[2]).toBeGreaterThan(0.95);
    });
  });

  it("con el clip cerrado se aplasta solo allí", () => {
    const m = marcos(curva), v = new Float32Array(verticesPorTubo(curva.length) * 3);
    const alto = (i: number) => Math.max(...Array.from({ length: LADOS }, (_, j) => {
      const k = (i * LADOS + j) * 3, f = m[i];
      return Math.abs((v[k] - f.centro[0]) * f.b[0] + (v[k + 1] - f.centro[1]) * f.b[1] + (v[k + 2] - f.centro[2]) * f.b[2]);
    }));
    verticesDeTubo(m, radios, s, s[15], 0, v);
    expect(alto(15)).toBeGreaterThan(0.95);
    verticesDeTubo(m, radios, s, s[15], 1, v);
    expect(alto(15)).toBeLessThan(0.2);
    expect(alto(2)).toBeGreaterThan(0.95);
  });

  it("las caras no se salen de los vértices", () => {
    const c = carasDeTubo(30), n = verticesPorTubo(30);
    for (let i = 0; i < c.length; i += 4) {
      expect(c[i]).toBe(3);
      expect(Math.max(c[i + 1], c[i + 2], c[i + 3])).toBeLessThan(n);
    }
  });

  it("marcoEn cae donde se le pide", () => {
    const m = marcoEn(marcos(curva), radios, s, s[10]);
    expect(m.centro[0]).toBeCloseTo(curva[10][0], 1);
    expect(m.radio).toBeCloseTo(1);
  });

  it("el radio de pintar envuelve al del vaso", () => {
    expect(radiosDePintar([1, 1, 1])[1]).toBeGreaterThan(1);
  });
});
