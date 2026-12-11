/* La vista de comparación: dos escenas con la misma cámara, los selectores, la
   tabla y «Usar en el plan». MeshView es un falso (vtk.js no corre en jsdom)
   que apunta sus props y publica una cámara falsa. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FdOption, WebOption } from "../../api/types";
import type { CameraController, CameraState, MeshLayer } from "../../vtk/MeshView";

const fx = vi.hoisted(() => {
  const api = {
    clipSelection: vi.fn(),
    fdSizing: vi.fn(),
    webSizing: vi.fn(),
    placedDevices: vi.fn(),
    clipAnimation: vi.fn(),
    vistaPreviaFd: vi.fn(),
    vistaPreviaWeb: vi.fn(),
    planClips: vi.fn(),
    putPlacedClips: vi.fn(),
    clipField: vi.fn(),
    deployClStent: vi.fn(),
    elegirWeb: vi.fn(),
  };
  /** Las props de cada MeshView montado, por orden de montaje. */
  const escenas: { layers: MeshLayer[]; camara: CameraController }[] = [];
  const store: Record<string, unknown> = {};
  return { api, escenas, store };
});

vi.mock("../../api/client", () => ({ api: fx.api }));
vi.mock("../../store/planning", () => ({ usePlanning: () => fx.store }));
vi.mock("../../vtk/MeshView", () => ({
  MeshView: (p: { layers: MeshLayer[]; registerCamera?: (c: CameraController | null) => void; onCameraChange?: () => void }) => {
    const [i] = useState(() => {
      const estado: { s: CameraState } = { s: { position: [0, 0, 10], focalPoint: [0, 0, 0], viewUp: [0, 1, 0], viewAngle: 30, parallelScale: 1 } };
      const camara = {
        frame: vi.fn(() => { estado.s = { ...estado.s, focalPoint: [1, 1, 1] }; }),
        setView: vi.fn(),
        getState: vi.fn(() => estado.s),
        setState: vi.fn((s: CameraState) => { estado.s = s; }),
      } as unknown as CameraController;
      fx.escenas.push({ layers: p.layers, camara });
      return fx.escenas.length - 1;
    });
    fx.escenas[i].layers = p.layers;
    const { registerCamera } = p;
    useEffect(() => {
      registerCamera?.(fx.escenas[i].camara);
      return () => registerCamera?.(null);
    }, [i, registerCamera]);
    return <canvas data-testid={`lienzo-${i}`} />;
  },
}));

const { CompareView, VisorOComparacion } = await import("./CompareView");
const { PLAN_CAMBIADO } = await import("./compararDatos");

const fd = (d: number): FdOption =>
  ({ device_id: `fd${d}`, name: "FD", diameter_mm: d, length_mm: 14, fits: true, reason: "", deploy_arc_mm: [3, 19], narrow_end_note: "" }) as FdOption;
const web = (w: number): WebOption =>
  ({ shape: "SL", width_mm: w, height_mm: 4, label: `WEB SL ${w} × 4 mm`, added_mm: 1, target_height_mm: 3, dav: 0.5, note: "" }) as WebOption;

const BASE = {
  vasos: { url: "/data/s/vasos.vtp", color: [0.6, 0.7, 0.7] as [number, number, number], opacity: 0.45 },
  saco: { url: "/data/s/saco.vtp", color: [0.2, 0.8, 0.4] as [number, number, number], opacity: 0.5, id: "sac", silhouette: true },
  dispositivo: (p: { id: string; url: string; userMatrix?: number[] }): MeshLayer =>
    ({ url: p.url, color: [0.9, 0.8, 0.4], opacity: 1, id: p.id, userMatrix: p.userMatrix }),
};
const ORIENTACION = { direction: null, manual: null };
const ENCUADRE = { centro: [1, 2, 3] as [number, number, number], radioMm: 12 };

function ponerStore(extra: Record<string, unknown> = {}) {
  for (const k of Object.keys(fx.store)) delete fx.store[k];
  Object.assign(fx.store, {
    sessionId: "s", caseId: null, morphometry: null, placedClips: [], clipPlan: null, trajEntry: null, trajTarget: null,
    clipSelection: null, setClipSelection: vi.fn(),
    deviceMeshes: { clips: null, coils: null, stent: null }, cambiosEstrategia: 0, cambiosWeb: 0, contarCambioWeb: vi.fn(),
    setClipPlan: vi.fn(), setPlannedClips: vi.fn(), setDeviceMesh: vi.fn(), epocaActual: () => 0,
    setPlacedClips: vi.fn(), setClipField: vi.fn(), setSelectedClipKey: vi.fn(), subirRefrescoDispositivos: vi.fn(),
    ...extra,
  });
}

function montar(familia: "clips" | "fd" | "web" | "colocados", onSalir = vi.fn()) {
  const r = render(<CompareView familia={familia} onSalir={onSalir} base={BASE} orientation={ORIENTACION} encuadre={ENCUADRE} />);
  return { ...r, onSalir };
}

/** Las dos columnas, por su escena. */
const columna = (lado: 0 | 1) => screen.getByTestId(`comparar-columna-${lado}`);

beforeEach(() => {
  fx.escenas.length = 0;
  for (const f of Object.values(fx.api)) f.mockReset();
  ponerStore();
  fx.api.fdSizing.mockResolvedValue({ options: [fd(3.5), fd(4)] });
  fx.api.placedDevices.mockResolvedValue({ summary: [], mesh_urls: {}, strategy: null });
  fx.api.vistaPreviaFd.mockImplementation(async (_s: string, r: { slot: number }) => ({
    stent_mesh_url: `/data/s/cl_stent_cmp_${r.slot}.vtp?v=1`, apposition: null,
  }));
  fx.api.webSizing.mockResolvedValue({ options: [web(6), web(7)], chosen: null, within_indication: true });
  fx.api.vistaPreviaWeb.mockImplementation(async (_s: string, r: { slot: number }) => ({ mesh_url: `/data/s/web_cmp_${r.slot}.vtp`, reason: "" }));
});
afterEach(() => cleanup());

describe("CompareView: los candidatos", () => {
  it("selección que tarda: «Calculando candidatos…» hasta que llega", async () => {
    let soltar: (v: unknown) => void = () => undefined;
    fx.api.clipSelection.mockReturnValue(new Promise((r) => { soltar = r; }));
    fx.api.clipAnimation.mockResolvedValue({
      body_url: "/b", blade_a_url: "/a", blade_b_url: "/bb", position: { x: 0, y: 0, z: 0 }, normal: [0, 0, 1], rotation_deg: 0, sac_frames: [],
    });
    montar("clips");
    expect(screen.getByText("Calculando candidatos…")).toBeInTheDocument();
    await act(async () => {
      soltar({ recommended: [
        { clip_id: "a", clip_name: "Clip a", criteria: [], fit: null },
        { clip_id: "b", clip_name: "Clip b", criteria: [], fit: null },
      ], rejected: [] });
    });
    await waitFor(() => expect(screen.queryByText("Calculando candidatos…")).not.toBeInTheDocument());
    // La selección recién pedida va a la caché del store.
    expect(fx.store.setClipSelection).toHaveBeenCalledTimes(1);
    expect(within(columna(0)).getAllByText("Clip a").length).toBeGreaterThan(0);
    expect(within(columna(1)).getAllByText("Clip b").length).toBeGreaterThan(0);
  });

  it("selección que falla: el motivo del servidor", async () => {
    fx.api.clipSelection.mockRejectedValue(new Error("Sin plano del cuello no hay comprobación geométrica"));
    montar("clips");
    expect(await screen.findByText("Sin plano del cuello no hay comprobación geométrica")).toBeInTheDocument();
    expect(screen.queryByText("Calculando candidatos…")).not.toBeInTheDocument();
  });

  it("con la selección en la caché no la vuelve a pedir", async () => {
    ponerStore({ clipSelection: { recommended: [{ clip_id: "a", clip_name: "Clip a", criteria: [], fit: null }], rejected: [] } });
    fx.api.clipAnimation.mockResolvedValue({
      body_url: "/b", blade_a_url: "/a", blade_b_url: "/bb", position: { x: 0, y: 0, z: 0 }, normal: [0, 0, 1], rotation_deg: 0, sac_frames: [],
    });
    montar("clips");
    await waitFor(() => expect(fx.escenas.length).toBe(2));
    expect(fx.api.clipSelection).not.toHaveBeenCalled();
  });

  it("cambiar de candidato pide su vista previa en su hueco", async () => {
    montar("fd");
    await waitFor(() => expect(fx.api.vistaPreviaFd).toHaveBeenCalledTimes(2));
    const huecos = fx.api.vistaPreviaFd.mock.calls.map((c) => [c[1].diameter_mm, c[1].slot]);
    expect(huecos).toEqual(expect.arrayContaining([[3.5, 0], [4, 1]]));
    // A pasa a la talla de 4 mm: se pide en el hueco 0.
    fireEvent.change(within(columna(0)).getByRole("combobox"), { target: { value: "1" } });
    await waitFor(() => expect(fx.api.vistaPreviaFd).toHaveBeenCalledTimes(3));
    expect(fx.api.vistaPreviaFd.mock.calls[2][1]).toMatchObject({ diameter_mm: 4, slot: 0 });
    expect(fx.api.deployClStent).not.toHaveBeenCalled();
    expect(fx.api.planClips).not.toHaveBeenCalled();
    expect(fx.api.elegirWeb).not.toHaveBeenCalled();
  });

  it("vista previa que falla: esa escena dice el motivo y la tabla sigue", async () => {
    fx.api.vistaPreviaFd.mockImplementation(async (_s: string, r: { slot: number }) => {
      if (r.slot === 1) throw new Error("El tramo se sale de la línea central");
      return { stent_mesh_url: "/data/s/cl_stent_cmp_0.vtp", apposition: null };
    });
    montar("fd");
    expect(await within(columna(1)).findByText("El tramo se sale de la línea central")).toBeInTheDocument();
    expect(within(columna(0)).queryByText("El tramo se sale de la línea central")).not.toBeInTheDocument();
    const tabla = screen.getByRole("table");
    expect(within(tabla).getByText("Si cabe")).toBeInTheDocument();
    expect(screen.getByText("Distancias estimadas sobre imagen previa a la cirugía. La comparación no se guarda.")).toBeInTheDocument();
  });
});

describe("CompareView: las dos escenas", () => {
  it("dos MeshView, con las mismas capas de vasos y saco y distinto dispositivo; sin piel ni hueso", async () => {
    montar("fd");
    await waitFor(() => {
      expect(fx.escenas).toHaveLength(2);
      expect(fx.escenas[0].layers.some((l) => l.url.includes("cl_stent_cmp_0"))).toBe(true);
      expect(fx.escenas[1].layers.some((l) => l.url.includes("cl_stent_cmp_1"))).toBe(true);
    });
    const [a, b] = fx.escenas.map((e) => e.layers);
    expect(a[0]).toEqual(b[0]);
    expect(a[0].url).toBe("/data/s/vasos.vtp");
    expect(a.find((l) => l.id === "sac")?.url).toBe("/data/s/saco.vtp");
    expect(b.find((l) => l.id === "sac")?.url).toBe("/data/s/saco.vtp");
    for (const capas of [a, b]) {
      expect(capas.some((l) => l.entorno)).toBe(false);
      expect(capas.some((l) => /cabeza|piel|hueso|head|skin|bone/i.test(l.url + (l.id ?? "")))).toBe(false);
    }
  });

  it("la cámara: encuadra la lesión en las dos y «Encuadrar» las devuelve", async () => {
    montar("fd");
    await waitFor(() => expect(fx.escenas).toHaveLength(2));
    const [a, b] = fx.escenas.map((e) => e.camara);
    await waitFor(() => expect(a.frame).toHaveBeenCalledWith(ENCUADRE.centro, ENCUADRE.radioMm));
    const inicial = a.getState();
    expect(b.setState).toHaveBeenCalledWith(inicial);
    (a.setState as ReturnType<typeof vi.fn>).mockClear();
    (b.setState as ReturnType<typeof vi.fn>).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Encuadrar" }));
    expect(a.setState).toHaveBeenCalledWith(inicial);
    expect(b.setState).toHaveBeenCalledWith(inicial);
  });

  it("pérdida de contexto: la escena 1 lo dice y la 0 sigue", async () => {
    montar("fd");
    await waitFor(() => expect(fx.escenas).toHaveLength(2));
    const MSG = "La escena se ha quedado sin memoria gráfica: sal y vuelve a entrar";
    act(() => { screen.getByTestId("lienzo-1").dispatchEvent(new Event("webglcontextlost")); });
    expect(within(columna(1)).getByText(MSG)).toBeInTheDocument();
    expect(within(columna(0)).queryByText(MSG)).not.toBeInTheDocument();
    expect(screen.getByTestId("lienzo-0")).toBeInTheDocument();
  });

  it("las escenas se quedan con la mayor parte del alto; la tabla va debajo, acotada y con su propio scroll", async () => {
    montar("fd");
    await waitFor(() => expect(screen.getByRole("table")).toBeInTheDocument());
    const escenas = screen.getByTestId("comparar-escenas");
    const tabla = screen.getByTestId("comparar-tabla");
    // En una ventana baja (1366 × 595) las escenas quedaban en ~140 px y la tabla
    // pisaba los vasos: las escenas no bajan del 55 % del alto…
    expect(escenas.style.minHeight).toBe("55%");
    // …y la tabla, debajo, no crece más allá de lo que queda: se desplaza dentro.
    expect(escenas.compareDocumentPosition(tabla) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tabla.style.overflow).toBe("auto");
    expect(parseFloat(tabla.style.minHeight)).toBe(0);
    expect(tabla.style.flex).toBe("0 1 auto");
    // Las cajas de las escenas no imponen un alto fijo que las haga desbordar bajo la tabla.
    for (const lado of [0, 1]) {
      expect(parseFloat(screen.getByTestId(`comparar-escena-${lado}`).style.minHeight)).toBe(0);
    }
  });

  it("el WEB va rotulado «Ilustrativo»", async () => {
    montar("web");
    await waitFor(() => expect(within(columna(0)).getByText("Ilustrativo")).toBeInTheDocument());
  });
});

describe("CompareView: Usar en el plan", () => {
  it("pide confirmación con el diálogo de la app; al confirmar aplica y sale", async () => {
    fx.api.deployClStent.mockResolvedValue({ stent_mesh_url: "/data/s/cl_stent.vtp" });
    const { onSalir } = montar("fd");
    await waitFor(() => expect(fx.api.vistaPreviaFd).toHaveBeenCalledTimes(2));
    fireEvent.click(within(columna(1)).getByRole("button", { name: "Usar en el plan" }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(within(dialogo).getByText("¿Pasar «FD 4 × 14 mm» al plan?")).toBeInTheDocument();
    expect(fx.api.deployClStent).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(within(dialogo).getByRole("button", { name: "Usar en el plan" })); });
    await waitFor(() => expect(onSalir).toHaveBeenCalledTimes(1));
    expect(fx.api.deployClStent).toHaveBeenCalledWith("s", expect.objectContaining({
      stent_diameter_mm: 4, start_arc_mm: 3, end_arc_mm: 19, catalogue_length_mm: 14,
    }));
    expect(fx.store.subirRefrescoDispositivos).toHaveBeenCalledTimes(1);
    // El cambio de plan que provoca él mismo no se toma por «el plan ha cambiado».
    expect(onSalir).not.toHaveBeenCalledWith(PLAN_CAMBIADO);
  });

  it("WEB: al confirmar elige la talla, cuenta el cambio de WEB y sale sin «El plan ha cambiado»", async () => {
    fx.api.elegirWeb.mockResolvedValue({ shape: "SL", width_mm: 7, height_mm: 4, label: "WEB SL 7 × 4 mm", mesh_url: "/m.stl" });
    const contarCambioWeb = vi.fn(() => { fx.store.cambiosWeb = 1; });
    fx.store.contarCambioWeb = contarCambioWeb;
    const { onSalir, rerender } = montar("web");
    await waitFor(() => expect(fx.api.vistaPreviaWeb).toHaveBeenCalledTimes(2));
    fireEvent.click(within(columna(1)).getByRole("button", { name: "Usar en el plan" }));
    const dialogo = await screen.findByRole("alertdialog");
    await act(async () => { fireEvent.click(within(dialogo).getByRole("button", { name: "Usar en el plan" })); });
    await waitFor(() => expect(onSalir).toHaveBeenCalledTimes(1));
    expect(contarCambioWeb).toHaveBeenCalledTimes(1);
    rerender(<CompareView familia="web" onSalir={onSalir} base={BASE} orientation={ORIENTACION} encuadre={ENCUADRE} />);
    expect(onSalir).not.toHaveBeenCalledWith(PLAN_CAMBIADO);
  });

  it("si falla, sigue abierto con el motivo y el plan no cambia", async () => {
    fx.api.deployClStent.mockRejectedValue(new Error("El servidor no pudo desplegar"));
    const { onSalir } = montar("fd");
    await waitFor(() => expect(fx.api.vistaPreviaFd).toHaveBeenCalledTimes(2));
    fireEvent.click(within(columna(0)).getByRole("button", { name: "Usar en el plan" }));
    const dialogo = await screen.findByRole("alertdialog");
    await act(async () => { fireEvent.click(within(dialogo).getByRole("button", { name: "Usar en el plan" })); });
    expect(await screen.findByText("El servidor no pudo desplegar")).toBeInTheDocument();
    expect(onSalir).not.toHaveBeenCalled();
    expect(fx.store.setDeviceMesh).not.toHaveBeenCalled();
    expect(fx.store.subirRefrescoDispositivos).not.toHaveBeenCalled();
  });

  it("un clip que ya está colocado no lleva el botón; el candidato nuevo sí", async () => {
    ponerStore({
      placedClips: [{ key: 1, clip_id: "a", name: "Clip a", position: [0, 0, 0], rotation_deg: 0, azimuthDeg: 0, elevationDeg: 0 }],
      clipSelection: { recommended: [
        { clip_id: "a", clip_name: "Clip a", criteria: [], fit: null },
        { clip_id: "b", clip_name: "Clip b", criteria: [], fit: null },
      ], rejected: [] },
    });
    fx.api.clipAnimation.mockResolvedValue({
      body_url: "/b", blade_a_url: "/a", blade_b_url: "/bb", position: { x: 0, y: 0, z: 0 }, normal: [0, 0, 1], rotation_deg: 0, sac_frames: [],
    });
    montar("clips");
    await waitFor(() => expect(within(columna(1)).getAllByText("Clip b").length).toBeGreaterThan(0));
    // A es el colocado: sustituirlo por sí mismo (o por otro colocado) dejaría dos clips iguales.
    expect(within(columna(0)).queryByRole("button", { name: "Usar en el plan" })).not.toBeInTheDocument();
    expect(within(columna(1)).getByRole("button", { name: "Usar en el plan" })).toBeInTheDocument();
  });

  it("en «colocados» no hay botón", async () => {
    fx.api.placedDevices.mockResolvedValue({
      summary: [{ kind: "stent_cl", label: "FD · 4 × 14 mm", en_plan: true }, { kind: "clips", label: "Clip a", en_plan: false }],
      mesh_urls: { stent: "/data/s/stent.vtp", clips: "/data/s/clips.vtp" }, strategy: "stent_cl",
    });
    montar("colocados");
    await waitFor(() => expect(fx.escenas).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "Usar en el plan" })).not.toBeInTheDocument();
  });
});

describe("CompareView: salir", () => {
  it("«Salir de la comparación» y Esc llaman a onSalir sin ninguna llamada de limpieza", async () => {
    const { onSalir } = montar("fd");
    await waitFor(() => expect(fx.api.vistaPreviaFd).toHaveBeenCalledTimes(2));
    const llamadas = () => Object.values(fx.api).reduce((n, f) => n + f.mock.calls.length, 0);
    const antes = llamadas();
    fireEvent.click(screen.getByRole("button", { name: "Salir de la comparación" }));
    expect(onSalir).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onSalir).toHaveBeenCalledTimes(2);
    // Ruling A: no hay ruta de limpieza; los ficheros de comparación se
    // sobrescriben al volver y se borran con las invalidaciones del servidor.
    expect(llamadas()).toBe(antes);
  });

  it("si cambia el plan mientras se compara, sale con «El plan ha cambiado…»", async () => {
    const { onSalir, rerender } = montar("fd");
    await waitFor(() => expect(fx.escenas).toHaveLength(2));
    expect(onSalir).not.toHaveBeenCalled();
    fx.store.deviceMeshes = { clips: "/data/s/clips_2.vtp", coils: null, stent: null };
    rerender(<CompareView familia="fd" onSalir={onSalir} base={BASE} orientation={ORIENTACION} encuadre={ENCUADRE} />);
    expect(onSalir).toHaveBeenCalledWith(PLAN_CAMBIADO);
  });

  it("si se elige o se quita un WEB en el panel mientras se compara, también sale", async () => {
    const { onSalir, rerender } = montar("web");
    await waitFor(() => expect(fx.escenas).toHaveLength(2));
    fx.store.cambiosWeb = 1;
    rerender(<CompareView familia="web" onSalir={onSalir} base={BASE} orientation={ORIENTACION} encuadre={ENCUADRE} />);
    expect(onSalir).toHaveBeenCalledWith(PLAN_CAMBIADO);
  });
});

describe("Viewer: la rejilla o la comparación", () => {
  it("con `comparacion` no se monta la rejilla; al ponerlo a null vuelve con la misma distribución y la cámara", () => {
    const montajes: string[] = [];
    function Rejilla({ layout }: { layout: string }) {
      useEffect(() => { montajes.push(layout); }, [layout]);
      return <div data-testid="rejilla">{layout}</div>;
    }
    const guardada = { position: [9, 9, 9] } as unknown as CameraState;
    const leer = vi.fn(() => guardada);
    const reponer = vi.fn();
    const cerrar = vi.fn();
    const salir = vi.fn();
    const Arbol = ({ comparacion }: { comparacion: { familia: "fd" } | null }) => (
      <VisorOComparacion
        comparacion={comparacion}
        puedeComparar
        cerrar={cerrar}
        salir={salir}
        rejilla={() => <Rejilla layout="principal-derecha" />}
        comparar={(_c, salirDelModo) => <button data-testid="comparar" onClick={() => salirDelModo()}>salir</button>}
        leerCamara={leer}
        reponerCamara={reponer}
      />
    );
    const { rerender } = render(<Arbol comparacion={null} />);
    expect(cerrar).not.toHaveBeenCalled();
    expect(screen.getByTestId("rejilla")).toBeInTheDocument();
    rerender(<Arbol comparacion={{ familia: "fd" }} />);
    expect(screen.queryByTestId("rejilla")).not.toBeInTheDocument();
    expect(screen.getByTestId("comparar")).toBeInTheDocument();
    expect(leer).toHaveBeenCalledTimes(1);
    // Salida explícita (el botón, Esc, «Usar en el plan»…): avisa al visor, que
    // cierra la comparación.
    fireEvent.click(screen.getByTestId("comparar"));
    expect(salir).toHaveBeenCalledTimes(1);
    rerender(<Arbol comparacion={null} />);
    expect(screen.getByTestId("rejilla")).toHaveTextContent("principal-derecha");
    expect(montajes).toEqual(["principal-derecha", "principal-derecha"]);
    expect(reponer).toHaveBeenCalledWith(guardada);
    expect(cerrar).not.toHaveBeenCalled();
  });

  it("salir sin pasar por la comparación (reset de sesión, otro paso u otra serie) no repone la cámara de trabajo", () => {
    const guardada = { position: [9, 9, 9] } as unknown as CameraState;
    const reponer = vi.fn();
    const salir = vi.fn((aviso?: string) => aviso);
    const Arbol = ({ comparacion }: { comparacion: { familia: "fd" } | null }) => (
      <VisorOComparacion
        comparacion={comparacion}
        puedeComparar
        cerrar={vi.fn()}
        salir={salir}
        rejilla={() => <div data-testid="rejilla" />}
        comparar={(_c, salirDelModo) => <button data-testid="comparar" onClick={() => salirDelModo(PLAN_CAMBIADO)}>salir</button>}
        leerCamara={() => guardada}
        reponerCamara={reponer}
      />
    );
    const { rerender } = render(<Arbol comparacion={null} />);
    rerender(<Arbol comparacion={{ familia: "fd" }} />);
    // El store la cierra por fuera: la cámara guardada se descarta.
    rerender(<Arbol comparacion={null} />);
    expect(screen.getByTestId("rejilla")).toBeInTheDocument();
    expect(reponer).not.toHaveBeenCalled();
    // Una salida explícita después sí la repone, y con su aviso.
    rerender(<Arbol comparacion={{ familia: "fd" }} />);
    fireEvent.click(screen.getByTestId("comparar"));
    expect(salir).toHaveBeenCalledWith(PLAN_CAMBIADO);
    rerender(<Arbol comparacion={null} />);
    expect(reponer).toHaveBeenCalledTimes(1);
    expect(reponer).toHaveBeenCalledWith(guardada);
  });

  it("cambiar de familia con la comparación abierta la vuelve a montar entera", () => {
    const montajes: string[] = [];
    function Vista({ familia }: { familia: string }) {
      const [inicial] = useState(familia);
      useEffect(() => { montajes.push(inicial); }, [inicial]);
      return <div data-testid="comparar">{inicial}</div>;
    }
    const leer = vi.fn(() => null);
    const Arbol = ({ familia }: { familia: "fd" | "web" | null }) => (
      <VisorOComparacion
        comparacion={familia ? { familia } : null}
        puedeComparar
        cerrar={vi.fn()}
        salir={vi.fn()}
        rejilla={() => <div data-testid="rejilla" />}
        comparar={(c) => <Vista familia={c.familia} />}
        leerCamara={leer}
        reponerCamara={vi.fn()}
      />
    );
    const { rerender } = render(<Arbol familia={null} />);
    rerender(<Arbol familia="fd" />);
    rerender(<Arbol familia="web" />);
    // Nada de escenas de la familia anterior: es otra vista, recién montada.
    expect(screen.getByTestId("comparar")).toHaveTextContent("web");
    expect(montajes).toEqual(["fd", "web"]);
    // Sigue siendo la misma comparación: la cámara de trabajo no se vuelve a leer.
    expect(leer).toHaveBeenCalledTimes(1);
  });

  it("si la malla desaparece con la comparación abierta, la cierra en el store y vuelve la rejilla", () => {
    const cerrar = vi.fn();
    const Arbol = ({ puede }: { puede: boolean }) => (
      <VisorOComparacion
        comparacion={{ familia: "fd" }}
        puedeComparar={puede}
        cerrar={cerrar}
        salir={vi.fn()}
        rejilla={() => <div data-testid="rejilla" />}
        comparar={() => <div data-testid="comparar" />}
        leerCamara={() => null}
        reponerCamara={() => undefined}
      />
    );
    const { rerender } = render(<Arbol puede />);
    expect(screen.getByTestId("comparar")).toBeInTheDocument();
    rerender(<Arbol puede={false} />);
    expect(cerrar).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("rejilla")).toBeInTheDocument();
  });
});
