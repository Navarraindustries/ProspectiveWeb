/* UNI-175: el control «Capas» de la cabecera del visor.

   Un botón que despliega una casilla por capa, y a su lado, en ámbar, cuántas
   hay ocultas: un clip escondido no debe pasar por quitado. Presentacional:
   el estado vive en el visor (ver capas.ts).

   Debajo de las casillas, «Cabeza» (cabeza.ts): un deslizador que añade la
   piel y el cráneo de la TC alrededor de los vasos. Va aquí porque es lo
   mismo que las capas: cambia lo que se ve y nada más. */

import { useEffect, useId, useRef, useState } from "react";
import { textoCabeza, type EstadoCabeza } from "../cabeza";
import { contarOcultas, textoOcultas, type Capa, type EstadoCapa } from "../capas";

const TITULO_CABEZA = "La piel y el cráneo de la TC alrededor de los vasos: de la piel, por el hueso, a solo los vasos. Es contexto: no cambia ninguna medida";

export function CapasControl({ capas, onChange, corto = false, cabeza, onCabeza }: {
  capas: EstadoCapa[];
  onChange: (capa: Capa, visible: boolean) => void;
  /** Banda estrecha o de iconos: «CAP» y el número solo. */
  corto?: boolean;
  /** «Cabeza»: dónde está el deslizador y si se puede mover. Sin él no se pinta. */
  cabeza?: EstadoCabeza;
  /** La posición nueva, de 0 (piel) a 1 (solo vasos). */
  onCabeza?: (t: number) => void;
}) {
  const [abierto, setAbierto] = useState(false);
  const id = useId();
  const raiz = useRef<HTMLDivElement>(null);
  const boton = useRef<HTMLButtonElement>(null);
  const ocultas = contarOcultas(capas);

  // Clic fuera o Escape lo pliegan. Con Escape el foco vuelve al botón (UX-8:
  // se perdía y el teclado quedaba en ninguna parte).
  useEffect(() => {
    if (!abierto) return;
    const fuera = (e: PointerEvent) => { if (!raiz.current?.contains(e.target as Node)) setAbierto(false); };
    const tecla = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); setAbierto(false); boton.current?.focus(); }
    };
    window.addEventListener("pointerdown", fuera, true);
    window.addEventListener("keydown", tecla, true);
    return () => {
      window.removeEventListener("pointerdown", fuera, true);
      window.removeEventListener("keydown", tecla, true);
    };
  }, [abierto]);

  return (
    <div ref={raiz} className="hud-toggle hud-capas" style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 6 }}>
      <button ref={boton} type="button" aria-expanded={abierto} aria-controls={id} title="Qué se ve en la escena 3D: ocultar no cambia ni las medidas ni el plan"
              onClick={() => setAbierto((a) => !a)}>
        {abierto ? `[ ${corto ? "CAP" : "CAPAS"} ▾ ]` : `${corto ? "CAP" : "CAPAS"} ▾`}
      </button>
      {ocultas > 0 && (
        <span role="status" data-testid="capas-ocultas" title={textoOcultas(ocultas)}
              style={{ color: "var(--hud-amber)", fontSize: 11, letterSpacing: ".08em" }}>
          {corto ? `${ocultas} OCULTA${ocultas > 1 ? "S" : ""}` : textoOcultas(ocultas).toUpperCase()}
        </span>
      )}
      {abierto && (
        // UX-7: el visor es oscuro en los dos temas; con los tokens del claro
        // las casillas salían blancas. UX-8: filas de 28 px y sin salirse por
        // la izquierda en pantallas estrechas.
        <div id={id} role="group" aria-label="Capas de la escena 3D" data-theme="dark"
             style={{ position: "absolute", top: "100%", right: 0, zIndex: 30, marginTop: 4, padding: "8px 10px",
                      minWidth: "min(220px, calc(100vw - 32px))", maxWidth: "calc(100vw - 32px)",
                      display: "flex", flexDirection: "column", gap: 2, whiteSpace: "nowrap", colorScheme: "dark",
                      background: "var(--viewer-bg)", border: "1px solid var(--hud-text-dim)", borderRadius: 6 }}>
          {capas.map((c) => (
            <label key={c.id} title={c.disponible ? c.titulo : `${c.titulo}: no hay en este paso`}
                   style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, letterSpacing: ".04em", minHeight: 28,
                            color: c.disponible ? "var(--hud-text)" : "var(--hud-text-dim)", cursor: c.disponible ? "pointer" : "default" }}>
              <input type="checkbox" checked={c.visible} disabled={!c.disponible}
                     onChange={(e) => onChange(c.id, e.target.checked)} />
              {c.rotulo}
            </label>
          ))}
          {cabeza && onCabeza && (
            // El motivo va de `title` en la fila y en el deslizador (apagado, hay
            // navegadores que no enseñan el suyo) y además escrito debajo: en
            // una pantalla táctil no hay `title` que valga.
            <div title={cabeza.disponible ? TITULO_CABEZA : cabeza.motivo}
                 style={{ display: "flex", flexDirection: "column", gap: 2, marginTop: 4, paddingTop: 6, borderTop: "1px solid var(--hud-text-dim)",
                          fontSize: 12, letterSpacing: ".04em", color: cabeza.disponible ? "var(--hud-text)" : "var(--hud-text-dim)" }}>
              <span style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                <span id={`${id}-cabeza`}>Cabeza</span>
                <span role="status" data-testid="cabeza-estado" style={{ color: "var(--hud-text-dim)" }}>
                  {!cabeza.disponible ? "no disponible" : cabeza.calculando ? "calculando…" : textoCabeza(cabeza.t)}
                </span>
              </span>
              <input type="range" aria-labelledby={`${id}-cabeza`} min={0} max={1} step={0.05} value={cabeza.t}
                     disabled={!cabeza.disponible} title={cabeza.disponible ? TITULO_CABEZA : cabeza.motivo}
                     aria-valuetext={textoCabeza(cabeza.t)}
                     onChange={(e) => onCabeza(Number(e.target.value))}
                     style={{ width: "100%", minHeight: 28, margin: 0, cursor: cabeza.disponible ? "pointer" : "default" }} />
              <span aria-hidden="true" style={{ display: "flex", justifyContent: "space-between", fontSize: 10, letterSpacing: ".08em", color: "var(--hud-text-dim)" }}>
                <span>PIEL</span><span>HUESO</span><span>VASOS</span>
              </span>
              {!cabeza.disponible && cabeza.motivo && (
                <span style={{ fontSize: 11, whiteSpace: "normal", lineHeight: 1.4 }}>{cabeza.motivo}</span>
              )}
              {cabeza.disponible && cabeza.aviso && (
                <span role="note" style={{ fontSize: 11, color: "var(--hud-amber)", whiteSpace: "normal", lineHeight: 1.4 }}>{cabeza.aviso}</span>
              )}
            </div>
          )}
          <span style={{ fontSize: 11, color: "var(--hud-text-dim)", whiteSpace: "normal", marginTop: 4, lineHeight: 1.4 }}>
            Solo cambia lo que se ve: las medidas, el plan y el informe siguen igual.
          </span>
        </div>
      )}
    </div>
  );
}
