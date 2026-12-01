/* La cadena de la vía rápida: subir, guardar, segmentar y detectar. */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const llamadas: string[] = [];
const planning = vi.hoisted(() => ({
  epoca: 0,
  setSession: vi.fn(), clearAnnotations: vi.fn(), setAnnotationsLoadState: vi.fn(),
  setSeries: vi.fn(), setSeriesList: vi.fn(), setSegmentation: vi.fn(),
  setCandidates: vi.fn(), setRejectedCandidates: vi.fn(), setSelectedCandidate: vi.fn(),
  resetDownstream: vi.fn(), setImagingStudyId: vi.fn(), setSegmentando: vi.fn(),
  epocaActual: () => planning.epoca,
}));
vi.mock("../store/planning", () => ({ usePlanning: () => planning }));

const api = vi.hoisted(() => ({
  upload: vi.fn(), saveSession: vi.fn(), suggestedBand: vi.fn(), segment: vi.fn(), detect: vi.fn(),
}));
vi.mock("../api/client", () => ({
  api,
  ApiError: class ApiError extends Error {
    status: number; fromServer = true;
    constructor(status: number, detail: string) { super(detail); this.status = status; }
  },
}));

import { ApiError } from "../api/client";
import { useUrgencia } from "./useUrgencia";

const serie = { series_id: "se1" };
const cand = { id: "c1" };

beforeEach(() => {
  vi.useFakeTimers();
  llamadas.length = 0;
  planning.epoca = 0;
  api.upload.mockImplementation(async () => { llamadas.push("upload"); return { session_id: "s1", series: [serie], total_files: 1 }; });
  api.saveSession.mockImplementation(async () => { llamadas.push("saveSession"); return {}; });
  api.suggestedBand.mockImplementation(async () => { llamadas.push("suggestedBand"); return { lower: 100, upper: 400 }; });
  api.segment.mockImplementation(async () => { llamadas.push("segment"); return { mesh: 1 }; });
  api.detect.mockImplementation(async () => { llamadas.push("detect"); return { found: true, candidates: [cand], rejected: [] }; });
});
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

const f = [new File(["x"], "a.dcm")];

describe("useUrgencia", () => {
  it("encadena en orden y acaba en «listo»", async () => {
    const { result } = renderHook(() => useUrgencia());
    await act(async () => { await result.current.empezar(f); });
    expect(llamadas).toEqual(["upload", "saveSession", "suggestedBand", "segment", "detect"]);
    expect(api.saveSession).toHaveBeenCalledWith({ session_id: "s1", urgencia: true, current_step: 0 });
    expect(planning.setSelectedCandidate).toHaveBeenCalledWith(0);
    expect(result.current.paso).toBe("listo");
  });

  it("con 409 pasa por «en_cola», reintenta cada 5 s y nunca da error", async () => {
    let n = 0;
    api.segment.mockImplementation(async () => {
      n++;
      if (n <= 2) throw new ApiError(409, "Ya hay una segmentación tubular en curso; espera a que termine");
      return { mesh: 1 };
    });
    const { result } = renderHook(() => useUrgencia());
    let p!: Promise<void>;
    await act(async () => { p = result.current.empezar(f); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.paso).toBe("en_cola");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(result.current.paso).toBe("en_cola");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); await p; });
    expect(n).toBe(3);
    expect(result.current.paso).toBe("listo");
    expect(result.current.error).toBeNull();
  });

  it("sin candidatos ni descartados: «sin_candidatos»", async () => {
    api.detect.mockResolvedValue({ found: false, candidates: [], rejected: [] });
    const { result } = renderHook(() => useUrgencia());
    await act(async () => { await result.current.empezar(f); });
    expect(result.current.paso).toBe("sin_candidatos");
  });

  it("si falla la detección: «error» con mensaje", async () => {
    api.detect.mockRejectedValue(new ApiError(500, "La detección ha fallado"));
    const { result } = renderHook(() => useUrgencia());
    await act(async () => { await result.current.empezar(f); });
    expect(result.current.paso).toBe("error");
    expect(result.current.error).toBe("La detección ha fallado");
  });

  it("si cambia la sesión, descarta la respuesta", async () => {
    api.segment.mockImplementation(async () => { planning.epoca++; return { mesh: 1 }; });
    const { result } = renderHook(() => useUrgencia());
    await act(async () => { await result.current.empezar(f); });
    expect(planning.setSegmentation).not.toHaveBeenCalledWith({ mesh: 1 });
    expect(api.detect).not.toHaveBeenCalled();
  });

  it("al desmontar durante «en_cola» no vuelve a segmentar", async () => {
    api.segment.mockRejectedValue(new ApiError(409, "Ya hay una segmentación tubular en curso; espera a que termine"));
    const { result, unmount } = renderHook(() => useUrgencia());
    await act(async () => { void result.current.empezar(f); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.paso).toBe("en_cola");
    expect(api.segment).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(api.segment).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
