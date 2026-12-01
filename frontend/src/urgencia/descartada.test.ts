/* Descartar una urgencia con su pantalla abierta: el store no se queda con una
   sesión que el servidor borró. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ reopenSession: vi.fn() }));
vi.mock("../api/client", () => ({
  api,
  ApiError: class ApiError extends Error {
    status: number;
    constructor(status: number, detail: string) { super(detail); this.status = status; }
  },
}));

import { ApiError } from "../api/client";
import { alDescartarUrgencia } from "./descartada";

const store = (extra: Partial<{ urgencia: boolean; sessionId: string | null }> = {}) =>
  ({ urgencia: true, sessionId: "viva-1", reset: vi.fn(), ...extra });

beforeEach(() => { api.reopenSession.mockReset(); });

describe("alDescartarUrgencia", () => {
  it("la descartada es la abierta en el store: reset", async () => {
    const p = store({ sessionId: "u-1" });
    await alDescartarUrgencia(p, "u-1");
    expect(p.reset).toHaveBeenCalledTimes(1);
    expect(api.reopenSession).not.toHaveBeenCalled();
  });
  it("sin urgencia abierta no toca nada", async () => {
    const p = store({ urgencia: false });
    await alDescartarUrgencia(p, "viva-1");
    expect(p.reset).not.toHaveBeenCalled();
    const q = store({ sessionId: null });
    await alDescartarUrgencia(q, "u-1");
    expect(q.reset).not.toHaveBeenCalled();
  });
  it("otra urgencia abierta, ya borrada con su origen (404): reset", async () => {
    api.reopenSession.mockRejectedValue(new ApiError(404, "ya no está"));
    const p = store();
    await alDescartarUrgencia(p, "u-1");
    expect(p.reset).toHaveBeenCalledTimes(1);
  });
  it("otra urgencia abierta que sigue viva: el store no se toca", async () => {
    api.reopenSession.mockResolvedValue({});
    const p = store();
    await alDescartarUrgencia(p, "u-1");
    expect(p.reset).not.toHaveBeenCalled();
  });
  it("si no se puede saber (fallo de red), el store no se toca", async () => {
    api.reopenSession.mockRejectedValue(new Error("red"));
    const p = store();
    await alDescartarUrgencia(p, "u-1");
    expect(p.reset).not.toHaveBeenCalled();
  });
});
