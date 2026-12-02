/* Panel «Puerto tubular»: marca A y B, guarda con espera, y enseña solo lo que
   el servidor midió. El servidor se simula; la espera de 400 ms, con reloj falso. */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PortPlanRequest, PortResultOut, PortState } from "../../api/types";
import type { PuertoLocal } from "../../vtk/puerto";

const { api, ApiError } = vi.hoisted(() => {
  class ApiError extends Error {
    status: number;
    constructor(status: number, detail: string) { super(detail); this.status = status; }
  }
  return {
    ApiError,
    api: {
      getPort: vi.fn(), savePort: vi.fn(), clearPort: vi.fn(),
      portSheetUrl: (id: string) => `/api/port/${id}/ficha`,
    },
  };
});
vi.mock("../../api/client", () => ({ api, ApiError }));

import { PlanningProvider, usePlanning } from "../../store/planning";
import { PortPanel } from "./PortPanel";

const PLAN: PortPlanRequest = {
  a: { x: 1, y: 2, z: 3 }, b: { x: 1, y: 2, z: 45 }, dock_distance_mm: 18, dock_source: "hueso",
  inner_diameter_mm: 13.5, wall_mm: 1,
};
const resultado = (extra: Partial<PortResultOut> = {}): PortResultOut => ({
  depth_mm: 42, dock_to_mouth_mm: 60, outer_diameter_mm: 15.5, axis: { x: 0, y: 0, z: 1 }, c: null,
  vessels_evaluated: true, vessels_reason: "", min_clearance_mm: 2.3, clearance_point: null,
  clearance_depth_mm: 31, clearance_state: "separacion", mesh_resolution_mm: 0.8, crossed: [
    { depth_mm: 27, calibre_mm: 1.2, vertices: 40 },
  ], voxel_mm: [0.45, 0.45, 0.45], computed_at: "2026-12-02T10:00:00Z", ...extra,
});
const estado = (extra: Partial<PortState> = {}, plan: PortPlanRequest | null = PLAN): PortState => ({
  plan, revision: 1, result: resultado(), stale: false, dock_note: "", ...extra,
});

const conAB: PuertoLocal = {
  a: [1, 2, 3], b: [1, 2, 45], distanciaAcopleMm: null, origenAcople: "hueso", diametroInteriorMm: 12, paredMm: 1,
};

let visto: ReturnType<typeof usePlanning> | null = null;
function montar(inicial?: Partial<PuertoLocal>, malla = true) {
  function Semilla({ children }: { children: ReactNode }) {
    const p = usePlanning();
    useEffect(() => { visto = p; });
    useEffect(() => {
      p.setSession("s1");
      if (inicial) p.setPuerto({ ...conAB, ...inicial });
      if (malla) p.setSegmentation({ mesh_url: "/m.vtp" } as never);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return <>{children}</>;
  }
  return render(<PlanningProvider><Semilla><PortPanel /></Semilla></PlanningProvider>);
}
const pasar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const escribir = (nombre: string, valor: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: nombre }), { target: { value: valor } });

beforeEach(() => {
  vi.useFakeTimers();
  visto = null;
  api.getPort.mockReset(); api.savePort.mockReset(); api.clearPort.mockReset();
  api.getPort.mockResolvedValue({ plan: null, revision: 0, result: null, stale: false, dock_note: "" });
});
afterEach(() => { vi.useRealTimers(); });

describe("PortPanel", () => {
  it("sin puntos: los botones de marcar existen y no hay cifras ni llamadas", async () => {
    montar(undefined);
    await pasar(500);
    expect(screen.getByRole("button", { name: "Marcar entrada A" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Marcar boca B" })).toBeInTheDocument();
    expect(screen.queryByText("Profundidad (A→B)")).toBeNull();
    expect(api.savePort).not.toHaveBeenCalled();
    expect(screen.getByText(/genérico · provisional/)).toBeInTheDocument();
  });

  it("marcar arma el modo y repite la instrucción en el panel", async () => {
    montar(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Marcar entrada A" }));
    expect(visto?.pickMode).toBe("port_a");
    expect(screen.getByText("Haz clic en un corte: entrada del puerto (A)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Marcar entrada A" }));
    expect(visto?.pickMode).toBeNull();
  });

  it("con A y B guarda tras 400 ms y enseña las cifras; el origen hueso manda la distancia nula y copia la propuesta", async () => {
    api.savePort.mockResolvedValue(estado());
    montar({ diametroInteriorMm: 13.5 });
    await pasar(399);
    expect(api.savePort).not.toHaveBeenCalled();
    await pasar(1);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    const [sid, req] = api.savePort.mock.calls[0];
    expect(sid).toBe("s1");
    expect(req).toMatchObject({ dock_distance_mm: null, dock_source: "hueso", inner_diameter_mm: 13.5, wall_mm: 1 });
    expect(screen.getByText("42,0 mm")).toBeInTheDocument();
    expect(screen.getByText("60,0 mm")).toBeInTheDocument();
    expect(screen.getByText(/15,5 mm/)).toBeInTheDocument();
    expect(screen.getByText(/2,3 mm · a 31,0 mm de profundidad/)).toBeInTheDocument();
    expect(visto?.puerto.distanciaAcopleMm).toBe(18);
    expect(visto?.puertoEstado?.revision).toBe(1);
  });

  it("acepta la coma decimal: escribir «13,5» guarda 13.5", async () => {
    api.savePort.mockResolvedValue(estado());
    montar({});
    await pasar(400);
    api.savePort.mockClear();
    escribir("Diámetro interior (mm)", "13,5");
    await pasar(400);
    expect(api.savePort.mock.calls[0][1].inner_diameter_mm).toBe(13.5);
  });

  it("escribir la distancia a mano pone el origen en manual y la envía", async () => {
    api.savePort.mockResolvedValue(estado({}, { ...PLAN, dock_source: "manual", dock_distance_mm: 20 }));
    montar({});
    await pasar(400);
    api.savePort.mockClear();
    escribir("Distancia del acople (mm)", "25");
    expect(visto?.puerto.origenAcople).toBe("manual");
    await pasar(400);
    expect(api.savePort.mock.calls[0][1]).toMatchObject({ dock_distance_mm: 25, dock_source: "manual" });
  });

  it("«Proponer desde el hueso» vuelve al origen hueso y guarda aunque ya lo fuera", async () => {
    api.savePort.mockResolvedValue(estado());
    montar({ origenAcople: "manual", distanciaAcopleMm: 20 });
    await pasar(400);
    api.savePort.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Proponer desde el hueso" }));
    expect(visto?.puerto.origenAcople).toBe("hueso");
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(api.savePort.mock.calls[0][1]).toMatchObject({ dock_distance_mm: null, dock_source: "hueso" });
    fireEvent.click(screen.getByRole("button", { name: "Proponer desde el hueso" }));
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(2);
  });

  it("fuera de orden: la respuesta tardía del primer guardado no pisa la del segundo", async () => {
    let primera!: (e: PortState) => void;
    api.savePort
      .mockImplementationOnce(() => new Promise((res) => { primera = res; }))
      .mockResolvedValueOnce(estado({ result: resultado({ depth_mm: 50 }) }));
    montar({});
    await pasar(400);
    escribir("Pared (mm)", "1,5");
    await pasar(400);
    expect(screen.getByText("50,0 mm")).toBeInTheDocument();
    await act(async () => { primera(estado({ result: resultado({ depth_mm: 42 }) })); });
    expect(screen.getByText("50,0 mm")).toBeInTheDocument();
    expect(screen.queryByText("42,0 mm")).toBeNull();
    expect(api.savePort.mock.calls[0][2].aborted).toBe(true);
  });

  it("resultado viejo: tras cambiar un valor se lee «calculando…» y no la cifra anterior", async () => {
    api.savePort.mockResolvedValue(estado());
    montar({});
    await pasar(400);
    expect(screen.getByText("42,0 mm")).toBeInTheDocument();
    api.savePort.mockImplementation(() => new Promise(() => {}));
    escribir("Diámetro interior (mm)", "14");
    expect(screen.queryByText("42,0 mm")).toBeNull();
    expect(screen.getByText("calculando…")).toBeInTheDocument();
    await pasar(400);
    expect(screen.queryByText("42,0 mm")).toBeNull();
    expect(screen.getByText("calculando…")).toBeInTheDocument();
  });

  it("campo vacío o no numérico: se marca y no se guarda", async () => {
    api.savePort.mockResolvedValue(estado());
    montar({});
    await pasar(400);
    api.savePort.mockClear();
    escribir("Pared (mm)", "");
    await pasar(500);
    expect(api.savePort).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Pared (mm)" })).toHaveAttribute("aria-invalid", "true");
    escribir("Pared (mm)", "abc");
    await pasar(500);
    expect(api.savePort).not.toHaveBeenCalled();
    escribir("Pared (mm)", "1,2");
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "Pared (mm)" })).not.toHaveAttribute("aria-invalid", "true");
  });

  it("422: enseña el mensaje del servidor y ninguna cifra", async () => {
    api.savePort.mockRejectedValue(new ApiError(422, "El diámetro interior debe estar entre 5 y 30 mm"));
    montar({ diametroInteriorMm: 40 });
    await pasar(400);
    expect(screen.getByRole("alert")).toHaveTextContent("El diámetro interior debe estar entre 5 y 30 mm");
    expect(screen.queryByText("calculando…")).toBeNull();
    expect(screen.queryByText("42,0 mm")).toBeNull();
  });

  it("sin evaluar los vasos: se lee la razón y no hay veredicto", async () => {
    api.savePort.mockResolvedValue(estado({
      result: resultado({
        vessels_evaluated: false, vessels_reason: "Sin segmentación de vasos para medir la separación",
        min_clearance_mm: null, clearance_depth_mm: null, crossed: [], clearance_state: "sin_evaluar",
      }),
    }));
    montar({});
    await pasar(400);
    expect(screen.getByText("Sin segmentación de vasos para medir la separación")).toBeInTheDocument();
    const texto = document.body.textContent ?? "";
    expect(texto).not.toMatch(/viable|revisar/i);
    expect(texto.replace("No indica que el corredor sea seguro.", "")).not.toMatch(/seguro/i);
    expect(texto).toContain("Distancias estimadas sobre imagen previa a la cirugía.");
    expect(texto).toContain("El cerebro se desplaza al abrir.");
  });

  it("sin malla lo dice en una línea", async () => {
    montar(undefined, false);
    expect(screen.getByText("Sin segmentación de vasos: el puerto se ve solo en los cortes y no se mide la distancia a los vasos")).toBeInTheDocument();
  });

  it("«Quitar» pide confirmación y llama a clearPort; luego el puerto queda vacío", async () => {
    api.savePort.mockResolvedValue(estado());
    api.clearPort.mockResolvedValue({ plan: null, revision: 2, result: null, stale: false, dock_note: "" });
    montar({});
    await pasar(400);
    fireEvent.click(screen.getByRole("button", { name: "Quitar" }));
    expect(api.clearPort).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Quitar puerto" }));
    await pasar(0);
    expect(api.clearPort).toHaveBeenCalledWith("s1");
    expect(visto?.puerto.a).toBeNull();
    expect(visto?.puertoEstado).toBeNull();
  });

  it("«Ficha PDF» abre la ficha de la sesión", async () => {
    api.savePort.mockResolvedValue(estado());
    const abrir = vi.spyOn(window, "open").mockReturnValue(null);
    montar({});
    await pasar(400);
    fireEvent.click(screen.getByRole("button", { name: "Ficha PDF" }));
    expect(abrir).toHaveBeenCalledWith("/api/port/s1/ficha", "_blank", "noopener");
    abrir.mockRestore();
  });

  it("al montar con un plan sin resultado (malla cambiada) vuelve a guardar para recalcular", async () => {
    api.getPort.mockResolvedValue(estado({ result: null, stale: true }));
    api.savePort.mockResolvedValue(estado());
    montar(undefined);
    await pasar(0);
    expect(visto?.puerto.a).toEqual([1, 2, 3]);
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(screen.getByText("42,0 mm")).toBeInTheDocument();
  });
});
