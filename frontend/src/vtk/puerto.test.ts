import { describe, expect, it } from "vitest";
import type { PortPlanRequest, PortState, VolumeMeta } from "../api/types";
import { mmToVoxel, type Vec3 } from "./geometry";
import { normalOf, originOf, planeFromNormal, upOf } from "./freePlane";
import {
  PUERTO_VACIO, aNumero, calculadoPara, cilindroDe, claveDe, ejeEnCorte, enTubo, toleranciaRedondeoMm, formasDelPuerto, planGuardadoEs, puertoDesdePlan, puntoEnEje, pxPorMm, rangoProfundidad, seccionPorCorte, type PuertoLocal,
} from "./puerto";

const meta = { shape: [80, 80, 80], spacing: [1, 1, 1] } as unknown as VolumeMeta;
const box = { left: 0, top: 0, w: 79, h: 79 };
// El ejemplo del diseño (A=(0,0,0), B=(0,0,42), acople a 18 mm) trasladado dentro del
// volumen: mismas longitudes, y C queda en z = 2 en vez de en z negativa.
const D: Vec3 = [30, 30, 20];
const A: Vec3 = [D[0], D[1], D[2]];
const B: Vec3 = [D[0], D[1], D[2] + 42];
const ejemplo: PuertoLocal = { ...PUERTO_VACIO, a: A, b: B, distanciaAcopleMm: 18 };

function area(pts: Vec3[], drop: 0 | 1 | 2): number {
  const [i, j] = ([0, 1, 2] as const).filter((k) => k !== drop);
  let s = 0;
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k], q = pts[(k + 1) % pts.length];
    s += p[i] * q[j] - q[i] * p[j];
  }
  return Math.abs(s) / 2;
}

describe("cilindroDe", () => {
  it("con acople el cilindro arranca en C y los radios salen del diámetro y la pared", () => {
    const c = cilindroDe(ejemplo)!;
    expect(c.inicio[2]).toBeCloseTo(2, 9);
    expect(c.c![2]).toBeCloseTo(2, 9);
    expect(c.fin).toEqual(B);
    expect(c.radioInteriorMm).toBeCloseTo(6.75, 9);
    expect(c.radioExteriorMm).toBeCloseTo(7.75, 9);
    expect(c.eje).toEqual([0, 0, 1]);
  });
  it("sin acople el cilindro arranca en A", () => {
    const c = cilindroDe({ ...ejemplo, distanciaAcopleMm: null })!;
    expect(c.inicio).toEqual(A);
    expect(c.c).toBeNull();
  });
  it("sin A, sin B o con A y B a menos de 1 mm no hay cilindro", () => {
    expect(cilindroDe({ ...ejemplo, b: null })).toBeNull();
    expect(cilindroDe({ ...ejemplo, a: null })).toBeNull();
    expect(cilindroDe({ ...ejemplo, b: [A[0], A[1], A[2] + 0.5] })).toBeNull();
  });
});

describe("puntoEnEje", () => {
  it("0 es A y la profundidad negativa va hacia C", () => {
    const c = cilindroDe(ejemplo)!;
    expect(puntoEnEje(c, 0)).toEqual(A);
    expect(puntoEnEje(c, -18)[2]).toBeCloseTo(2, 9);
    expect(puntoEnEje(c, 10)[2]).toBeCloseTo(30, 9);
  });
});

describe("seccionPorCorte", () => {
  const c = cilindroDe(ejemplo)!;
  it("un corte perpendicular al eje es un círculo de radio exterior", () => {
    const poly = seccionPorCorte(c, "axial", 32, meta);
    expect(poly.length).toBeGreaterThanOrEqual(3);
    expect(poly.every((p) => p[2] === 32)).toBe(true);
    const esperada = Math.PI * 7.75 ** 2;
    expect(Math.abs(area(poly, 2) - esperada) / esperada).toBeLessThan(0.02);
  });
  it("un corte que contiene el eje es un rectángulo de 15,5 × 60", () => {
    const poly = seccionPorCorte(c, "sagital", 30, meta);
    const ys = poly.map((p) => p[1]), zs = poly.map((p) => p[2]);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(15.5, 1);
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(60, 1);
    expect(area(poly, 0)).toBeCloseTo(15.5 * 60, 0);
  });
  it("un corte que no lo toca no da polígono", () => {
    expect(seccionPorCorte(c, "axial", 70, meta)).toEqual([]);
    expect(seccionPorCorte(c, "axial", 1, meta)).toEqual([]);
    expect(seccionPorCorte(c, "sagital", 10, meta)).toEqual([]);
  });
  it("con el eje oblicuo todos los vértices quedan a ≤ radio del eje y dentro del tramo", () => {
    const o = cilindroDe({ ...PUERTO_VACIO, a: [20, 20, 20], b: [50, 30, 60] })!;
    const poly = seccionPorCorte(o, "coronal", 25, meta);
    expect(poly.length).toBeGreaterThanOrEqual(3);
    const L = Math.hypot(o.fin[0] - o.inicio[0], o.fin[1] - o.inicio[1], o.fin[2] - o.inicio[2]);
    for (const p of poly) {
      expect(p[1]).toBeCloseTo(25, 9);
      const rel = [p[0] - o.inicio[0], p[1] - o.inicio[1], p[2] - o.inicio[2]];
      const t = rel[0] * o.eje[0] + rel[1] * o.eje[1] + rel[2] * o.eje[2];
      const perp = Math.hypot(rel[0] - t * o.eje[0], rel[1] - t * o.eje[1], rel[2] - t * o.eje[2]);
      expect(perp).toBeLessThanOrEqual(7.75 + 0.01);
      expect(t).toBeGreaterThanOrEqual(-0.01);
      expect(t).toBeLessThanOrEqual(L + 0.01);
    }
  });
});

describe("formasDelPuerto", () => {
  it("da el polígono cerrado y el círculo de A solo en el corte de A", () => {
    const enA = formasDelPuerto(ejemplo, "axial", 20, meta, box);
    const poly = enA.find((s) => s.kind === "polygon");
    expect(poly && poly.kind === "polygon" && poly.closed).toBe(true);
    expect(enA.filter((s) => s.kind === "circle")).toHaveLength(1);
    expect(enA.some((s) => s.kind === "text" && s.text === "A")).toBe(true);

    const enMedio = formasDelPuerto(ejemplo, "axial", 32, meta, box);
    expect(enMedio.some((s) => s.kind === "polygon")).toBe(true);
    expect(enMedio.some((s) => s.kind === "circle")).toBe(false);
  });
  it("marca B y C en sus cortes", () => {
    expect(formasDelPuerto(ejemplo, "axial", 62, meta, box).some((s) => s.kind === "text" && s.text === "B")).toBe(true);
    expect(formasDelPuerto(ejemplo, "axial", 2, meta, box).some((s) => s.kind === "text" && s.text === "C")).toBe(true);
  });
  it("pasa los mm a px de la celda como las anotaciones", () => {
    const enA = formasDelPuerto(ejemplo, "axial", 20, meta, box);
    const c = enA.find((s) => s.kind === "circle");
    expect(c && c.kind === "circle" && c.x).toBeCloseTo((30 / 79) * 79, 9);
  });
  it("sin puntos no dibuja nada", () => {
    expect(formasDelPuerto(PUERTO_VACIO, "axial", 20, meta, box)).toEqual([]);
  });
});

describe("pxPorMm", () => {
  it("parallelScale es la mitad de la altura visible: alto en px / (2 × escala)", () => {
    expect(pxPorMm(50, 400)).toBe(4);
    expect(pxPorMm(25, 400)).toBe(8);
  });
  it("sin altura o sin escala válida no hay escala", () => {
    expect(pxPorMm(50, 0)).toBe(0);
    expect(pxPorMm(0, 400)).toBe(0);
    expect(pxPorMm(Number.NaN, 400)).toBe(0);
  });
});

describe("rangoProfundidad y enTubo", () => {
  const c = cilindroDe(ejemplo)!;   // A→B = 42 mm, C a 18 mm de A
  it("va de menos la distancia al acople a L + 10 mm; sin acople, de 0", () => {
    expect(rangoProfundidad(c)).toEqual({ min: -18, max: 52 });
    expect(rangoProfundidad(cilindroDe({ ...ejemplo, distanciaAcopleMm: null })!)).toEqual({ min: 0, max: 52 });
  });
  it("el tubo va de C a B: los 10 mm de más allá de la boca quedan fuera", () => {
    expect(enTubo(c, -18)).toBe(true);
    expect(enTubo(c, 0)).toBe(true);
    expect(enTubo(c, 42)).toBe(true);
    expect(enTubo(c, -18.5)).toBe(false);
    expect(enTubo(c, 42.5)).toBe(false);
    expect(enTubo(c, 52)).toBe(false);
  });
  it("sin acople el tubo empieza en A", () => {
    const sin = cilindroDe({ ...ejemplo, distanciaAcopleMm: null })!;
    expect(enTubo(sin, 0)).toBe(true);
    expect(enTubo(sin, -0.5)).toBe(false);
  });
});

describe("ejeEnCorte", () => {
  const c = cilindroDe(ejemplo)!;   // eje +z desde A = (30, 30, 20)
  const normal: Vec3 = [0, 0, 1], arriba: Vec3 = [0, -1, 0];   // el axial: x a la derecha, y hacia abajo
  it("con el origen del corte sobre el eje: profundidad y centro en el origen", () => {
    const r = ejeEnCorte(c, [30, 30, 35], normal, arriba)!;
    expect(r.profundidadMm).toBeCloseTo(15, 9);
    expect(r.dx).toBeCloseTo(0, 9);
    expect(r.dy).toBeCloseTo(0, 9);
  });
  it("la profundidad es negativa hacia el acople", () => {
    expect(ejeEnCorte(c, [30, 30, 10], normal, arriba)!.profundidadMm).toBeCloseTo(-10, 9);
  });
  it("con el origen fuera del eje, el eje cae al lado opuesto en pantalla", () => {
    // El origen está 3 mm a la derecha (+x) y 2 mm abajo (+y) del eje: el eje queda a la izquierda y arriba.
    const r = ejeEnCorte(c, [33, 32, 20], normal, arriba)!;
    expect(r.dx).toBeCloseTo(-3, 9);
    expect(r.dy).toBeCloseTo(2, 9);
  });
  it("con la normal opuesta, la derecha de pantalla se invierte", () => {
    const r = ejeEnCorte(c, [33, 32, 20], [0, 0, -1], arriba)!;
    expect(r.dx).toBeCloseTo(3, 9);
    expect(r.profundidadMm).toBeCloseTo(0, 9);
  });
  it("un corte inclinado más de unos 5° respecto del perpendicular no da círculos", () => {
    const k = Math.sin((10 * Math.PI) / 180);
    expect(ejeEnCorte(c, [30, 30, 20], [k, 0, Math.sqrt(1 - k * k)], arriba)).toBeNull();
    expect(ejeEnCorte(c, [30, 30, 20], [0, 0, 1], arriba)).not.toBeNull();
  });
});

describe("enTubo en los topes, con el foco redondeado al vóxel", () => {
  // Lo que hace «Ver por el eje»: foco en el punto del eje (redondeado al vóxel por
  // mmToVoxel) y plano perpendicular al eje; la profundidad real sale de proyectar ese corte.
  const metaV = { shape: [90, 90, 90], spacing: [1.5, 1.2, 0.9] } as unknown as VolumeMeta;
  const profundidadReal = (c: NonNullable<ReturnType<typeof cilindroDe>>, pedida: number) => {
    const plano = planeFromNormal(c.eje);
    const voxel = mmToVoxel(puntoEnEje(c, pedida), metaV);
    return ejeEnCorte(c, originOf(plano, voxel, metaV), normalOf(plano), upOf(plano))!.profundidadMm;
  };
  // Varios tubos oblicuos: el redondeo cae a un lado u otro según la posición de A.
  const tubos = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => cilindroDe({
    ...PUERTO_VACIO, a: [20 + 0.37 * k, 25 + 0.21 * k, 18 + 0.43 * k], b: [38 + 0.11 * k, 44 - 0.29 * k, 51 + 0.17 * k], distanciaAcopleMm: 12,
  })!);

  it("sin tolerancia el redondeo saca algún tope fuera del tubo (el caso que hay que cubrir)", () => {
    const fuera = tubos.flatMap((c) => {
      const { min, max } = rangoProfundidad(c);
      return [profundidadReal(c, min), profundidadReal(c, max - 10)].map((t) => enTubo(c, t));
    });
    expect(fuera).toContain(false);
  });
  it("con la tolerancia de redondeo, el corte pedido en C y en B sigue dentro del tubo", () => {
    const tol = toleranciaRedondeoMm(metaV);
    for (const c of tubos) {
      const { min, max } = rangoProfundidad(c);
      expect(enTubo(c, profundidadReal(c, min), tol)).toBe(true);
      expect(enTubo(c, profundidadReal(c, max - 10), tol)).toBe(true);
    }
  });
  it("la tolerancia no estira el tubo más de lo que mueve el redondeo", () => {
    const c = tubos[0];
    const { min, max } = rangoProfundidad(c);
    const tol = toleranciaRedondeoMm(metaV);
    expect(enTubo(c, min - tol - 0.1, tol)).toBe(false);
    expect(enTubo(c, max - 10 + tol + 0.1, tol)).toBe(false);
  });
  it("la tolerancia es medio vóxel en diagonal: al menos medio vóxel del lado mayor", () => {
    expect(toleranciaRedondeoMm(metaV)).toBeCloseTo(0.5 * Math.hypot(1.5, 1.2, 0.9), 9);
    expect(toleranciaRedondeoMm(metaV)).toBeGreaterThanOrEqual(0.5 * 1.5);
  });
});

describe("aNumero", () => {
  it("acepta coma y punto decimales y espacios", () => {
    expect(aNumero("13,5")).toBe(13.5);
    expect(aNumero("13.5")).toBe(13.5);
    expect(aNumero(" 2 ")).toBe(2);
  });
  it("vacío o no numérico es null", () => {
    expect(aNumero("")).toBeNull();
    expect(aNumero("abc")).toBeNull();
    expect(aNumero("1,2,3")).toBeNull();
  });
});

describe("PUERTO_VACIO", () => {
  it("lleva los valores por defecto", () => {
    expect(PUERTO_VACIO).toEqual({
      a: null, b: null, distanciaAcopleMm: null, origenAcople: "hueso", diametroInteriorMm: 13.5, paredMm: 1,
      modeloId: null, giroGrados: 0,
    });
  });
});

/* El modelo y el giro se guardan con el plan pero no entran en la medida: son
   dos preguntas distintas, «¿esto es lo guardado?» y «¿estas cifras son de esto?». */
describe("el modelo y el giro: lo guardado y lo medido", () => {
  const planDe = (p: PuertoLocal, extra: Partial<PortPlanRequest> = {}): PortPlanRequest => ({
    a: { x: p.a![0], y: p.a![1], z: p.a![2] }, b: { x: p.b![0], y: p.b![1], z: p.b![2] },
    dock_distance_mm: p.distanciaAcopleMm, dock_source: p.origenAcople,
    inner_diameter_mm: p.diametroInteriorMm, wall_mm: p.paredMm, model_id: p.modeloId, roll_deg: p.giroGrados, ...extra,
  });
  const estadoDe = (plan: PortPlanRequest, conMedida = true): PortState =>
    ({ plan, revision: 1, stale: false, dock_note: "", result: conMedida ? {} : null } as unknown as PortState);
  const conModelo: PuertoLocal = { ...ejemplo, origenAcople: "manual", modeloId: "tubo-70", giroGrados: 90 };

  it("la clave de lo que se manda cambia con el modelo y con el giro", () => {
    expect(claveDe(conModelo)).not.toBe(claveDe({ ...conModelo, modeloId: "tubo-50" }));
    expect(claveDe(conModelo)).not.toBe(claveDe({ ...conModelo, modeloId: null }));
    expect(claveDe(conModelo)).not.toBe(claveDe({ ...conModelo, giroGrados: 91 }));
    expect(claveDe(conModelo)).toBe(claveDe({ ...conModelo }));
  });

  it("el giro se compara como lo deja el servidor: una sola vuelta", () => {
    expect(claveDe({ ...conModelo, giroGrados: 360 })).toBe(claveDe({ ...conModelo, giroGrados: 0 }));
    expect(claveDe({ ...conModelo, giroGrados: -90 })).toBe(claveDe({ ...conModelo, giroGrados: 270 }));
    expect(claveDe({ ...conModelo, giroGrados: -0 })).toBe(claveDe({ ...conModelo, giroGrados: 0 }));
  });

  it("planGuardadoEs: el plan del servidor es este solo si también coinciden el modelo y el giro", () => {
    const e = estadoDe(planDe(conModelo));
    expect(planGuardadoEs(e, conModelo)).toBe(true);
    expect(planGuardadoEs(e, { ...conModelo, giroGrados: 120 })).toBe(false);
    expect(planGuardadoEs(e, { ...conModelo, modeloId: null })).toBe(false);
    expect(planGuardadoEs(e, { ...conModelo, modeloId: "tubo-50" })).toBe(false);
  });

  it("calculadoPara: las cifras siguen siendo de este puerto aunque cambien el modelo o el giro", () => {
    const e = estadoDe(planDe(conModelo));
    expect(calculadoPara(e, conModelo)).toBe(true);
    expect(calculadoPara(e, { ...conModelo, giroGrados: 120 })).toBe(true);
    expect(calculadoPara(e, { ...conModelo, modeloId: null })).toBe(true);
    // Lo que sí cambia el cilindro, no.
    expect(calculadoPara(e, { ...conModelo, paredMm: 1.5 })).toBe(false);
    expect(calculadoPara(e, { ...conModelo, b: [B[0], B[1], B[2] + 1] })).toBe(false);
    // Y sin medida no hay cifras de nadie.
    expect(calculadoPara(estadoDe(planDe(conModelo), false), conModelo)).toBe(false);
    expect(calculadoPara(null, conModelo)).toBe(false);
  });

  it("un plan guardado antes de que hubiera modelo y giro es el genérico sin girar", () => {
    const viejo = planDe(ejemplo);
    delete viejo.model_id; delete viejo.roll_deg;
    const generico: PuertoLocal = { ...ejemplo, origenAcople: "hueso" };
    expect(planGuardadoEs(estadoDe({ ...viejo, dock_source: "hueso" }), generico)).toBe(true);
    expect(puertoDesdePlan(viejo)).toMatchObject({ modeloId: null, giroGrados: 0 });
  });

  it("puertoDesdePlan trae el modelo y el giro del plan, y vuelve a dar la misma clave", () => {
    const p = puertoDesdePlan(planDe(conModelo));
    expect(p.modeloId).toBe("tubo-70");
    expect(p.giroGrados).toBe(90);
    expect(claveDe(p)).toBe(claveDe(conModelo));
  });
});
