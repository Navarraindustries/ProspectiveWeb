import { describe, expect, it, vi } from "vitest";
import type { ClipAnimationResult, ClipCandidateOut, ClipSelectionResult, FdOption, WebOption } from "../../api/types";
import type { PlacedClip } from "../../store/planning";
import type { Candidato } from "../../vtk/compararCandidatos";
import {
  cargarCandidatos, CHOQUE, crearColaHueco, escenaDe, huellaDelPlan, ILUSTRATIVO, NO_SE_LEYO_EL_WEB, SIN_COMPROBAR,
  type ApiComparar, type ContextoComparar,
} from "./compararDatos";

const clip = (id: string, fit: ClipCandidateOut["fit"] = null): ClipCandidateOut =>
  ({ clip_id: id, clip_name: `Clip ${id}`, criteria: [], fit, blade_drop_mm: 1 }) as unknown as ClipCandidateOut;
const seleccion = (ids: string[]): ClipSelectionResult =>
  ({ recommended: ids.map((i) => clip(i)), rejected: [] }) as unknown as ClipSelectionResult;
const anim = (tag: string): ClipAnimationResult => ({
  body_url: `/data/s/anim_${tag}_body.vtp`, blade_a_url: `/data/s/anim_${tag}_a.vtp`, blade_b_url: `/data/s/anim_${tag}_b.vtp`,
  position: { x: 1, y: 2, z: 3 }, normal: [0, 0, 1], rotation_deg: 0,
  sac_frames: [`/data/s/${tag}_sac_1.vtp`, `/data/s/${tag}_sac_4.vtp`],
}) as unknown as ClipAnimationResult;
const fd = (d: number): FdOption =>
  ({ device_id: `fd${d}`, name: "FD", diameter_mm: d, length_mm: 14, fits: true, deploy_arc_mm: [3.2, 18.7] }) as FdOption;
const web = (w: number): WebOption => ({ shape: "SL", width_mm: w, height_mm: 4, label: `WEB SL ${w} × 4 mm` }) as WebOption;

/** Un API falso que además lleva las rutas que GUARDAN, para comprobar que nunca se llaman. */
function apiFalsa() {
  return {
    clipSelection: vi.fn(async () => seleccion(["a", "b", "c"])),
    fdSizing: vi.fn(async () => ({ options: [fd(3.5), fd(4)] })),
    webSizing: vi.fn(async () => ({ options: [web(6), web(7)], chosen: null, within_indication: true })),
    placedDevices: vi.fn(async () => ({ summary: [], mesh_urls: {}, strategy: null })),
    clipAnimation: vi.fn(async (_s: string, _r: unknown, o?: { compararSlot?: number }) => anim(`c${o?.compararSlot}`)),
    vistaPreviaFd: vi.fn(async (_s: string, r: { slot: number }) => ({ stent_mesh_url: `/data/s/cl_stent_cmp_${r.slot}.vtp` })),
    vistaPreviaWeb: vi.fn(async (_s: string, r: { slot: number }) => ({ mesh_url: `/data/s/web_cmp_${r.slot}.vtp`, reason: "" })),
    planClips: vi.fn(),
    deployClStent: vi.fn(),
    elegirWeb: vi.fn(),
  };
}
const comoApi = (a: ReturnType<typeof apiFalsa>) => a as unknown as ApiComparar;

const ctx = (extra: Partial<ContextoComparar> = {}): ContextoComparar => ({
  sid: "s", caseId: null, morphometry: null, placedClips: [], clipPlan: null, trajEntry: null, trajTarget: null,
  clipSelection: null, ...extra,
});
const SIN_CARGA = { mallasColocadas: { clips: null, stent: null, web: null }, extras: {} };

describe("compararDatos: la selección de clips", () => {
  it("pide la selección una vez y reutiliza la caché del store", async () => {
    const a = apiFalsa();
    const guardar = vi.fn();
    const r1 = await cargarCandidatos(comoApi(a), "clips", ctx({ alCargarSeleccion: guardar }));
    expect(a.clipSelection).toHaveBeenCalledTimes(1);
    expect(guardar).toHaveBeenCalledTimes(1);
    expect(r1.candidatos).toHaveLength(3);
    // La segunda vez, con lo guardado, no se pide.
    const cache = guardar.mock.calls[0][0] as ClipSelectionResult;
    const r2 = await cargarCandidatos(comoApi(a), "clips", ctx({ clipSelection: cache, alCargarSeleccion: guardar }));
    expect(a.clipSelection).toHaveBeenCalledTimes(1);
    expect(r2.porDefecto).toEqual([0, 1]);
  });

  it("si la selección falla, lanza con el motivo del servidor", async () => {
    const a = apiFalsa();
    a.clipSelection.mockRejectedValueOnce(new Error("Sin plano del cuello no hay comprobación"));
    await expect(cargarCandidatos(comoApi(a), "clips", ctx())).rejects.toThrow("Sin plano del cuello no hay comprobación");
  });
});

describe("compararDatos: cada candidato en su hueco", () => {
  it("cambiar de candidato pide su vista previa en su hueco y nunca llama a rutas que guardan", async () => {
    const a = apiFalsa();
    const c = ctx();
    const clipA: Candidato = { tipo: "clip", clip: clip("a"), colocado: null };
    const clipB: Candidato = { tipo: "clip", clip: clip("b"), colocado: null };
    const eA = await escenaDe(comoApi(a), clipA, 0, c, SIN_CARGA);
    const eB = await escenaDe(comoApi(a), clipB, 1, c, SIN_CARGA);
    expect(a.clipAnimation.mock.calls.map((k) => k[2])).toEqual([{ compararSlot: 0 }, { compararSlot: 1 }]);
    expect(eA.piezas.map((p) => p.url)).toContain("/data/s/anim_c0_body.vtp");
    expect(eB.piezas.map((p) => p.url)).toContain("/data/s/anim_c1_body.vtp");
    // En su pose final: las tres piezas con la misma matriz, y el último fotograma del saco.
    expect(new Set(eA.piezas.map((p) => JSON.stringify(p.userMatrix))).size).toBe(1);
    expect(eA.piezas[0].userMatrix?.[3]).toBe(1);
    expect(eA.sacoUrl).toBe("/data/s/c0_sac_4.vtp");

    await escenaDe(comoApi(a), { tipo: "fd", opcion: fd(4) }, 1, c, SIN_CARGA);
    expect(a.vistaPreviaFd).toHaveBeenCalledWith("s", expect.objectContaining({ slot: 1, start_arc_mm: 3, end_arc_mm: 19 }));
    await escenaDe(comoApi(a), { tipo: "web", opcion: web(6) }, 0, c, SIN_CARGA);
    expect(a.vistaPreviaWeb).toHaveBeenCalledWith("s", expect.objectContaining({ slot: 0 }));

    expect(a.planClips).not.toHaveBeenCalled();
    expect(a.deployClStent).not.toHaveBeenCalled();
    expect(a.elegirWeb).not.toHaveBeenCalled();
  });

  it("un clip colocado se pide en su pose guardada", async () => {
    const a = apiFalsa();
    const colocado = { key: 3, clip_id: "a", name: "Clip a", position: [5, 6, 7], rotation_deg: 30, azimuthDeg: 0, elevationDeg: 0 } as PlacedClip;
    await escenaDe(comoApi(a), { tipo: "clip", clip: clip("a"), colocado }, 0, ctx(), SIN_CARGA);
    const pl = (a.clipAnimation.mock.calls[0][1] as { placements: { position: unknown; rotation_deg: number }[] }).placements[0];
    expect(pl.position).toEqual({ x: 5, y: 6, z: 7 });
    expect(pl.rotation_deg).toBe(30);
  });

  it("el rótulo del choque sale de la comprobación de la selección; sin ella, «sin comprobar»", async () => {
    const a = apiFalsa();
    const conChoque = clip("a", { collision: true } as ClipCandidateOut["fit"]);
    const e1 = await escenaDe(comoApi(a), { tipo: "clip", clip: conChoque, colocado: null }, 0, ctx(), SIN_CARGA);
    expect(e1.rotulo).toEqual({ texto: CHOQUE, tono: "err" });
    const e2 = await escenaDe(comoApi(a), { tipo: "clip", clip: clip("b"), colocado: null }, 1, ctx(), SIN_CARGA);
    expect(e2.rotulo).toEqual({ texto: SIN_COMPROBAR, tono: "dim" });
  });

  it("vista previa que falla: la escena trae el motivo y no lanza", async () => {
    const a = apiFalsa();
    a.vistaPreviaFd.mockRejectedValueOnce(new Error("El tramo se sale de la línea central"));
    const e = await escenaDe(comoApi(a), { tipo: "fd", opcion: fd(4) }, 0, ctx(), SIN_CARGA);
    expect(e.piezas).toEqual([]);
    expect(e.motivo).toBe("El tramo se sale de la línea central");
  });

  it("el WEB va rotulado «Ilustrativo»; sin plano del cuello, la escena da el porqué", async () => {
    const a = apiFalsa();
    a.vistaPreviaWeb.mockResolvedValueOnce({ mesh_url: null, reason: "Sin plano del cuello" } as never);
    const e = await escenaDe(comoApi(a), { tipo: "web", opcion: web(6) }, 0, ctx(), SIN_CARGA);
    expect(e.rotulo?.texto).toBe(ILUSTRATIVO);
    expect(e.motivo).toBe("Sin plano del cuello");
  });
});

describe("compararDatos: colocados", () => {
  it("las mallas del plan y el WEB elegido, sin pedir vistas previas", async () => {
    const a = apiFalsa();
    a.placedDevices.mockResolvedValueOnce({
      summary: [{ kind: "stent_cl", label: "FD · 4 × 14 mm", en_plan: true }, { kind: "web", label: "WEB SL 6 × 4 mm", en_plan: false }],
      mesh_urls: { stent: "/data/s/stent.vtp" }, strategy: "stent_cl",
    } as never);
    a.webSizing.mockResolvedValueOnce({ options: [], chosen: { label: "WEB SL 6 × 4 mm", mesh_url: "/data/s/web_elegido.vtp" } } as never);
    const carga = await cargarCandidatos(comoApi(a), "colocados", ctx());
    expect(carga.candidatos).toHaveLength(2);
    expect(carga.mallasColocadas).toEqual({ clips: null, stent: "/data/s/stent.vtp", web: "/data/s/web_elegido.vtp" });
    const e = await escenaDe(comoApi(a), carga.candidatos[1], 1, ctx(), carga);
    expect(e.piezas[0].url).toBe("/data/s/web_elegido.vtp");
    expect(a.vistaPreviaWeb).not.toHaveBeenCalled();
    expect(a.clipAnimation).not.toHaveBeenCalled();
  });
});

describe("compararDatos: el WEB colocado", () => {
  const conWeb = { summary: [{ kind: "web", label: "WEB SL 6 × 4 mm", en_plan: true }], mesh_urls: {}, strategy: "web" };

  it("si el dimensionado no se pudo leer, la escena dice «No se pudo leer el WEB elegido»", async () => {
    const a = apiFalsa();
    a.placedDevices.mockResolvedValueOnce(conWeb as never);
    a.webSizing.mockRejectedValueOnce(new Error("red"));
    const carga = await cargarCandidatos(comoApi(a), "colocados", ctx());
    const e = await escenaDe(comoApi(a), carga.candidatos[0], 0, ctx(), carga);
    expect(e.motivo).toBe(NO_SE_LEYO_EL_WEB);
  });

  it("leído y sin pieza, «Sin plano del cuello.»", async () => {
    const a = apiFalsa();
    a.placedDevices.mockResolvedValueOnce(conWeb as never);
    a.webSizing.mockResolvedValueOnce({ options: [], chosen: { label: "WEB SL 6 × 4 mm", mesh_url: null } } as never);
    const carga = await cargarCandidatos(comoApi(a), "colocados", ctx());
    const e = await escenaDe(comoApi(a), carga.candidatos[0], 0, ctx(), carga);
    expect(e.motivo).toBe("Sin plano del cuello.");
  });
});

describe("compararDatos: la cola de un hueco", () => {
  it("va de una en una y solo cuenta la última", async () => {
    const cola = crearColaHueco();
    const orden: string[] = [];
    let soltar1: () => void = () => undefined;
    const p1 = cola.pedir(() => new Promise<string>((r) => { orden.push("1"); soltar1 = () => r("uno"); }));
    // La 1 ya está en vuelo cuando llegan la 2 y la 3.
    await Promise.resolve();
    await Promise.resolve();
    expect(orden).toEqual(["1"]);
    const p2 = cola.pedir(async () => { orden.push("2"); return "dos"; });
    const p3 = cola.pedir(async () => { orden.push("3"); return "tres"; });
    await Promise.resolve();
    // La 3 espera a que acabe la 1: no escriben el mismo fichero a la vez.
    expect(orden).toEqual(["1"]);
    soltar1();
    expect(await p1).toBeNull();
    expect(await p2).toBeNull();
    expect(await p3).toBe("tres");
    // La 2 ni se llegó a pedir: cuando le tocaba ya había otra detrás.
    expect(orden).toEqual(["1", "3"]);
  });
});

describe("compararDatos: la huella del plan", () => {
  it("cambia con las mallas colocadas, con la estrategia y con la talla de WEB", () => {
    const base = { clips: "/c1.vtp", coils: null, stent: null };
    const h = huellaDelPlan(base, 0, 0);
    expect(huellaDelPlan({ ...base }, 0, 0)).toBe(h);
    expect(huellaDelPlan({ ...base, clips: "/c2.vtp" }, 0, 0)).not.toBe(h);
    expect(huellaDelPlan(base, 1, 0)).not.toBe(h);
    expect(huellaDelPlan(base, 0, 1)).not.toBe(h);
  });
});
