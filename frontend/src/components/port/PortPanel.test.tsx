/* Panel «Puerto tubular»: marca A y B, guarda con espera, y enseña solo lo que
   el servidor midió. El servidor se simula; la espera de 400 ms, con reloj falso. */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode, useEffect, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PortModelOut, PortPlanRequest, PortResultOut, PortState } from "../../api/types";
import { toColumnMajor } from "../../vtk/layerMatrix";
import type { PartsHandle } from "../../vtk/MeshView";
import { cilindroDe, type PuertoLocal } from "../../vtk/puerto";
import { ID_MODELO_PUERTO, matrizDelModelo } from "../../vtk/puertoModelo";
import { camaraPorElTubo } from "../../vtk/puertoVista";

const { api, ApiError } = vi.hoisted(() => {
  class ApiError extends Error {
    status: number;
    constructor(status: number, detail: string) { super(detail); this.status = status; }
  }
  return {
    ApiError,
    api: {
      getPort: vi.fn(), savePort: vi.fn(), clearPort: vi.fn(), portModels: vi.fn(),
      portSheetUrl: (id: string) => `/api/port/${id}/ficha`,
      piezaPuertoStlUrl: (id: string) => `/api/port/${id}/pieza.stl`,
      // Sin tumor marcado: el panel de siempre (TumorPuerto.test.tsx prueba el tumor).
      leerTumor: vi.fn(() => Promise.resolve(null)),
    },
  };
});
vi.mock("../../api/client", () => ({ api, ApiError }));

import { PlanningProvider, usePlanning } from "../../store/planning";
import { olvidarEnviosAlPlegar, PortPanel } from "./PortPanel";

const PLAN: PortPlanRequest = {
  a: { x: 1, y: 2, z: 3 }, b: { x: 1, y: 2, z: 45 }, dock_distance_mm: 18, dock_source: "hueso",
  inner_diameter_mm: 13.5, wall_mm: 1,
};
const resultado = (extra: Partial<PortResultOut> = {}): PortResultOut => ({
  depth_mm: 42, dock_to_mouth_mm: 60, outer_diameter_mm: 15.5, axis: { x: 0, y: 0, z: 1 }, c: null,
  vessels_evaluated: true, vessels_reason: "", min_clearance_mm: 2.3, clearance_point: null,
  clearance_depth_mm: 31, clearance_state: "separacion", mesh_resolution_mm: 0.8, crossed: [
    { depth_mm: 27, calibre_mm: 1.2, vertices: 40 },
  ], voxel_mm: [0.45, 0.45, 0.45], computed_at: "2026-12-02T10:00:00Z", ...extra,
});
const estado = (extra: Partial<PortState> = {}, plan: PortPlanRequest | null = PLAN): PortState => ({
  plan, revision: 1, result: resultado(), stale: false, dock_note: "", ...extra,
});

/** El servidor devuelve el plan que recibe; con origen hueso, con su propuesta (18 mm). */
const eco = (extra: Partial<PortState> = {}) => (_sid: string, req: PortPlanRequest) =>
  Promise.resolve(estado(extra, { ...req, dock_distance_mm: req.dock_source === "hueso" ? 18 : req.dock_distance_mm }));

const conAB: PuertoLocal = {
  a: [1, 2, 3], b: [1, 2, 45], distanciaAcopleMm: null, origenAcople: "hueso", diametroInteriorMm: 12, paredMm: 1,
  modeloId: null, giroGrados: 0,
};

let visto: ReturnType<typeof usePlanning> | null = null;
/** Pliega (false) o despliega (true) el panel sin tocar el store, como el Collapsible. */
let plegar: (abierto: boolean) => void = () => {};
function montar(inicial?: Partial<PuertoLocal>, malla = true, estricto = false) {
  function Semilla({ children }: { children: ReactNode }) {
    const p = usePlanning();
    const [abierto, setAbierto] = useState(true);
    plegar = setAbierto;
    useEffect(() => { visto = p; });
    useEffect(() => {
      p.setSession("s1");
      if (inicial) p.setPuerto({ ...conAB, ...inicial });
      if (malla) p.setSegmentation({ mesh_url: "/m.vtp" } as never);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return <>{abierto ? children : null}</>;
  }
  const arbol = <PlanningProvider><Semilla><PortPanel /></Semilla></PlanningProvider>;
  return render(estricto ? <StrictMode>{arbol}</StrictMode> : arbol);
}
const pasar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const escribir = (nombre: string, valor: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: nombre }), { target: { value: valor } });

beforeEach(() => {
  vi.useFakeTimers();
  visto = null;
  olvidarEnviosAlPlegar();
  api.getPort.mockReset(); api.savePort.mockReset(); api.clearPort.mockReset();
  api.getPort.mockResolvedValue({ plan: null, revision: 0, result: null, stale: false, dock_note: "" });
  // Sin carpeta de modelos en el servidor: el panel de siempre.
  api.portModels.mockReset();
  api.portModels.mockResolvedValue([]);
});
afterEach(() => { vi.useRealTimers(); });

describe("PortPanel", () => {
  it("sin puntos: los botones de marcar existen y no hay cifras ni llamadas", async () => {
    montar(undefined);
    await pasar(500);
    expect(screen.getByRole("button", { name: "Marcar entrada A" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Marcar boca B" })).toBeInTheDocument();
    expect(screen.queryByText("Profundidad (A→B)")).toBeNull();
    expect(api.savePort).not.toHaveBeenCalled();
    expect(screen.getByText(/genérico · provisional/)).toBeInTheDocument();
  });

  it("marcar arma el modo y repite la instrucción en el panel", async () => {
    montar(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Marcar entrada A" }));
    expect(visto?.pickMode).toBe("port_a");
    expect(screen.getByText("Haz clic en un corte: entrada del puerto (A)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Marcar entrada A" }));
    expect(visto?.pickMode).toBeNull();
  });

  it("con A y B guarda tras 400 ms y enseña las cifras; el origen hueso manda la distancia nula y copia la propuesta", async () => {
    api.savePort.mockImplementation(eco());
    montar({ diametroInteriorMm: 13.5 });
    await pasar(399);
    expect(api.savePort).not.toHaveBeenCalled();
    await pasar(1);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    const [sid, req] = api.savePort.mock.calls[0];
    expect(sid).toBe("s1");
    expect(req).toMatchObject({ dock_distance_mm: null, dock_source: "hueso", inner_diameter_mm: 13.5, wall_mm: 1 });
    expect(screen.getByText("42,0 mm")).toBeInTheDocument();
    expect(screen.getByText("60,0 mm")).toBeInTheDocument();
    expect(screen.getByText(/15,5 mm/)).toBeInTheDocument();
    expect(screen.getByText(/2,3 mm · a 31,0 mm de profundidad/)).toBeInTheDocument();
    expect(visto?.puerto.distanciaAcopleMm).toBe(18);
    expect(visto?.puertoEstado?.revision).toBe(1);
  });

  it("acepta la coma decimal: escribir «13,5» guarda 13.5", async () => {
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(400);
    api.savePort.mockClear();
    escribir("Diámetro interior (mm)", "13,5");
    await pasar(400);
    expect(api.savePort.mock.calls[0][1].inner_diameter_mm).toBe(13.5);
  });

  it("escribir la distancia a mano pone el origen en manual y la envía", async () => {
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(400);
    api.savePort.mockClear();
    escribir("Distancia del acople (mm)", "25");
    expect(visto?.puerto.origenAcople).toBe("manual");
    await pasar(400);
    expect(api.savePort.mock.calls[0][1]).toMatchObject({ dock_distance_mm: 25, dock_source: "manual" });
  });

  it("«Proponer desde el hueso» vuelve al origen hueso y guarda aunque ya lo fuera", async () => {
    api.savePort.mockImplementation(eco());
    montar({ origenAcople: "manual", distanciaAcopleMm: 20 });
    await pasar(400);
    api.savePort.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Proponer desde el hueso" }));
    expect(visto?.puerto.origenAcople).toBe("hueso");
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(api.savePort.mock.calls[0][1]).toMatchObject({ dock_distance_mm: null, dock_source: "hueso" });
    fireEvent.click(screen.getByRole("button", { name: "Proponer desde el hueso" }));
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(2);
  });

  it("fuera de orden: la respuesta tardía del primer guardado no pisa la del segundo", async () => {
    let primera!: (e: PortState) => void;
    api.savePort
      .mockImplementationOnce(() => new Promise((res) => { primera = res; }))
      .mockImplementationOnce(eco({ result: resultado({ depth_mm: 50 }) }));
    montar({});
    await pasar(400);
    escribir("Pared (mm)", "1,5");
    await pasar(400);
    expect(screen.getByText("50,0 mm")).toBeInTheDocument();
    await act(async () => { primera(estado({ result: resultado({ depth_mm: 42 }) })); });
    expect(screen.getByText("50,0 mm")).toBeInTheDocument();
    expect(screen.queryByText("42,0 mm")).toBeNull();
    expect(api.savePort.mock.calls[0][2].aborted).toBe(true);
  });

  it("resultado viejo: tras cambiar un valor se lee «calculando…» y no la cifra anterior", async () => {
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(400);
    expect(screen.getByText("42,0 mm")).toBeInTheDocument();
    api.savePort.mockImplementation(() => new Promise(() => {}));
    escribir("Diámetro interior (mm)", "14");
    expect(screen.queryByText("42,0 mm")).toBeNull();
    expect(screen.getByText("calculando…")).toBeInTheDocument();
    await pasar(400);
    expect(screen.queryByText("42,0 mm")).toBeNull();
    expect(screen.getByText("calculando…")).toBeInTheDocument();
  });

  it("campo vacío o no numérico: se marca y no se guarda", async () => {
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(400);
    api.savePort.mockClear();
    escribir("Pared (mm)", "");
    await pasar(500);
    expect(api.savePort).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Pared (mm)" })).toHaveAttribute("aria-invalid", "true");
    escribir("Pared (mm)", "abc");
    await pasar(500);
    expect(api.savePort).not.toHaveBeenCalled();
    escribir("Pared (mm)", "1,2");
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "Pared (mm)" })).not.toHaveAttribute("aria-invalid", "true");
  });

  it("422: enseña el mensaje del servidor y ninguna cifra", async () => {
    api.savePort.mockRejectedValue(new ApiError(422, "El diámetro interior debe estar entre 5 y 30 mm"));
    montar({ diametroInteriorMm: 40 });
    await pasar(400);
    expect(screen.getByRole("alert")).toHaveTextContent("El diámetro interior debe estar entre 5 y 30 mm");
    expect(screen.queryByText("calculando…")).toBeNull();
    expect(screen.queryByText("42,0 mm")).toBeNull();
  });

  it("sin evaluar los vasos: se lee la razón y no hay veredicto", async () => {
    api.savePort.mockImplementation(eco({
      result: resultado({
        vessels_evaluated: false, vessels_reason: "Sin segmentación de vasos para medir la separación",
        min_clearance_mm: null, clearance_depth_mm: null, crossed: [], clearance_state: "sin_evaluar",
      }),
    }));
    montar({});
    await pasar(400);
    expect(screen.getByText("Sin segmentación de vasos para medir la separación")).toBeInTheDocument();
    const texto = document.body.textContent ?? "";
    expect(texto).not.toMatch(/viable|revisar/i);
    expect(texto.replace("No indica que el corredor sea seguro.", "")).not.toMatch(/seguro/i);
    expect(texto).toContain("Distancias estimadas sobre imagen previa a la cirugía.");
    expect(texto).toContain("El cerebro se desplaza al abrir.");
  });

  it("sin malla lo dice en una línea", async () => {
    montar(undefined, false);
    expect(screen.getByText("Sin segmentación de vasos: el puerto se ve solo en los cortes y no se mide la distancia a los vasos")).toBeInTheDocument();
  });

  it("«Quitar» pide confirmación y llama a clearPort; luego el puerto queda vacío", async () => {
    api.savePort.mockImplementation(eco());
    api.clearPort.mockResolvedValue({ plan: null, revision: 2, result: null, stale: false, dock_note: "" });
    montar({});
    await pasar(400);
    fireEvent.click(screen.getByRole("button", { name: "Quitar" }));
    expect(api.clearPort).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Quitar puerto" }));
    await pasar(0);
    expect(api.clearPort).toHaveBeenCalledWith("s1");
    expect(visto?.puerto.a).toBeNull();
    expect(visto?.puertoEstado).toBeNull();
  });

  it("«Ficha PDF» abre la ficha de la sesión", async () => {
    api.savePort.mockImplementation(eco());
    const abrir = vi.spyOn(window, "open").mockReturnValue(null);
    montar({});
    await pasar(400);
    fireEvent.click(screen.getByRole("button", { name: "Ficha PDF" }));
    expect(abrir).toHaveBeenCalledWith("/api/port/s1/ficha", "_blank", "noopener");
    abrir.mockRestore();
  });

  it("al montar con un plan sin resultado (malla cambiada) vuelve a guardar para recalcular", async () => {
    api.getPort.mockResolvedValue(estado({ result: null, stale: true }));
    api.savePort.mockImplementation(eco());
    montar(undefined);
    await pasar(0);
    expect(visto?.puerto.a).toEqual([1, 2, 3]);
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(screen.getByText("42,0 mm")).toBeInTheDocument();
  });
});

describe("PortPanel: ciclo de vida", () => {
  it("una respuesta en vuelo no escribe en el store tras cambiar la sesión", async () => {
    let tarde!: (e: PortState) => void;
    api.savePort.mockImplementation(() => new Promise((res) => { tarde = res; }));
    montar({});
    await pasar(400);
    act(() => { visto!.setSession(null); });
    const antes = visto!.puertoEstado;
    await act(async () => { tarde(estado()); });
    expect(visto?.puertoEstado).toBe(antes);
    expect(visto?.puerto.distanciaAcopleMm).toBeNull();
    expect(api.savePort.mock.calls[0][2].aborted).toBe(true);
  });

  it("plegar con un guardado a medio esperar lo manda ya, a su sesión, y avisa de cambios", async () => {
    // Antes se tiraba: el 3D enseñaba el puerto nuevo, el servidor guardaba el
    // viejo (la ficha, la instantánea) y salir no avisaba.
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(0);
    act(() => visto!.markSaved());
    await pasar(200);
    expect(api.savePort).not.toHaveBeenCalled();
    act(() => plegar(false));
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(api.savePort.mock.calls[0][0]).toBe("s1");
    expect(visto!.dirty).toBe(true);
    await pasar(500);
    expect(api.savePort).toHaveBeenCalledTimes(1);
  });

  it("cada guardado lleva la serie en la que se marcaron A y B: el servidor rechaza (409) el que llegue con otra", async () => {
    api.savePort.mockImplementation(eco());
    montar({});
    act(() => { visto!.setSeries({ series_id: "1.2.3" } as never); });
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(api.savePort.mock.calls[0][1].series_id).toBe("1.2.3");
  });

  it("sin serie en el store manda null: el servidor no comprueba", async () => {
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(400);
    expect(api.savePort.mock.calls[0][1].series_id).toBeNull();
  });

  it("cambiar de sesión con un guardado a medio esperar no lo manda a la sesión nueva", async () => {
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(200);
    act(() => { visto!.setSession("s2"); });
    await pasar(500);
    for (const [sid] of api.savePort.mock.calls) expect(sid).toBe("s1");
  });

  it("plegar a medio esperar y no volver a abrir: lo que responda el servidor no pisa otra sesión", async () => {
    let tarde!: (e: PortState) => void;
    api.savePort.mockImplementation(() => new Promise((res) => { tarde = res; }));
    montar({});
    await pasar(200);
    act(() => plegar(false));
    act(() => { visto!.setSession("s2"); });
    const antes = visto!.puertoEstado;
    await act(async () => { tarde(estado()); });
    expect(visto?.puertoEstado).toBe(antes);
  });

  it("plegar con un guardado en vuelo: su respuesta no se aplica", async () => {
    let tarde!: (e: PortState) => void;
    api.savePort.mockImplementation(() => new Promise((res) => { tarde = res; }));
    montar({});
    await pasar(400);
    act(() => plegar(false));
    await act(async () => { tarde(estado()); });
    expect(visto?.puertoEstado).toBeNull();
  });

  it("desplegar tras un 422 no da por calculado el resultado del Ø anterior y vuelve a mostrar el error", async () => {
    api.savePort.mockImplementation(eco());
    montar({ diametroInteriorMm: 13.5 });
    await pasar(400);
    expect(screen.getByText("42,0 mm")).toBeInTheDocument();
    api.savePort.mockRejectedValue(new ApiError(422, "El diámetro interior debe estar entre 5 y 30 mm"));
    escribir("Diámetro interior (mm)", "40");
    await pasar(400);
    expect(screen.getByRole("alert")).toHaveTextContent("entre 5 y 30 mm");
    act(() => plegar(false));
    api.savePort.mockClear();
    // Se despliega con el store como quedó: puerto con Ø 40, resultado del Ø 13,5.
    act(() => plegar(true));
    expect(screen.queryByText("42,0 mm")).toBeNull();
    expect(screen.getByText("calculando…")).toBeInTheDocument();
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent("entre 5 y 30 mm");
    expect(screen.queryByText("42,0 mm")).toBeNull();
  });
});

describe("PortPanel: ver por el eje", () => {
  const conAcople = { origenAcople: "manual", distanciaAcopleMm: 20 } as const;
  const deslizador = () => screen.getByRole("slider", { name: "Profundidad del corte (mm)" });

  it("sin el puente registrado por el visor el botón está deshabilitado", async () => {
    api.savePort.mockImplementation(eco());
    montar(conAcople);
    await pasar(400);
    expect(screen.getByRole("button", { name: "Ver por el eje" })).toBeDisabled();
  });

  it("sin A y B no hay botón ni deslizador", async () => {
    montar(undefined);
    await pasar(400);
    expect(screen.queryByRole("button", { name: "Ver por el eje" })).toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("el deslizador va de −distancia al acople a L + 10 mm, de medio en medio mm", async () => {
    api.savePort.mockImplementation(eco());
    montar(conAcople);   // A→B = 42 mm
    await pasar(400);
    expect(deslizador()).toHaveAttribute("min", "-20");
    expect(deslizador()).toHaveAttribute("max", "52");
    expect(deslizador()).toHaveAttribute("step", "0.5");
  });

  it("sin acople el deslizador empieza en 0", async () => {
    montar({ origenAcople: "manual", distanciaAcopleMm: null }, false);
    await pasar(0);
    expect(deslizador()).toHaveAttribute("min", "0");
  });

  it("el botón llama al puente con la profundidad del deslizador", async () => {
    api.savePort.mockImplementation(eco());
    montar(conAcople);
    await pasar(400);
    const ver = vi.fn();
    act(() => visto!.setVerPorElEje(ver));
    fireEvent.change(deslizador(), { target: { value: "12.5" } });
    expect(ver).toHaveBeenLastCalledWith(12.5);
    ver.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Ver por el eje" }));
    expect(ver).toHaveBeenCalledTimes(1);
    expect(ver).toHaveBeenCalledWith(12.5);
  });

  it("mover el deslizador no guarda nada: la profundidad no es parte del plan", async () => {
    api.savePort.mockImplementation(eco());
    montar(conAcople);
    await pasar(400);
    act(() => visto!.setVerPorElEje(vi.fn()));
    api.savePort.mockClear();
    const antes = visto!.puerto;
    fireEvent.change(deslizador(), { target: { value: "30" } });
    fireEvent.change(deslizador(), { target: { value: "-5" } });
    await pasar(1000);
    expect(api.savePort).not.toHaveBeenCalled();
    expect(visto!.puerto).toBe(antes);
    expect(screen.queryByText("calculando…")).toBeNull();
  });
});

describe("PortPanel: vista por el tubo", () => {
  const conAcople = { origenAcople: "manual", distanciaAcopleMm: 20 } as const;
  const deslizador = () => screen.getByRole("slider", { name: "Profundidad del corte (mm)" });
  const entrar = () => screen.getByRole("button", { name: "Vista por el tubo" });
  const salir = () => screen.getByRole("button", { name: "Salir de la vista por el tubo" });

  it("sin A y B no hay botón", async () => {
    montar(undefined);
    await pasar(400);
    expect(screen.queryByRole("button", { name: "Vista por el tubo" })).toBeNull();
  });

  it("con A y B pero sin escena 3D que la enseñe (el visor no la ofrece) está apagado y dice por qué", async () => {
    api.savePort.mockImplementation(eco());
    montar(conAcople);
    await pasar(400);
    expect(entrar()).toBeDisabled();
    expect(entrar()).toHaveAttribute("title", expect.stringContaining("malla"));
    expect(visto!.vistaTubo).toBe(false);
  });

  it("entra con la profundidad del deslizador y el mismo botón sale", async () => {
    api.savePort.mockImplementation(eco());
    montar(conAcople);   // A→B = 42 mm
    await pasar(400);
    const eje = vi.fn();
    act(() => { visto!.setVerPorElEje(eje); visto!.setPuedeVerPorElTubo(true); });
    fireEvent.change(deslizador(), { target: { value: "12.5" } });
    eje.mockClear();
    expect(entrar()).toBeEnabled();
    expect(entrar()).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(entrar());
    // La cámara lee la profundidad del store: la del deslizador, sin copia.
    expect(visto!.profundidadPuerto).toBe(12.5);
    expect(visto!.vistaTubo).toBe(true);
    expect(salir()).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "Vista por el tubo" })).toBeNull();
    // Entrar no pone el corte oblicuo: ocupa la misma celda que la escena 3D.
    expect(eje).not.toHaveBeenCalled();

    fireEvent.click(salir());
    expect(visto!.vistaTubo).toBe(false);
    expect(entrar()).toBeInTheDocument();
  });

  it("el deslizador mueve la vista que hay: el corte fuera del tubo, la cámara dentro", async () => {
    api.savePort.mockImplementation(eco());
    montar(conAcople);
    await pasar(400);
    const eje = vi.fn();
    act(() => { visto!.setVerPorElEje(eje); visto!.setPuedeVerPorElTubo(true); });

    fireEvent.change(deslizador(), { target: { value: "10" } });
    expect(eje).toHaveBeenLastCalledWith(10);
    expect(visto!.profundidadPuerto).toBe(10);

    fireEvent.click(entrar());
    eje.mockClear();
    fireEvent.change(deslizador(), { target: { value: "30" } });
    expect(visto!.profundidadPuerto).toBe(30);
    // El corte oblicuo desmontaría la escena 3D y sacaría de la vista en el primer paso.
    expect(eje).not.toHaveBeenCalled();

    // Al salir, «Ver por el eje» parte de la misma profundidad.
    fireEvent.click(salir());
    fireEvent.click(screen.getByRole("button", { name: "Ver por el eje" }));
    expect(eje).toHaveBeenLastCalledWith(30);
  });

  it("dentro del tubo el deslizador va de A a B: ni el tramo del acople ni el margen tras la boca", async () => {
    api.savePort.mockImplementation(eco());
    montar(conAcople);   // fuera: de −20 a 52
    await pasar(400);
    act(() => { visto!.setVerPorElEje(vi.fn()); visto!.setPuedeVerPorElTubo(true); });
    fireEvent.click(entrar());
    expect(deslizador()).toHaveAttribute("min", "0");
    expect(deslizador()).toHaveAttribute("max", "42");
    fireEvent.click(salir());
    expect(deslizador()).toHaveAttribute("min", "-20");
    expect(deslizador()).toHaveAttribute("max", "52");
  });

  it("entrar con el deslizador en el tramo del acople lleva la cámara a la entrada (0 mm)", async () => {
    api.savePort.mockImplementation(eco());
    montar(conAcople);
    await pasar(400);
    act(() => { visto!.setVerPorElEje(vi.fn()); visto!.setPuedeVerPorElTubo(true); });
    fireEvent.change(deslizador(), { target: { value: "-5" } });
    fireEvent.click(entrar());
    expect(deslizador()).toHaveValue("0");
    expect(screen.getByText("0,0 mm")).toBeInTheDocument();
    // La cámara acota la misma profundidad al mismo tramo (puertoVista): también 0.
    const c = cilindroDe(visto!.puerto)!;
    expect(camaraPorElTubo(c.a, c.fin, visto!.profundidadPuerto, c.radioInteriorMm).profundidadMm).toBe(0);
    // Al salir, el corte sigue donde estaba: en el tramo del acople.
    fireEvent.click(salir());
    expect(deslizador()).toHaveValue("-5");
  });

  it("plegar y volver a abrir el panel dentro de la vista no mueve el deslizador: sigue donde está la cámara", async () => {
    api.savePort.mockImplementation(eco());
    montar(conAcople);
    await pasar(400);
    act(() => { visto!.setVerPorElEje(vi.fn()); visto!.setPuedeVerPorElTubo(true); });
    fireEvent.click(entrar());
    fireEvent.change(deslizador(), { target: { value: "27.5" } });
    act(() => plegar(false));
    expect(screen.queryByRole("slider")).toBeNull();
    // La vista sigue encendida y la cámara no se ha movido.
    expect(visto!.vistaTubo).toBe(true);
    expect(visto!.profundidadPuerto).toBe(27.5);
    act(() => plegar(true));
    await pasar(0);
    expect(deslizador()).toHaveValue("27.5");
    expect(screen.getByText("27,5 mm")).toBeInTheDocument();
    expect(salir()).toHaveAttribute("aria-pressed", "true");
    // Y «Ver por el eje», ya fuera, parte de la misma.
    const eje = vi.fn();
    act(() => visto!.setVerPorElEje(eje));
    fireEvent.click(salir());
    fireEvent.click(screen.getByRole("button", { name: "Ver por el eje" }));
    expect(eje).toHaveBeenLastCalledWith(27.5);
  });

  it("fuera de la vista también: plegar el panel no devuelve el corte a la entrada", async () => {
    api.savePort.mockImplementation(eco());
    montar(conAcople);
    await pasar(400);
    act(() => visto!.setVerPorElEje(vi.fn()));
    fireEvent.change(deslizador(), { target: { value: "18" } });
    act(() => plegar(false));
    act(() => plegar(true));
    await pasar(0);
    expect(deslizador()).toHaveValue("18");
  });

  it("armar A o B desde el panel no saca de la vista: se marcan en un corte", async () => {
    api.savePort.mockImplementation(eco());
    montar(conAcople);
    await pasar(400);
    act(() => { visto!.setVerPorElEje(vi.fn()); visto!.setPuedeVerPorElTubo(true); });
    fireEvent.click(entrar());
    fireEvent.click(screen.getByRole("button", { name: "Marcar boca B" }));
    expect(visto!.pickMode).toBe("port_b");
    expect(visto!.vistaTubo).toBe(true);
  });

  it("entrar o mover la cámara no guarda nada: no es parte del plan", async () => {
    api.savePort.mockImplementation(eco());
    montar(conAcople);
    await pasar(400);
    act(() => { visto!.setVerPorElEje(vi.fn()); visto!.setPuedeVerPorElTubo(true); });
    api.savePort.mockClear();
    const antes = visto!.puerto;
    fireEvent.click(entrar());
    fireEvent.change(deslizador(), { target: { value: "20" } });
    await pasar(1000);
    expect(api.savePort).not.toHaveBeenCalled();
    expect(visto!.puerto).toBe(antes);
  });

  it("quitar el puerto saca de la vista", async () => {
    api.savePort.mockImplementation(eco());
    api.clearPort.mockResolvedValue({ plan: null, revision: 2, result: null, stale: false, dock_note: "" });
    montar(conAcople);
    await pasar(400);
    act(() => { visto!.setVerPorElEje(vi.fn()); visto!.setPuedeVerPorElTubo(true); });
    fireEvent.click(entrar());
    expect(visto!.vistaTubo).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Quitar" }));
    fireEvent.click(screen.getByRole("button", { name: "Quitar puerto" }));
    await pasar(0);
    expect(visto!.vistaTubo).toBe(false);
    expect(screen.queryByRole("button", { name: "Salir de la vista por el tubo" })).toBeNull();
  });

  it("cambiar de sesión también: la vista era de otro estudio", async () => {
    api.savePort.mockImplementation(eco());
    montar(conAcople);
    await pasar(400);
    act(() => { visto!.setVerPorElEje(vi.fn()); visto!.setPuedeVerPorElTubo(true); });
    fireEvent.click(entrar());
    expect(visto!.vistaTubo).toBe(true);
    act(() => visto!.reset());
    expect(visto!.vistaTubo).toBe(false);
  });

  it("el botón sigue a lo que dice el visor: sin escena 3D se apaga, y dentro sigue sirviendo para salir", async () => {
    api.savePort.mockImplementation(eco());
    montar(conAcople);
    await pasar(400);
    act(() => visto!.setPuedeVerPorElTubo(true));
    expect(entrar()).toBeEnabled();
    act(() => visto!.setPuedeVerPorElTubo(false));
    expect(entrar()).toBeDisabled();
    act(() => visto!.setPuedeVerPorElTubo(true));
    fireEvent.click(entrar());
    act(() => visto!.setPuedeVerPorElTubo(false));
    expect(salir()).toBeEnabled();
  });
});

describe("PortPanel: estado de la distancia a los vasos", () => {
  it.each([
    ["interseccion", "Intersección", -0.4],
    ["contacto", "Contacto", 0.2],
    ["separacion", "Separación", 2.3],
  ])("%s se lee «%s» junto a la cifra, sin veredicto", async (estadoServidor, rotulo, cifraMm) => {
    api.savePort.mockImplementation(eco({ result: resultado({ clearance_state: estadoServidor, min_clearance_mm: cifraMm }) }));
    montar({});
    await pasar(400);
    expect(screen.getByText(rotulo)).toBeInTheDocument();
    const texto = document.body.textContent ?? "";
    expect(texto).toContain(`${cifraMm.toFixed(1).replace(".", ",").replace("-", "-")} mm`);
    expect(texto).not.toMatch(/viable|revisar/i);
    expect(texto.replace("No indica que el corredor sea seguro.", "")).not.toMatch(/seguro/i);
  });
});

describe("PortPanel bajo StrictMode", () => {
  it("al desplegar con un cambio sin guardar, guarda una sola vez y enseña el resultado", async () => {
    api.savePort.mockImplementation(eco());
    montar({ diametroInteriorMm: 13.5 }, true, true);
    await pasar(400);
    api.savePort.mockClear();
    escribir("Diámetro interior (mm)", "14");
    act(() => plegar(false));
    // Plegar no lo tira: sale ya, una vez aunque StrictMode desmonte dos.
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(api.savePort.mock.calls[0][1].inner_diameter_mm).toBe(14);
    act(() => plegar(true));
    expect(screen.getByText("calculando…")).toBeInTheDocument();
    await pasar(400);
    // Al desplegar se mide lo que hay; siempre el Ø 14, nunca el de antes.
    expect(api.savePort.mock.calls.length).toBeLessThanOrEqual(2);
    for (const [, req] of api.savePort.mock.calls) expect(req.inner_diameter_mm).toBe(14);
    expect(screen.getByText("42,0 mm")).toBeInTheDocument();
  });

  it("al desplegar tras un 422 reintenta una vez y vuelve a mostrar el error", async () => {
    api.savePort.mockImplementation(eco());
    montar({ diametroInteriorMm: 13.5 }, true, true);
    await pasar(400);
    api.savePort.mockRejectedValue(new ApiError(422, "El diámetro interior debe estar entre 5 y 30 mm"));
    escribir("Diámetro interior (mm)", "40");
    await pasar(400);
    act(() => plegar(false));
    api.savePort.mockClear();
    act(() => plegar(true));
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent("entre 5 y 30 mm");
  });
});

describe("PortPanel: la medida sigue a la malla y al volumen", () => {
  it.each(["olvidarLoDeLaMalla", "resetDownstream"] as const)(
    "tras %s se lee «calculando…» y se vuelve a medir una sola vez",
    async (accion) => {
      api.savePort.mockImplementation(eco());
      montar({});
      await pasar(400);
      expect(screen.getByText(/2,3 mm · a 31,0 mm de profundidad/)).toBeInTheDocument();
      api.savePort.mockImplementation(eco({ result: resultado({ min_clearance_mm: 5.5 }) }));
      act(() => { visto![accion](); });
      expect(screen.queryByText(/2,3 mm · a 31,0 mm/)).toBeNull();
      expect(screen.getByText("calculando…")).toBeInTheDocument();
      await pasar(400);
      expect(api.savePort).toHaveBeenCalledTimes(2);
      expect(screen.getByText(/5,5 mm · a 31,0 mm de profundidad/)).toBeInTheDocument();
      await pasar(2000);
      expect(api.savePort).toHaveBeenCalledTimes(2);
    },
  );

  it("la primera segmentación con A y B ya marcados mide los vasos", async () => {
    api.savePort.mockImplementation(eco({
      result: resultado({
        vessels_evaluated: false, vessels_reason: "sin segmentación de vasos: no evaluado",
        min_clearance_mm: null, clearance_depth_mm: null, crossed: [], clearance_state: "",
      }),
    }));
    montar({}, false);
    await pasar(400);
    expect(screen.getByText("sin segmentación de vasos: no evaluado")).toBeInTheDocument();
    api.savePort.mockImplementation(eco());
    // Como SegmentPanel al terminar: primero lo de la malla anterior, luego la nueva.
    act(() => { visto!.resetDownstream(); visto!.setSegmentation({ mesh_url: "/m.vtp" } as never); });
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("sin segmentación de vasos: no evaluado")).toBeNull();
    expect(screen.getByText(/2,3 mm · a 31,0 mm de profundidad/)).toBeInTheDocument();
  });

  it("si la malla cambia con un guardado en vuelo, su respuesta no cuenta y se mide otra vez", async () => {
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(400);
    let tarde!: () => void;
    api.savePort
      .mockImplementationOnce((sid: string, req: PortPlanRequest) =>
        new Promise((res) => { tarde = () => res(eco()(sid, req)); }))
      .mockImplementation(eco({ result: resultado({ min_clearance_mm: 5.5 }) }));
    escribir("Pared (mm)", "1,5");
    await pasar(400);
    act(() => { visto!.olvidarLoDeLaMalla(); });
    await act(async () => { tarde(); });   // medida sobre la malla de antes
    expect(screen.queryByText(/2,3 mm · a 31,0 mm/)).toBeNull();
    expect(api.savePort.mock.calls[1][2].aborted).toBe(true);
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/5,5 mm · a 31,0 mm de profundidad/)).toBeInTheDocument();
  });
});

describe("PortPanel: «calculando…» nunca se queda fijo (sin StrictMode)", () => {
  // El puerto del store coincide con PLAN (origen hueso, Ø 13,5, pared 1).
  async function desplegarCon(servidor: PortState) {
    montar(undefined);
    await pasar(0);
    act(() => plegar(false));
    act(() => {
      visto!.setPuerto({ ...conAB, distanciaAcopleMm: 18, diametroInteriorMm: 13.5 });
      visto!.setPuertoEstado(estado());
    });
    api.getPort.mockResolvedValue(servidor);
    api.savePort.mockImplementation(eco());
    act(() => plegar(true));
    await pasar(0);
  }

  it("el servidor dejó el plan sin resultado y sin malla (preprocesar): guarda y vuelve a proponer el acople", async () => {
    await desplegarCon(estado({ result: null, stale: false }));
    expect(screen.getByText("calculando…")).toBeInTheDocument();
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(api.savePort.mock.calls[0][1]).toMatchObject({ dock_source: "hueso", dock_distance_mm: null });
    expect(screen.getByText("42,0 mm")).toBeInTheDocument();
    expect(screen.queryByText("calculando…")).toBeNull();
  });

  it("el plan del servidor es otro: guarda el del store", async () => {
    await desplegarCon(estado({}, { ...PLAN, inner_diameter_mm: 12 }));
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(api.savePort.mock.calls[0][1].inner_diameter_mm).toBe(13.5);
    expect(screen.getByText("42,0 mm")).toBeInTheDocument();
  });

  it("el servidor tiene lo mismo que el store: no guarda", async () => {
    await desplegarCon(estado());
    await pasar(1000);
    expect(api.savePort).not.toHaveBeenCalled();
    expect(screen.getByText("42,0 mm")).toBeInTheDocument();
  });

  it("un tecleo inválido dentro de la espera y vuelta al mismo valor: guarda igual", async () => {
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(400);
    escribir("Diámetro interior (mm)", "14");
    await pasar(100);
    escribir("Diámetro interior (mm)", "");
    await pasar(100);
    escribir("Diámetro interior (mm)", "14");
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(2);
    expect(api.savePort.mock.calls[1][1].inner_diameter_mm).toBe(14);
    expect(screen.queryByText("calculando…")).toBeNull();
  });

  it("si el servidor devuelve un plan que no es el del store, no entra en bucle", async () => {
    api.savePort.mockImplementation((_sid: string, req: PortPlanRequest) =>
      Promise.resolve(estado({}, { ...req, dock_distance_mm: 18, inner_diameter_mm: 99 })));
    montar({});
    await pasar(3000);
    expect(api.savePort).toHaveBeenCalledTimes(1);
  });
});

describe("PortPanel: cambios sin guardar", () => {
  it("un guardado que cambia la revisión marca la sesión con cambios", async () => {
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(0);
    act(() => visto!.markSaved());
    expect(visto!.dirty).toBe(false);
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(visto!.dirty).toBe(true);
  });

  it("volver a medir el mismo plan (misma revisión) no marca cambios", async () => {
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(400);
    act(() => visto!.markSaved());
    act(() => visto!.olvidarLoDeLaMalla());
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(2);
    expect(visto!.dirty).toBe(false);
  });

  it("«Quitar» marca la sesión con cambios", async () => {
    api.savePort.mockImplementation(eco());
    api.clearPort.mockResolvedValue({ plan: null, revision: 0, result: null, stale: false, dock_note: "" });
    montar({});
    await pasar(400);
    act(() => visto!.markSaved());
    fireEvent.click(screen.getByRole("button", { name: "Quitar" }));
    fireEvent.click(screen.getByRole("button", { name: "Quitar puerto" }));
    await pasar(0);
    expect(api.clearPort).toHaveBeenCalledWith("s1");
    expect(visto!.dirty).toBe(true);
  });

  it("si el puerto se vacía (otra serie) con un guardado en vuelo, su respuesta ya no entra en el store", async () => {
    let responder: (s: PortState) => void = () => {};
    api.savePort.mockImplementation(() => new Promise<PortState>((ok) => { responder = ok; }));
    montar({});
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    act(() => visto!.olvidarPuerto());
    // El guardado era de A y B de la serie anterior: llega tarde y no debe volver a poner su plan.
    await act(async () => { responder(estado({}, { ...PLAN, inner_diameter_mm: 12 })); });
    expect(visto!.puertoEstado).toBeNull();
    expect(visto!.puerto.a).toBeNull();
  });

  it("plegar el panel con el guardado ya enviado no pierde el aviso: el servidor puede haberlo escrito", async () => {
    api.savePort.mockImplementation(() => new Promise(() => { /* la respuesta no llega a esta instancia */ }));
    montar({});
    await pasar(0);
    act(() => visto!.markSaved());
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    act(() => plegar(false));
    expect(visto!.dirty).toBe(true);
  });

  it("si el servidor devuelve el plan sin medida (la malla cambió mientras medía), se mide otra vez, una sola", async () => {
    // Sin esto el panel se quedaba en «calculando…» con nada en vuelo.
    api.savePort.mockImplementationOnce(eco({ result: null, stale: true }));
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(screen.getByText("calculando…")).toBeInTheDocument();
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("calculando…")).toBeNull();
    expect(screen.getByText(/42,0 mm/)).toBeInTheDocument();
  });

  it("si el servidor sigue sin dar la medida, no se entra en bucle", async () => {
    api.savePort.mockImplementation(eco({ result: null, stale: true }));
    montar({});
    await pasar(400);
    await pasar(400);
    await pasar(2000);
    expect(api.savePort).toHaveBeenCalledTimes(2);
  });

  it("guardar un plan que el servidor ya tiene (solo falta la medida) no marca cambios al enviarlo", async () => {
    api.getPort.mockResolvedValue(estado({ result: null, stale: true }, { ...PLAN, inner_diameter_mm: 12 }));
    api.savePort.mockImplementation(() => new Promise(() => { /* en vuelo */ }));
    montar({});
    await pasar(0);
    act(() => visto!.markSaved());
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(visto!.dirty).toBe(false);
  });

  it("una lectura inicial lenta, que llega después de un guardado, no lo pisa ni marca cambios de más", async () => {
    let llegar: (s: PortState) => void = () => {};
    api.getPort.mockImplementation(() => new Promise<PortState>((ok) => { llegar = ok; }));
    api.savePort.mockImplementation(eco({ revision: 5 }));
    montar({});
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    act(() => visto!.markSaved());
    // Lo que había en el servidor cuando se pidió: otro plan, una revisión menos.
    await act(async () => { llegar(estado({ revision: 4 }, { ...PLAN, inner_diameter_mm: 20 })); });
    await pasar(400);
    expect(visto!.puertoEstado?.revision).toBe(5);
    expect(visto!.puerto.diametroInteriorMm).toBe(12);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(visto!.dirty).toBe(false);
  });
});

describe("PortPanel: acople propuesto desde el hueso", () => {
  const rotulo = "estimado sobre el hueso de la TC";

  it("la distancia propuesta lo dice junto al campo; la tecleada no", async () => {
    api.savePort.mockImplementation(eco());
    montar({});
    expect(screen.queryByText(rotulo)).toBeNull();      // aún sin propuesta
    await pasar(400);
    expect(screen.getByRole("textbox", { name: "Distancia del acople (mm)" })).toHaveValue("18");
    expect(screen.getByText(rotulo)).toBeInTheDocument();
    escribir("Distancia del acople (mm)", "25");
    expect(screen.queryByText(rotulo)).toBeNull();
  });
});

describe("PortPanel: «Ficha PDF» solo con el plan calculado", () => {
  const ficha = () => screen.getByRole("button", { name: "Ficha PDF" });

  it("se deshabilita con «calculando…», con un campo inválido y con error", async () => {
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(400);
    expect(ficha()).toBeEnabled();
    escribir("Diámetro interior (mm)", "14");
    expect(screen.getByText("calculando…")).toBeInTheDocument();
    expect(ficha()).toBeDisabled();      // abriría la del plan anterior
    await pasar(400);
    expect(ficha()).toBeEnabled();
    escribir("Pared (mm)", "");
    expect(ficha()).toBeDisabled();
    escribir("Pared (mm)", "1");
    expect(ficha()).toBeEnabled();
    api.savePort.mockRejectedValue(new ApiError(422, "El diámetro interior debe estar entre 5 y 30 mm"));
    escribir("Diámetro interior (mm)", "40");
    await pasar(400);
    expect(screen.getByRole("alert")).toHaveTextContent("entre 5 y 30 mm");
    expect(ficha()).toBeDisabled();
  });
});

describe("PortPanel: lo propuesto y lo tecleado no se confunden", () => {
  it("«Proponer» vacía la distancia tecleada: nunca lleva el rótulo del hueso, ni si el guardado falla", async () => {
    api.savePort.mockImplementation(eco());
    montar({ origenAcople: "manual", distanciaAcopleMm: 20 });
    await pasar(400);
    api.savePort.mockReset();
    api.savePort.mockRejectedValue(new ApiError(0, "sin conexión"));
    fireEvent.click(screen.getByRole("button", { name: "Proponer desde el hueso" }));
    // Al instante: la distancia de antes era tecleada, no una propuesta.
    expect(visto?.puerto.distanciaAcopleMm).toBeNull();
    expect((screen.getByRole("textbox", { name: "Distancia del acople (mm)" }) as HTMLInputElement).value).toBe("");
    expect(screen.queryByText("estimado sobre el hueso de la TC")).toBeNull();
    await pasar(400);
    // El guardado falló: sigue sin haber propuesta que rotular.
    expect(screen.queryByText("estimado sobre el hueso de la TC")).toBeNull();
    expect(visto?.puerto.distanciaAcopleMm).toBeNull();
  });

  it("los cruces sin calibre medible cuentan en el total y van aparte, sin cifra de calibre", async () => {
    api.savePort.mockImplementation(eco({ result: resultado({ crossed: [
      { depth_mm: 12, calibre_mm: null, vertices: 1 },
      { depth_mm: 20, calibre_mm: 1.7, vertices: 50 },
      { depth_mm: 26, calibre_mm: null, vertices: 3 },
      { depth_mm: 31, calibre_mm: 2.4, vertices: 80 },
    ] }) }));
    montar({});
    await pasar(400);
    expect(screen.getByText("4 · Ø 1,7 mm a 20,0 mm")).toBeInTheDocument();
    expect(screen.getByText("Ø 2,4 mm a 31,0 mm")).toBeInTheDocument();
    expect(screen.getByText("2 sin calibre medible, a 12,0 · 26,0 mm")).toBeInTheDocument();
    expect(screen.queryByText(/Ø —/)).toBeNull();
  });

  it("si ningún cruce tiene calibre medible, el total sigue a la vista: no se lee «0»", async () => {
    api.savePort.mockImplementation(eco({ result: resultado({ crossed: [
      { depth_mm: 12, calibre_mm: null, vertices: 1 },
      { depth_mm: 26, calibre_mm: null, vertices: 2 },
    ] }) }));
    montar({});
    await pasar(400);
    expect(screen.getByText("2 · sin calibre medible")).toBeInTheDocument();
    expect(screen.getByText("a 12,0 · 26,0 mm")).toBeInTheDocument();
  });

  it("repetir «Proponer» tras un fallo quita el error de la vista mientras se vuelve a calcular", async () => {
    api.savePort.mockRejectedValueOnce(new ApiError(500, "No se pudo medir el puerto"));
    api.savePort.mockImplementation(() => new Promise(() => { /* en vuelo */ }));
    montar({});
    await pasar(400);
    expect(screen.getByRole("alert")).toHaveTextContent("No se pudo medir el puerto");
    fireEvent.click(screen.getByRole("button", { name: "Proponer desde el hueso" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("calculando…")).toBeInTheDocument();
  });
});

/* ── El modelo real del puerto: selector, giro y ensayo de colocación ──── */

const modelo = (id: string, largoMm: number, extra: Partial<PortModelOut> = {}): PortModelOut => ({
  id, name: `Tubo ${largoMm} mm`, lumen_mm: [13, 8], tube_length_mm: largoMm, tip_outer_mm: [15.6, 10.6],
  total_length_mm: largoMm + 26, measured_tube_length_mm: largoMm - 0.2, triangles: 70000, valid: true, reason: "",
  mesh_url: `/api/port/models/${id}/mesh?v=1`, ...extra,
});
const MODELOS: PortModelOut[] = [
  modelo("tubo-30", 30), modelo("tubo-50", 50), modelo("tubo-70", 70),
  modelo("roto", 0, {
    name: "Roto", lumen_mm: null, tube_length_mm: null, tip_outer_mm: null, total_length_mm: null,
    measured_tube_length_mm: null, valid: false, reason: "El tubo no va a lo largo de Y", mesh_url: null,
  }),
];
const selector = () => screen.getByRole("combobox", { name: "Modelo del puerto" });
const giro = () => screen.getByRole("slider", { name: "Giro del modelo (°)" });
const sinGiro = () => expect(screen.queryByRole("slider", { name: "Giro del modelo (°)" })).toBeNull();
const elegir = (id: string) => fireEvent.change(selector(), { target: { value: id } });
const NOTA_MEDIDA = "La medida usa un cilindro del ancho mayor de la punta del modelo; el modelo se ensancha hacia el cabezal y eso no se mide";

/** El panel con A y B (A→B = 42 mm), su medida ya hecha y el catálogo cargado. */
async function conCatalogo() {
  api.portModels.mockResolvedValue(MODELOS);
  api.savePort.mockImplementation(eco());
  montar({});
  await pasar(400);
  api.savePort.mockClear();
}

describe("PortPanel: sin modelos en el servidor", () => {
  it("con el catálogo vacío no hay selector, giro ni ensayo, y se guarda el genérico sin girar", async () => {
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(400);
    expect(api.portModels).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("combobox")).toBeNull();
    sinGiro();
    expect(screen.queryByText(/Ensayar colocación/)).toBeNull();
    expect(screen.queryByText(NOTA_MEDIDA)).toBeNull();
    expect(screen.getByText(/genérico · provisional/)).toBeInTheDocument();
    expect(api.savePort.mock.calls[0][1]).toMatchObject({ model_id: null, roll_deg: 0 });
  });

  it("si el catálogo no se puede pedir, tampoco: el panel sigue como siempre", async () => {
    api.portModels.mockRejectedValue(new ApiError(0, "sin conexión"));
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(400);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("42,0 mm")).toBeInTheDocument();
  });
});

describe("PortPanel: modelo y giro", () => {
  it("ofrece «Genérico» y los modelos; el que no cumple la convención, apagado y con su motivo", async () => {
    await conCatalogo();
    const opciones = within(selector()).getAllByRole("option");
    expect(opciones.map((o) => o.textContent)).toEqual(["Genérico", "Tubo 30 mm", "Tubo 50 mm", "Tubo 70 mm", "Roto"]);
    expect(selector()).toHaveValue("");
    expect(opciones[1]).not.toBeDisabled();
    expect(opciones[4]).toBeDisabled();
    expect(opciones[4]).toHaveAttribute("title", "El tubo no va a lo largo de Y");
  });

  it("el rótulo de arriba dice qué puerto es: el nombre del modelo elegido, y «genérico · provisional» con el genérico", async () => {
    await conCatalogo();
    const rotulo = screen.getByText("genérico · provisional");
    elegir("tubo-70");
    // El mismo rótulo, en su sitio y con su estilo: solo cambia lo que dice.
    expect(rotulo).toHaveTextContent(/^Tubo 70 mm$/);
    expect(screen.queryByText(/genérico · provisional/)).toBeNull();
    elegir("tubo-30");
    expect(rotulo).toHaveTextContent(/^Tubo 30 mm$/);
    elegir("");
    expect(rotulo).toHaveTextContent(/^genérico · provisional$/);
  });

  it("el giro solo existe con un modelo elegido: de 0 a 359°, grado a grado", async () => {
    await conCatalogo();
    sinGiro();
    elegir("tubo-70");
    expect(visto?.puerto.modeloId).toBe("tubo-70");
    expect(giro()).toHaveAttribute("min", "0");
    expect(giro()).toHaveAttribute("max", "359");
    expect(giro()).toHaveAttribute("step", "1");
    expect(giro()).toHaveValue("0");
    fireEvent.change(giro(), { target: { value: "270" } });
    expect(visto?.puerto.giroGrados).toBe(270);
    expect(screen.getByText("270°")).toBeInTheDocument();
    elegir("");
    expect(visto?.puerto.modeloId).toBeNull();
    sinGiro();
  });

  it("elegir un modelo guarda con su model_id aunque A y B no cambien, con la espera de siempre", async () => {
    await conCatalogo();
    elegir("tubo-70");
    await pasar(399);
    expect(api.savePort).not.toHaveBeenCalled();
    await pasar(1);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(api.savePort.mock.calls[0][1]).toMatchObject({
      a: { x: 1, y: 2, z: 3 }, b: { x: 1, y: 2, z: 45 }, model_id: "tubo-70", roll_deg: 0,
    });
    // Guardado: no se repite.
    await pasar(3000);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(visto?.puertoEstado?.plan?.model_id).toBe("tubo-70");
  });

  it("las cifras no se van al cambiar de modelo o de giro: la medida es la del cilindro, que no ha cambiado", async () => {
    await conCatalogo();
    api.savePort.mockImplementation(() => new Promise(() => { /* en vuelo */ }));
    elegir("tubo-70");
    expect(screen.queryByText("calculando…")).toBeNull();
    expect(screen.getByText("42,0 mm")).toBeInTheDocument();
    fireEvent.change(giro(), { target: { value: "45" } });
    await pasar(400);
    expect(screen.queryByText("calculando…")).toBeNull();
    expect(screen.getByText(/2,3 mm · a 31,0 mm de profundidad/)).toBeInTheDocument();
  });

  it("mover el giro guarda con roll_deg, una sola vez al parar", async () => {
    await conCatalogo();
    elegir("tubo-70");
    await pasar(400);
    api.savePort.mockClear();
    fireEvent.change(giro(), { target: { value: "45" } });
    await pasar(100);
    fireEvent.change(giro(), { target: { value: "90" } });
    await pasar(399);
    expect(api.savePort).not.toHaveBeenCalled();
    await pasar(1);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(api.savePort.mock.calls[0][1]).toMatchObject({ model_id: "tubo-70", roll_deg: 90 });
    await pasar(3000);
    expect(api.savePort).toHaveBeenCalledTimes(1);
  });

  it("todo guardado los manda: también al cambiar otra cosa y al rehacer una medida que volvió sin ella (stale)", async () => {
    // El POST sustituye el plan entero: un guardado sin ellos devolvería el puerto al genérico.
    await conCatalogo();
    elegir("tubo-70");
    fireEvent.change(giro(), { target: { value: "90" } });
    await pasar(400);
    api.savePort.mockClear();
    api.savePort.mockImplementationOnce(eco({ result: null, stale: true }));
    escribir("Pared (mm)", "1,5");
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(api.savePort.mock.calls[0][1]).toMatchObject({ wall_mm: 1.5, model_id: "tubo-70", roll_deg: 90 });
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(2);
    expect(api.savePort.mock.calls[1][1]).toMatchObject({ wall_mm: 1.5, model_id: "tubo-70", roll_deg: 90 });
    expect(screen.queryByText("calculando…")).toBeNull();
  });

  it("y al volver a medir porque la malla cambió", async () => {
    await conCatalogo();
    elegir("tubo-50");
    await pasar(400);
    api.savePort.mockClear();
    act(() => { visto!.olvidarLoDeLaMalla(); });
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(api.savePort.mock.calls[0][1]).toMatchObject({ model_id: "tubo-50", roll_deg: 0 });
  });

  it("cambiar solo el modelo es un cambio del plan: marca la sesión con cambios y la ficha espera a que se guarde", async () => {
    await conCatalogo();
    act(() => visto!.markSaved());
    const ficha = screen.getByRole("button", { name: "Ficha PDF" });
    expect(ficha).toBeEnabled();
    elegir("tubo-70");
    // La ficha nombra el modelo: antes de guardarlo abriría la del genérico.
    expect(ficha).toBeDisabled();
    await pasar(400);
    expect(ficha).toBeEnabled();
    expect(visto!.dirty).toBe(true);
  });

  it("con un modelo se mide con el ancho de su punta, y lo dice en vez del Ø del cilindro tecleado", async () => {
    await conCatalogo();
    expect(screen.getByText(/→ Ø exterior/)).toBeInTheDocument();
    elegir("tubo-50");                                   // punta de 15,6 × 10,6 mm
    expect(screen.queryByText(/→ Ø exterior/)).toBeNull();
    expect(screen.getByText(/→ se mide con la punta del modelo: Ø\s*15,6\s*mm/)).toBeInTheDocument();
    elegir("");
    expect(screen.getByText(/→ Ø exterior/)).toBeInTheDocument();
  });

  it("dice cómo queda la pieza a medida (el tubo del modelo hasta la boca), y con qué cilindro se mide", async () => {
    await conCatalogo();   // A→B = 42 mm
    expect(screen.queryByText(/Pieza a medida/)).toBeNull();
    expect(screen.queryByText(NOTA_MEDIDA)).toBeNull();
    elegir("tubo-50");
    // El tubo medido del modelo de 50 mm son 49,8 mm: se recorta hasta los 42 de A→B.
    expect(screen.getByText("Pieza a medida: tubo de 42,0 mm (el del modelo de 49,8 mm, recortado 7,8 mm)")).toBeInTheDocument();
    expect(screen.getByText(NOTA_MEDIDA)).toBeInTheDocument();
    elegir("tubo-30");
    expect(screen.getByText("Pieza a medida: tubo de 42,0 mm (el del modelo de 29,8 mm, alargado 12,2 mm)")).toBeInTheDocument();
    elegir("");
    expect(screen.queryByText(/Pieza a medida/)).toBeNull();
    expect(screen.queryByText(NOTA_MEDIDA)).toBeNull();
  });

  it("un modelo guardado que ya no está en el catálogo: se lee «Genérico», lo dice, y no reescribe el plan por su cuenta", async () => {
    api.portModels.mockResolvedValue(MODELOS);
    api.getPort.mockResolvedValue(estado({}, { ...PLAN, model_id: "tubo-90", roll_deg: 120 }));
    montar(undefined);
    await pasar(0);
    expect(selector()).toHaveValue("");
    expect(screen.getByText(/«tubo-90».*no está en el catálogo.*genérico/)).toBeInTheDocument();
    // Lo que se pinta es el genérico, y el rótulo de arriba lo dice.
    expect(screen.getByText("genérico · provisional")).toBeInTheDocument();
    sinGiro();
    expect(screen.queryByText(/Ensayar colocación/)).toBeNull();
    expect(screen.queryByText(NOTA_MEDIDA)).toBeNull();
    await pasar(2000);
    expect(api.savePort).not.toHaveBeenCalled();
    expect(visto?.puerto.modeloId).toBe("tubo-90");
    // Elegir uno que sí está lo sustituye y quita el aviso.
    api.savePort.mockImplementation(eco());
    elegir("tubo-50");
    expect(screen.queryByText(/no está en el catálogo/)).toBeNull();
    await pasar(400);
    expect(api.savePort.mock.calls[0][1]).toMatchObject({ model_id: "tubo-50", roll_deg: 120 });
  });

  it("lo mismo con uno que sigue en la carpeta pero no cumple la convención", async () => {
    api.portModels.mockResolvedValue(MODELOS);
    api.getPort.mockResolvedValue(estado({}, { ...PLAN, model_id: "roto" }));
    montar(undefined);
    await pasar(0);
    expect(selector()).toHaveValue("");
    expect(screen.getByText(/«roto».*no está en el catálogo.*genérico/)).toBeInTheDocument();
    expect(screen.getByText("genérico · provisional")).toBeInTheDocument();
    sinGiro();
  });

  it("en un servidor sin modelos, el modelo guardado se conserva en el plan: lo dice y lo sigue mandando", async () => {
    api.getPort.mockResolvedValue(estado({}, { ...PLAN, model_id: "tubo-70", roll_deg: 30 }));
    api.savePort.mockImplementation(eco());
    montar(undefined);
    await pasar(0);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText(/«tubo-70».*no está en el catálogo.*genérico/)).toBeInTheDocument();
    escribir("Pared (mm)", "1,5");
    await pasar(400);
    expect(api.savePort.mock.calls[0][1]).toMatchObject({ wall_mm: 1.5, model_id: "tubo-70", roll_deg: 30 });
  });

  it("mientras el catálogo no ha llegado no se dice que falte el modelo", async () => {
    api.portModels.mockImplementation(() => new Promise(() => { /* aún no responde */ }));
    api.getPort.mockResolvedValue(estado({}, { ...PLAN, model_id: "tubo-70" }));
    montar(undefined);
    await pasar(0);
    expect(visto?.puerto.modeloId).toBe("tubo-70");
    expect(screen.queryByText(/no está en el catálogo/)).toBeNull();
  });
});

describe("PortPanel: ensayar colocación", () => {
  const ensayar = () => screen.getByRole("button", { name: "Ensayar colocación" });
  const momento = () => screen.getByRole("slider", { name: "Momento de la maniobra" });
  const sinEnsayo = () => expect(screen.queryByRole("slider", { name: "Momento de la maniobra" })).toBeNull();
  /** Lo que el visor publica para mover la pieza; apunta cada matriz y cada pintado. */
  function pieza(enEscena = true) {
    const estadoPieza = { enEscena };
    const matrices: number[][] = [];
    const pintados: (boolean | undefined)[] = [];
    const parts: PartsHandle = {
      has: (id) => estadoPieza.enEscena && id === ID_MODELO_PUERTO,
      getPoints: () => null, getPointArray: () => null, setPoints: () => {},
      setMatrix: (id, m) => { if (id === ID_MODELO_PUERTO && m) matrices.push([...m]); },
      render: (abarcar) => { pintados.push(abarcar); },
    };
    return { estadoPieza, matrices, pintados, parts };
  }
  /** La punta de la pieza: la traslación de la matriz, que va por columnas (como la lee vtk.js). */
  const punta = (m: number[] | undefined) => [m![12], m![13], m![14]];
  /** La matriz de la pieza ya colocada para el puerto que hay en el store. */
  const colocada = () => toColumnMajor(matrizDelModelo(visto!.puerto.a!, visto!.puerto.b!, visto!.puerto.giroGrados));
  const cerca = (p: number[], q: number[]) => p.forEach((x, i) => expect(x).toBeCloseTo(q[i], 6));

  /** A=(1,2,3), B=(1,2,45), el modelo de 70 mm elegido y guardado, y la pieza en la escena. */
  async function preparado(enEscena = true) {
    await conCatalogo();
    elegir("tubo-70");
    await pasar(400);
    api.savePort.mockClear();
    const p = pieza(enEscena);
    act(() => visto!.registerClipParts(p.parts));
    return p;
  }

  it("con el puerto genérico no hay ensayo", async () => {
    await conCatalogo();
    act(() => visto!.registerClipParts(pieza().parts));
    expect(screen.queryByText(/Ensayar colocación/)).toBeNull();
  });

  it("con un modelo pero sin la pieza en la escena 3D está apagado y dice por qué", async () => {
    await conCatalogo();
    elegir("tubo-70");
    expect(ensayar()).toBeDisabled();
    expect(ensayar()).toHaveAttribute("title", expect.stringContaining("escena 3D"));
  });

  it("la malla del modelo llega después que la escena: se enciende cuando el visor avisa de que ya está", async () => {
    const p = await preparado(false);
    expect(ensayar()).toBeDisabled();
    p.estadoPieza.enEscena = true;
    act(() => visto!.avisarModeloPuertoEnEscena());
    expect(ensayar()).toBeEnabled();
  });

  it("empieza con la punta 80 mm antes de A, sobre el eje, y el deslizador la lleva hasta la boca", async () => {
    const p = await preparado();
    expect(ensayar()).toBeEnabled();
    sinEnsayo();
    fireEvent.click(ensayar());
    expect(momento()).toHaveValue("0");
    cerca(punta(p.matrices.at(-1)), [1, 2, 3 - 80]);
    // El recorte de la cámara abarca adonde va la pieza: empieza fuera de lo que había en escena.
    expect(p.pintados.at(-1)).toBe(true);
    fireEvent.change(momento(), { target: { value: "50" } });
    const medio = punta(p.matrices.at(-1));
    expect(medio[2]).toBeGreaterThan(3 - 80);
    expect(medio[2]).toBeLessThan(45);
    fireEvent.change(momento(), { target: { value: "100" } });
    // Acaba exactamente donde el plan pone la pieza.
    cerca(p.matrices.at(-1)!, colocada());
    expect(screen.getByRole("button", { name: "Repetir" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Al inicio" }));
    expect(momento()).toHaveValue("0");
    cerca(punta(p.matrices.at(-1)), [1, 2, 3 - 80]);
  });

  it("«Reproducir» la lleva sola hasta su sitio, sin retroceder, y ofrece repetir", async () => {
    const p = await preparado();
    fireEvent.click(ensayar());
    const desde = p.matrices.length;
    fireEvent.click(screen.getByRole("button", { name: "Reproducir" }));
    expect(screen.getByRole("button", { name: "Pausar" })).toBeInTheDocument();
    await pasar(9000);   // 80 + 42 mm a 20 mm/s: 6,1 s
    expect(screen.getByRole("button", { name: "Repetir" })).toBeInTheDocument();
    expect(momento()).toHaveValue("100");
    const z = p.matrices.slice(desde).map((m) => m[14]);
    expect(z.length).toBeGreaterThan(10);
    for (let i = 1; i < z.length; i++) expect(z[i]).toBeGreaterThanOrEqual(z[i - 1] - 1e-9);
    cerca(p.matrices.at(-1)!, colocada());
  });

  it("sin tumor no hay simulación con luz azul", async () => {
    await preparado();
    expect(screen.queryByRole("button", { name: "Simular con luz azul" })).toBeNull();
  });

  it("con tumor, «Simular con luz azul» enciende la luz poco a poco, mete la pieza y acaba mirando por el tubo", async () => {
    const p = await preparado();
    act(() => {
      visto!.setTumor({ tumor_mesh_url: "/t.vtp", enhancing_mesh_url: "/r.vtp", volume_cc: 17, enhancing_cc: 12,
                        center: { x: 1, y: 2, z: 30 }, same_series: true, source_name: "seg", warnings: [] });
      visto!.setPuedeVerPorElTubo(true);
    });
    expect(screen.getByText(/Ilustrativo: no es la fluorescencia real/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Simular con luz azul" }));
    // La pieza espera fuera mientras cambia la luz.
    cerca(punta(p.matrices.at(-1)), [1, 2, 3 - 80]);
    expect(screen.getByText(/Encendiendo la luz azul/)).toBeInTheDocument();
    await pasar(1500);
    const aMedias = visto!.luz;
    expect(aMedias).toBeGreaterThan(0);
    expect(aMedias).toBeLessThan(1);
    cerca(punta(p.matrices.at(-1)), [1, 2, 3 - 80]);
    await pasar(2000);
    expect(visto!.luz).toBe(1);
    await pasar(9000);
    // Colocada, y con la luz azul se mira por el tubo.
    await pasar(1000);
    expect(visto!.vistaTubo).toBe(true);
    expect(visto!.luz).toBe(1);
    expect(api.savePort).not.toHaveBeenCalled();
  });

  it("dice cómo se graba el vídeo: con el botón de la barra superior, sin otro botón aquí", async () => {
    await preparado();
    expect(screen.getByText(/«● Grabar».*barra superior/)).toBeInTheDocument();
    fireEvent.click(ensayar());
    expect(screen.getByText(/«● Grabar».*barra superior/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Grabar/ })).toBeNull();
  });

  it("ensayar no guarda nada: no es parte del plan", async () => {
    const p = await preparado();
    const antes = visto!.puerto;
    fireEvent.click(ensayar());
    fireEvent.change(momento(), { target: { value: "70" } });
    await pasar(2000);
    expect(api.savePort).not.toHaveBeenCalled();
    expect(visto!.puerto).toBe(antes);
    expect(p.matrices.length).toBeGreaterThan(0);
  });

  it("«Salir del ensayo» deja la pieza en su sitio", async () => {
    const p = await preparado();
    fireEvent.click(ensayar());
    fireEvent.change(momento(), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Salir del ensayo" }));
    sinEnsayo();
    expect(ensayar()).toBeEnabled();
    cerca(p.matrices.at(-1)!, colocada());
  });

  it.each([
    ["mover A", () => act(() => visto!.setPuerto({ ...visto!.puerto, a: [4, 2, 3] }))],
    ["mover B", () => act(() => visto!.setPuerto({ ...visto!.puerto, b: [1, 6, 50] }))],
    ["cambiar de modelo", () => elegir("tubo-50")],
    ["mover el giro", () => fireEvent.change(giro(), { target: { value: "45" } })],
  ])("se tira al %s: vuelve «Ensayar colocación», lo dice, y la pieza queda donde el puerto de ahora", async (_que, cambiar) => {
    api.savePort.mockImplementation(eco());
    const p = await preparado();
    fireEvent.click(ensayar());
    fireEvent.change(momento(), { target: { value: "30" } });
    cambiar();
    sinEnsayo();
    expect(ensayar()).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("El puerto cambió");
    cerca(p.matrices.at(-1)!, colocada());
    // Prepararlo otra vez quita el aviso y empieza de nuevo desde fuera.
    fireEvent.click(ensayar());
    expect(screen.queryByRole("status")).toBeNull();
    expect(momento()).toHaveValue("0");
  });

  it("no resucita si el giro vuelve al valor con el que se preparó", async () => {
    await preparado();
    fireEvent.click(ensayar());
    fireEvent.change(giro(), { target: { value: "45" } });
    fireEvent.change(giro(), { target: { value: "0" } });
    sinEnsayo();
  });

  it("se tira al entrar en la vista por el tubo, y dentro no se puede ensayar: la pieza no se pinta", async () => {
    const p = await preparado();
    act(() => { visto!.setVerPorElEje(vi.fn()); visto!.setPuedeVerPorElTubo(true); });
    fireEvent.click(ensayar());
    fireEvent.change(momento(), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Vista por el tubo" }));
    sinEnsayo();
    cerca(p.matrices.at(-1)!, colocada());
    expect(ensayar()).toBeDisabled();
    expect(ensayar()).toHaveAttribute("title", expect.stringContaining("vista por el tubo"));
    fireEvent.click(screen.getByRole("button", { name: "Salir de la vista por el tubo" }));
    expect(ensayar()).toBeEnabled();
    sinEnsayo();
  });

  it("se tira al quitar el puerto", async () => {
    api.clearPort.mockResolvedValue({ plan: null, revision: 2, result: null, stale: false, dock_note: "" });
    await preparado();
    fireEvent.click(ensayar());
    fireEvent.click(screen.getByRole("button", { name: "Quitar" }));
    fireEvent.click(screen.getByRole("button", { name: "Quitar puerto" }));
    await pasar(0);
    sinEnsayo();
    expect(screen.queryByText(/Ensayar colocación/)).toBeNull();
  });

  it("se tira al cambiar de sesión", async () => {
    await preparado();
    fireEvent.click(ensayar());
    act(() => visto!.reset());
    sinEnsayo();
    expect(screen.queryByText(/Ensayar colocación/)).toBeNull();
  });

  it("si la escena 3D se va (se rehace o se oculta) también, y no deja el botón encendido", async () => {
    const p = await preparado();
    fireEvent.click(ensayar());
    p.estadoPieza.enEscena = false;
    act(() => visto!.registerClipParts(null));
    sinEnsayo();
    expect(ensayar()).toBeDisabled();
  });

  it("plegar el panel a mitad del ensayo deja la pieza en su sitio, no flotando fuera de la cabeza", async () => {
    const p = await preparado();
    fireEvent.click(ensayar());
    fireEvent.change(momento(), { target: { value: "20" } });
    act(() => plegar(false));
    cerca(p.matrices.at(-1)!, colocada());
    act(() => plegar(true));
    await pasar(0);
    sinEnsayo();
  });
});

