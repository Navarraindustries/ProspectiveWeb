import { describe, expect, it } from "vitest";
import type { PortPlanRequest, PortState } from "../api/types";
import { PUERTO_VACIO, type PuertoLocal } from "./puerto";
import { escenaDelPuerto } from "./puertoEscena";

// A=(10,10,20) y B=(10,10,70): eje +z, largo A→B 50 mm; con el acople a 10 mm de A, C=(10,10,10) y el cilindro mide 60 mm.
const ejemplo: PuertoLocal = { ...PUERTO_VACIO, a: [10, 10, 20], b: [10, 10, 70], distanciaAcopleMm: 10 };
const planDe = (p: PuertoLocal): PortPlanRequest => ({
  a: { x: p.a![0], y: p.a![1], z: p.a![2] }, b: { x: p.b![0], y: p.b![1], z: p.b![2] },
  dock_distance_mm: p.distanciaAcopleMm, dock_source: p.origenAcople,
  inner_diameter_mm: p.diametroInteriorMm, wall_mm: p.paredMm,
});
/** Un resultado del servidor; por defecto, el del plan de `ejemplo`. */
const estadoCon = (clearance: { x: number; y: number; z: number } | null, evaluado: boolean,
                   plan: PortPlanRequest | null = planDe(ejemplo)): PortState =>
  ({ plan, revision: 1, stale: false, result: { vessels_evaluated: evaluado, clearance_point: clearance } } as unknown as PortState);

describe("escenaDelPuerto", () => {
  it("sin puntos no hay nada que dibujar", () => {
    const e = escenaDelPuerto(PUERTO_VACIO, null);
    expect(e.lines).toEqual([]);
    expect(e.markers).toEqual([]);
    expect(e.contornoAcople).toBeNull();
  });

  it("el ejemplo: un cilindro de 60 mm, tres marcadores y el contorno del acople", () => {
    const e = escenaDelPuerto(ejemplo, null);
    expect(e.lines).toHaveLength(1);
    const l = e.lines[0];
    expect(Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1], l.b[2] - l.a[2])).toBeCloseTo(60, 9);
    expect(l.radiusMm).toBeCloseTo(7.75, 9);
    expect(l.opacity).toBe(0.22);
    expect(e.markers).toHaveLength(3);
    expect(e.contornoAcople).toHaveLength(48);
    const c = [10, 10, 10];
    for (const p of e.contornoAcople!) {
      expect(Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2])).toBeCloseTo(7.75, 9);
      expect(p[2]).toBeCloseTo(10, 9); // perpendicular al eje
    }
  });

  it("sin acople: dos marcadores y sin contorno", () => {
    const e = escenaDelPuerto({ ...ejemplo, distanciaAcopleMm: null }, null);
    expect(e.markers).toHaveLength(2);
    expect(e.contornoAcople).toBeNull();
    expect(e.lines).toHaveLength(1);
  });

  it("con resultado evaluado suma un marcador en el punto de menor holgura", () => {
    const e = escenaDelPuerto(ejemplo, estadoCon({ x: 1, y: 2, z: 3 }, true));
    expect(e.markers).toHaveLength(4);
    expect(e.markers[3].pos).toEqual([1, 2, 3]);
  });

  it("el punto de menor holgura lleva su propio color: ni el de A, B y C ni el rojo de una alerta", () => {
    const [a, b, c, holgura] = escenaDelPuerto(ejemplo, estadoCon({ x: 1, y: 2, z: 3 }, true)).markers;
    expect(b.color).toEqual(a.color);
    expect(c.color).toEqual(a.color);
    expect(holgura.color).not.toEqual(a.color);
    const [r, g, bl] = holgura.color;
    expect(r > 0.8 && g < 0.45 && bl < 0.45).toBe(false);
  });

  it("con el resultado de otro plan (o sin plan) no hay marcador de holgura", () => {
    const otro = estadoCon({ x: 1, y: 2, z: 3 }, true);
    expect(escenaDelPuerto({ ...ejemplo, diametroInteriorMm: 12 }, otro).markers).toHaveLength(3);
    expect(escenaDelPuerto({ ...ejemplo, b: [10, 10, 71] }, otro).markers).toHaveLength(3);
    expect(escenaDelPuerto(ejemplo, estadoCon({ x: 1, y: 2, z: 3 }, true, null)).markers).toHaveLength(3);
  });

  it("sin vasos evaluados no hay marcador de holgura", () => {
    expect(escenaDelPuerto(ejemplo, estadoCon({ x: 1, y: 2, z: 3 }, false)).markers).toHaveLength(3);
    expect(escenaDelPuerto(ejemplo, estadoCon(null, true)).markers).toHaveLength(3);
  });
});
