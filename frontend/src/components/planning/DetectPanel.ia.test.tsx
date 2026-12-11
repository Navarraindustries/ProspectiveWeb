/* La IA en el panel de Detección: un bloque por estado, las insignias de los que
   coinciden, «Solo los señala la IA», y cuándo se pregunta al servidor. */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AneurysmCandidate, IaCandidato, IaDeteccion, LesionConfirmation, SeriesInfo } from "../../api/types";

const api = vi.hoisted(() => ({
  detect: vi.fn(), clearDetection: vi.fn(), iaDeteccion: vi.fn(), iniciarIaDeteccion: vi.fn(),
  cancelarIaDeteccion: vi.fn(), confirmLesion: vi.fn(), currentLesion: vi.fn(), lesionSummary: vi.fn(),
}));
vi.mock("../../api/client", () => ({ api }));
// El progreso de la detección geométrica tiene su propia prueba; aquí no se pregunta por él.
vi.mock("../../api/progress", () => ({ CONNECTION_LOST: {}, useProgress: () => null }));

import { DetectPanel } from "./DetectPanel";
import { IaBloque } from "./IaDeteccion";
import { PlanningProvider, usePlanning } from "../../store/planning";

const geo = (id: string, rank: number): AneurysmCandidate => ({
  id, center_mm: { x: rank, y: 0, z: 0 }, max_diameter_mm: 5.2, confidence: 0.6, dome_mesh_url: `/m/${id}.vtp`,
  selected: false, channels: ["calibre"], patch_kind: "locator", rank, veto: null,
});
const sitio = (id: string, extra: Partial<IaCandidato> = {}): IaCandidato => ({
  id, center_mm: { x: 10, y: 20, z: 30 }, volumen_mm3: 308.4, confianza: 0.99, mesh_url: `/m/${id}.vtp`,
  en_vaso: true, coincide_con: null, distancia_mm: null, ...extra,
});
const ia = (estado: IaDeteccion["estado"], extra: Partial<IaDeteccion> = {}): IaDeteccion => ({
  estado, motivo: null, avance: null, candidatos: [], calculado_el: null, segundos: null, modelo: null, ...extra,
});
const listo = (candidatos: IaCandidato[], extra: Partial<IaDeteccion> = {}) =>
  ia("listo", { candidatos, calculado_el: "2026-12-10T11:01:00", segundos: 2620, modelo: "nnU-Net", ...extra });
const tres = [
  sitio("ia-001", { coincide_con: "cand-001", distancia_mm: 0.7 }),
  sitio("ia-002"),
  sitio("ia-003", { en_vaso: false, mesh_url: "", center_mm: { x: 1, y: 2, z: 3 } }),
];

let planning: ReturnType<typeof usePlanning>;
function Seed({ children, modality }: { children: ReactNode; modality: string }) {
  const p = usePlanning();
  planning = p;
  useEffect(() => {
    if (p.sessionId) return;
    p.setSession("s1");
    p.setSeries({ series_id: "1.2", modality } as SeriesInfo);
  });
  // Se quita al cerrar la sesión, como hace el quirófano.
  return p.sessionId ? <>{children}</> : null;
}
async function montar(modality = "CT") {
  const r = render(<PlanningProvider><Seed modality={modality}><DetectPanel onNext={() => {}} /></Seed></PlanningProvider>);
  await act(async () => {});
  return r;
}
const bloque = () => screen.queryByRole("region", { name: "IA en la detección" });
const ROTULO = "IA en pruebas · solo investigación";

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  api.detect.mockResolvedValue({ found: true, candidates: [geo("cand-001", 1), geo("cand-002", 2)], rejected: [], morphometry_invalidated: false, diagnostics: null });
  api.clearDetection.mockResolvedValue({});
  api.currentLesion.mockResolvedValue(null);
  api.lesionSummary.mockResolvedValue({ confirmed: 0, first: 0, top3: 0, missed: 0 });
  api.iaDeteccion.mockResolvedValue(ia("sin_calcular"));
});
afterEach(() => { vi.useRealTimers(); });

describe("la pantalla de hoy no cambia", () => {
  it.each(["no_disponible", "no_aplica"] as const)("en «%s» sale exactamente lo mismo que sin IA", async (estado) => {
    const sin = await montar("XA");
    expect(api.iaDeteccion).not.toHaveBeenCalled();   // sin TC ni se pregunta
    const html = sin.container.innerHTML;
    expect(html).toContain("Candidato 1");
    sin.unmount();
    api.iaDeteccion.mockResolvedValue(ia(estado, { motivo: "Un motivo que no se dice." }));
    const con = await montar("CT");
    expect(api.iaDeteccion).toHaveBeenCalled();
    expect(con.container.innerHTML).toBe(html);
    expect(bloque()).toBeNull();
  });

  it("si el servidor no contesta tampoco", async () => {
    api.iaDeteccion.mockRejectedValue(new Error("sin red"));
    await montar();
    expect(screen.getByText("Candidato 1")).toBeInTheDocument();
    expect(bloque()).toBeNull();
    expect(screen.queryByText("sin red")).toBeNull();
  });
});

describe("cada estado del bloque", () => {
  it("sin calcular: botón, nota y rótulo de investigación; el botón empieza el cálculo", async () => {
    api.iniciarIaDeteccion.mockResolvedValue(ia("en_curso"));
    await montar();
    const b = bloque()!;
    expect(within(b).getByText(ROTULO)).toBeInTheDocument();
    expect(b).toHaveTextContent("Lee la angio-TC corte a corte. En este equipo tarda unos 40 minutos; puede seguir trabajando.");
    await act(async () => { fireEvent.click(within(b).getByRole("button", { name: "Buscar con IA" })); });
    expect(api.iniciarIaDeteccion).toHaveBeenCalledWith("s1");
    expect(within(bloque()!).getByRole("progressbar")).toBeInTheDocument();
  });

  it("si hay otro estudio en marcha, enseña el mensaje del servidor y deja el botón", async () => {
    api.iniciarIaDeteccion.mockRejectedValue(new Error("Se está calculando otro estudio."));
    await montar();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Buscar con IA" })); });
    expect(bloque()).toHaveTextContent("Se está calculando otro estudio.");
    expect(screen.getByRole("button", { name: "Buscar con IA" })).toBeEnabled();
  });

  it("en curso: los bloques hechos, lo que queda y «Cancelar»", async () => {
    api.iaDeteccion.mockResolvedValue(ia("en_curso", { avance: { hecho: 12, total: 150, quedan_s: 1900 } }));
    api.cancelarIaDeteccion.mockResolvedValue(ia("sin_calcular"));
    await montar();
    const b = bloque()!;
    expect(b).toHaveTextContent("12 de 150 bloques · quedan unos 32 minutos");
    expect(within(b).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "8");
    expect(within(b).getByText(ROTULO)).toBeInTheDocument();
    await act(async () => { fireEvent.click(within(b).getByRole("button", { name: "Cancelar" })); });
    expect(api.cancelarIaDeteccion).toHaveBeenCalledWith("s1");
    expect(screen.getByRole("button", { name: "Buscar con IA" })).toBeInTheDocument();
  });

  it("en curso sin avance todavía: la barra no inventa por dónde va", async () => {
    api.iaDeteccion.mockResolvedValue(ia("en_curso"));
    await montar();
    expect(within(bloque()!).getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    expect(bloque()).not.toHaveTextContent("bloques");
  });

  it("listo: cuántos sitios, cuántos coinciden y cuándo se calculó", async () => {
    api.iaDeteccion.mockResolvedValue(listo(tres));
    await montar();
    const b = bloque()!;
    expect(b).toHaveTextContent("La IA señala 3 sitios · 1 coincide con la geometría");
    expect(b).toHaveTextContent("Calculado el 10-12-2026");
    expect(within(b).getByText(ROTULO)).toBeInTheDocument();
    expect(within(b).getByRole("button", { name: "Ver la detección" })).toBeInTheDocument();
  });

  it("«Ver la detección» llama a quien la pide", () => {
    const onVer = vi.fn();
    render(<IaBloque ia={listo(tres)} coinciden={1} enviando={false} error={null} onBuscar={() => {}} onCancelar={() => {}} onVer={onVer} />);
    fireEvent.click(screen.getByRole("button", { name: "Ver la detección" }));
    expect(onVer).toHaveBeenCalledTimes(1);
  });

  it("listo sin sitios", async () => {
    api.iaDeteccion.mockResolvedValue(listo([]));
    await montar();
    expect(bloque()).toHaveTextContent("La IA no señala ningún sitio.");
    expect(within(bloque()!).getByText(ROTULO)).toBeInTheDocument();
    expect(screen.queryByText("Solo los señala la IA")).toBeNull();
  });

  it("error: el motivo y «Reintentar»", async () => {
    api.iaDeteccion.mockResolvedValue(ia("error", { motivo: "El cálculo se interrumpió." }));
    api.iniciarIaDeteccion.mockResolvedValue(ia("en_curso"));
    await montar();
    expect(bloque()).toHaveTextContent("El cálculo se interrumpió.");
    expect(within(bloque()!).getByText(ROTULO)).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Reintentar" })); });
    expect(api.iniciarIaDeteccion).toHaveBeenCalledWith("s1");
  });
});

describe("los sitios", () => {
  beforeEach(() => { api.iaDeteccion.mockResolvedValue(listo(tres)); });
  const solo = () => screen.getByRole("group", { name: "Solo los señala la IA" });

  it("el geométrico que la IA también señala lleva la insignia «IA»; los demás no", async () => {
    await montar();
    const tarjeta = (n: string) => screen.getByRole("button", { name: `Elegir ${n}` });
    const insignia = within(tarjeta("Candidato 1")).getByTitle("La IA también señala este sitio");
    expect(insignia).toHaveTextContent("IA");
    expect(insignia.style.color).toBe("var(--ia)");
    expect(within(tarjeta("Candidato 2")).queryByTitle("La IA también señala este sitio")).toBeNull();
  });

  it("los que solo ve la IA van aparte, numerados; el que no está sobre un vaso lo dice", async () => {
    await montar();
    expect(within(solo()).getByText("Sitio 1")).toBeInTheDocument();
    expect(within(solo()).getByText("Sitio 2")).toBeInTheDocument();
    expect(within(solo()).queryByText("Sitio 3")).toBeNull();
    expect(within(solo()).getAllByText("No está sobre un vaso segmentado")).toHaveLength(1);
  });

  it("sin malla segmentada se dice el motivo del servidor, no que el sitio no está sobre un vaso", async () => {
    api.iaDeteccion.mockResolvedValue(listo([sitio("ia-001", { en_vaso: false, mesh_url: "" })], { motivo: "Segmenta el estudio para ver las zonas." }));
    await montar();
    expect(bloque()).toHaveTextContent("Segmenta el estudio para ver las zonas.");
    expect(screen.queryByText("No está sobre un vaso segmentado")).toBeNull();
  });

  it("ni el tamaño ni la confianza de la IA se enseñan", async () => {
    await montar();
    for (const el of [bloque()!, solo()]) {
      expect(el.textContent).not.toMatch(/%|mm|308|99/);
      expect(el.innerHTML).not.toMatch(/confianza|volumen/i);
    }
  });

  it("«Ver» pide al visor que vaya al sitio", async () => {
    const pedido = vi.fn();
    const on = (e: Event) => pedido((e as CustomEvent).detail);
    window.addEventListener("viewer:ver-punto", on);
    await montar();
    fireEvent.click(within(solo()).getAllByRole("button", { name: /^Ver/ })[0]);
    expect(pedido).toHaveBeenCalledWith([10, 20, 30]);
    window.removeEventListener("viewer:ver-punto", on);
  });

  it("«Marcar como lesión» lo registra como un punto marcado a mano y queda en la lista", async () => {
    api.confirmLesion.mockResolvedValue({
      id: 7, session_id: "s1", imaging_study_id: null, source: "marked", position: { x: 10, y: 20, z: 30 },
      candidate_id: "cand-003", candidate_rank: null, n_candidates: 2, channels: "manual", modality: "CT",
      reproducible: true, created_at: "2026-12-10T10:00:00", created_by: "admin",
    } as LesionConfirmation);
    await montar();
    await act(async () => { fireEvent.click(within(solo()).getAllByRole("button", { name: /^Marcar/ })[0]); });
    expect(api.confirmLesion).toHaveBeenCalledWith(expect.objectContaining({ source: "marked", position: { x: 10, y: 20, z: 30 } }));
    expect(screen.getByText("Marcado a mano")).toBeInTheDocument();
    expect(planning.selectedCandidate).toBe(2);
    // Ese ya no se vuelve a ofrecer; el otro, sí.
    expect(within(solo()).getAllByRole("button", { name: /^Marcar/ })).toHaveLength(1);
    expect(within(solo()).getByText("Ya está en la lista")).toBeInTheDocument();
  });
});

describe("cuándo se pregunta", () => {
  it("al entrar, y otra vez tras re-detectar: cambian las coincidencias", async () => {
    api.iaDeteccion.mockResolvedValue(listo(tres));
    await montar();
    // Al entrar y al acabar la primera detección.
    expect(api.iaDeteccion).toHaveBeenCalledTimes(2);
    let responder!: (r: IaDeteccion) => void;
    api.iaDeteccion.mockImplementation(() => new Promise((ok) => { responder = ok; }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Re-detectar/ })); });
    expect(api.iaDeteccion).toHaveBeenCalledTimes(3);
    // Hasta que responde, las coincidencias con la lista anterior no valen.
    expect(screen.queryByTitle("La IA también señala este sitio")).toBeNull();
    expect(bloque()).not.toHaveTextContent("coincide");
    expect(screen.queryByText("Solo los señala la IA")).toBeNull();
    await act(async () => { responder(listo([sitio("ia-001", { coincide_con: "cand-002" })])); });
    expect(bloque()).toHaveTextContent("La IA señala 1 sitio · coincide con la geometría");
  });

  it("y tras limpiar los candidatos", async () => {
    api.iaDeteccion.mockResolvedValue(listo(tres));
    await montar();
    api.iaDeteccion.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Limpiar candidatos y morfometría" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Limpiar" })); });
    expect(api.iaDeteccion).toHaveBeenCalledTimes(1);
  });

  it("mientras se detecta por primera vez no dice cuántos coinciden ni aparta los de la IA", async () => {
    api.detect.mockImplementation(() => new Promise(() => {}));
    api.iaDeteccion.mockResolvedValue(listo([sitio("ia-001"), sitio("ia-002")]));
    await montar();
    expect(bloque()).toHaveTextContent("La IA señala 2 sitios");
    expect(bloque()).not.toHaveTextContent("coincide");
    expect(screen.queryByText("Solo los señala la IA")).toBeNull();
  });

  it("cada 5 s solo mientras está en curso", async () => {
    vi.useFakeTimers();
    api.iaDeteccion.mockResolvedValue(ia("en_curso", { avance: { hecho: 1, total: 150, quedan_s: null } }));
    await montar();
    api.iaDeteccion.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(4900); });
    expect(api.iaDeteccion).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(api.iaDeteccion).toHaveBeenCalledTimes(1);
    // Un fallo suelto no lo para ni borra la barra.
    api.iaDeteccion.mockRejectedValueOnce(new Error("sin red"));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(bloque()).toHaveTextContent("1 de 150 bloques");
    api.iaDeteccion.mockResolvedValue(listo(tres));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(bloque()).toHaveTextContent("La IA señala 3 sitios · 1 coincide");
    api.iaDeteccion.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(api.iaDeteccion).not.toHaveBeenCalled();
  });

  it("al salir del paso deja de preguntar", async () => {
    vi.useFakeTimers();
    api.iaDeteccion.mockResolvedValue(ia("en_curso"));
    const r = await montar();
    r.unmount();
    api.iaDeteccion.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(api.iaDeteccion).not.toHaveBeenCalled();
  });

  it("la respuesta de la sesión anterior no se escribe", async () => {
    let responder!: (r: IaDeteccion) => void;
    api.iaDeteccion.mockImplementation(() => new Promise((ok) => { responder = ok; }));
    await montar("CT");
    api.iaDeteccion.mockResolvedValue(ia("sin_calcular"));
    await act(async () => { planning.reset(); });
    await act(async () => { responder(listo(tres)); });
    expect(planning.iaDeteccion?.estado ?? null).not.toBe("listo");
  });
});

describe("«Ver la detección»", () => {
  const pedidos: string[] = [];
  const oye = (e: Event) => { pedidos.push((e as CustomEvent<string>).detail); };
  beforeEach(() => { pedidos.length = 0; window.addEventListener("viewer:ver-deteccion", oye); });
  afterEach(() => window.removeEventListener("viewer:ver-deteccion", oye));
  const boton = () => screen.queryAllByRole("button", { name: "Ver la detección" });

  it("tras detectar sale sola: primero avisa de que espere y, con las coincidencias ya sabidas, empieza", async () => {
    let responder: (r: IaDeteccion) => void = () => {};
    api.iaDeteccion.mockImplementation(() => new Promise((r) => { responder = r; }));
    await montar();
    expect(pedidos).toEqual(["espera"]);
    await act(async () => { responder(listo(tres)); });
    expect(pedidos).toEqual(["espera", "ya"]);
  });

  it("si la IA no contesta, no espera para siempre", async () => {
    vi.useFakeTimers();
    api.iaDeteccion.mockImplementation(() => new Promise(() => {}));
    await montar();
    await act(async () => { await vi.advanceTimersByTimeAsync(4100); });
    expect(pedidos).toEqual(["espera", "ya"]);
  });

  it("al volver al paso con la lista ya detectada no se pide", async () => {
    function Vuelta() {
      const p = usePlanning();
      useEffect(() => { if (p.candidates.length === 0) p.setCandidates([geo("cand-001", 1)]); });
      return p.candidates.length > 0 ? <DetectPanel onNext={() => {}} /> : null;
    }
    render(<PlanningProvider><Seed modality="CT"><Vuelta /></Seed></PlanningProvider>);
    await act(async () => {});
    expect(api.detect).not.toHaveBeenCalled();
    expect(pedidos).toEqual([]);
  });

  it("un botón, en el bloque de la IA si hay resultado y sobre la lista si no", async () => {
    api.iaDeteccion.mockResolvedValue(listo(tres));
    const con = await montar();
    expect(boton()).toHaveLength(1);
    expect(bloque()).toContainElement(boton()[0]);
    pedidos.length = 0;
    fireEvent.click(boton()[0]);
    expect(pedidos).toEqual(["boton"]);
    con.unmount();
    await montar("XA");
    expect(bloque()).toBeNull();
    expect(boton()).toHaveLength(1);
  });

  it("sin nada que enseñar no hay botón", async () => {
    api.detect.mockResolvedValue({ found: false, candidates: [], rejected: [], morphometry_invalidated: false, diagnostics: null });
    api.iaDeteccion.mockResolvedValue(listo([]));
    await montar();
    expect(boton()).toHaveLength(0);
  });
});
