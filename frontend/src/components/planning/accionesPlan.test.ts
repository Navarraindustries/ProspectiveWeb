import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import type { ClipFieldResult, ClipPlanResult, ClStentResult, MorphometryResult, PlacedClipsState, WebChoice } from "../../api/types";
import type { PlacedClip } from "../../store/planning";
import {
  colocarClip, desplegarFd, desplegarStentCl, elegirWebEnPlan, limpiezaClips, pedirPlanClips, planesDeClipsEnVuelo,
  poseInicialClip, tramoDeOpcion, type DepsColocarClip,
} from "./accionesPlan";
import { neckPlacement, neckRoll, toPlacement, toStoredClip } from "./placedClips";

/* Las acciones que pasan algo al plan, sin React: el panel de dispositivos y el
   modo comparar hacen lo mismo con ellas. Las peticiones son las que el panel ya
   mandaba (DevicesPanel.clipField/stents y WebSizing). */

const morpho = {
  principal_axis: [0, 0, 1], neck_origin: { x: 1, y: 2, z: 3 }, parent_direction: { x: 1, y: 0, z: 0 },
} as unknown as MorphometryResult;

const PLAN: ClipPlanResult = {
  clips_mesh_url: "/m/clips.vtp", trajectory_mesh_url: null, neck_coverage_pct: 90, collision_detected: false,
  neck_region_excluded: true, branches_under_clip: [], warning: null,
};
const CAMPO = { field_mesh_url: "/m/campo.vtp" } as unknown as ClipFieldResult;

const yaColocado: PlacedClip = {
  key: 1, clip_id: "navarro:t1:0:7.0", name: "NAVARRO T1 7", position: [1, 2, 3], rotation_deg: 0, azimuthDeg: 0, elevationDeg: 0,
};

function depsClip(over: Partial<DepsColocarClip> = {}): DepsColocarClip {
  return {
    api: {
      planClips: vi.fn(async () => PLAN),
      putPlacedClips: vi.fn(async (_sid: string, s: PlacedClipsState) => s),
      clipField: vi.fn(async () => CAMPO),
    },
    morphometry: morpho,
    placedClips: [yaColocado],
    epocaActual: () => 1,
    setPlacedClips: vi.fn(),
    setPlannedClips: vi.fn(),
    setClipPlan: vi.fn(),
    setDeviceMesh: vi.fn(),
    setClipField: vi.fn(),
    setSelectedClipKey: vi.fn(),
    ...over,
  };
}

const candidato = {
  clip_id: "navarro:t1:0:10.0", name: "NAVARRO T1 10",
  pose: { position: [4, 5, 6] as [number, number, number], normal: [0, 0, 1] as [number, number, number], rotation_deg: 15 },
};

describe("colocarClip", () => {
  beforeEach(() => { planesDeClipsEnVuelo.clear(); });

  it("«añadir» manda la lista entera con el candidato al final y actualiza plan, lista, mallas y campo", async () => {
    const d = depsClip();
    const r = await colocarClip(d, "s1", candidato, "anadir");
    expect(r).toEqual({ ok: true });
    const lista: PlacedClip[] = [
      yaColocado,
      { key: 2, clip_id: "navarro:t1:0:10.0", name: "NAVARRO T1 10", position: [4, 5, 6], rotation_deg: 15, azimuthDeg: 0, elevationDeg: 0 },
    ];
    // La misma petición que la del panel al pulsar «Colocar» con esa lista.
    expect(d.api.planClips).toHaveBeenCalledWith({ session_id: "s1", placements: lista.map((c) => toPlacement(morpho, c)) });
    expect(vi.mocked(d.api.planClips).mock.calls[0][0].placements[1]).toEqual({
      clip_id: "navarro:t1:0:10.0", position: { x: 4, y: 5, z: 6 }, normal: [0, 0, 1], rotation_deg: 15,
    });
    expect(d.setPlacedClips).toHaveBeenCalledWith(lista);
    expect(d.setClipPlan).toHaveBeenCalledWith(PLAN);
    expect(d.setPlannedClips).toHaveBeenCalledWith(lista);
    expect(d.setDeviceMesh).toHaveBeenCalledWith("clips", "/m/clips.vtp");
    expect(d.api.putPlacedClips).toHaveBeenCalledWith("s1", { clips: lista.map(toStoredClip), plan: PLAN });
    expect(d.api.clipField).toHaveBeenCalledWith("s1", { session_id: "s1", placements: lista.map((c) => toPlacement(morpho, c)) });
    expect(d.setClipField).toHaveBeenCalledWith(CAMPO, lista);
    // Como «Añadir clip»: el nuevo queda elegido.
    expect(d.setSelectedClipKey).toHaveBeenCalledWith(2);
  });

  it("«sustituir» cambia el clip de esa clave y deja los demás", async () => {
    const otro: PlacedClip = { ...yaColocado, key: 3, clip_id: "otro", name: "Otro", position: [9, 9, 9] };
    const d = depsClip({ placedClips: [yaColocado, otro] });
    const r = await colocarClip(d, "s1", { ...candidato, bladeDropMm: 1.8 }, "sustituir", 1);
    expect(r).toEqual({ ok: true });
    const lista: PlacedClip[] = [
      { key: 1, clip_id: "navarro:t1:0:10.0", name: "NAVARRO T1 10", position: [4, 5, 6], rotation_deg: 15, azimuthDeg: 0, elevationDeg: 0, bladeDropMm: 1.8 },
      otro,
    ];
    expect(d.setPlacedClips).toHaveBeenCalledWith(lista);
    expect(d.api.planClips).toHaveBeenCalledWith({ session_id: "s1", placements: lista.map((c) => toPlacement(morpho, c)) });
    expect(d.setSelectedClipKey).not.toHaveBeenCalled();
  });

  it("«sustituir» sin ese clip en la lista no manda nada y lo dice", async () => {
    const d = depsClip();
    const r = await colocarClip(d, "s1", candidato, "sustituir", 99);
    expect(r.ok).toBe(false);
    expect(d.api.planClips).not.toHaveBeenCalled();
    expect(d.setPlacedClips).not.toHaveBeenCalled();
  });

  it("una normal inclinada se guarda como ángulos en el marco del cuello y se manda la misma normal", async () => {
    const d = depsClip({ placedClips: [] });
    const n: [number, number, number] = [Math.SQRT1_2, 0, Math.SQRT1_2];
    await colocarClip(d, "s1", { ...candidato, pose: { ...candidato.pose, normal: n } }, "anadir");
    const lista = vi.mocked(d.setPlacedClips).mock.calls[0][0] as PlacedClip[];
    expect(lista[0].elevationDeg).toBeCloseTo(45, 6);
    const enviada = vi.mocked(d.api.planClips).mock.calls[0][0].placements[0].normal;
    enviada.forEach((v, i) => expect(v).toBeCloseTo(n[i], 6));
  });

  it("un error del servidor devuelve su texto y el plan no cambia", async () => {
    const d = depsClip();
    vi.mocked(d.api.planClips).mockRejectedValueOnce(new ApiError(422, "Sin plano del cuello"));
    const r = await colocarClip(d, "s1", candidato, "anadir");
    expect(r).toEqual({ ok: false, motivo: "Sin plano del cuello" });
    expect(d.setPlacedClips).not.toHaveBeenCalled();
    expect(d.setPlannedClips).not.toHaveBeenCalled();
    expect(d.setClipPlan).not.toHaveBeenCalled();
    expect(d.setDeviceMesh).not.toHaveBeenCalled();
    expect(d.api.putPlacedClips).not.toHaveBeenCalled();
  });

  it("sin campo el clip queda colocado, el mapa viejo se quita y se dice por qué", async () => {
    const d = depsClip();
    vi.mocked(d.api.clipField).mockRejectedValueOnce(new ApiError(409, "Sin saco aislado"));
    const r = await colocarClip(d, "s1", candidato, "anadir");
    expect(r).toEqual({ ok: true, avisoCampo: "Sin saco aislado" });
    expect(d.setClipField).toHaveBeenCalledWith(null);
  });

  it("un fallo del campo sin texto da el aviso del panel", async () => {
    const d = depsClip();
    vi.mocked(d.api.clipField).mockRejectedValueOnce("nada");
    const r = await colocarClip(d, "s1", candidato, "anadir");
    expect(r).toEqual({ ok: true, avisoCampo: "No se pudo calcular el mapa de calor. Vuelve a intentarlo." });
  });

  it("si se limpian los clips mientras vuela el plan no escribe nada ni guarda la fila", async () => {
    const d = depsClip();
    vi.mocked(d.api.planClips).mockImplementationOnce(async () => { limpiezaClips.seq++; return PLAN; });
    const r = await colocarClip(d, "s1", candidato, "anadir");
    expect(r.ok).toBe(false);
    expect(d.setPlacedClips).not.toHaveBeenCalled();
    expect(d.setClipPlan).not.toHaveBeenCalled();
    expect(d.setPlannedClips).not.toHaveBeenCalled();
    expect(d.setDeviceMesh).not.toHaveBeenCalled();
    expect(d.setSelectedClipKey).not.toHaveBeenCalled();
    expect(d.api.putPlacedClips).not.toHaveBeenCalled();
    expect(d.api.clipField).not.toHaveBeenCalled();
    expect(d.setClipField).not.toHaveBeenCalled();
  });

  it("si se limpian los clips mientras vuela el campo, el campo no se pinta", async () => {
    const d = depsClip();
    vi.mocked(d.api.clipField).mockImplementationOnce(async () => { limpiezaClips.seq++; return CAMPO; });
    const r = await colocarClip(d, "s1", candidato, "anadir");
    expect(r).toEqual({ ok: true });
    expect(d.setClipField).not.toHaveBeenCalled();
  });

  it("si mientras tanto se abrió otra sesión no escribe nada", async () => {
    let epoca = 1;
    const d = depsClip({ epocaActual: () => epoca });
    vi.mocked(d.api.planClips).mockImplementationOnce(async () => { epoca = 2; return PLAN; });
    const r = await colocarClip(d, "s1", candidato, "anadir");
    expect(r.ok).toBe(false);
    expect(d.setPlacedClips).not.toHaveBeenCalled();
    expect(d.setDeviceMesh).not.toHaveBeenCalled();
  });

  it("la petición del plan queda en vuelo hasta que contesta (la limpieza la espera)", async () => {
    let soltar!: (r: ClipPlanResult) => void;
    const d = depsClip();
    vi.mocked(d.api.planClips).mockImplementationOnce(() => new Promise((r) => { soltar = r; }));
    const p = colocarClip(d, "s1", candidato, "anadir");
    expect(planesDeClipsEnVuelo.size).toBe(1);
    soltar(PLAN);
    await p;
    expect(planesDeClipsEnVuelo.size).toBe(0);
  });

  it("pedirPlanClips también suelta la petición si falla, sin rechazo sin atender", async () => {
    const api = { planClips: vi.fn(() => Promise.reject(new Error("red"))) };
    const p = pedirPlanClips({ api }, "s1", []);
    expect(planesDeClipsEnVuelo.size).toBe(1);
    await expect(p).rejects.toThrow("red");
    expect(planesDeClipsEnVuelo.size).toBe(0);
  });
});

describe("poseInicialClip", () => {
  it("es la pose de «Añadir clip»: centro del cuello subido lo que cae la hoja y palas a lo largo de la madre", () => {
    const { position, normal } = neckPlacement(morpho, 1.8);
    expect(poseInicialClip(morpho, 1.8)).toEqual({ position, normal, rotation_deg: neckRoll(morpho) });
  });
});

describe("desplegarFd", () => {
  const FD: ClStentResult = {
    stent_mesh_url: "/m/cl.vtp", length_mm: 20, nominal_diameter_mm: 4.5, mean_vessel_diameter_mm: 4.2,
    coverage_ratio: 0.94, total_arc_mm: 40, warning: null,
  };

  it("despliega la talla en su tramo como «Aplicar» + «Desplegar» del panel", async () => {
    const d = { api: { deployClStent: vi.fn(async () => FD) }, setDeviceMesh: vi.fn(), alDesplegar: vi.fn() };
    const r = await desplegarFd(d, "s1", { device_id: "pipeline_shield", diameter_mm: 4.5, length_mm: 20, deploy_arc_mm: [12.3, 30.2] });
    expect(r).toEqual({ ok: true });
    expect(d.api.deployClStent).toHaveBeenCalledWith("s1", {
      session_id: "s1", stent_diameter_mm: 4.5, start_arc_mm: 12, end_arc_mm: 31, braid: true, braid_count: 6, device_id: "pipeline_shield",
      // Como la vista previa: con la longitud de catálogo, el resumen de
      // cobertura da la de la talla y no una estimada del tramo.
      catalogue_length_mm: 20,
    });
    expect(d.setDeviceMesh).toHaveBeenCalledWith("stent", "/m/cl.vtp");
    expect(d.alDesplegar).toHaveBeenCalledWith(FD);
  });

  it("un error del servidor devuelve su texto y no toca las mallas", async () => {
    const d = { api: { deployClStent: vi.fn(async () => { throw new ApiError(422, "Tramo fuera de la línea central"); }) }, setDeviceMesh: vi.fn() };
    const r = await desplegarFd(d, "s1", { device_id: "x", diameter_mm: 4, length_mm: 20, deploy_arc_mm: [0, 10] });
    expect(r).toEqual({ ok: false, motivo: "Tramo fuera de la línea central" });
    expect(d.setDeviceMesh).not.toHaveBeenCalled();
  });

  it("desplegarStentCl manda los valores del panel tal cual; sin texto, el aviso de siempre", async () => {
    const d = { api: { deployClStent: vi.fn(async () => { throw "nada"; }) }, setDeviceMesh: vi.fn() };
    const r = await desplegarStentCl(d, "s1", { stent_diameter_mm: 3, start_arc_mm: 2, end_arc_mm: 9, braid: false, device_id: null });
    expect(d.api.deployClStent).toHaveBeenCalledWith("s1", {
      session_id: "s1", stent_diameter_mm: 3, start_arc_mm: 2, end_arc_mm: 9, braid: false, braid_count: 6, device_id: null,
    });
    expect(r).toEqual({ ok: false, motivo: "Error desplegando el stent" });
  });

  it("tramoDeOpcion redondea hacia fuera, como el «Aplicar» del dimensionado", () => {
    expect(tramoDeOpcion([12.3, 30.2])).toEqual([12, 31]);
  });
});

describe("elegirWebEnPlan", () => {
  const ELEGIDA: WebChoice = { shape: "SL", width_mm: 7, height_mm: 5, label: "WEB SL 7×5", mesh_url: "/m.stl" };

  it("elige la talla con la misma petición que «Usar en el plan» de WebSizing", async () => {
    const d = { api: { elegirWeb: vi.fn(async () => ELEGIDA) }, alElegir: vi.fn(), contarCambioWeb: vi.fn() };
    // Una opción del dimensionado trae más campos: al servidor solo van los tres.
    const opcion = { shape: "SL" as const, width_mm: 7, height_mm: 5, label: "WEB SL 7×5", added_mm: 1, target_height_mm: 4, dav: null, note: "" };
    const r = await elegirWebEnPlan(d, "s1", opcion);
    expect(r).toEqual({ ok: true });
    expect(d.api.elegirWeb).toHaveBeenCalledWith("s1", { shape: "SL", width_mm: 7, height_mm: 5 });
    expect(d.alElegir).toHaveBeenCalledWith(ELEGIDA);
    // El plan cambió: la comparación abierta se cierra y «Comparar colocados» relee.
    expect(d.contarCambioWeb).toHaveBeenCalledTimes(1);
  });

  it("un error del servidor devuelve su texto", async () => {
    const d = { api: { elegirWeb: vi.fn(async () => { throw new Error("Talla fuera del catálogo"); }) }, alElegir: vi.fn(), contarCambioWeb: vi.fn() };
    const r = await elegirWebEnPlan(d, "s1", { shape: "SL", width_mm: 7, height_mm: 5 });
    expect(r).toEqual({ ok: false, motivo: "Talla fuera del catálogo" });
    expect(d.alElegir).not.toHaveBeenCalled();
    expect(d.contarCambioWeb).not.toHaveBeenCalled();
  });
});
