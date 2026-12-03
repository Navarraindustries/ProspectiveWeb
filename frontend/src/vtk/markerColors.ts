/* Los colores de las marcas de cuello, ápice y borde en la escena 3D.

   Fuera de Viewer.tsx porque el panel de Morfometría pinta la misma muestra
   junto a «Marcar cuello» y «Marcar ápice del domo» (F1-153): sin ella, en la
   escena había dos bolas y nada decía cuál era cuál. Importar Viewer.tsx desde
   el panel arrastraría vtk.js entero. */
export type Rgb = [number, number, number];

export const NECK_ORIGIN_COLOR: Rgb = [0.85, 0.35, 0.85]; // magenta — punto del plano de cuello
export const NECK_DOME_COLOR: Rgb = [0.36, 0.85, 0.86];   // cian — ápice del domo
export const NECK_RIM_COLOR: Rgb = [0.90, 0.45, 0.95];    // violeta — borde del cuello marcado

/* Los tubos translúcidos de la escena. Aquí, y no en Viewer.tsx, para que el
   test del color del puerto tubular los compare sin arrastrar vtk.js. */
export const STENT_COLOR: Rgb = [0.55, 0.80, 0.95];      // steel blue — deployed stent
export const TRAJ_LINE_COLOR: Rgb = [0.55, 0.85, 1.00];  // light blue — approach corridor
export const CORRIDOR_OPACITY = 0.22;

/* La piel y el cráneo de la TC («Cabeza», cabeza.ts): beis cálido y marfil.
   Caen en los tonos del ámbar, el dorado del clip y el plano sagital, que es
   donde están el beis y el marfil; lo que los separa es que son pálidos y
   todo lo que significa algo en la escena es saturado. El test lo comprueba. */
export const PIEL_COLOR: Rgb = [0.86, 0.72, 0.62];
export const HUESO_COLOR: Rgb = [0.93, 0.91, 0.83];

/** El mismo color en CSS, para la muestra del panel. */
export function rgbCss([r, g, b]: Rgb): string {
  return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
}
