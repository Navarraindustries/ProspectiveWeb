/* Marcar un punto como la lesión desde fuera de «¿Cuál es la lesión?».

   Un sitio que solo señala la IA se marca con un clic en su tarjeta, y es lo
   mismo que un punto marcado a mano: se confirma a nombre de quien mira y entra
   en la lista como candidato. Quien sabe hacerlo es LesionConfirm, que registra
   aquí su camino mientras está a la vista (como `candidateGuard`). */
import type { Vec3 } from "../../store/planning";

let marcar: ((p: Vec3) => void) | null = null;

/** LesionConfirm presta su «confirmar el punto marcado» mientras está montado. */
export function registerLesionMarker(fn: ((p: Vec3) => void) | null): void {
  marcar = fn;
}

/** Marca el punto como la lesión; con algo medido se pregunta antes. `false` si nadie lo atiende. */
export function requestLesion(p: Vec3): boolean {
  if (!marcar) return false;
  marcar(p);
  return true;
}
