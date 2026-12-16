/* Vista por el tubo del puerto tubular, sobre la celda 3D: oscurece lo que queda
   fuera del círculo interior y dice a qué profundidad está la cámara. El círculo
   mide lo que el lado menor de la celda, que es lo que la cámara hace ocupar al
   interior del tubo (puertoVista). Es un dibujo sin ratón; Esc sale. */

import { useEffect, useRef } from "react";
import { cifraCorta } from "../../lib/numero";
import { isTextEntryTarget } from "../layoutShortcuts";
import { PUERTO_HEX } from "../puerto";

/** Décimas como mucho, sin ceros de relleno: «23», «23,5», «13,5». */
const mm = (v: number) => cifraCorta(Math.round(v * 10) / 10);

// Un rectángulo que desborda cualquier celda, con un agujero de radio 1 en el
// centro: con la regla par-impar se rellena solo lo de fuera del círculo.
const VELO = "M-200 -200H200V200H-200Z M1 0A1 1 0 1 0 -1 0A1 1 0 1 0 1 0Z";

/** El rótulo va arriba y centrado, donde el HUD pone los avisos de marcado, y
 *  bajo la cinta de rumbo (de 24 a 46 px), como la barra del recorrido. Abajo y
 *  centrado lo tapaba la barra de pasos, que flota sobre esa esquina del visor. */
export const ROTULO_TOP_PX = 52;
/** Con un aviso de marcado en pantalla (A o B del puerto se marcan en un corte
 *  sin salir de la vista; el aviso va a 40 px y acaba en 76), debajo de él. */
export const ROTULO_BAJO_AVISO_PX = 84;

export function HudTubo({ profundidadMm, largoMm, diametroInteriorMm, luzMm = null, bajoAviso = false, lecturasHastaPx = 0, onSalir }: {
  /** Profundidad de la cámara desde A, ya acotada al tubo. */
  profundidadMm: number;
  /** Longitud A→B. */
  largoMm: number;
  diametroInteriorMm: number;
  /** Con un modelo elegido, su luz [mayor, menor]: el tubo es ese, no el cilindro tecleado. */
  luzMm?: number[] | null;
  /** Hay un aviso de marcado arriba y centrado: el rótulo le deja el sitio. */
  bajoAviso?: boolean;
  /** Hasta dónde bajan las lecturas de arriba a la izquierda (px desde arriba):
   *  en una celda estrecha llegan al centro, y el rótulo va debajo de ellas. */
  lecturasHastaPx?: number;
  onSalir: () => void;
}) {
  const salir = useRef(onSalir);
  salir.current = onSalir;
  useEffect(() => {
    const alPulsar = (e: KeyboardEvent) => {
      // Si otro ya se quedó la tecla (un menú, el W/L), Esc era suyo.
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      // El deslizador de profundidad es un <input> y suele tener el foco aquí:
      // con él Esc también sale. En un campo donde se escribe, no.
      const deslizador = t?.tagName === "INPUT" && (t as HTMLInputElement).type === "range";
      if (isTextEntryTarget(t) && !deslizador) return;
      // Una hoja abierta encima se cierra con su propio Esc.
      if (t?.closest?.('[role="dialog"]')) return;
      salir.current();
    };
    // En la ventana y sin captura: detrás de los diálogos y menús, que paran la tecla antes.
    window.addEventListener("keydown", alPulsar);
    return () => window.removeEventListener("keydown", alPulsar);
  }, []);
  return (
    <div data-testid="hud-tubo" style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
      {/* «meet» encaja el cuadrado [-1, 1]² entero y centrado en la celda: su lado
          es el lado menor, y el círculo de radio 1 lo llena. */}
      <svg aria-hidden="true" viewBox="-1 -1 2 2" preserveAspectRatio="xMidYMid meet"
           style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}>
        <path d={VELO} fill="var(--viewer-bg)" fillOpacity={0.85} fillRule="evenodd" />
        <circle cx={0} cy={0} r={1} fill="none" stroke={PUERTO_HEX} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      </svg>
      {/* `hud-prompt`: dice en qué vista se está y cómo salir; se ve también en limpio. */}
      <div className="hud">
        <div className="hud-readout hud-prompt"
             style={{ top: Math.max(bajoAviso ? ROTULO_BAJO_AVISO_PX : ROTULO_TOP_PX, lecturasHastaPx), left: "50%", transform: "translateX(-50%)", textAlign: "center", fontSize: 12, color: PUERTO_HEX }}>
          <div>{`POR EL TUBO · ${mm(profundidadMm)} mm de ${mm(largoMm)} mm · ${luzMm && luzMm.length === 2
            ? `luz ${mm(luzMm[0])} × ${mm(luzMm[1])} mm` : `Ø int. ${mm(diametroInteriorMm)} mm`}`}</div>
          <div style={{ color: "var(--hud-text)" }}>ESC · SALIR</div>
        </div>
      </div>
    </div>
  );
}
