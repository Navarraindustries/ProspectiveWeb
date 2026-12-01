/* Descartar una urgencia desde la lista de «Urgencias sin asignar»: si la sesión
   abierta en el store es la descartada o una de las que el servidor cerró con
   ella (`vivas_cerradas`), el store no puede seguir apuntando a una sesión que
   ya no existe. */
import type { usePlanning } from "../store/planning";

type Planning = Pick<ReturnType<typeof usePlanning>, "urgencia" | "sessionId" | "reset">;

export function alDescartarUrgencia(planning: Planning, descartada: string, vivasCerradas: string[] = []): void {
  const abierta = planning.sessionId;
  if (!planning.urgencia || !abierta) return;
  if (abierta === descartada || vivasCerradas.includes(abierta)) planning.reset();
}
