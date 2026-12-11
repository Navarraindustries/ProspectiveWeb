/* Tarea 8 · puntos de entrada de «Comparar lado a lado» en Dispositivos. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MorphometryResult } from "../../api/types";

vi.mock("../../api/client", async (orig) => {
  const mod = await orig<typeof import("../../api/client")>();
  return { ...mod, api: { ...mod.api,
    clipRecommendations: vi.fn(() => new Promise(() => {})),
    listCustomClips: vi.fn(async () => []),
    clipSelection: vi.fn(() => new Promise(() => {})),
    coilRecommendations: vi.fn(() => new Promise(() => {})),
    listStents: vi.fn(async () => []),
    clearDevices: vi.fn(async () => ({ status: "ok" })),
    placedDevices: vi.fn(),
    getTeamDecision: vi.fn(async () => ({ team_decision: null, decided_by: "", other_text: "" })),
  } };
});
import { api } from "../../api/client";
import { DevicesPanel } from "./DevicesPanel";
import { PlanningProvider, usePlanning } from "../../store/planning";

const morpho = {
  neck_origin: { x: 1, y: 2, z: 3 }, principal_axis: [0, 0, 1],
  centroid: { x: 1, y: 2, z: 5 }, dome_height_mm: 4, reliable: true, neck_mm: 4.2,
  plane_origin: { x: 1, y: 2, z: 3 }, plane_normal: { x: 0, y: 0, z: 1 },
  parent_artery_mm: 4.83,
} as unknown as MorphometryResult;

function Sonda() {
  const { comparacion } = usePlanning();
  return <div data-testid="comparacion">{comparacion ? comparacion.familia : "ninguna"}</div>;
}

function montar(opts: { morfo?: MorphometryResult | null; conLineaCentral?: boolean; extra?: ReactNode } = {}) {
  const morfo = opts.morfo === undefined ? morpho : opts.morfo;
  function Seed({ children }: { children: ReactNode }) {
    const { sessionId, setSession, setMorphometry, setCenterlineMesh, setCenterlineArcMm } = usePlanning();
    useEffect(() => {
      if (!sessionId) {
        setSession("s1");
        if (morfo) setMorphometry(morfo);
        if (opts.conLineaCentral) { setCenterlineMesh("/m/cl.vtp"); setCenterlineArcMm(40); }
      }
    }, [sessionId, setSession, setMorphometry, setCenterlineMesh, setCenterlineArcMm]);
    return sessionId ? <>{children}</> : null;
  }
  render(<PlanningProvider><Seed><Sonda />{opts.extra}<DevicesPanel onNext={() => {}} /></Seed></PlanningProvider>);
}

const resumen = (...kinds: string[]) => ({
  remaining: [], mesh_urls: {}, strategy: null, placed_counts: {},
  summary: kinds.map((kind) => ({ kind, label: kind, en_plan: null })),
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.placedDevices).mockResolvedValue(resumen() as never);
});
afterEach(() => { vi.unstubAllGlobals(); });

const comparar = () => screen.getByRole("button", { name: "Comparar…" }) as HTMLButtonElement;
const familia = () => screen.getByTestId("comparacion").textContent;

describe("Comparar… en cada pestaña", () => {
  it("Clips abre la comparación de clips", async () => {
    montar();
    await screen.findByRole("tab", { name: "Clips" });
    fireEvent.click(comparar());
    expect(familia()).toBe("clips");
  });

  it("Clips con morfometría fiable pero sin plano marcado: deshabilitado", async () => {
    montar({ morfo: { ...morpho, plane_origin: null, plane_normal: null } as unknown as MorphometryResult });
    await screen.findByRole("tab", { name: "Clips" });
    expect(comparar()).toBeDisabled();
  });

  it("Clips sin plano del cuello: deshabilitado con el motivo", async () => {
    montar({ morfo: null });
    await screen.findByRole("tab", { name: "Clips" });
    expect(comparar()).toBeDisabled();
    expect(screen.getAllByText(/plano del cuello/i).length).toBeGreaterThan(0);
  });

  it("Stent sobre la línea central abre la de flow diverter", async () => {
    montar({ conLineaCentral: true });
    fireEvent.click(await screen.findByRole("tab", { name: "Stent sobre la línea central" }));
    fireEvent.click(comparar());
    expect(familia()).toBe("fd");
  });

  it("sin línea central: deshabilitado con el motivo", async () => {
    montar();
    fireEvent.click(await screen.findByRole("tab", { name: "Stent sobre la línea central" }));
    expect(comparar()).toBeDisabled();
    expect(screen.getAllByText(/línea central/i).length).toBeGreaterThan(0);
    fireEvent.click(comparar());
    expect(familia()).toBe("ninguna");
  });

  it("WEB abre la de WEB", async () => {
    montar();
    fireEvent.click(await screen.findByRole("tab", { name: "WEB" }));
    fireEvent.click(comparar());
    expect(familia()).toBe("web");
  });

  it("WEB sin cuello medido: deshabilitado con el motivo", async () => {
    montar({ morfo: { ...morpho, neck_mm: 0 } as MorphometryResult });
    fireEvent.click(await screen.findByRole("tab", { name: "WEB" }));
    expect(comparar()).toBeDisabled();
    expect(screen.getByText(/cuello medido/i)).toBeInTheDocument();
  });
});

describe("Comparar colocados", () => {
  const boton = () => screen.getByRole("button", { name: "Comparar colocados" }) as HTMLButtonElement;

  it("con una sola familia está deshabilitado", async () => {
    vi.mocked(api.placedDevices).mockResolvedValue(resumen("clips") as never);
    montar();
    await waitFor(() => expect(api.placedDevices).toHaveBeenCalled());
    expect(boton()).toBeDisabled();
  });

  it("al colocar una segunda familia se activa sin remontar", async () => {
    vi.mocked(api.placedDevices).mockResolvedValue(resumen("clips") as never);
    function Colocar() {
      const { setDeviceMesh } = usePlanning();
      return <button onClick={() => setDeviceMesh("stent", "/m/s.vtp")}>poner-stent</button>;
    }
    montar({ extra: <Colocar /> });
    await waitFor(() => expect(api.placedDevices).toHaveBeenCalled());
    expect(boton()).toBeDisabled();
    vi.mocked(api.placedDevices).mockResolvedValue(resumen("clips", "stent") as never);
    fireEvent.click(screen.getByText("poner-stent"));
    await waitFor(() => expect(boton()).toBeEnabled());
  });

  it("clips y coils: deshabilitado, porque la comparación no enseña los coils", async () => {
    vi.mocked(api.placedDevices).mockResolvedValue(resumen("clips", "coils") as never);
    montar();
    await waitFor(() => expect(api.placedDevices).toHaveBeenCalled());
    // Se deja asentar la respuesta: con el criterio de antes se activaba aquí.
    await new Promise((r) => setTimeout(r, 0));
    expect(boton()).toBeDisabled();
  });

  it("clips y stent: habilitado", async () => {
    vi.mocked(api.placedDevices).mockResolvedValue(resumen("clips", "stent") as never);
    montar();
    await waitFor(() => expect(boton()).toBeEnabled());
  });

  it("una sola lectura de GET /devices al abrir, que también repone lo guardado", async () => {
    vi.mocked(api.placedDevices).mockResolvedValue({
      ...resumen("clips", "stent_cl"), strategy: "stent_cl",
    } as never);
    montar();
    await waitFor(() => expect(boton()).toBeEnabled());
    await new Promise((r) => setTimeout(r, 0));
    expect(api.placedDevices).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("combobox", { name: "Estrategia del equipo" }) as HTMLSelectElement).value).toBe("stent_cl");
  });

  it("elegir o quitar un WEB vuelve a leer las familias colocadas", async () => {
    vi.mocked(api.placedDevices).mockResolvedValue(resumen("clips") as never);
    function CambiarWeb() {
      const { contarCambioWeb } = usePlanning();
      return <button onClick={contarCambioWeb}>cambiar-web</button>;
    }
    montar({ extra: <CambiarWeb /> });
    await waitFor(() => expect(api.placedDevices).toHaveBeenCalled());
    expect(boton()).toBeDisabled();
    vi.mocked(api.placedDevices).mockResolvedValue(resumen("clips", "web") as never);
    fireEvent.click(screen.getByText("cambiar-web"));
    await waitFor(() => expect(boton()).toBeEnabled());
  });

  it("con dos familias se activa y abre «colocados»", async () => {
    vi.mocked(api.placedDevices).mockResolvedValue(resumen("clips", "stent_cl") as never);
    montar();
    await waitFor(() => expect(boton()).toBeEnabled());
    fireEvent.click(boton());
    expect(familia()).toBe("colocados");
  });
});

describe("en móvil", () => {
  it("no se muestra ningún punto de entrada", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({
      matches: q.includes("640"), media: q, addEventListener: () => {}, removeEventListener: () => {},
    }));
    vi.mocked(api.placedDevices).mockResolvedValue(resumen("clips", "stent_cl") as never);
    montar();
    await screen.findByRole("tab", { name: "Clips" });
    expect(screen.queryByRole("button", { name: "Comparar…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Comparar colocados" })).toBeNull();
  });
});
