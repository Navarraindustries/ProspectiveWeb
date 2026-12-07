import { describe, expect, it } from "vitest";
import {
  APERTURA_STENT_MS, coilsEn, FRACCION_VIAJE_STENT, parametrizarStent, parametrizarStentDelCaso, RADIO_CATETER_MM,
  sigueLaLinea, stentEn, VIAJE_STENT_MM, VIAJE_STENT_MS, webEn, type EjeStent,
} from "./videoColocacion";
import { DURACION_COLOCACION_MS } from "./videoGuion";

/** Tubo de radio 2 a lo largo de x entre 0 y 20: 21 anillos de 8 puntos. */
function tubo(): Float32Array {
  const p: number[] = [];
  for (let x = 0; x <= 20; x++) for (let k = 0; k < 8; k++) {
    const a = (k / 8) * 2 * Math.PI;
    p.push(x, 2 * Math.cos(a), 2 * Math.sin(a));
  }
  return new Float32Array(p);
}
const eje: EjeStent = {
  points: Array.from({ length: 21 }, (_, i): [number, number, number] => [i, 0, 0]),
  arcMm: Array.from({ length: 21 }, (_, i) => i),
};
const distEje = (o: Float32Array, i: number) => Math.hypot(o[3 * i + 1], o[3 * i + 2]);
/** El `u` de la colocación a la fracción `v` (0..1) de la apertura, tras el viaje. */
const uApertura = (v: number) => FRACCION_VIAJE_STENT + v * (1 - FRACCION_VIAJE_STENT);

describe("stent animado", () => {
  it("parametriza con la línea central", () => {
    const pts = tubo();
    const p = parametrizarStent(pts, eje);
    for (let i = 0; i < pts.length / 3; i++) {
      expect(Math.abs(p.s[i] - pts[3 * i])).toBeLessThan(0.01);
      expect(p.c[3 * i]).toBeCloseTo(pts[3 * i], 2);
      expect(Math.hypot(p.c[3 * i + 1], p.c[3 * i + 2])).toBeLessThan(0.01);
    }
    expect(p.sDistal).toBeCloseTo(20, 2);
    expect(p.sProximal).toBeCloseTo(0, 2);
  });

  it("sin línea central usa el eje principal", () => {
    const pts = tubo();
    const a = parametrizarStent(pts, eje);
    const b = parametrizarStent(pts, null);
    for (let i = 0; i < pts.length / 3; i++) {
      expect(b.s[i]).toBeCloseTo(a.s[i], 2);
      expect(Math.hypot(b.c[3 * i + 1], b.c[3 * i + 2])).toBeLessThan(0.01);
    }
  });

  it("en u=0 está plegado en el catéter (con el eje justo, sin sitio para el viaje)", () => {
    const pts = tubo(), out = new Float32Array(pts.length);
    stentEn(parametrizarStent(pts, eje), pts, 0, out);
    for (let i = 0; i < pts.length / 3; i++) expect(distEje(out, i)).toBeLessThanOrEqual(RADIO_CATETER_MM + 1e-4);
  });

  it("en u=1 es la forma final", () => {
    const pts = tubo(), out = new Float32Array(pts.length);
    stentEn(parametrizarStent(pts, eje), pts, 1, out);
    for (let i = 0; i < pts.length; i++) expect(out[i]).toBeCloseTo(pts[i], 4);
  });

  it("sale de distal a proximal", () => {
    const pts = tubo(), out = new Float32Array(pts.length);
    stentEn(parametrizarStent(pts, eje), pts, uApertura(0.5), out);
    for (let i = 0; i < pts.length / 3; i++) {
      if (pts[3 * i] > 12) expect(distEje(out, i)).toBeCloseTo(2, 3);
      if (pts[3 * i] < 8) expect(distEje(out, i)).toBeLessThanOrEqual(RADIO_CATETER_MM + 1e-4);
    }
  });

  it("con los clics, el distal es el del clic distal aunque esté en el arco menor", () => {
    const pts = tubo(), out = new Float32Array(pts.length);
    stentEn(parametrizarStent(pts, eje, { clics: { proximal: [20, 0, 0], distal: [0, 0, 0] } }), pts, uApertura(0.5), out);
    for (let i = 0; i < pts.length / 3; i++) {
      if (pts[3 * i] < 8) expect(distEje(out, i)).toBeCloseTo(2, 3);
      if (pts[3 * i] > 12) expect(distEje(out, i)).toBeLessThanOrEqual(RADIO_CATETER_MM + 1e-4);
    }
  });
});

// Petición de Santiago (06-12, S1): antes de abrirse, el stent sube plegado desde el lado proximal.
describe("viaje del stent antes de abrirse", () => {
  /** Una línea central recta a lo largo de x, de −20 a 20 (arco 0..40): hay sitio por el lado proximal. */
  const larga: EjeStent = {
    points: Array.from({ length: 41 }, (_, i): [number, number, number] => [i - 20, 0, 0]),
    arcMm: Array.from({ length: 41 }, (_, i) => i),
  };
  /** Tubo de radio 2 a lo largo de x entre 0 y `largo`. */
  const tuboDe = (largo: number) => {
    const p: number[] = [];
    for (let x = 0; x <= largo; x++) for (let k = 0; k < 8; k++) p.push(x, 2 * Math.cos((k / 8) * 2 * Math.PI), 2 * Math.sin((k / 8) * 2 * Math.PI));
    return new Float32Array(p);
  };

  it("la colocación del stent dura 5500 ms: 1500 de viaje y la apertura de antes", () => {
    expect(VIAJE_STENT_MS).toBe(1500);
    expect(APERTURA_STENT_MS).toBe(4000);
    expect(DURACION_COLOCACION_MS.stent).toBe(5500);
    expect(FRACCION_VIAJE_STENT).toBeCloseTo(1500 / 5500, 9);
    expect(VIAJE_STENT_MM).toBe(15);
  });

  it("en u=0 todo está plegado y más allá del extremo proximal (stent más corto que el viaje)", () => {
    const pts = tuboDe(10), out = new Float32Array(pts.length);
    const p = parametrizarStent(pts, larga);
    expect(p.sProximal).toBeCloseTo(20, 2);   // x = 0 en el arco de la línea
    stentEn(p, pts, 0, out);
    for (let i = 0; i < pts.length / 3; i++) {
      expect(distEje(out, i)).toBeCloseTo(RADIO_CATETER_MM, 4);
      // Recorre la longitud del stent (10 mm < 15 mm): todo queda en x ≤ 0, el lado proximal.
      expect(out[3 * i]).toBeCloseTo(pts[3 * i] - 10, 3);
      expect(out[3 * i]).toBeLessThanOrEqual(1e-3);
    }
  });

  it("el viaje es de 15 mm como mucho, y lo que deja la línea por el lado proximal", () => {
    // Stent de 20 mm con 20 mm de línea detrás: 15 mm.
    const pts = tuboDe(20), out = new Float32Array(pts.length);
    stentEn(parametrizarStent(pts, larga), pts, 0, out);
    for (let i = 0; i < pts.length / 3; i++) expect(out[3 * i]).toBeCloseTo(pts[3 * i] - 15, 3);
    // Con la línea que empieza en x = −4: solo 4 mm.
    const corta: EjeStent = { points: [[-4, 0, 0], [20, 0, 0]], arcMm: [0, 24] };
    stentEn(parametrizarStent(pts, corta), pts, 0, out);
    for (let i = 0; i < pts.length / 3; i++) expect(out[3 * i]).toBeCloseTo(pts[3 * i] - 4, 3);
  });

  it("al final del viaje está plegado en su sitio, y a mitad, entre medias", () => {
    const pts = tuboDe(20), out = new Float32Array(pts.length);
    const p = parametrizarStent(pts, larga);
    stentEn(p, pts, FRACCION_VIAJE_STENT, out);
    for (let i = 0; i < pts.length / 3; i++) {
      expect(out[3 * i]).toBeCloseTo(pts[3 * i], 3);
      expect(distEje(out, i)).toBeCloseTo(RADIO_CATETER_MM, 4);
    }
    stentEn(p, pts, FRACCION_VIAJE_STENT / 2, out);
    for (let i = 0; i < pts.length / 3; i++) {
      const atras = pts[3 * i] - out[3 * i];
      expect(atras).toBeGreaterThan(0.5);
      expect(atras).toBeLessThan(14.5);
      expect(distEje(out, i)).toBeCloseTo(RADIO_CATETER_MM, 4);
    }
  });

  it("en u=1 es la forma final", () => {
    const pts = tuboDe(20), out = new Float32Array(pts.length);
    stentEn(parametrizarStent(pts, larga), pts, 1, out);
    for (let i = 0; i < pts.length; i++) expect(out[i]).toBeCloseTo(pts[i], 4);
  });

  it("durante la apertura abre antes el distal que el proximal", () => {
    const pts = tuboDe(20), out = new Float32Array(pts.length);
    const p = parametrizarStent(pts, larga);
    stentEn(p, pts, uApertura(0.5), out);
    for (let i = 0; i < pts.length / 3; i++) {
      expect(out[3 * i]).toBeCloseTo(pts[3 * i], 3);   // ya no se desplaza
      if (pts[3 * i] > 12) expect(distEje(out, i)).toBeCloseTo(2, 3);
      if (pts[3 * i] < 8) expect(distEje(out, i)).toBeLessThanOrEqual(RADIO_CATETER_MM + 1e-4);
    }
    // Justo empezada la apertura, todo sigue plegado.
    stentEn(p, pts, uApertura(0), out);
    for (let i = 0; i < pts.length / 3; i++) expect(distEje(out, i)).toBeLessThanOrEqual(RADIO_CATETER_MM + 1e-4);
  });

  it("con la línea central curva, el viaje sigue la curva", () => {
    // Una L: sube por y de (0, −20, 0) a (0, 0, 0) y sigue por x hasta (20, 0, 0). Arco 0..40.
    const ele: EjeStent = {
      points: [...Array.from({ length: 21 }, (_, i): [number, number, number] => [0, i - 20, 0]),
        ...Array.from({ length: 20 }, (_, i): [number, number, number] => [i + 1, 0, 0])],
      arcMm: Array.from({ length: 41 }, (_, i) => i),
    };
    const pts = tuboDe(20), out = new Float32Array(pts.length);
    const p = parametrizarStent(pts, ele);
    stentEn(p, pts, 0, out);
    const enArco = (a: number): [number, number, number] => (a <= 20 ? [0, a - 20, 0] : [a - 20, 0, 0]);
    for (let i = 0; i < pts.length / 3; i++) {
      const x = pts[3 * i];
      if (x < 3) continue;                         // el anillo de la esquina se proyecta raro
      const q = enArco(x + 20 - 15);              // su arco menos el viaje (15 mm)
      expect(Math.hypot(out[3 * i] - q[0], out[3 * i + 1] - q[1], out[3 * i + 2] - q[2])).toBeLessThanOrEqual(RADIO_CATETER_MM + 1e-3);
    }
  });

  it("sin línea central viaja por el eje principal", () => {
    const pts = tuboDe(20), out = new Float32Array(pts.length);
    // Sin pistas el distal es x = 20: sube de x negativas.
    stentEn(parametrizarStent(pts, null), pts, 0, out);
    for (let i = 0; i < pts.length / 3; i++) {
      expect(out[3 * i]).toBeCloseTo(pts[3 * i] - 15, 3);
      expect(distEje(out, i)).toBeCloseTo(RADIO_CATETER_MM, 3);
    }
    // Con los clics al revés, sube desde el otro lado.
    stentEn(parametrizarStent(pts, null, { clics: { proximal: [20, 0, 0], distal: [0, 0, 0] } }), pts, 0, out);
    for (let i = 0; i < pts.length / 3; i++) expect(out[3 * i]).toBeCloseTo(pts[3 * i] + 15, 3);
  });
});

// Revisión final (I3): qué eje y qué sentido lleva el stent del vídeo.
describe("eje y sentido del stent", () => {
  /** Una línea central recta a lo largo de y, lejos del tubo (en x = 50). */
  const lejos: EjeStent = {
    points: Array.from({ length: 21 }, (_, i): [number, number, number] => [50, i - 10, 0]),
    arcMm: Array.from({ length: 21 }, (_, i) => i),
  };
  /** El tubo con los extremos del eje principal: x = 0 y x = 20. */
  const abreAntes = (p: ReturnType<typeof parametrizarStent>, pts: Float32Array, xAbierto: (x: number) => boolean) => {
    const out = new Float32Array(pts.length);
    stentEn(p, pts, uApertura(0.5), out);
    for (let i = 0; i < pts.length / 3; i++) {
      const x = pts[3 * i];
      if (x > 12 || x < 8) expect(distEje(out, i)).toBeCloseTo(xAbierto(x) ? 2 : RADIO_CATETER_MM, 3);
    }
  };

  it("la línea central vale si la malla queda a una distancia del orden de su radio", () => {
    expect(sigueLaLinea(tubo(), eje, { sobreLinea: false, radioMm: 2 })).toBe(true);
    expect(sigueLaLinea(tubo(), lejos, { sobreLinea: false, radioMm: 2 })).toBe(false);
    // Sin radio que comparar, solo el stent de la línea central la usa.
    expect(sigueLaLinea(tubo(), eje, { sobreLinea: false, radioMm: null })).toBe(false);
    expect(sigueLaLinea(tubo(), lejos, { sobreLinea: true, radioMm: null })).toBe(true);
    expect(sigueLaLinea(tubo(), null, { sobreLinea: true, radioMm: 2 })).toBe(false);
  });

  it("un stent recto lejos de la línea central va por su eje principal", () => {
    const pts = tubo();
    const p = parametrizarStentDelCaso(pts, { linea: lejos, sobreLinea: false, radioMm: 2, clics: null });
    // El eje principal del tubo es x: cada vértice tiene su centro sobre él.
    for (let i = 0; i < pts.length / 3; i++) expect(Math.hypot(p.c[3 * i + 1], p.c[3 * i + 2])).toBeLessThan(0.01);
  });

  it("con línea central y sin clics, el distal es el de mayor arco", () => {
    const pts = tubo();
    abreAntes(parametrizarStentDelCaso(pts, { linea: eje, sobreLinea: true, radioMm: 2, clics: null }), pts, (x) => x > 12);
  });

  it("con los clics, el sentido lo dan ellos, con línea central o sin ella", () => {
    const pts = tubo();
    const clics = { proximal: [20, 0, 0] as [number, number, number], distal: [0, 0, 0] as [number, number, number] };
    abreAntes(parametrizarStentDelCaso(pts, { linea: eje, sobreLinea: true, radioMm: 2, clics }), pts, (x) => x < 8);
    abreAntes(parametrizarStentDelCaso(pts, { linea: null, sobreLinea: false, radioMm: 2, clics }), pts, (x) => x < 8);
  });

  it("por el eje principal y sin clics, el distal es el extremo más alejado del origen del vaso padre", () => {
    const pts = tubo();
    // La línea central (que no sigue) empieza en x = 50: el extremo distal es x = 0.
    const linea: EjeStent = { points: [[50, 0, 0], [50, 20, 0]], arcMm: [0, 20] };
    abreAntes(parametrizarStentDelCaso(pts, { linea, sobreLinea: false, radioMm: 2, clics: null }), pts, (x) => x < 8);
    abreAntes(parametrizarStent(pts, null, { origen: [-30, 0, 0] }), pts, (x) => x > 12);
  });
});

describe("coils animados", () => {
  // 10 esferas de 4 puntos: orden i/9, centro en (i, 0, 0), puntos a 1 mm del centro.
  const n = 10, pts = new Float32Array(n * 4 * 3), orden = new Float32Array(n * 4), centro = new Float32Array(n * 4 * 3);
  for (let e = 0; e < n; e++) for (let k = 0; k < 4; k++) {
    const i = e * 4 + k;
    orden[i] = e / 9;
    centro.set([e * 3, 0, 0], 3 * i);
    pts.set([e * 3 + (k % 2 ? 1 : -1), k < 2 ? 0 : 0, k < 2 ? 0 : 0], 3 * i);
  }
  const rad = (o: Float32Array, i: number) => Math.abs(o[3 * i] - centro[3 * i]);

  it("crecen por orden", () => {
    const out = new Float32Array(pts.length);
    coilsEn(pts, orden, centro, 0.5, out);
    for (let i = 0; i < n * 4; i++) {
      if (orden[i] < 0.4) expect(rad(out, i)).toBeCloseTo(1, 4);
      if (orden[i] > 0.6) expect(rad(out, i)).toBeCloseTo(0, 4);
    }
  });

  it("en u=0 todo está en su centro y en u=1 es la forma final", () => {
    const out = new Float32Array(pts.length);
    coilsEn(pts, orden, centro, 0, out);
    for (let i = 0; i < n * 4; i++) expect(rad(out, i)).toBeCloseTo(0, 4);
    coilsEn(pts, orden, centro, 1, out);
    for (let i = 0; i < pts.length; i++) expect(out[i]).toBeCloseTo(pts[i], 4);
  });

  it("sin orden se funden", () => {
    const out = new Float32Array(pts.length);
    const r = coilsEn(pts, null, null, 0.3, out);
    expect(Array.from(out)).toEqual(Array.from(pts));
    expect(r.opacidad).toBe(0.3);
  });
});

describe("WEB animado", () => {
  const pts = tubo();
  it("en u=0 cabe en el catéter y en u=1 es la forma final", () => {
    const out = new Float32Array(pts.length);
    webEn(pts, [0, 0, 0], [1, 0, 0], 0, out);
    for (let i = 0; i < pts.length / 3; i++) expect(distEje(out, i)).toBeLessThanOrEqual(RADIO_CATETER_MM + 1e-4);
    webEn(pts, [0, 0, 0], [1, 0, 0], 1, out);
    for (let i = 0; i < pts.length; i++) expect(out[i]).toBeCloseTo(pts[i], 4);
  });
});
