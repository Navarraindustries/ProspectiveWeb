/* Descartar una urgencia con su pantalla abierta: el store no se queda con una
   sesión que el servidor cerró. */
import { describe, expect, it, vi } from "vitest";
import { alDescartarUrgencia } from "./descartada";

const store = (extra: Partial<{ urgencia: boolean; sessionId: string | null }> = {}) =>
  ({ urgencia: true, sessionId: "viva-1", reset: vi.fn(), ...extra });

describe("alDescartarUrgencia", () => {
  it("la descartada es la abierta en el store: reset", () => {
    const p = store({ sessionId: "u-1" });
    alDescartarUrgencia(p, "u-1");
    expect(p.reset).toHaveBeenCalledTimes(1);
  });
  it("la abierta está entre las vivas que el servidor cerró: reset", () => {
    const p = store();
    alDescartarUrgencia(p, "u-1", ["otra", "viva-1"]);
    expect(p.reset).toHaveBeenCalledTimes(1);
  });
  it("otra urgencia abierta que no se cerró: el store no se toca", () => {
    const p = store();
    alDescartarUrgencia(p, "u-1", ["otra"]);
    alDescartarUrgencia(p, "u-1");
    expect(p.reset).not.toHaveBeenCalled();
  });
  it("sin urgencia abierta no toca nada", () => {
    const p = store({ urgencia: false });
    alDescartarUrgencia(p, "viva-1", ["viva-1"]);
    const q = store({ sessionId: null });
    alDescartarUrgencia(q, "u-1");
    expect(p.reset).not.toHaveBeenCalled();
    expect(q.reset).not.toHaveBeenCalled();
  });
});
