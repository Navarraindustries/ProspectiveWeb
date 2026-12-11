/* La IA en el paso Detección: el bloque de encima de la lista (buscar, por dónde
   va, qué encontró) y, al final, los sitios que solo ve ella. Es investigación y
   así va rotulada siempre. Qué se cuenta y con qué palabras, en iaSitios.ts. */

import type { CSSProperties } from "react";
import type { IaDeteccion } from "../../api/types";
import type { Vec3 } from "../../store/planning";
import { Badge } from "../Badge";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { ErrorNote } from "../PanelHead";
import { ProgressBar } from "../ProgressBar";
import { calculadoEl, quedaTexto, resumenIa, type SitioIa } from "./iaSitios";

const TARJETA: CSSProperties = {
  padding: "12px 14px", borderRadius: "var(--radius-lg)",
  border: "var(--glass-rim) solid var(--glass-border)", background: "var(--glass)",
};
const NOTA: CSSProperties = { color: "var(--muted-foreground)", lineHeight: 1.5 };
const igual = (px: number) => px;

export function IaBloque({ ia, coinciden, enviando, error, onBuscar, onCancelar, onVer, fs = igual }: {
  ia: IaDeteccion | null;
  /** Cuántos coinciden con la geometría; null mientras no hay con qué comparar. */
  coinciden: number | null;
  enviando: boolean;
  error: string | null;
  onBuscar: () => void;
  onCancelar: () => void;
  /** «Ver la detección»; sin nadie que la atienda, el botón no sale. */
  onVer?: () => void;
  /** La letra del panel: sube a 13 px en tableta. */
  fs?: (px: number) => number;
}) {
  if (!ia || ia.estado === "no_disponible" || ia.estado === "no_aplica") return null;
  const queda = ia.avance ? quedaTexto(ia.avance.quedan_s) : null;
  const calculado = calculadoEl(ia.calculado_el);
  return (
    <section className="tarjeta-lente" aria-label="IA en la detección"
             style={{ ...TARJETA, marginBottom: 12, display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 8 }}>
      <Badge variant="ia">IA en pruebas · solo investigación</Badge>

      {ia.estado === "sin_calcular" && (
        <>
          <div style={{ ...NOTA, fontSize: fs(12) }}>
            Lee la angio-TC corte a corte. En este equipo tarda unos 40 minutos; puede seguir trabajando.
          </div>
          {ia.motivo && <div style={{ ...NOTA, fontSize: fs(12) }}>{ia.motivo}</div>}
          <Button size="sm" variant="outline" disabled={enviando} onClick={onBuscar}>Buscar con IA</Button>
        </>
      )}

      {ia.estado === "en_curso" && (
        <>
          <div style={{ alignSelf: "stretch" }}>
            <ProgressBar marca value={ia.avance ? (100 * ia.avance.hecho) / ia.avance.total : undefined} />
          </div>
          <div style={{ ...NOTA, fontSize: fs(12) }}>
            {ia.avance
              ? `${ia.avance.hecho} de ${ia.avance.total} bloques${queda ? ` · ${queda}` : ""}`
              : "Preparando la lectura de la angio-TC…"}
          </div>
          <Button size="sm" variant="ghost" disabled={enviando} onClick={onCancelar}>Cancelar</Button>
        </>
      )}

      {ia.estado === "listo" && (
        <>
          <div>
            <div style={{ fontSize: fs(13), fontWeight: 600, color: "var(--foreground)" }}>
              {resumenIa(ia.candidatos.length, coinciden)}
            </div>
            {calculado && <div style={{ ...NOTA, fontSize: fs(11) }}>{calculado}</div>}
          </div>
          {ia.motivo && <div style={{ ...NOTA, fontSize: fs(12) }}>{ia.motivo}</div>}
          {onVer && <Button size="sm" onClick={onVer}>Ver la detección</Button>}
        </>
      )}

      {ia.estado === "error" && (
        <>
          <div style={{ fontSize: fs(12), lineHeight: 1.5, color: "var(--destructive-text)" }}>
            {ia.motivo ?? "La búsqueda con IA no terminó."}
          </div>
          <Button size="sm" variant="outline" disabled={enviando} onClick={onBuscar}>Reintentar</Button>
        </>
      )}

      <ErrorNote>{error}</ErrorNote>
    </section>
  );
}

export function IaSoloSitios({ sitios, sinMalla, puedeMarcar, onVer, onMarcar, fs = igual }: {
  sitios: SitioIa[];
  /** El resultado llegó con un motivo (no hay vasos segmentados): de ningún
   *  sitio se puede decir que esté fuera de ellos. */
  sinMalla: boolean;
  puedeMarcar: boolean;
  onVer: (p: Vec3) => void;
  onMarcar: (p: Vec3) => void;
  fs?: (px: number) => number;
}) {
  if (sitios.length === 0) return null;
  return (
    <div role="group" aria-label="Solo los señala la IA" style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: fs(12), fontWeight: 600, color: "var(--muted-foreground)" }}>Solo los señala la IA</div>
      {sitios.map(({ c, n, enLista }) => {
        const p: Vec3 = [c.center_mm.x, c.center_mm.y, c.center_mm.z];
        return (
          <div key={c.id} className="tarjeta-lente" style={TARJETA}>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: fs(12), fontWeight: 600, color: "var(--foreground)" }}>Sitio {n}</span>
              <Badge variant="ia">IA</Badge>
            </div>
            {!c.en_vaso && !sinMalla && (
              <div style={{ ...NOTA, fontSize: fs(12), marginTop: 6 }}>No está sobre un vaso segmentado</div>
            )}
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 10 }}>
              <Button size="sm" variant="outline" aria-label={`Ver el sitio ${n}`} onClick={() => onVer(p)}
                      leadingIcon={<Icon name="EYE" size={13} />}>
                Ver
              </Button>
              {enLista
                ? <span style={{ ...NOTA, fontSize: fs(12) }}>Ya está en la lista</span>
                : (
                  <Button size="sm" variant="ghost" disabled={!puedeMarcar} title="Queda registrado a tu nombre"
                          aria-label={`Marcar como lesión el sitio ${n}`} onClick={() => onMarcar(p)}>
                    Marcar como lesión
                  </Button>
                )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
