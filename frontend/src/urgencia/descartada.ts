/* Descartar una urgencia desde la lista de «Urgencias sin asignar»: si es la
   que está abierta en el store, el store no puede seguir apuntando a una
   sesión que el servidor acaba de borrar con ella. */
import { api, ApiError } from "../api/client";
import type { usePlanning } from "../store/planning";

type Planning = Pick<ReturnType<typeof usePlanning>, "urgencia" | "sessionId" | "reset">;

export async function alDescartarUrgencia(planning: Planning, descartada: string): Promise<void> {
  const viva = planning.sessionId;
  if (!planning.urgencia || !viva) return;
  // La guardada que tomó el id de la viva al guardar encima.
  if (viva === descartada) { planning.reset(); return; }
  // Una reanudada y sin guardar encima tiene otro id: el servidor la borró con
  // su origen si era de quien descarta. Si ya no está, el store se limpia; si
  // sigue (o no se sabe), se deja como está.
  try {
    await api.reopenSession(viva, 0);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) planning.reset();
  }
}
