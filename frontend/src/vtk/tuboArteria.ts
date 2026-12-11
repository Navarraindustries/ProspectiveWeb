/* La malla de un tubo de radio variable a lo largo de una línea, con su clip.
   Puro: solo números, para probarlo sin vtk. */

type V = [number, number, number];
const resta = (a: readonly number[], b: readonly number[]): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cruz = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const punto = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unidad = (a: V): V => { const n = Math.hypot(...a) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };

export interface Marco { centro: V; t: V; n: V; b: V }

/** Lados del tubo. */
export const LADOS = 18;
/** El tubo se dibuja algo más ancho que el vaso: si no, la pared translúcida de la malla lo tapa a trozos. */
const ANCHO = 1.08, MARGEN_MM = 0.12;

/** Un marco por punto que no se retuerce (transporte paralelo). */
export function marcos(puntos: readonly (readonly number[])[]): Marco[] {
  const out: Marco[] = [];
  let n: V | null = null;
  puntos.forEach((p, i) => {
    const t = unidad(resta(puntos[Math.min(i + 1, puntos.length - 1)], puntos[Math.max(i - 1, 0)]));
    if (!n) n = Math.abs(t[2]) < 0.9 ? unidad(cruz(t, [0, 0, 1])) : unidad(cruz(t, [1, 0, 0]));
    else {
      const k = punto(n, t);
      n = unidad([n[0] - k * t[0], n[1] - k * t[1], n[2] - k * t[2]]);
    }
    out.push({ centro: [p[0], p[1], p[2]], t, n, b: cruz(t, n) });
  });
  return out;
}

/** Radios para pintar: suavizados (media de ±2 puntos) y con el margen. */
export function radiosDePintar(radios: readonly number[]): number[] {
  return radios.map((_, i) => {
    let suma = 0, k = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(radios.length - 1, i + 2); j++) { suma += radios[j]; k++; }
    return (suma / k) * ANCHO + MARGEN_MM;
  });
}

/** Cuánto aprieta el clip (0 = abierto, 1 = cerrado) a `ds` mm de él. */
const apriete = (ds: number, cierre: number) => cierre * Math.exp(-((ds / 1.1) ** 2));

/** Cuántos vértices tiene el tubo: un anillo por punto y los centros de las tapas. */
export const verticesPorTubo = (puntos: number) => puntos * LADOS + 2;

/** Escribe los vértices en `out`. El clip aplasta el tubo en la dirección `b`
 *  y lo ensancha un poco en `n`, como una manguera pisada. */
export function verticesDeTubo(m: readonly Marco[], radios: readonly number[], s: readonly number[], sClip: number, cierre: number, out: Float32Array): void {
  let k = 0;
  for (let i = 0; i < m.length; i++) {
    const { centro, n, b } = m[i], q = apriete(s[i] - sClip, cierre);
    const rn = radios[i] * (1 + 0.25 * q), rb = radios[i] * (1 - 0.88 * q);
    for (let j = 0; j < LADOS; j++) {
      const a = (2 * Math.PI * j) / LADOS, x = rn * Math.cos(a), y = rb * Math.sin(a);
      for (let e = 0; e < 3; e++) out[k++] = centro[e] + x * n[e] + y * b[e];
    }
  }
  for (const c of [m[0].centro, m[m.length - 1].centro]) for (let e = 0; e < 3; e++) out[k++] = c[e];
}

/** Hacia fuera desde el eje (y las tapas, a lo largo de él). Que el radio cambie poco de un punto a otro lo hace bastar. */
export function normalesDeTubo(m: readonly Marco[], puntos: Float32Array, out: Float32Array): void {
  let k = 0;
  for (const { centro } of m) {
    for (let j = 0; j < LADOS; j++, k += 3) {
      const d = unidad([puntos[k] - centro[0], puntos[k + 1] - centro[1], puntos[k + 2] - centro[2]]);
      out.set(d, k);
    }
  }
  const t0 = m[0].t;
  out.set([-t0[0], -t0[1], -t0[2]], k);
  out.set(m[m.length - 1].t, k + 3);
}

/** Triángulos, en el formato de vtk ([3, a, b, c, 3, …]). */
export function carasDeTubo(puntos: number): Uint32Array {
  const c: number[] = [];
  for (let i = 0; i < puntos - 1; i++) {
    for (let j = 0; j < LADOS; j++) {
      const a = i * LADOS + j, b = i * LADOS + ((j + 1) % LADOS);
      c.push(3, a, b, a + LADOS, 3, b, b + LADOS, a + LADOS);
    }
  }
  const ini = puntos * LADOS, fin = ini + 1, base = (puntos - 1) * LADOS;
  for (let j = 0; j < LADOS; j++) {
    const j2 = (j + 1) % LADOS;
    c.push(3, ini, j2, j, 3, fin, base + j, base + j2);
  }
  return Uint32Array.from(c);
}

/** El marco en `mm` de la línea, interpolado, y el radio que tiene allí. */
export function marcoEn(m: readonly Marco[], radios: readonly number[], s: readonly number[], mm: number): Marco & { radio: number } {
  let i = 1;
  while (i < s.length - 1 && s[i] < mm) i++;
  const f = Math.min(1, Math.max(0, (mm - s[i - 1]) / Math.max(1e-6, s[i] - s[i - 1])));
  const a = m[i - 1], b = m[i];
  return {
    centro: [0, 1, 2].map((k) => a.centro[k] + f * (b.centro[k] - a.centro[k])) as V,
    t: b.t, n: b.n, b: b.b, radio: radios[i - 1] + f * (radios[i] - radios[i - 1]),
  };
}
