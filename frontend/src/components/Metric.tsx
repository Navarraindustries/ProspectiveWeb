/* Metric — one clinical metric row: label · mono value · optional risk badge. */

import type { ReactNode } from "react";
import { Badge } from "./Badge";

type BadgeVariant = "default" | "secondary" | "outline" | "subtle" | "success" | "warning" | "destructive";

export function Metric({
  label,
  value,
  unit,
  badge,
  margin,
  wrapLabel = false,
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
}) {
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
