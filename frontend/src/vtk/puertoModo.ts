/* Modos de marcado del puerto tubular: A y B se marcan con un clic en un corte,
   no sobre la malla 3D. Puro: lo usan el visor y lo prueba vitest. */
import type { PickMode } from "../store/planning";
import type { Vec3 } from "./geometry";
import type { PuertoLocal } from "./puerto";

export function esModoDePuerto(m: PickMode): boolean {
  return m === "port_a" || m === "port_b";
}

/** ¿El modo se marca con un clic sobre la malla 3D? Todos menos los del puerto y
 *  la región, que solo se marcan en un corte. Dentro de la vista por el tubo la
 *  cámara no se toca y ese clic no llega a la malla: no conviven (ver el store). */
export function marcaEnLaMalla(m: PickMode): boolean {
  return m !== null && !esModoDePuerto(m) && m !== "anot_region";
}

/** A pasa a B solo si B aún no existe: con B ya marcado, recolocar A no obliga a repetirlo. */
export function alMarcarPuerto(
  m: "port_a" | "port_b", p: Vec3, puerto: PuertoLocal,
): { puerto: PuertoLocal; siguiente: PickMode } {
  if (m === "port_a") {
    return { puerto: { ...puerto, a: p }, siguiente: puerto.b ? null : "port_b" };
  }
  return { puerto: { ...puerto, b: p }, siguiente: null };
}

export function textoDeMarcado(m: PickMode): string | null {
  if (m === "port_a") return "Haz clic en un corte: entrada del puerto (A)";
  if (m === "port_b") return "Haz clic en un corte: boca del puerto (B)";
  return null;
}
