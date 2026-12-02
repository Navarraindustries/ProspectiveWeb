/* Los dos círculos del puerto tubular sobre el corte «Ver por el eje»: el interior
   y el exterior, a escala (píxeles por mm del corte) y centrados donde el eje
   corta el plano. Es un dibujo sin ratón: los gestos siguen siendo del lienzo. */

import { cifra } from "../../lib/numero";
import { PUERTO_HEX } from "../puerto";

export function HudPuerto({ pxPorMm, centro, radioInteriorMm, radioExteriorMm, visible, profundidadMm }: {
  pxPorMm: number; centro: { x: number; y: number }; radioInteriorMm: number; radioExteriorMm: number;
  /** Solo hay círculos con el corte entre el inicio y la boca del tubo. */
  visible: boolean;
  /** Profundidad real del corte (desde A, por el eje): el foco se redondea al vóxel y
   *  puede diferir del valor del deslizador, así que se enseña la medida. */
  profundidadMm?: number;
}) {
  if (!visible || !(pxPorMm > 0)) return null;
  return (
    <svg aria-hidden="true" data-testid="hud-puerto"
         style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", overflow: "visible" }}>
      <circle cx={centro.x} cy={centro.y} r={radioInteriorMm * pxPorMm} fill="none" stroke={PUERTO_HEX} strokeWidth={1} strokeDasharray="4 3" />
      <circle cx={centro.x} cy={centro.y} r={radioExteriorMm * pxPorMm} fill="none" stroke={PUERTO_HEX} strokeWidth={1.5} />
      {profundidadMm !== undefined && (
        <text x={centro.x + radioExteriorMm * pxPorMm + 6} y={centro.y + 4} fill={PUERTO_HEX} fontSize={11}
              style={{ fontFamily: "var(--font-mono)" }}>{`${cifra(profundidadMm)} mm`}</text>
      )}
    </svg>
  );
}
