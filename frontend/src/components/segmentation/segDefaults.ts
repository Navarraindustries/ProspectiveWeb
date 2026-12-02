/* Valores por defecto de la segmentación, en un solo sitio: los usa el panel
   de Segmentación como estado inicial y la vía rápida para lanzarla sola. */

import type { SegmentRequest, SuggestedBand } from "../../api/types";

/* Fallback si aún no hay volumen para calcular la banda adaptativa. */
export const SEG_LOWER_DEFAULT = 150;
export const SEG_UPPER_DEFAULT = 500;

export const SEG_SMOOTHING_DEFAULT = 3;
export const SEG_CLEANUP_DEFAULT = 7;   // level 7 → top-N isolation, mesh limpia
export const SEG_RECLAIM_MM_DEFAULT = 3;

/** La petición de segmentación con los valores por defecto del panel. */
export function segmentRequestPorDefecto(
  sessionId: string,
  seriesId: string,
  banda: SuggestedBand | null,
): SegmentRequest {
  return {
    session_id: sessionId,
    series_id: seriesId,
    lower: Math.round(banda?.lower ?? SEG_LOWER_DEFAULT),
    upper: Math.round(banda?.upper ?? SEG_UPPER_DEFAULT),
    smoothing: SEG_SMOOTHING_DEFAULT,
    cleanup: SEG_CLEANUP_DEFAULT,
    method: "tubular",
    reclaim_mm: SEG_RECLAIM_MM_DEFAULT,
    half_resolution: false,
    main_tree_only: true,
  };
}
