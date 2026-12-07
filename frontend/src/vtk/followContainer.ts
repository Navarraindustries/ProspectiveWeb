/* La ventana de vtk.js a pantalla completa solo escucha `window.resize`.
   Cuando lo que cambia es el RECUADRO —ocultar o mostrar los cortes con
   «CORTES», abrir un panel— el lienzo se quedaba con el tamaño anterior:
   la escena ocupaba media altura, en blanco, y dejaba de responder hasta
   cambiar de paso. Los cortes 2D ya vigilaban su recuadro; esto hace lo mismo
   para la escena 3D y el volumen. */

export interface Resizable {
  resize(): void;
  getRenderWindow(): { render(): void };
}

/** Redimensiona y repinta `fsrw` cada vez que cambia el tamaño de `container`.
 *  Devuelve la función que deja de vigilarlo.
 *
 *  `alCambiar` recibe el tamaño nuevo justo antes: lo que dependa de la
 *  proporción de la celda (el ángulo de la vista por el tubo) se corrige ahí y
 *  sale ya bien en ese mismo repintado. */
export function followContainer(
  container: HTMLElement, fsrw: Resizable, alCambiar?: (r: { width: number; height: number }) => void,
): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  let frame = 0;
  const ro = new ResizeObserver(() => {
    // Un cambio de recuadro dispara varias notificaciones seguidas: basta con
    // la última, en el siguiente cuadro.
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      // Con el recuadro a 0 (mientras la escena se reconstruye, o plegado)
      // no se toca nada: vtk.js calcula el aspecto como 0/0 y el siguiente
      // resetCamera deja la cámara en NaN — pantalla negra y «AZ NaN°» al
      // desplegar el stent. Cuando vuelva a tener tamaño llegará otro aviso.
      const r = container.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return;
      try {
        alCambiar?.(r);
        fsrw.resize();
        fsrw.getRenderWindow().render();
      } catch { /* la ventana ya se borró */ }
    });
  });
  ro.observe(container);
  return () => { cancelAnimationFrame(frame); ro.disconnect(); };
}

/** Tamaño del lienzo en píxeles reales: el del recuadro por la densidad de la
 *  pantalla y, con `anchoMinimo`, al menos ese ancho. El vídeo del caso dibuja
 *  así a 1920 aunque su caja mida menos en pantalla, y el grabador copia
 *  píxeles nativos en vez de estirarlos. */
export function pixelesDelLienzo(w: number, h: number, dpr: number, anchoMinimo?: number | null): { w: number; h: number } {
  const k = Math.max(dpr || 1, anchoMinimo ? anchoMinimo / Math.max(w, 1) : 0);
  // Un pelo por encima: 558 · (1920/992) da 1079,99… en coma flotante.
  return { w: Math.floor(w * k + 1e-6), h: Math.floor(h * k + 1e-6) };
}
