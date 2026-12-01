/* Piezas de estilo compartidas de la pantalla de urgencia, solo con tokens. */
import type { CSSProperties } from "react";

/** El aviso de la app (el de Morfometría y el acceso): fondo, borde y texto de
 *  aviso. Cada uso añade su disposición y su espaciado. */
export const AVISO_BASE: CSSProperties = {
  borderRadius: "var(--radius-md)", color: "var(--warning)", background: "var(--warning-bg)",
  border: "1px solid color-mix(in srgb, var(--warning) 40%, transparent)",
};

/** El párrafo de texto de apoyo de las etapas. */
export const TEXTO = {
  fontSize: "var(--text-desc)", color: "var(--muted-foreground)", lineHeight: 1.5, margin: 0,
} as const;
