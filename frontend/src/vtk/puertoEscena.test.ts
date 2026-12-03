import { describe, expect, it } from "vitest";
import type { PortPlanRequest, PortState } from "../api/types";
import { PUERTO_HEX, PUERTO_VACIO, type PuertoLocal } from "./puerto";
import { escenaDelPuerto, OPACIDAD_PUERTO } from "./puertoEscena";
import { ANNOTATION_HEX, hexToRgb01, PLANE_HEX, PRIMARY_HEX, RESERVED_HEX } from "./planeColors";
import { CORRIDOR_OPACITY, STENT_COLOR, TRAJ_LINE_COLOR, type Rgb } from "./markerColors";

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
    expect(e.labels).toEqual([]);
    expect(e.contornoAcople).toBeNull();
    expect(e.contornoBoca).toBeNull();
  });

  it("el ejemplo: un cilindro de 60 mm, tres marcadores y el contorno del acople", () => {
    const e = escenaDelPuerto(ejemplo, null);
    expect(e.lines).toHaveLength(1);
    const l = e.lines[0];
    expect(Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1], l.b[2] - l.a[2])).toBeCloseTo(60, 9);
    expect(l.radiusMm).toBeCloseTo(7.75, 9);
    expect(l.opacity).toBe(OPACIDAD_PUERTO);
    expect(e.markers).toHaveLength(3);
    expect(e.contornoAcople).toHaveLength(48);
    const c = [10, 10, 10];
    for (const p of e.contornoAcople!) {
      expect(Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2])).toBeCloseTo(7.75, 9);
      expect(p[2]).toBeCloseTo(10, 9); // perpendicular al eje
    }
  });

  it("sin acople: dos marcadores y sin aro de acople", () => {
    const e = escenaDelPuerto({ ...ejemplo, distanciaAcopleMm: null }, null);
    expect(e.markers).toHaveLength(2);
    expect(e.contornoAcople).toBeNull();
    expect(e.lines).toHaveLength(1);
  });

  it("la boca lleva su aro: centrado en B, con el radio exterior y perpendicular al eje", () => {
    for (const p of [ejemplo, { ...ejemplo, distanciaAcopleMm: null }]) {
      const boca = escenaDelPuerto(p, null).contornoBoca!;
      expect(boca).toHaveLength(48);
      for (const q of boca) {
        expect(Math.hypot(q[0] - 10, q[1] - 10, q[2] - 70)).toBeCloseTo(7.75, 9);
        expect(q[2]).toBeCloseTo(70, 9);
      }
    }
  });

  it("A, B y C llevan su rótulo junto al marcador, con el color del puerto", () => {
    const e = escenaDelPuerto(ejemplo, estadoCon({ x: 1, y: 2, z: 3 }, true));
    expect(e.labels.map((l) => l.text)).toEqual(["A", "B", "C"]);
    expect(e.labels.map((l) => l.pos)).toEqual([[10, 10, 20], [10, 10, 70], [10, 10, 10]]);
    for (const l of e.labels) expect(l.color).toBe(PUERTO_HEX);
    // El punto de menor holgura es una medida, no un punto del plan: sin letra.
    expect(e.markers).toHaveLength(4);
    expect(escenaDelPuerto({ ...ejemplo, distanciaAcopleMm: null }, null).labels.map((l) => l.text)).toEqual(["A", "B"]);
  });

  it("el cilindro es más opaco que el corredor quirúrgico, y sigue dejando ver la malla", () => {
    expect(OPACIDAD_PUERTO).toBeGreaterThan(CORRIDOR_OPACITY);
    expect(OPACIDAD_PUERTO).toBeLessThanOrEqual(0.4);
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

describe("el color del puerto", () => {
  /** Tono en grados (0–360) de un «#rrggbb». */
  const tono = (hex: string): number => {
    const [r, g, b] = hexToRgb01(hex);
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    if (d === 0) return 0;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  };
  const lejos = (a: string, b: string) => { const d = Math.abs(tono(a) - tono(b)); return Math.min(d, 360 - d); };

  it("no se confunde con el corredor quirúrgico ni con el stent, que también son tubos translúcidos", () => {
    const hex = (c: Rgb) => "#" + c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
    for (const tubo of [TRAJ_LINE_COLOR, STENT_COLOR]) expect(lejos(PUERTO_HEX, hex(tubo))).toBeGreaterThan(60);
  });

  it("ni con los planos de corte, las anotaciones o los colores reservados", () => {
    const ocupados = [...Object.values(PLANE_HEX), ...Object.values(ANNOTATION_HEX), ...RESERVED_HEX.filter((h) => h !== "#6b7280"), PRIMARY_HEX];
    for (const h of ocupados) expect(lejos(PUERTO_HEX, h), h).toBeGreaterThan(20);
  });
});
