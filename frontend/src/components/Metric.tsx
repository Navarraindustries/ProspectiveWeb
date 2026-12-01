/* Metric — one clinical metric row: label · mono value · optional risk badge.
   `tarjeta`: la misma medida en una tarjeta de cristal, con el rótulo arriba y
   la cifra grande (el resumen de la vía rápida de urgencia). */

import type { ReactNode } from "react";
import { glass } from "../styles/glass";
import { Badge } from "./Badge";

type BadgeVariant = "default" | "secondary" | "outline" | "subtle" | "success" | "warning" | "destructive";

export function Metric({
  label,
  value,
  unit,
  badge,
  margin,
  wrapLabel = false,
  tarjeta = false,
  sinDato = false,
  nota,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  badge?: [string, BadgeVariant];
  /** El margen de error ya formateado («0,6»): sale como «± 0,6» entre la
   *  cifra y la unidad, más tenue que la cifra para no competir con ella. */
  margin?: string;
  /** Para rótulos largos: el rótulo parte en líneas y la cifra se queda entera.
   *  Por defecto el rótulo no encoge, y uno largo apretaba la cifra hasta
   *  partirla carácter a carácter y sacar el distintivo del panel. */
  wrapLabel?: boolean;
  /** Tarjeta en vez de fila: rótulo arriba, cifra grande debajo. */
  tarjeta?: boolean;
  /** En tarjeta: no hay cifra y `value` dice por qué («No medido»), en el
   *  tono de aviso; sin margen ni unidad. */
  sinDato?: boolean;
  /** En tarjeta: una línea bajo la cifra (cómo conseguir la que falta). */
  nota?: string;
}) {
  if (tarjeta) {
    return (
      <div data-tarjeta="" data-glass style={{
        ...glass("flat"), borderRadius: "var(--radius-md)", padding: "10px 12px", minWidth: 0,
        display: "flex", flexDirection: "column", gap: 2,
      }}>
        <span style={{ fontSize: "var(--text-label)", fontWeight: "var(--weight-label)", color: "var(--muted-foreground)" }}>{label}</span>
        {sinDato ? (
          <span style={{ fontSize: "var(--text-section)", fontWeight: 600, lineHeight: 1.3, color: "var(--warning)", paddingTop: 4 }}>
            {value}
          </span>
        ) : (
          // Solo la cifra no se parte. En una columna estrecha (~320 px, dos
          // tarjetas por fila) «± margen unidad» baja de línea entero en vez de
          // desbordar la tarjeta.
          <span style={{ lineHeight: 1.15 }}>
            <span style={{
              whiteSpace: "nowrap",
              fontFamily: "var(--font-mono)", fontSize: "var(--text-hero)", fontWeight: 600,
              letterSpacing: "var(--tracking-title)", color: "var(--foreground)", fontVariantNumeric: "tabular-nums",
            }}>
              {value}
            </span>
            {margin && " "}
            {(margin || unit) && (
              <span style={{ whiteSpace: "nowrap" }}>
                {margin && (
                  <span data-margen="" style={{ fontFamily: "var(--font-mono)", color: "var(--muted-foreground)", fontSize: "var(--text-desc)" }}>
                    {`± ${margin}`}
                  </span>
                )}
                {unit && <span style={{ color: "var(--muted-foreground)", fontSize: "var(--text-micro)" }}>{unit}</span>}
              </span>
            )}
          </span>
        )}
        {nota && <span style={{ fontSize: "var(--text-micro)", color: "var(--muted-foreground)", lineHeight: 1.4 }}>{nota}</span>}
        {badge && <span><Badge variant={badge[1]}>{badge[0]}</Badge></span>}
      </div>
    );
  }
  // Una cifra no se parte: si no cabe, la que se dobla es la etiqueta. Antes
  // era al revés, y «27.3 %» o «0.84 mm» salían con un carácter por línea en
  // cuanto la etiqueta era larga y había una insignia al lado. Un valor largo
  // (una descripción, un nombre de fichero) sí se sigue partiendo.
  const corto = typeof value !== "string" && typeof value !== "number" ? true : String(value).length <= 14;
  // `wrapLabel` lo pide quien sabe que su rótulo es largo aunque la cifra también lo sea.
  const entera = wrapLabel || corto;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderBottom: "1px solid var(--border)" }}>
      <span style={{ fontSize: 13, color: "var(--muted-foreground)", flexShrink: entera ? 1 : 0, minWidth: 0 }}>{label}</span>
      <span style={{ fontFamily: "var(--font-mono)", fontSize: 14, color: "var(--foreground)", fontWeight: 500, marginLeft: "auto", textAlign: "right", minWidth: 0, ...(entera ? { whiteSpace: "nowrap", flexShrink: 0 } : { overflowWrap: "break-word" }) }}>
        {value}
        {margin && (
          <span data-margen="" style={{ color: "var(--muted-foreground)", fontSize: 12, fontWeight: 400 }}>
            {` ± ${margin}`}
          </span>
        )}
        {unit && <span style={{ color: "var(--muted-foreground)", fontSize: 11 }}>{unit}</span>}
      </span>
      {badge && (
        <span style={{ flexShrink: 0 }}>
          <Badge variant={badge[1]}>{badge[0]}</Badge>
        </span>
      )}
    </div>
  );
}
