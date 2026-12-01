/* La captura del visor 3D para un informe, como el PDF completo la manda:
   la lesión encuadrada (no la vista que hubiera) y la cámara de vuelta donde
   la tenía el profesional. Es la misma pieza para el informe completo y el
   corto: base64 sin el prefijo `data:`, o null si no se pudo (la captura es
   un extra, nunca tumba el informe). */
import { captureFramed } from "../../vtk/captureRenderWindow";
import { diaYHora } from "../../lib/fecha";
import type { SceneFramer } from "../../vtk/captureRenderWindow";

/** Lo que el informe corto lleva del navegador: la captura y las dos horas. Las
 *  horas se formatean aquí, con la misma función que la etiqueta, la cabecera y
 *  la lista de urgencias, porque el servidor no conoce la zona de quien mira. */
export async function extrasInformeCorto(p: {
  captureViewport: (() => Promise<string | null>) | null;
  sceneFramer: SceneFramer | null;
  urgenciaAbiertaEn: string | null;
}): Promise<{ screenshotB64: string | null; horaAbierta: string | null; horaGenerada: string | null }> {
  return {
    screenshotB64: await capturaVisorB64(p.captureViewport, p.sceneFramer),
    horaAbierta: diaYHora(p.urgenciaAbiertaEn),
    horaGenerada: diaYHora(new Date().toISOString()),
  };
}

export async function capturaVisorB64(
  captureViewport: (() => Promise<string | null>) | null,
  sceneFramer: SceneFramer | null,
): Promise<string | null> {
  if (!captureViewport) return null;
  try {
    const dataUrl = await captureFramed(captureViewport, sceneFramer);
    if (dataUrl && dataUrl.startsWith("data:image")) return dataUrl.split(",")[1] ?? null;
  } catch { /* la captura es opcional */ }
  return null;
}
