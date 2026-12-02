/* La cadena de la vía rápida: subir, guardar, segmentar y detectar. */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const llamadas: string[] = [];
const planning = vi.hoisted(() => ({
  epoca: 0,
  sessionId: null as string | null,
  series: null as unknown,
  segmentation: null as unknown,
  urgenciaAbiertaEn: null as string | null,
  urgenciaRef: null as string | null,
  // Como el store de verdad: la hora queda en él y vuelve en el render siguiente.
  marcarUrgencia: vi.fn((en: string | null) => { planning.urgenciaAbiertaEn = en; }),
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
import { ESPERA_GUARDADO_MS, etiquetaUrgencia, useUrgencia } from "./useUrgencia";

const serie = { series_id: "se1" };
/** Cuándo se suelta el estudio en los tests que miran la hora de apertura. */
const SOLTADO = "2026-12-01T22:49:00.000Z";
const cand = { id: "c1" };

beforeEach(() => {
  vi.useFakeTimers();
  llamadas.length = 0;
  planning.epoca = 0;
  planning.sessionId = null; planning.series = null; planning.segmentation = null;
  planning.urgenciaAbiertaEn = null; planning.urgenciaRef = null;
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
    vi.setSystemTime(new Date(SOLTADO));
    const { result } = renderHook(() => useUrgencia());
    await act(async () => { await result.current.empezar(f); });
    // Guarda al subir, con la malla y con los candidatos: reabrirla no vuelve a la subida.
    expect(llamadas).toEqual(["upload", "saveSession", "suggestedBand", "segment", "saveSession", "detect", "saveSession"]);
    const comun = { session_id: "s1", urgencia: true, label: etiquetaUrgencia(SOLTADO), urgencia_abierta_en: SOLTADO };
    expect(api.saveSession.mock.calls.map((c) => c[0])).toEqual([
      { ...comun, current_step: 0 },
      { ...comun, current_step: 1 },
      { ...comun, current_step: 2 },
    ]);
    expect(planning.setSelectedCandidate).toHaveBeenCalledWith(0);
    expect(result.current.paso).toBe("listo");
  });

  it("la urgencia se abre al soltar el estudio: esa hora se apunta en el store y viaja en los guardados", async () => {
    vi.setSystemTime(new Date(SOLTADO));
    const { result } = renderHook(() => useUrgencia());
    expect(planning.marcarUrgencia).not.toHaveBeenCalled();
    await act(async () => { await result.current.empezar(f); });
    expect(planning.marcarUrgencia).toHaveBeenCalledTimes(1);
    expect(planning.marcarUrgencia).toHaveBeenCalledWith(SOLTADO, null);
    expect(api.saveSession.mock.calls.map((c) => c[0].urgencia_abierta_en)).toEqual(Array(3).fill(SOLTADO));
  });

  it("un segundo intento, tras fallar la subida, conserva la hora del primero", async () => {
    vi.setSystemTime(new Date(SOLTADO));
    api.upload.mockRejectedValueOnce(new Error("sin red"));
    const { result } = renderHook(() => useUrgencia());
    await act(async () => { await result.current.empezar(f); });
    expect(result.current.paso).toBe("error");
    vi.setSystemTime(new Date(Date.parse(SOLTADO) + 5 * 60_000));
    await act(async () => { await result.current.empezar(f); });
    expect(planning.marcarUrgencia).toHaveBeenCalledTimes(1);
    expect(api.saveSession.mock.calls.map((c) => c[0].urgencia_abierta_en)).toEqual(Array(3).fill(SOLTADO));
  });

  it("otra urgencia en la misma pantalla (store reiniciado) no hereda la hora de la anterior", async () => {
    vi.setSystemTime(new Date(SOLTADO));
    const { result, rerender } = renderHook(() => useUrgencia());
    await act(async () => { await result.current.empezar(f); });
    // «Urgencia» de la paleta con la pantalla ya abierta: reset y marca sin hora.
    planning.urgenciaAbiertaEn = null;
    rerender();
    api.saveSession.mockClear();
    const despues = new Date(Date.parse(SOLTADO) + 60 * 60_000).toISOString();
    vi.setSystemTime(new Date(despues));
    await act(async () => { await result.current.empezar(f); });
    expect(planning.marcarUrgencia).toHaveBeenLastCalledWith(despues, null);
    expect(api.saveSession.mock.calls.map((c) => c[0].urgencia_abierta_en)).toEqual(Array(3).fill(despues));
  });

  it("una urgencia que ya tiene hora (reabierta) no la cambia al volver a subir", async () => {
    planning.urgenciaAbiertaEn = "2026-11-30T22:48:00.000Z";
    const { result } = renderHook(() => useUrgencia());
    await act(async () => { await result.current.empezar(f); });
    expect(planning.marcarUrgencia).not.toHaveBeenCalled();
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

  it("sin candidatos ni descartados: «sin_candidatos», guardada con la malla (paso 1)", async () => {
    api.detect.mockResolvedValue({ found: false, candidates: [], rejected: [] });
    const { result } = renderHook(() => useUrgencia());
    await act(async () => { await result.current.empezar(f); });
    expect(result.current.paso).toBe("sin_candidatos");
    expect(api.saveSession.mock.calls.map((c) => c[0].current_step)).toEqual([0, 1]);
  });

  it("con la hora de apertura en el store, la etiqueta «Urgencia dd/mm hh:mm»", async () => {
    planning.urgenciaAbiertaEn = "2026-11-30T13:05:00";
    const { result } = renderHook(() => useUrgencia());
    await act(async () => { await result.current.empezar(f); });
    const etiqueta = api.saveSession.mock.calls[0]![0].label as string;
    expect(etiqueta).toBe(etiquetaUrgencia("2026-11-30T13:05:00"));
    expect(etiqueta).toMatch(/^Urgencia 30\/11 \d{2}:\d{2}$/);
  });

  it("todos los guardados llevan la hora de apertura del store (el servidor se queda con la primera)", async () => {
    planning.urgenciaAbiertaEn = "2026-11-30T22:48:00.000Z";
    const { result } = renderHook(() => useUrgencia());
    await act(async () => { await result.current.empezar(f); });
    expect(api.saveSession.mock.calls.map((c) => c[0].urgencia_abierta_en))
      .toEqual(Array(3).fill("2026-11-30T22:48:00.000Z"));
    const etiqueta = api.saveSession.mock.calls[0]![0].label as string;
    expect(etiqueta).toBe(etiquetaUrgencia("2026-11-30T22:48:00.000Z"));
  });

  it("«continuar» sobre una sesión ya subida segmenta y detecta sin volver a subir ni guardar el paso 0", async () => {
    planning.sessionId = "s9"; planning.series = serie;
    const { result } = renderHook(() => useUrgencia());
    await act(async () => { await result.current.continuar(); });
    expect(api.upload).not.toHaveBeenCalled();
    expect(llamadas).toEqual(["suggestedBand", "segment", "saveSession", "detect", "saveSession"]);
    expect(api.saveSession.mock.calls.map((c) => [c[0].session_id, c[0].current_step])).toEqual([["s9", 1], ["s9", 2]]);
    expect(result.current.paso).toBe("listo");
  });

  it("«continuar» con la malla ya hecha solo detecta", async () => {
    planning.sessionId = "s9"; planning.series = serie; planning.segmentation = { mesh: 1 };
    const { result } = renderHook(() => useUrgencia());
    await act(async () => { await result.current.continuar(); });
    expect(llamadas).toEqual(["detect", "saveSession"]);
  });

  it("si falló el guardado inicial, reintentar empieza guardando el paso 0", async () => {
    api.saveSession.mockRejectedValueOnce(new ApiError(500, "Disco lleno"));
    const { result } = renderHook(() => useUrgencia());
    await act(async () => { await result.current.empezar(f); });
    expect(result.current.paso).toBe("error");
    expect(result.current.guardadoFallido).toBe(true);
    planning.sessionId = "s1"; planning.series = serie;
    llamadas.length = 0;
    await act(async () => { await result.current.continuar(); });
    expect(api.saveSession.mock.calls.slice(1).map((c) => c[0].current_step)).toEqual([0, 1, 2]);
    expect(result.current.paso).toBe("listo");
    expect(result.current.guardadoFallido).toBe(false);
  });

  it("los guardados van en fila, nunca dos a la vez", async () => {
    planning.sessionId = "s1";
    let enCurso = 0, maximo = 0;
    const fin: (() => void)[] = [];
    api.saveSession.mockImplementation(() => new Promise<void>((r) => {
      enCurso++; maximo = Math.max(maximo, enCurso);
      fin.push(() => { enCurso--; r(); });
    }));
    const { result } = renderHook(() => useUrgencia());
    let a!: Promise<void>, b!: Promise<void>;
    await act(async () => { a = result.current.guardar(2); b = result.current.guardar(4); await vi.advanceTimersByTimeAsync(0); });
    expect(api.saveSession).toHaveBeenCalledTimes(1);
    await act(async () => { fin.shift()!(); await vi.advanceTimersByTimeAsync(0); });
    expect(api.saveSession).toHaveBeenCalledTimes(2);
    await act(async () => { fin.shift()!(); await a; await b; });
    expect(maximo).toBe(1);
    expect(api.saveSession.mock.calls.map((c) => c[0].current_step)).toEqual([2, 4]);
  });

  it("programarGuardado agrupa una ráfaga en un solo guardado tras la espera", async () => {
    planning.sessionId = "s1";
    const { result } = renderHook(() => useUrgencia());
    act(() => { result.current.programarGuardado(4); });
    await act(async () => { await vi.advanceTimersByTimeAsync(ESPERA_GUARDADO_MS - 100); });
    act(() => { result.current.programarGuardado(4); });
    await act(async () => { await vi.advanceTimersByTimeAsync(ESPERA_GUARDADO_MS - 100); });
    expect(api.saveSession).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(api.saveSession).toHaveBeenCalledTimes(1);
    expect(api.saveSession).toHaveBeenCalledWith({ session_id: "s1", urgencia: true, current_step: 4 });
  });

  it("al desmontar con un guardado programado, se guarda ya (no se pierde)", async () => {
    planning.sessionId = "s1";
    const { result, unmount } = renderHook(() => useUrgencia());
    act(() => { result.current.programarGuardado(4); });
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(api.saveSession).toHaveBeenCalledTimes(1);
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
