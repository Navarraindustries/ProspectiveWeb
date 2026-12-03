/* «Reanudar» y el puerto tubular: el plan guardado vuelve al store como lo que
   el panel edita, junto con el último cálculo del servidor. */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PortState, SessionRestoreResult } from "./api/types";

const api = {
  detect: vi.fn(), morphometry: vi.fn(), clipField: vi.fn(), getAnnotations: vi.fn(),
};
class ApiError extends Error {
  status: number;
  constructor(status: number, detail: string) { super(detail); this.status = status; }
}
vi.mock("./api/client", () => ({ api, ApiError }));

const { PlanningProvider, usePlanning } = await import("./store/planning");
const { rehydrateSession } = await import("./resume");

const estado: PortState = {
  plan: {
    a: { x: 1, y: 2, z: 3 }, b: { x: 4, y: 5, z: 6 }, dock_distance_mm: 18,
    dock_source: "hueso", inner_diameter_mm: 14, wall_mm: 1.5,
  },
  revision: 3, result: null, stale: true, dock_note: "",
};

function restaurada(port: PortState | null | undefined): SessionRestoreResult {
  return {
    session_id: "s-1", current_step: 1, label: "s", has_segmentation: false, has_detection: false,
    has_morphometry: false, has_plan: false, restored_at: "2026-12-02T10:00:00Z", mesh_url: "",
    n_vertices: 0, n_faces: 0, modality: "CT", patient_id: 1, study_id: null, study_label: "",
    imaging_study_id: null, series: null, centerline_mesh_url: "", centerline_arc_mm: 0, port,
  } as unknown as SessionRestoreResult;
}

beforeEach(() => { vi.clearAllMocks(); api.getAnnotations.mockResolvedValue([]); });

const montar = () => renderHook(() => usePlanning(), { wrapper: PlanningProvider });

describe("Reanudar con un puerto tubular guardado", () => {
  it("deja el puerto y su estado en el store", async () => {
    const { result } = montar();
    await act(async () => { await rehydrateSession(result.current, restaurada(estado)); });
    expect(result.current.puerto).toEqual({
      a: [1, 2, 3], b: [4, 5, 6], distanciaAcopleMm: 18, origenAcople: "hueso",
      diametroInteriorMm: 14, paredMm: 1.5,
      // Un plan guardado antes de que hubiera modelos: el genérico, sin girar.
      modeloId: null, giroGrados: 0,
    });
    expect(result.current.puertoEstado).toEqual(estado);
  });

  it("con un modelo y su giro en el plan, vuelven también: el visor pinta la pieza sin abrir el panel", async () => {
    const { result } = montar();
    const conModelo = { ...estado, plan: { ...estado.plan!, model_id: "tubo-70", roll_deg: 135 } };
    await act(async () => { await rehydrateSession(result.current, restaurada(conModelo)); });
    expect(result.current.puerto).toMatchObject({ modeloId: "tubo-70", giroGrados: 135 });
  });

  it("sin plan guardado no toca el puerto", async () => {
    const { result } = montar();
    await act(async () => { await rehydrateSession(result.current, restaurada({ ...estado, plan: null, stale: false })); });
    expect(result.current.puerto.a).toBeNull();
    expect(result.current.puertoEstado).toBeNull();
    await act(async () => { await rehydrateSession(result.current, restaurada(null)); });
    expect(result.current.puertoEstado).toBeNull();
  });
});
