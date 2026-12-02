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

/** Lo que queda por encima del visor en la etapa más cargada (el resumen):
 *  barra superior, margen de la página, cabecera, barra de etapas, el aviso de
 *  «Paciente sin identificar» y la línea del estudio. Con eso el visor cabe
 *  entero en la ventana al entrar. */
const ENCIMA_DEL_VISOR_PX = 300;
/** Margen con el borde de arriba del área desplazable cuando el visor se pega. */
const PEGADO_ARRIBA_PX = 16;
/** Alto mínimo (el de siempre) y máximo (una pantalla muy alta no lo estira). */
const ALTO_MIN_PX = 520;
const ALTO_MAX_PX = 960;

/** La caja del visor de las tres etapas (subida, confirmar y resumen). En
 *  escritorio no se estira con la columna de al lado, que en el resumen pasa
 *  de 1000 px: se queda arriba con el alto de la ventana y se pega al
 *  desplazar, así el visor no pasa del pliegue y la captura del informe corto
 *  (es este mismo lienzo) no sale alta y estrecha. En tableta las columnas se
 *  apilan y el visor tiene solo su mínimo. Las capas del visor van dentro, en
 *  una caja absoluta a todo el hueco. */
export function cajaVisor(tableta: boolean): CSSProperties {
  const base: CSSProperties = { borderRadius: "var(--radius-lg)", overflow: "hidden" };
  if (tableta) return { ...base, position: "relative", minHeight: 380 };
  return {
    ...base,
    position: "sticky", top: PEGADO_ARRIBA_PX, alignSelf: "start",
    height: `calc(100dvh - ${ENCIMA_DEL_VISOR_PX}px)`, minHeight: ALTO_MIN_PX, maxHeight: ALTO_MAX_PX,
  };
}
