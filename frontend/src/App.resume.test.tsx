/* «Reanudar» (familia S): lo que vuelve con la sesión llega al store, la
   detección no se rehace y la sesión no queda marcada con cambios. La
   auditoría reanudó y volvió sin decisión («Planificar dispositivos»
   apagado), sin corredor, con los clips como mallas, con la ventana del DICOM
   y sin los enlaces del informe; la detección se rehacía y salía otra lista. */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MorphometryResult, SessionRestoreResult } from "./api/types";

const api = {
  detect: vi.fn(),
  morphometry: vi.fn(),
  clipField: vi.fn(),
  getAnnotations: vi.fn(),
};
class ApiError extends Error {
  status: number;
  constructor(status: number, detail: string) { super(detail); this.status = status; }
}
vi.mock("./api/client", () => ({ api, ApiError }));

const { PlanningProvider, usePlanning } = await import("./store/planning");
const { rehydrateSession, pantallaTrasRestaurar } = await import("./resume");
const { stepDone } = await import("./pipeline/stepGate");

const SID = "nueva-0001";
const cand = (id: string) => ({
  id, center_mm: { x: 0, y: 0, z: 0 }, max_diameter_mm: 6, confidence: 0.8,
  dome_mesh_url: `/data/sessions/${SID}/meshes/x.vtp`, selected: id === "cand-001",
  patch_kind: "region", channels: [], rank: 1, veto: null,
});
const morpho = {
  candidate_id: "cand-001", max_diameter_mm: 8, neck_mm: 3, principal_axis: [0, 0, 1],
  neck_origin: { x: 1, y: 2, z: 3 }, rim_points: [], neck_source: "auto",
} as unknown as MorphometryResult;
const decision = {
  recommendation: "CLIPAJE", recommendation_key: "clip", confidence: "Moderada",
  factors: [], clip_factors: [], endo_factors: [], coverage_pct: 80, missing_inputs: [],
  endovascular: null, jsdb: null, perforators: null, notes: [],
};
const clip = { key: 2, clip_id: "c1", name: "Clip 1", position: [1, 2, 3], rotation_deg: 15, azimuthDeg: 10, elevationDeg: 5 };

function restored(extra: Partial<SessionRestoreResult> = {}): SessionRestoreResult {
  return {
    session_id: SID, current_step: 7, label: "s", has_segmentation: true, has_detection: true,
    has_morphometry: true, has_plan: true, restored_at: "2026-10-11T10:00:00Z",
    mesh_url: `/data/sessions/${SID}/meshes/vessel_tree.vtp?v=1`, n_vertices: 10, n_faces: 20,
    modality: "CT", patient_id: 1, study_id: null, study_label: "", imaging_study_id: null,
    series: null, centerline_mesh_url: "", centerline_arc_mm: 0,
    treatment: decision as unknown as SessionRestoreResult["treatment"],
    treatment_inputs: { session_id: SID, location: "ACoP — Arteria Comunicante Posterior", is_ruptured: false, has_comorbidities: true } as SessionRestoreResult["treatment_inputs"],
    trajectory: { entry: [0, 0, 0], target: [3, 4, 0], depth_mm: 5, angle_deg: 37.5, corridor: null },
    placed_clips: {
      clips: [clip],
      plan: { clips_mesh_url: `/data/sessions/${SID}/meshes/clips_placed.vtp?v=2`, neck_coverage_pct: 96,
        collision_detected: false, neck_region_excluded: true, branches_under_clip: [], warning: null } as never,
    },
    window: { wc: 300, ww: 900 },
    report_urls: { pdf_url: `/data/sessions/${SID}/reports/vieja_report.pdf?v=3`, dicom_sr_url: null },
    lesion_confirmed: true,
    ...extra,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.detect.mockResolvedValue({ found: true, candidates: [cand("cand-001"), cand("cand-002")], rejected: [], diagnostics: {}, morphometry_invalidated: false });
  api.morphometry.mockResolvedValue(morpho);
  api.clipField.mockResolvedValue({ field_mesh_url: "/f.vtp", summary: { verdict: "ok" } });
  api.getAnnotations.mockResolvedValue([]);
});

const montar = () => renderHook(() => usePlanning(), { wrapper: PlanningProvider });

describe("Reanudar rellena el store con lo guardado", () => {
  it("decisión, trayectoria, clips, ventana e informe; sin cambios pendientes", async () => {
    const { result } = montar();
    let out: { step: number; invalidated: boolean } | undefined;
    await act(async () => { out = await rehydrateSession(result.current, restored()); });
    const p = result.current;
    expect(out).toEqual({ step: 7, invalidated: false, faltan: [] });
    // F1-27: la decisión y lo que se tecleó para pedirla.
    expect(p.treatment?.recommendation_key).toBe("clip");
    expect(p.treatmentInputs?.location).toBe("ACoP — Arteria Comunicante Posterior");
    expect(p.treatmentInputs?.has_comorbidities).toBe(true);
    // F1-247: el corredor guardado, para que el botón diga «Guardada ✓».
    expect(p.trajSaved?.angle_deg).toBe(37.5);
    expect(p.trajEntry).toEqual([0, 0, 0]);
    expect(p.trajTarget).toEqual([3, 4, 0]);
    // F1-28: la fila editable, lo planificado, la verificación y el mapa.
    expect(p.placedClips).toEqual([clip]);
    expect(p.plannedClips).toEqual([clip]);
    expect(p.clipPlan?.neck_coverage_pct).toBe(96);
    expect(p.deviceMeshes.clips).toContain("clips_placed.vtp");
    expect(api.clipField).toHaveBeenCalledTimes(1);
    expect(p.clipField).not.toBeNull();
    expect(p.fieldClips).toEqual([clip]);
    // F1-248: la ventana, también para el visor que todavía no ha montado.
    expect(p.mprWl).toEqual({ wc: 300, ww: 900 });
    // F1-249: el PDF que sigue en disco.
    expect(p.reportUrls?.pdf_url).toContain("vieja_report.pdf");
    // F1-250: nada de esto es un cambio sin guardar.
    expect(p.dirty).toBe(false);
  });

  it("la decisión sobrevive a recargar con el candidato elegido distinto del primero (Decisión sigue marcada)", async () => {
    // Recarga del navegador: reopen devuelve la sesión viva en el paso de
    // Decisión. Elegir un candidato que no es el 0 vacía medida y decisión en
    // el store; la decisión se aplica después y tiene que quedar.
    api.morphometry.mockResolvedValue({ ...morpho, candidate_id: "cand-002" });
    const { result } = montar();
    await act(async () => { await rehydrateSession(result.current, restored({ current_step: 4 })); });
    const p = result.current;
    expect(p.selectedCandidate).toBe(1);
    expect(p.morphometry).not.toBeNull();
    expect(p.treatment?.recommendation_key).toBe("clip");
    expect(p.treatmentInputs?.has_comorbidities).toBe(true);
    expect(stepDone(4, p)).toBe(true);
  });

  it("una lista de clips sin verificación vuelve editable, sin plan ni malla (F1b-5)", async () => {
    const { result } = montar();
    await act(async () => {
      await rehydrateSession(result.current, restored({ placed_clips: { clips: [clip], plan: null } }));
    });
    const p = result.current;
    expect(p.placedClips).toEqual([clip]);
    expect(p.plannedClips).toBeNull();
    expect(p.clipPlan).toBeNull();
    expect(p.deviceMeshes.clips ?? null).toBeNull();
    expect(api.clipField).not.toHaveBeenCalled();
    expect(p.dirty).toBe(false);
  });

  it("la detección se pide guardada, no se rehace (F1-246)", async () => {
    const { result } = montar();
    await act(async () => { await rehydrateSession(result.current, restored()); });
    expect(api.detect).toHaveBeenCalledTimes(1);
    expect(api.detect).toHaveBeenCalledWith(SID, { cached: true });
    expect(result.current.candidates.map((c) => c.id)).toEqual(["cand-001", "cand-002"]);
  });

  it("sin detección guardada (404) cae a detectar como antes", async () => {
    api.detect.mockImplementationOnce(() => Promise.reject(new ApiError(404, "sin detección")));
    const { result } = montar();
    await act(async () => { await rehydrateSession(result.current, restored()); });
    expect(api.detect).toHaveBeenNthCalledWith(1, SID, { cached: true });
    expect(api.detect).toHaveBeenNthCalledWith(2, SID);
    expect(result.current.candidates).toHaveLength(2);
  });

  it("FE-13: si la medida no llega, se dice qué falta", async () => {
    api.morphometry.mockImplementationOnce(() => Promise.reject(new ApiError(500, "caída")));
    const { result } = montar();
    let r: { faltan?: string[] } = {};
    await act(async () => { r = await rehydrateSession(result.current, restored()); });
    expect(r.faltan).toEqual(["la morfometría"]);
    expect(result.current.morphometry).toBeNull();
  });

  it("lo que no se guardó no se inventa", async () => {
    const { result } = montar();
    await act(async () => {
      await rehydrateSession(result.current, restored({
        treatment: null, treatment_inputs: null, trajectory: null, placed_clips: null, window: null, report_urls: null,
      }));
    });
    const p = result.current;
    expect(p.treatment).toBeNull();
    expect(p.trajSaved).toBeNull();
    expect(p.placedClips).toEqual([]);
    expect(p.clipPlan).toBeNull();
    expect(api.clipField).not.toHaveBeenCalled();
    expect(p.reportUrls).toBeNull();
    expect(p.dirty).toBe(false);
  });

  it("el visor toma la ventana restaurada una sola vez", async () => {
    const { result } = montar();
    await act(async () => { await rehydrateSession(result.current, restored()); });
    expect(result.current.takeRestoredWl()).toEqual({ wc: 300, ww: 900 });
    expect(result.current.takeRestoredWl()).toBeNull();
  });

  it("reponer la malla de un dispositivo guardado no marca cambios", async () => {
    const { result } = montar();
    await act(async () => { await rehydrateSession(result.current, restored()); });
    act(() => result.current.restoreDeviceMesh("coils", "/c.vtp"));
    expect(result.current.deviceMeshes.coils).toBe("/c.vtp");
    expect(result.current.dirty).toBe(false);
  });
  it("si mientras tanto empieza otra sesión, no escribe nada más en ella (FE-5)", async () => {
    // Dos «Reanudar» seguidos se entrelazaban: lo que A tenía y B no (clips,
    // trayectoria, decisión) quedaba en el store de B.
    let soltar!: (v: unknown) => void;
    api.detect.mockImplementationOnce(() => new Promise((r) => { soltar = r; }));
    const { result } = montar();
    let pendiente!: Promise<unknown>;
    act(() => { pendiente = rehydrateSession(result.current, restored()); });
    act(() => result.current.reset());              // empieza otra sesión
    await act(async () => {
      soltar({ found: true, candidates: [cand("cand-001")], rejected: [], diagnostics: {}, morphometry_invalidated: false });
      await pendiente;
    });
    const p = result.current;
    expect(p.candidates).toEqual([]);
    expect(p.morphometry).toBeNull();
    expect(p.treatment).toBeNull();
    expect(p.trajSaved).toBeNull();
    expect(p.placedClips).toEqual([]);
    expect(p.reportUrls).toBeNull();
    expect(api.morphometry).not.toHaveBeenCalled();
    expect(api.getAnnotations).not.toHaveBeenCalled();
  });

  it("otra malla después de reanudar deja la trayectoria guardada desfasada", async () => {
    const { result } = montar();
    await act(async () => { await rehydrateSession(result.current, restored()); });
    expect(result.current.trajSaved?.stale).toBeFalsy();
    act(() => result.current.setSegmentation({ ...result.current.segmentation!, mesh_url: "/otra.vtp?v=9" }));
    expect(result.current.trajSaved?.stale).toBe(true);
    expect(result.current.trajSaved?.corridor).toBeNull();
  });
});

describe("a qué pantalla vuelve una sesión restaurada", () => {
  it("restaurar una urgencia la marca en el store, con la hora en que se abrió", async () => {
    const { result } = montar();
    await act(async () => {
      await rehydrateSession(result.current, restored({ urgencia: true, current_step: 4, created_at: "2026-11-30T13:05:00" }));
    });
    expect(result.current.urgencia).toBe(true);
    expect(result.current.urgenciaAbiertaEn).toBe("2026-11-30T13:05:00");
  });
  it("la hora es la de apertura, no la del primer guardado", async () => {
    const { result } = montar();
    await act(async () => {
      await rehydrateSession(result.current, restored({
        urgencia: true, current_step: 4,
        created_at: "2026-11-30T22:52:00", abierta_en: "2026-11-30T22:48:00",
      }));
    });
    expect(result.current.urgenciaAbiertaEn).toBe("2026-11-30T22:48:00");
  });
  it("restaurar una urgencia trae su referencia (la del informe corto)", async () => {
    const { result } = montar();
    await act(async () => {
      await rehydrateSession(result.current, restored({ urgencia: true, current_step: 4, ref: "ab12cd34" }));
    });
    expect(result.current.urgenciaRef).toBe("ab12cd34");
  });
  it("sin hora de apertura (respuesta antigua) usa created_at", async () => {
    const { result } = montar();
    await act(async () => {
      await rehydrateSession(result.current, restored({ urgencia: true, current_step: 4, created_at: "2026-11-30T22:52:00" }));
    });
    expect(result.current.urgenciaAbiertaEn).toBe("2026-11-30T22:52:00");
  });
  it("restaurar una sesión normal no la marca como urgencia", async () => {
    const { result } = montar();
    await act(async () => { await rehydrateSession(result.current, restored({ urgencia: false })); });
    expect(result.current.urgencia).toBe(false);
  });
  it("una urgencia antes del informe vuelve a su pantalla única", () => {
    expect(pantallaTrasRestaurar(restored({ urgencia: true, current_step: 4 }))).toBe("urgencia");
  });
  it("una urgencia con el informe hecho (paso 5) va al quirófano", () => {
    expect(pantallaTrasRestaurar(restored({ urgencia: true, current_step: 5 }))).toBe("workspace");
  });
  it("una sesión normal va al quirófano", () => {
    expect(pantallaTrasRestaurar(restored({ current_step: 2 }))).toBe("workspace");
  });
});

describe("la localización elegida vuelve con la sesión", () => {
  it("«Desconocida / No especificada» vuelve aunque aún no se pidiera la medida", async () => {
    const { result } = montar();
    await act(async () => {
      await rehydrateSession(result.current, restored({
        urgencia: true, current_step: 1, site: "Desconocida / No especificada", treatment: null, treatment_inputs: null,
      }));
    });
    expect(result.current.aneurysmSite).toBe("Desconocida / No especificada");
    expect(result.current.dirty).toBe(false);
  });
  it("«Desconocida» sobrevive a la medida, que la da como null", async () => {
    api.morphometry.mockResolvedValue({ ...morpho, site: null });
    const { result } = montar();
    await act(async () => {
      await rehydrateSession(result.current, restored({ current_step: 4, site: "Desconocida / No especificada" }));
    });
    expect(result.current.aneurysmSite).toBe("Desconocida / No especificada");
  });
  it("una localización real vuelve", async () => {
    const { result } = montar();
    await act(async () => {
      await rehydrateSession(result.current, restored({
        current_step: 1, site: "ACM — Arteria Cerebral Media", treatment: null, treatment_inputs: null,
      }));
    });
    expect(result.current.aneurysmSite).toBe("ACM — Arteria Cerebral Media");
  });
  it("sin localización elegida, el store queda sin ella", async () => {
    const { result } = montar();
    await act(async () => { await rehydrateSession(result.current, restored({ current_step: 1, site: null })); });
    expect(result.current.aneurysmSite).toBeNull();
  });
});
