/* El HUD de «Ver la detección»: el título de cada parte, la cuenta de las dos
   miradas y la barra de la visita. De la familia de HudPresentacion (`hud-pres`):
   se lee de lejos y las teclas (← → Esc) se cogen en captura, para que no
   lleguen a los atajos del visor. */
import { useEffect, type SyntheticEvent } from "react";
import { HEX, quienTexto, type EstadoHudDeteccion, type Guion } from "../secuenciaDeteccion";

const stop = (e: SyntheticEvent) => e.stopPropagation();

export function HudDeteccion({ guion, estado, elegido, onSaltar, onMover, onElegir, onSalir }: {
  guion: Guion;
  estado: EstadoHudDeteccion;
  /** El sitio que se visita ya es el candidato elegido. */
  elegido: boolean;
  onSaltar(): void;
  /** −1, el sitio anterior; 1, el siguiente. */
  onMover(paso: number): void;
  onElegir(): void;
  onSalir(): void;
}) {
  const visita = estado.fase === "visita";
  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (e.key === "Escape") onSalir();
      else if (visita && e.key === "ArrowRight") onMover(1);
      else if (visita && e.key === "ArrowLeft") onMover(-1);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", tecla, { capture: true });
    return () => window.removeEventListener("keydown", tecla, { capture: true });
  }, [visita, onMover, onSalir]);

  const sitio = guion.sitios[estado.sitio], uno = guion.sitios.length < 2;
  return (
    <div className="hud-pres hud-det" onPointerDown={stop} onDoubleClick={stop}>
      <div className="hud-pres-caso">
        {guion.conIa && <span className="hud-pres-ceja">IA en pruebas · solo investigación</span>}
        {/* `key`: cada título estrena su entrada, como los rótulos de escena. */}
        {estado.titulo && <h2 key={estado.titulo} className="hud-pres-titulo hud-det-entra">{estado.titulo}</h2>}
      </div>
      <button type="button" className="hud-pres-salir" onClick={onSalir} title="Salir (Esc)">SALIR ✕</button>

      {estado.cuenta && <p className="hud-det-cuenta hud-det-entra" role="status">{estado.cuenta}</p>}

      {visita && sitio ? (
        <nav className="hud-det-barra" aria-label="Sitios detectados">
          <button type="button" disabled={uno} onClick={() => onMover(-1)} aria-label="Sitio anterior (←)">‹</button>
          <div key={sitio.clave} className="hud-det-sitio hud-det-entra" aria-live="polite">
            <span className="hud-pres-escena-n">{`Sitio ${estado.sitio + 1} de ${guion.sitios.length}`}</span>
            <span className="hud-pres-escena-t">
              <span className="hud-det-punto" aria-hidden="true" style={{ background: HEX[sitio.tipo] }} />
              {quienTexto(sitio.tipo)}
            </span>
          </div>
          <button type="button" disabled={uno} onClick={() => onMover(1)} aria-label="Sitio siguiente (→)">›</button>
          <button type="button" className="hud-det-elegir" disabled={elegido} onClick={onElegir}>
            {elegido ? "Ya es el elegido" : "Elegir como lesión"}
          </button>
        </nav>
      ) : (
        <button type="button" className="hud-det-saltar" onClick={onSaltar}>SALTAR ›</button>
      )}
    </div>
  );
}
