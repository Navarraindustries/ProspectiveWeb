import { describe, expect, it } from "vitest";
import type { Vec3 } from "./geometry";
import { ANGULO_TUBO_DEG, camaraPorElTubo } from "./puertoVista";

const dot = (p: Vec3, q: Vec3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const norma = (p: Vec3) => Math.hypot(p[0], p[1], p[2]);
const resta = (p: Vec3, q: Vec3): Vec3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const cerca = (v: Vec3, w: Vec3) => { for (let i = 0; i < 3; i++) expect(v[i]).toBeCloseTo(w[i], 9); };

// Ø interior 13,5 mm: el plano cercano queda a 6,75 / tan 30° de la cámara.
const R = 6.75;
const CERCA = R / Math.tan(Math.PI / 6);

describe("camaraPorElTubo", () => {
  it("pone la cámara sobre el eje, a `cercaMm` por detrás de la profundidad, mirando a la boca", () => {
    const a: Vec3 = [10, 20, 30], b: Vec3 = [83, 20, 30];   // eje +x, 73 mm
    const c = camaraPorElTubo(a, b, 23, R);
    expect(c.viewAngleDeg).toBe(60);
    expect(ANGULO_TUBO_DEG).toBe(60);
    expect(c.cercaMm).toBeCloseTo(CERCA, 9);
    cerca(c.position, [10 + 23 - CERCA, 20, 30]);
    cerca(c.focalPoint, b);
    expect(c.profundidadMm).toBe(23);
    expect(c.largoMm).toBeCloseTo(73, 9);
  });

  it("con ese ángulo y ese plano cercano, el círculo interior ocupa justo el alto de la vista", () => {
    const c = camaraPorElTubo([0, 0, 0], [0, 50, 0], 10, R);
    const mediaAltura = c.cercaMm * Math.tan((c.viewAngleDeg / 2) * (Math.PI / 180));
    expect(mediaAltura).toBeCloseTo(R, 9);
  });

  it("vale para un eje oblicuo: posición y foco siguen sobre la recta A→B", () => {
    const a: Vec3 = [5, -3, 12], b: Vec3 = [35, 37, 12 + 50 * Math.SQRT2];
    const largo = norma(resta(b, a));
    const eje = resta(b, a).map((x) => x / largo) as Vec3;
    const c = camaraPorElTubo(a, b, 40, R);
    const d = resta(c.position, a);
    const t = dot(d, eje);
    expect(t).toBeCloseTo(40 - CERCA, 9);
    // Sin componente fuera del eje.
    expect(norma(resta(d, eje.map((x) => x * t) as Vec3))).toBeLessThan(1e-9);
    cerca(c.focalPoint, b);
  });

  it("el «arriba» es el eje craneal proyectado: unitario y perpendicular al eje", () => {
    const a: Vec3 = [0, 0, 0], b: Vec3 = [40, 0, 30];
    const c = camaraPorElTubo(a, b, 5, R);
    const eje: Vec3 = [0.8, 0, 0.6];
    expect(Math.abs(dot(c.viewUp, eje))).toBeLessThan(1e-9);
    expect(norma(c.viewUp)).toBeCloseTo(1, 9);
    // Hacia la cabeza, no hacia los pies.
    expect(c.viewUp[2]).toBeGreaterThan(0);
    cerca(c.viewUp, [-0.6, 0, 0.8]);
  });

  it("con el eje a menos de 10° de la vertical el «arriba» sale de +y, y no salta al cruzarla", () => {
    const inclinado = (grados: number, azimut: number): Vec3 => {
      const g = (grados * Math.PI) / 180, z = (azimut * Math.PI) / 180;
      return [50 * Math.sin(g) * Math.cos(z), 50 * Math.sin(g) * Math.sin(z), 50 * Math.cos(g)];
    };
    const ups: Vec3[] = [];
    for (const [g, az] of [[0, 0], [3, 0], [3, 180], [9, 90], [9, 270], [9, 45]] as const) {
      const b = inclinado(g, az);
      const c = camaraPorElTubo([0, 0, 0], b, 0, R);
      const eje = b.map((x) => x / 50) as Vec3;
      expect(Math.abs(dot(c.viewUp, eje))).toBeLessThan(1e-9);
      expect(norma(c.viewUp)).toBeCloseTo(1, 9);
      ups.push(c.viewUp);
    }
    // Todos a menos de 10° de +y: girar el eje alrededor de la vertical no da la vuelta a la imagen.
    for (const u of ups) expect(u[1]).toBeGreaterThan(Math.cos((10 * Math.PI) / 180));
    // También mirando hacia los pies.
    const abajo = camaraPorElTubo([0, 0, 50], [0, 0, 0], 0, R);
    cerca(abajo.viewUp, [0, 1, 0]);
    // A 11° ya manda el eje craneal.
    const once = camaraPorElTubo([0, 0, 0], inclinado(11, 0), 0, R);
    expect(once.viewUp[2]).toBeGreaterThan(0);
    expect(Math.abs(once.viewUp[1])).toBeLessThan(1e-9);
  });

  it("acota la profundidad a [0, longitud A→B]", () => {
    const a: Vec3 = [0, 0, 0], b: Vec3 = [0, 0, 73];
    const antes = camaraPorElTubo(a, b, -20, R);
    expect(antes.profundidadMm).toBe(0);
    cerca(antes.position, [0, 0, -CERCA]);
    const despues = camaraPorElTubo(a, b, 83, R);
    expect(despues.profundidadMm).toBeCloseTo(73, 9);
    cerca(despues.position, [0, 0, 73 - CERCA]);
    // En la boca la cámara sigue detrás del foco: no coinciden.
    expect(norma(resta(despues.focalPoint, despues.position))).toBeCloseTo(CERCA, 9);
  });

  it("nunca devuelve NaN ni un plano cercano en cero: A = B, radio nulo o profundidad no numérica", () => {
    const casos = [
      camaraPorElTubo([1, 2, 3], [1, 2, 3], 5, R),
      camaraPorElTubo([0, 0, 0], [0, 0, 40], 5, 0),
      camaraPorElTubo([0, 0, 0], [0, 0, 40], Number.NaN, R),
      camaraPorElTubo([0, 0, 0], [0, 0, 40], 5, Number.NaN),
    ];
    for (const c of casos) {
      for (const v of [...c.position, ...c.focalPoint, ...c.viewUp, c.cercaMm, c.profundidadMm, c.largoMm]) {
        expect(Number.isFinite(v)).toBe(true);
      }
      expect(c.cercaMm).toBeGreaterThan(0);
      expect(norma(resta(c.focalPoint, c.position))).toBeGreaterThan(0);
      expect(norma(c.viewUp)).toBeCloseTo(1, 9);
    }
  });
});
