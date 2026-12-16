// frontend/src/vtk/luzAnimada.ts
/* El paso de la luz blanca a la azul, en el tiempo.

   La luz es una cantidad de 0 (blanca) a 1 (azul), no un interruptor: el
   tejido se va apagando a azul y, ya con la sala a oscuras, se enciende el
   tumor (tumorCapas.ts). Así se ve cómo cambia el campo al pasar el filtro del
   microscopio, antes de colocar el puerto. Ilustrativo, como la luz azul misma. */

/** Lo que tarda el paso entero de una luz a la otra. */
export const SEGUNDOS_LUZ = 2.5;
/** Cada cuánto se pinta un paso: la escena entera se vuelve a colorear en cada uno. */
const MS_POR_PASO = 40;

/** Arranca y frena suave. */
export const suave = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

const acotar = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Cuánto se ha apagado el tejido con esta luz: lo primero que cambia. */
export function apagadoDelTejido(luz: number): number {
  return acotar(luz / 0.7);
}

/** Cuánto brilla el tumor: empieza cuando el tejido ya casi está apagado. */
export function brilloDelTumor(luz: number): number {
  return acotar((luz - 0.45) / 0.55);
}

/** Mezcla de dos colores. */
export function mezcla(a: readonly number[], b: readonly number[], k: number): [number, number, number] {
  const t = acotar(k);
  if (t >= 1) return [b[0], b[1], b[2]];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Lleva la luz de `desde` a `hasta` en `ms`, llamando a `paso` con cada valor.
 *  Devuelve cómo pararla; `fin` se llama solo si llega. El tiempo que tarda es
 *  proporcional a lo que le queda: desde la mitad, la mitad. */
export function animarLuz(desde: number, hasta: number, paso: (v: number) => void,
                          fin?: () => void, ms = SEGUNDOS_LUZ * 1000): () => void {
  const total = ms * Math.abs(hasta - desde);
  if (total <= 0) { paso(hasta); fin?.(); return () => undefined; }
  const t0 = performance.now();
  let ultimo = -Infinity;
  let raf: number | null = null;
  const tick = (ahora: number) => {
    const t = Math.min(1, (ahora - t0) / total);
    if (t >= 1) { raf = null; paso(hasta); fin?.(); return; }
    if (ahora - ultimo >= MS_POR_PASO) { ultimo = ahora; paso(desde + (hasta - desde) * suave(t)); }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => { if (raf !== null) cancelAnimationFrame(raf); raf = null; };
}
