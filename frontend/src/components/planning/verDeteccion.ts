/* «Ver la detección» se pide desde el panel y la enseña el visor: por evento,
   como «Ver» de un sitio de la IA (`viewer:ver-punto`).
   - «boton»: alguien la ha pedido;
   - «espera»: acaba de llegar una detección lanzada ahora; en cuanto se sepa con
     qué coincide sale sola, y mientras la entrada de siempre espera;
   - «ya»: ya se sabe. */
export type PedidoDeteccion = "boton" | "espera" | "ya";

export const VER_DETECCION = "viewer:ver-deteccion";

export function pedirDeteccion(p: PedidoDeteccion): void {
  window.dispatchEvent(new CustomEvent<PedidoDeteccion>(VER_DETECCION, { detail: p }));
}
