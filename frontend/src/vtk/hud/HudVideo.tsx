/* El rótulo del vídeo del caso mientras se graba: el espejo en pantalla de lo
   que `pintarRotulo` pinta en cada fotograma, con las clases de `.hud-pres*`
   y las `.hud-video*` de al lado. Esc lo atiende quien graba, no esto; también
   en la pregunta de antes de grabar (`HudVideoAvisos`). */
import type { RotuloVideo } from "../videoGuion";

export interface HudVideoProps {
  rotulo: RotuloVideo;
  progreso: { t: number; total: number };
}

/** m:ss, con los segundos hacia abajo. */
function reloj(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function HudVideo({ rotulo, progreso }: HudVideoProps) {
  return (
    <div className="hud-pres hud-video" role="status">
      <div className="hud-pres-caso">
        <span className="hud-pres-ceja">{rotulo.ceja}</span>
        <h2 className="hud-pres-titulo">{rotulo.titulo}</h2>
      </div>
      {(rotulo.esquina || rotulo.aviso) && (
        <div className="hud-video-esquina">
          {rotulo.esquina && <span className="hud-video-ilustrativo">{rotulo.esquina}</span>}
          {rotulo.aviso && <span className="hud-video-aviso">{rotulo.aviso.texto}</span>}
        </div>
      )}
      {rotulo.cifras.length > 0 && (
        <dl className="hud-pres-cifras" aria-label="Cifras del rótulo">
          {rotulo.cifras.map((c, i) => (
            <div key={`${i}-${c.etiqueta}`} className="hud-pres-cifra">
              <dt>{c.etiqueta}{c.estimada ? " · estimado" : ""}</dt>
              <dd><span className="hud-pres-num">{c.valor}</span>{c.unidad && <span className="hud-pres-unidad">{c.unidad}</span>}</dd>
            </div>
          ))}
        </dl>
      )}
      {rotulo.lineas && rotulo.lineas.length > 0 && (
        <div className="hud-video-panel">
          <ul className="hud-video-lineas">
            {rotulo.lineas.map((l, i) => <li key={`${i}-${l}`}>{l}</li>)}
          </ul>
        </div>
      )}
      {rotulo.ficha && rotulo.ficha.clips.length > 0 && (
        <>
          <div className="hud-video-velo" aria-hidden="true" />
          <div className="hud-video-ficha">
            <span className="hud-video-ficha-ceja">{rotulo.ficha.ceja}</span>
            {rotulo.ficha.clips.map((cl, i) => (
              <div key={`${i}-${cl.modelo}`} className="hud-video-ficha-clip">
                <span className="hud-video-ficha-modelo">{cl.modelo}</span>
                {cl.forma && <span className="hud-video-ficha-forma">{cl.forma}</span>}
                {cl.medidaMm !== undefined && (
                  <>
                    <span className="hud-video-ficha-medida">
                      <span className="hud-video-ficha-num">{cl.medidaMm.toFixed(1).replace(".", ",")}</span>
                      <span className="hud-video-ficha-mm">mm</span>
                    </span>
                    <span className="hud-video-ficha-etiqueta">LONGITUD DE PALA</span>
                  </>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      {rotulo.pie && <span className="hud-video-pie">{rotulo.pie}</span>}
      <span className="hud-video-estado">
        Grabando vídeo del caso · {reloj(progreso.t)} / {reloj(progreso.total)} · Esc cancela
      </span>
    </div>
  );
}

/** Lo que se ve desde que el visor entra en modo vídeo hasta el primer
 *  fotograma (cargan las piezas, se calculan las poses): el topbar ya está
 *  oculto y la pantalla no puede quedarse sin decir nada. */
export function HudVideoPreparando() {
  return (
    <div className="hud-pres hud-video" role="status">
      <span className="hud-video-estado">Preparando vídeo del caso… · Esc cancela</span>
    </div>
  );
}

export interface HudVideoAvisosProps {
  avisos: string[];
  onGrabar: () => void;
  onVolver: () => void;
}

/** Antes de grabar, si hay algo que conviene arreglar: los avisos, uno por
 *  línea, y las dos salidas. Va en la capa del modo vídeo porque el topbar
 *  está oculto; no sale en el vídeo (el grabador solo copia la escena). */
export function HudVideoAvisos({ avisos, onGrabar, onVolver }: HudVideoAvisosProps) {
  return (
    <div className="hud-pres hud-video" role="alertdialog" aria-labelledby="hud-video-avisos-titulo">
      <div className="hud-pres-caso">
        <span className="hud-pres-ceja">VÍDEO DEL CASO</span>
        <h2 className="hud-pres-titulo" id="hud-video-avisos-titulo">Antes de grabar</h2>
      </div>
      <div className="hud-video-panel hud-video-confirmar">
        <ul className="hud-video-avisos">
          {avisos.map((a, i) => <li key={`${i}-${a}`}>{a}</li>)}
        </ul>
        <div className="hud-video-acciones">
          <button type="button" onClick={onVolver}>Volver y arreglarlo</button>
          <button type="button" className="hud-video-grabar" onClick={onGrabar}>Grabar igualmente</button>
        </div>
      </div>
      <span className="hud-video-estado">Esc vuelve sin grabar</span>
    </div>
  );
}
