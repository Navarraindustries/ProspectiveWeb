import { describe, expect, it } from "vitest";
import type { PortPlanRequest, PortState } from "../api/types";
import { PUERTO_HEX, PUERTO_VACIO, type PuertoLocal } from "./puerto";
import { cilindroEnEscena, cilindroPorElTubo, escenaDelPuerto, OPACIDAD_PARED_EN_TUBO, OPACIDAD_PUERTO } from "./puertoEscena";
import { ANNOTATION_HEX, hexToRgb01, PLANE_HEX, PRIMARY_HEX, RESERVED_HEX } from "./planeColors";
import { CORRIDOR_OPACITY, HUESO_COLOR, PIEL_COLOR, STENT_COLOR, TRAJ_LINE_COLOR, type Rgb } from "./markerColors";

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

  it("dentro de la vista por el tubo la pared es casi opaca y la boca va sin tapa; fuera sigue translúcida", () => {
    const fuera = escenaDelPuerto(ejemplo, null).lines;
    const dentro = cilindroPorElTubo(fuera);
    expect(dentro).toHaveLength(1);
    // Lo de fuera del tubo no se lee a través de la pared.
    expect(OPACIDAD_PARED_EN_TUBO).toBe(0.85);
    expect(dentro[0].opacity).toBe(OPACIDAD_PARED_EN_TUBO);
    expect(dentro[0].tapas).toBe(false);
    // El mismo cilindro: ni se mueve, ni cambia de calibre ni de color.
    expect(dentro[0]).toMatchObject({ a: fuera[0].a, b: fuera[0].b, radiusMm: fuera[0].radiusMm, color: fuera[0].color, beads: false });
    // Y el de fuera no se toca: al salir vuelve a 0,3 y con sus tapas.
    expect(fuera[0].opacity).toBe(OPACIDAD_PUERTO);
    expect(fuera[0].tapas).toBeUndefined();
    expect(cilindroPorElTubo([])).toEqual([]);
  });

  it("con la pieza del modelo en la escena el cilindro no se pinta: lo sustituye; las letras, los aros y la holgura siguen", () => {
    const e = escenaDelPuerto({ ...ejemplo, modeloId: "tubo-70", giroGrados: 40 }, estadoCon({ x: 1, y: 2, z: 3 }, true, planDe(ejemplo)));
    expect(cilindroEnEscena(e.lines, false, true)).toEqual([]);
    // Sin pieza (genérico, o un modelo que el catálogo no sirve), el de siempre.
    expect(cilindroEnEscena(e.lines, false, false)).toBe(e.lines);
    expect(e.labels.map((l) => l.text)).toEqual(["A", "B", "C"]);
    expect(e.contornoBoca).not.toBeNull();
    expect(e.contornoAcople).not.toBeNull();
    // El modelo y el giro no cambian lo medido: el punto de menor holgura sigue siendo el de este cilindro.
    expect(e.markers).toHaveLength(4);
  });

  it("dentro de la vista por el tubo manda el túnel del cilindro, haya pieza o no (la pieza taparía la vista)", () => {
    const fuera = escenaDelPuerto(ejemplo, null).lines;
    expect(cilindroEnEscena(fuera, true, true)).toEqual(cilindroPorElTubo(fuera));
    expect(cilindroEnEscena(fuera, true, false)).toEqual(cilindroPorElTubo(fuera));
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

  // «Cabeza»: la piel y el cráneo translúcidos alrededor del puerto y de los vasos.
  describe("la piel y el hueso de la cabeza", () => {
    const hex = (c: Rgb) => "#" + c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
    /** Saturación (0–1) de un «#rrggbb»: lo lejos que está del gris. */
    const saturacion = (h: string): number => {
      const [r, g, b] = hexToRgb01(h);
      const max = Math.max(r, g, b);
      return max === 0 ? 0 : (max - Math.min(r, g, b)) / max;
    };
    const cabeza = [PIEL_COLOR, HUESO_COLOR].map(hex);

    it("no se confunden con el lima del puerto que las atraviesa", () => {
      for (const c of cabeza) expect(lejos(c, PUERTO_HEX), c).toBeGreaterThan(20);
    });

    it("ni con los reservados, los planos o las anotaciones: son pálidas y todo lo que significa algo es saturado", () => {
      // El beis y el marfil comparten tono con el ámbar, el dorado del clip y el plano sagital:
      // por tono no se pueden separar. Se separan por saturación, con margen.
      const ocupados = [...Object.values(PLANE_HEX), ...Object.values(ANNOTATION_HEX), ...RESERVED_HEX.filter((h) => h !== "#6b7280"), PRIMARY_HEX, PUERTO_HEX,
        hex(TRAJ_LINE_COLOR), hex(STENT_COLOR)];
      for (const c of cabeza) {
        expect(saturacion(c), c).toBeLessThanOrEqual(0.3);
        for (const h of ocupados) expect(saturacion(h) - saturacion(c), `${c} frente a ${h}`).toBeGreaterThan(0.12);
      }
    });

    it("y se distinguen entre sí: la piel es más cálida y más subida que el hueso", () => {
      const [piel, hueso] = cabeza;
      expect(lejos(piel, hueso)).toBeGreaterThan(15);
      expect(saturacion(piel) - saturacion(hueso)).toBeGreaterThan(0.1);
    });
  });
});
