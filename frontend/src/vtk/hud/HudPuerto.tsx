/* Los dos círculos del puerto tubular sobre el corte «Ver por el eje»: el interior
   y el exterior, a escala (píxeles por mm del corte) y centrados donde el eje
   corta el plano. Es un dibujo sin ratón: los gestos siguen siendo del lienzo. */

import { PUERTO_HEX } from "../puerto";

export function HudPuerto({ pxPorMm, centro, radioInteriorMm, radioExteriorMm, visible }: {
  pxPorMm: number; centro: { x: number; y: number }; radioInteriorMm: number; radioExteriorMm: number;
  /** Solo hay círculos con el corte entre el inicio y la boca del tubo. */
  visible: boolean;
}) {
  if (!visible || !(pxPorMm > 0)) return null;
  return (
    <svg aria-hidden="true" data-testid="hud-puerto"
         style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", overflow: "visible" }}>
      <circle cx={centro.x} cy={centro.y} r={radioInteriorMm * pxPorMm} fill="none" stroke={PUERTO_HEX} strokeWidth={1} strokeDasharray="4 3" />
      <circle cx={centro.x} cy={centro.y} r={radioExteriorMm * pxPorMm} fill="none" stroke={PUERTO_HEX} strokeWidth={1.5} />
    </svg>
  );
}
