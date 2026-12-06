/* «Alinear con el abordaje»: girar el clip colocado para que el mango mire a la
   entrada del corredor. Es OPCIONAL —colocar un clip no depende de haber
   marcado la trayectoria—: sin Entrada y Diana el botón no existe y el panel es
   el de siempre. El montaje es el de DevicesPanel.clipField.test.tsx. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { SELECCION } = vi.hoisted(() => {
  const cand = (clip_id: string, clip_name: string) => ({
    clip_id, clip_name, manufacturer: "", shape: "Recto", blade_length_mm: 10, closing_force_g: 120,
    score: 80, verdict: "ok", headline: "", coverage_ratio: 1.4, safety_margin_mm: 2, availability: "stock",
    bend_angle_deg: 0, closing_force_min_g: 120, closing_force_max_g: 120, force_provisional: false,
    criteria: [], fit: null,
  });
  return { SELECCION: {
    outcome: "stock", summary: "", stock_count: 1,
    case: { neck_mm: 0, required_jaw_mm: 0, required_jaw_source: "factor", required_jaw_detail: "",
            approach_angle_deg: null, approach_bend_deg: null, dome_height_mm: 4, max_diameter_mm: 6,
            ar: 1, dnr: 1, parent_artery_mm: 0, neck_source: "", neck_tilt_deg: 0, region: "", laterality: "", aneurysm_type: "" },
    recommended: [cand("navarro:t1:0:10.0", "NAVARRO T1 10 mm")],
    rejected: [], manufacture: null, custom_jaw: null, multiclip: null, caveats: [],
  } };
});

vi.mock("../../api/client", async (orig) => {
  const mod = await orig<typeof import("../../api/client")>();
  return { ...mod, api: { ...mod.api,
    listClips: vi.fn(async () => []),
    clipRecommendations: vi.fn(async () => []),
    listCustomClips: vi.fn(async () => []),
    clipSelection: vi.fn(async () => SELECCION),
    placedDevices: vi.fn(async () => ({ remaining: [], mesh_urls: {} })),
    coilRecommendations: vi.fn(() => new Promise(() => { /* la pestaña de coils no se prueba aquí */ })),
    clearDevices: vi.fn(async () => ({ status: "ok" })),
    putPlacedClips: vi.fn(async (_sid: string, state: unknown) => state),
    clipOcclusion: vi.fn(() => new Promise(() => { /* ni la tarjeta de oclusión */ })),
    planClips: vi.fn(() => new Promise(() => { /* aquí no se coloca nada */ })),
    clipField: vi.fn(() => new Promise(() => { /* ni se pide el mapa de calor */ })),
    alignClip: vi.fn(),
  } };
});
import { api } from "../../api/client";
import { DevicesPanel } from "./DevicesPanel";
import { PlanningProvider, usePlanning } from "../../store/planning";
import type { ClipAnimationResult, MorphometryResult } from "../../api/types";

const morpho = {
  neck_origin: { x: 1, y: 2, z: 3 }, principal_axis: [0, 0, 1],
  centroid: { x: 1, y: 2, z: 5 }, dome_height_mm: 4, reliable: true,
} as unknown as MorphometryResult;

let store: ReturnType<typeof usePlanning> | null = null;
function Probe() { store = usePlanning(); return null; }
function Seed({ children }: { children: ReactNode }) {
  const { sessionId, setSession, setMorphometry } = usePlanning();
  useEffect(() => { if (!sessionId) { setSession("s1"); setMorphometry(morpho); } }, [sessionId, setSession, setMorphometry]);
  return sessionId ? <>{children}</> : null;
}

/** Monta el panel y añade el clip recomendado: queda en Clips › Colocar. */
async function conClip() {
  render(<PlanningProvider><Seed><Probe /><DevicesPanel onNext={() => {}} /></Seed></PlanningProvider>);
  const addBtn = () => screen.getByRole("button", { name: /Añadir al plan y colocar/ });
  await waitFor(() => expect(addBtn()).not.toBeDisabled());
  fireEvent.click(addBtn());
  await screen.findByText("Clips colocados (1)");
}
const marcarTrayectoria = () => act(() => { store!.setTrajEntry([30, 2, 3]); store!.setTrajTarget([1, 2, 6]); });
const boton = () => screen.queryByRole("button", { name: /Alinear con el abordaje/ });
/** El campo «Rot°» del clip, abriendo su «Ajuste fino». */
function campoRot() {
  for (const t of screen.queryAllByRole("button", { name: /Ajuste fino/ })) {
    if (t.getAttribute("aria-expanded") === "false") fireEvent.click(t);
  }
  return screen.getAllByRole("spinbutton")[3];
}

beforeEach(() => {
  store = null;
  vi.clearAllMocks();
  vi.mocked(api.alignClip).mockReset().mockResolvedValue({ applicable: true, rotation_deg: 37.5, residual_deg: 12, reason: "" });
});

describe("«Alinear con el abordaje»", () => {
  it("sin trayectoria el botón no existe, y con un solo punto tampoco", async () => {
    await conClip();
    expect(boton()).toBeNull();
    act(() => store!.setTrajEntry([30, 2, 3]));
    expect(boton()).toBeNull();
    act(() => { store!.setTrajEntry(null); store!.setTrajTarget([1, 2, 6]); });
    expect(boton()).toBeNull();
    expect(api.alignClip).not.toHaveBeenCalled();
  });

  it("sin clip colocado tampoco, aunque haya trayectoria", async () => {
    render(<PlanningProvider><Seed><Probe /><DevicesPanel onNext={() => {}} /></Seed></PlanningProvider>);
    await waitFor(() => expect(screen.getByRole("button", { name: /Añadir al plan y colocar/ })).not.toBeDisabled());
    marcarTrayectoria();
    fireEvent.click(screen.getByRole("tab", { name: "Colocar" }));
    await screen.findByText(/Todavía no hay ningún clip/);
    expect(boton()).toBeNull();
  });

  it("al pulsar manda la pose del clip tal como va al plan, y la entrada", async () => {
    await conClip();
    marcarTrayectoria();
    fireEvent.click(boton()!);
    await waitFor(() => expect(api.alignClip).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.alignClip).mock.calls[0][0]).toEqual({
      session_id: "s1",
      placement: { clip_id: "navarro:t1:0:10.0", position: { x: 1, y: 2, z: 3 }, normal: [0, 0, 1], rotation_deg: 0 },
      trajectory_entry: { x: 30, y: 2, z: 3 },
    });
  });

  it("cambia el giro del clip elegido y enseña lo que queda sin cerrar", async () => {
    await conClip();
    marcarTrayectoria();
    fireEvent.click(boton()!);
    expect(await screen.findByText(/Mango a 12° del corredor/)).toBeInTheDocument();
    expect(store!.placedClips[0].rotation_deg).toBe(37.5);
    // Por el mismo camino que teclear «Rot°»: el campo enseña el giro nuevo.
    expect(campoRot()).toHaveValue(37.5);
    // Solo el giro: ni la posición ni la inclinación se tocan.
    expect(store!.placedClips[0]).toMatchObject({ position: [1, 2, 3], azimuthDeg: 0, elevationDeg: 0 });
  });

  it("el residual lleva coma decimal", async () => {
    vi.mocked(api.alignClip).mockResolvedValue({ applicable: true, rotation_deg: -20, residual_deg: 7.4, reason: "" });
    await conClip();
    marcarTrayectoria();
    fireEvent.click(boton()!);
    expect(await screen.findByText(/Mango a 7,4° del corredor/)).toBeInTheDocument();
  });

  it("si el giro ideal metía la hoja en un vaso, gira al libre más cercano y lo dice", async () => {
    vi.mocked(api.alignClip).mockResolvedValue({
      applicable: true, rotation_deg: 55, residual_deg: 20, reason: "",
      ideal_rotation_deg: 35, collision_checked: true, avoided_collision: true,
    });
    await conClip();
    marcarTrayectoria();
    fireEvent.click(boton()!);
    expect(await screen.findByText(/Mango a 20° del corredor/)).toBeInTheDocument();
    expect(screen.getByText(/20° antes del giro ideal: con el mango justo hacia la entrada la hoja entraba en un vaso/)).toBeInTheDocument();
    expect(store!.placedClips[0].rotation_deg).toBe(55);
  });

  it("comprobado y libre: dice que no toca vasos", async () => {
    vi.mocked(api.alignClip).mockResolvedValue({
      applicable: true, rotation_deg: 35, residual_deg: 3, reason: "",
      ideal_rotation_deg: 35, collision_checked: true, avoided_collision: false,
    });
    await conClip();
    marcarTrayectoria();
    fireEvent.click(boton()!);
    expect(await screen.findByText(/Sin tocar vasos fuera del cuello/)).toBeInTheDocument();
  });

  it("sin comprobar el choque, lo dice", async () => {
    vi.mocked(api.alignClip).mockResolvedValue({
      applicable: true, rotation_deg: 35, residual_deg: 3, reason: "",
      ideal_rotation_deg: 35, collision_checked: false, avoided_collision: false,
    });
    await conClip();
    marcarTrayectoria();
    fireEvent.click(boton()!);
    expect(await screen.findByText(/No se comprobó el choque con los vasos/)).toBeInTheDocument();
  });

  it("con varios clips gira solo el elegido", async () => {
    await conClip();
    fireEvent.click(screen.getByRole("button", { name: "Añadir otro clip (montaje de varios)" }));
    marcarTrayectoria();
    // Elegido el primero: el botón es suyo y el segundo no se toca.
    fireEvent.click(screen.getAllByRole("button", { name: /^#\d · / })[0]);
    expect(screen.getAllByRole("button", { name: /Alinear con el abordaje/ })).toHaveLength(1);
    fireEvent.click(boton()!);
    await screen.findByText(/Mango a 12° del corredor/);
    expect(store!.placedClips.map((c) => c.rotation_deg)).toEqual([37.5, 0]);
  });

  it("si no aplica enseña el motivo y no cambia el giro", async () => {
    vi.mocked(api.alignClip).mockResolvedValue({
      applicable: false, rotation_deg: 25, residual_deg: null,
      reason: "El corredor llega por el eje del cuello: cualquier giro vale",
    });
    await conClip();
    act(() => store!.setPlacedClips((p) => p.map((c) => ({ ...c, rotation_deg: 25 }))));
    marcarTrayectoria();
    const antes = store!.placedClips;
    fireEvent.click(boton()!);
    expect(await screen.findByText(/El corredor llega por el eje del cuello: cualquier giro vale/)).toBeInTheDocument();
    expect(screen.queryByText(/Mango a/)).toBeNull();
    // Ni siquiera se escribe la lista: nada que recolocar ni que guardar.
    expect(store!.placedClips).toBe(antes);
    expect(store!.placedClips[0].rotation_deg).toBe(25);
  });

  it("un giro tecleado fuera de ±180° se manda envuelto: el servidor rechaza lo demás", async () => {
    await conClip();
    marcarTrayectoria();
    fireEvent.change(campoRot(), { target: { value: "200" } });
    fireEvent.click(boton()!);
    await waitFor(() => expect(api.alignClip).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.alignClip).mock.calls[0][0].placement.rotation_deg).toBe(-160);
  });

  it("lo dicho vale para esa pose: al mover el clip o la entrada, se quita", async () => {
    await conClip();
    marcarTrayectoria();
    fireEvent.click(boton()!);
    await screen.findByText(/Mango a 12° del corredor/);
    act(() => store!.setPlacedClips((p) => p.map((c) => ({ ...c, position: [1, 2, 4] }))));
    expect(screen.queryByText(/Mango a 12° del corredor/)).toBeNull();

    fireEvent.click(boton()!);
    await screen.findByText(/Mango a 12° del corredor/);
    act(() => store!.setTrajEntry([30, 9, 3]));
    expect(screen.queryByText(/Mango a 12° del corredor/)).toBeNull();
  });

  it("si el clip se mueve mientras el servidor calcula, el giro que llega no se aplica", async () => {
    let soltar: () => void = () => {};
    vi.mocked(api.alignClip).mockImplementation(() => new Promise((r) => {
      soltar = () => r({ applicable: true, rotation_deg: 37.5, residual_deg: 12, reason: "" });
    }));
    await conClip();
    marcarTrayectoria();
    fireEvent.click(boton()!);
    await waitFor(() => expect(api.alignClip).toHaveBeenCalledTimes(1));
    act(() => store!.setPlacedClips((p) => p.map((c) => ({ ...c, position: [5, 2, 3] }))));
    await act(async () => { soltar(); });
    expect(await screen.findByText(/cambiaron mientras se calculaba/)).toBeInTheDocument();
    expect(store!.placedClips[0].rotation_deg).toBe(0);
  });

  it("un fallo del servidor se dice y el clip queda como estaba", async () => {
    vi.mocked(api.alignClip).mockRejectedValue(new Error("Sesión 's1' no encontrada"));
    await conClip();
    marcarTrayectoria();
    fireEvent.click(boton()!);
    expect(await screen.findByText(/Sesión 's1' no encontrada/)).toBeInTheDocument();
    expect(store!.placedClips[0].rotation_deg).toBe(0);
  });

  it("con un ensayo preparado, alinear lo tira: acababa en el giro de antes", async () => {
    // Mientras hay ensayo el 3D enseña sus tres piezas EN LUGAR del clip
    // colocado: sin tirarlo, alinear no se vería y el vídeo seguiría de lado.
    const ensayo: ClipAnimationResult = {
      body_url: "/a.vtp", blade_a_url: "/b.vtp", blade_b_url: "/c.vtp",
      hinge: { x: 0, y: 0, z: 0 }, hinge_axis: [0, 0, 1], swing_deg: 21, mechanics_assumed: true,
      sac_frames: [], sac_frames_note: "",
      approach_entry: { x: 30, y: 2, z: 3 }, approach_target: { x: 1, y: 2, z: 6 }, approach_is_default: false,
      position: { x: 1, y: 2, z: 3 }, normal: [0, 0, 1], rotation_deg: 0, clip_name: "NAVARRO T1 10 mm",
    };
    await conClip();
    marcarTrayectoria();
    act(() => store!.setClipRehearsal(ensayo));
    await screen.findByText(/Momento de la maniobra/);
    fireEvent.click(boton()!);
    await screen.findByText(/Mango a 12° del corredor/);
    expect(store!.clipRehearsal).toBeNull();
    expect(screen.getByText(/prepara el ensayo otra vez/i)).toBeInTheDocument();
  });

  it("si el giro ya era ese, el ensayo preparado se queda", async () => {
    vi.mocked(api.alignClip).mockResolvedValue({ applicable: true, rotation_deg: 0, residual_deg: 3, reason: "" });
    await conClip();
    marcarTrayectoria();
    act(() => store!.setClipRehearsal({
      body_url: "/a.vtp", blade_a_url: "/b.vtp", blade_b_url: "/c.vtp",
      hinge: { x: 0, y: 0, z: 0 }, hinge_axis: [0, 0, 1], swing_deg: 21, mechanics_assumed: true,
      sac_frames: [], sac_frames_note: "",
      approach_entry: { x: 30, y: 2, z: 3 }, approach_target: { x: 1, y: 2, z: 6 }, approach_is_default: false,
      position: { x: 1, y: 2, z: 3 }, normal: [0, 0, 1], rotation_deg: 0, clip_name: "NAVARRO T1 10 mm",
    }));
    fireEvent.click(boton()!);
    await screen.findByText(/Mango a 3° del corredor/);
    expect(store!.clipRehearsal).not.toBeNull();
  });
});
