/* Pinta, fotograma a fotograma, los logos animados de SkullApp y de Navarro en
   un contexto 2D: la entrada y la salida del vídeo Navarro. Son funciones puras
   sobre un contexto inyectado (sin DOM propio), así se prueban con un doble.
   Los valores salen de la maqueta aprobada (maqueta_logos_plantilla.html).

   - No pinta el fondo: de eso se ocupa paintFrame.
   - La pincelada de SkullApp recorta a MARCA_D y traza los tramos de la línea
     central; no hace falta un lienzo auxiliar.
   - Path2D no existe en jsdom: los trazos se crean con `trazo` (en el navegador,
     `(d) => new Path2D(d)`) y se guardan por función en un WeakMap para no
     rehacerlos en cada fotograma.
   Todo se escala con k = h / 1080 y va centrado en w × h. */
import { FIRMA_D, FIRMA_PROPORCION, MARCA_D, TRAMOS } from "../components/shell/marcaSkullApp";
import { NAVARRO_ALTO, NAVARRO_ANCHO, NAVARRO_LETRAS_D, NAVARRO_OVALO_D } from "../components/shell/marcaNavarro";

export type LogoMarca = "skullapp" | "navarro";

export interface Degradado { addColorStop(o: number, c: string): void }

/** Subconjunto estructural de CanvasRenderingContext2D que usan los logos. */
export interface CtxMarca {
  globalAlpha: number;
  fillStyle: string | object;
  strokeStyle: string | object;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  beginPath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  setLineDash(d: number[]): void;
  fill(path?: unknown, regla?: string): void;
  stroke(path?: unknown): void;
  clip(path?: unknown, regla?: string): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): Degradado;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): Degradado;
}

/** Crea un trazo a partir de su `d` (en el navegador, `new Path2D(d)`). */
export type CrearTrazo = (d: string) => unknown;

export const FUNDIDO_MARCA_MS = 450;

/** El blanco de los logos; la ficha del resumen lo reutiliza para el modelo del clip. */
export const BLANCO_MARCA = "#F4F6FA";
const BLANCO = BLANCO_MARCA;
const AZUL = "rgba(90,169,255,";
const REGLA = "evenodd";

const sat = (x: number) => Math.min(1, Math.max(0, x));
const suave = (x: number) => { const s = sat(x); return s * s * (3 - 2 * s); };
const salida = (x: number) => 1 - Math.pow(1 - sat(x), 3);

function largoDe(d: string): number {
  const n = (d.match(/-?[\d.]+/g) ?? []).map(Number);
  let l = 0;
  for (let i = 2; i + 1 < n.length; i += 2) l += Math.hypot(n[i] - n[i - 2], n[i + 1] - n[i - 1]);
  return l;
}
const LARGOS = TRAMOS.map((t) => largoDe(t.d));
const NAVARRO_TODO_D = [NAVARRO_OVALO_D, ...NAVARRO_LETRAS_D].join(" ");

const cache = new WeakMap<CrearTrazo, Map<string, unknown>>();
function trazoDe(crear: CrearTrazo, d: string): unknown {
  let m = cache.get(crear);
  if (!m) { m = new Map(); cache.set(crear, m); }
  let p = m.get(d);
  if (p === undefined) { p = crear(d); m.set(d, p); }
  return p;
}

function skullapp(ctx: CtxMarca, t: number, fuera: number, w: number, h: number, crear: CrearTrazo): void {
  const k = h / 1080;
  const base = ctx.globalAlpha * fuera;
  const pin = salida(t / 1500);
  const fir = suave((t - 1000) / 800);
  const alto = 360 * k, altoFirma = 104 * k;
  const anchoFirma = altoFirma * FIRMA_PROPORCION;
  const x0 = (w - (alto + 46 * k + anchoFirma)) / 2;
  const yIcono = (h - alto) / 2;

  // Icono: recortado a su forma, solo se ve lo que la pincelada ha cubierto.
  ctx.save();
  ctx.globalAlpha = base;
  ctx.translate(x0, yIcono);
  ctx.scale(alto / 100, alto / 100);
  if (pin >= 1) {
    // Pincelada completa: un solo relleno de la forma (misma regla nonzero que
    // el recorte). Trazar los tramos con alfa < 1 (fundido) acumula los solapes
    // de los extremos redondeados y deja manchas.
    ctx.fillStyle = BLANCO;
    ctx.fill(trazoDe(crear, MARCA_D));
  } else {
    ctx.beginPath();
    ctx.clip(trazoDe(crear, MARCA_D));
    ctx.strokeStyle = BLANCO;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    TRAMOS.forEach((tr, i) => {
      const f = sat((pin - tr.desde) / (tr.hasta - tr.desde));
      if (f <= 0) return;
      ctx.lineWidth = tr.ancho;
      ctx.setLineDash([LARGOS[i] * f, LARGOS[i] + 1]);
      ctx.stroke(trazoDe(crear, tr.d));
    });
    ctx.setLineDash([]);
  }
  ctx.restore();

  // Firma: entra deslizando desde la izquierda, recortada.
  if (fir <= 0) return;
  const xf = x0 + alto + 46 * k;
  const yf = (h - altoFirma) / 2 + 14 * k;
  ctx.save();
  ctx.beginPath();
  ctx.rect(xf - 10 * k, yf - 30 * k, anchoFirma * fir + 20 * k, altoFirma * 1.6);
  ctx.clip();
  ctx.translate(xf - 40 * k * (1 - fir), yf);
  ctx.scale(altoFirma / 100, altoFirma / 100);
  ctx.globalAlpha = base * fir;
  ctx.fillStyle = BLANCO;
  ctx.fill(trazoDe(crear, FIRMA_D), REGLA);
  ctx.restore();
}

function navarro(ctx: CtxMarca, t: number, fuera: number, w: number, h: number, rapido: boolean, crear: CrearTrazo): void {
  const k = h / 1080;
  const s = rapido ? 0.7 : 1;
  const base = ctx.globalAlpha * fuera;
  const ancho = 1240 * k;
  const e = ancho / NAVARRO_ANCHO;
  const alto = NAVARRO_ALTO * e;
  ctx.save();
  ctx.translate((w - ancho) / 2, (h - alto) / 2);

  // Óvalo: un recorte que avanza de punta a punta, con un halo en el borde.
  const ov = suave(t / (950 * s));
  ctx.save();
  ctx.globalAlpha = base;
  ctx.beginPath();
  ctx.rect(-20 * k, -20 * k, (ancho + 40 * k) * ov, alto + 40 * k);
  ctx.clip();
  ctx.scale(e, e);
  ctx.fillStyle = BLANCO;
  ctx.fill(trazoDe(crear, NAVARRO_OVALO_D), REGLA);
  ctx.restore();
  if (ov > 0 && ov < 1) {
    const xh = ancho * ov, r = 120 * k;
    const g = ctx.createRadialGradient(xh, alto / 2, 0, xh, alto / 2, r);
    g.addColorStop(0, `${AZUL}.55)`);
    g.addColorStop(1, `${AZUL}0)`);
    ctx.save();
    ctx.globalAlpha = base;
    ctx.fillStyle = g;
    ctx.fillRect(xh - r, -40 * k, 2 * r, alto + 80 * k);
    ctx.restore();
  }

  // Letras: cada una entra desde la derecha con su retraso.
  NAVARRO_LETRAS_D.forEach((d, i) => {
    const f = salida((t - (650 + 110 * i) * s) / (320 * s));
    if (f <= 0) return;
    ctx.save();
    ctx.globalAlpha = base * f;
    ctx.translate(136 * k * (1 - f), 0);
    ctx.scale(e, e);
    ctx.fillStyle = BLANCO;
    ctx.fill(trazoDe(crear, d), REGLA);
    ctx.restore();
  });

  // Destello: cruza el logo, recortado a su forma.
  const td = t - 1650 * s, dd = 650 * s;
  if (td > 0 && td < dd) {
    const x = -200 * k + (ancho + 400 * k) * suave(td / dd);
    const m = 140 * k;
    ctx.save();
    ctx.globalAlpha = base;
    ctx.scale(e, e);
    ctx.beginPath();
    ctx.clip(trazoDe(crear, NAVARRO_TODO_D), REGLA);
    ctx.scale(1 / e, 1 / e);
    const g = ctx.createLinearGradient(x - m, 0, x + m, 0);
    g.addColorStop(0, `${AZUL}0)`);
    g.addColorStop(0.5, "rgba(170,210,255,.95)");
    g.addColorStop(1, `${AZUL}0)`);
    ctx.fillStyle = g;
    ctx.fillRect(x - m, -40 * k, 2 * m, alto + 80 * k);
    ctx.restore();
  }
  ctx.restore();
}

/** Pinta un fotograma del logo en el instante `tMs` de su tramo de `duracionMs`. */
export function pintarLogo(
  ctx: CtxMarca, logo: LogoMarca, tMs: number, duracionMs: number, w: number, h: number,
  opciones: { rapido?: boolean; trazo: CrearTrazo },
): void {
  const fuera = 1 - suave((tMs - (duracionMs - FUNDIDO_MARCA_MS)) / FUNDIDO_MARCA_MS);
  if (fuera <= 0) return;
  if (logo === "skullapp") skullapp(ctx, tMs, fuera, w, h, opciones.trazo);
  else navarro(ctx, tMs, fuera, w, h, !!opciones.rapido, opciones.trazo);
}
