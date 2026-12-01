/* La captura del visor 3D para un informe, como el PDF completo la manda:
   la lesión encuadrada (no la vista que hubiera) y la cámara de vuelta donde
   la tenía el profesional. Es la misma pieza para el informe completo y el
   corto: base64 sin el prefijo `data:`, o null si no se pudo (la captura es
   un extra, nunca tumba el informe). */
import { captureFramed } from "../../vtk/captureRenderWindow";
import type { SceneFramer } from "../../vtk/captureRenderWindow";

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
