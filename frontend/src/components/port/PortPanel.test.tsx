/* Panel «Puerto tubular»: marca A y B, guarda con espera, y enseña solo lo que
   el servidor midió. El servidor se simula; la espera de 400 ms, con reloj falso. */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, useEffect, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PortPlanRequest, PortResultOut, PortState } from "../../api/types";
import type { PuertoLocal } from "../../vtk/puerto";

const { api, ApiError } = vi.hoisted(() => {
  class ApiError extends Error {
    status: number;
    constructor(status: number, detail: string) { super(detail); this.status = status; }
  }
  return {
    ApiError,
    api: {
      getPort: vi.fn(), savePort: vi.fn(), clearPort: vi.fn(),
      portSheetUrl: (id: string) => `/api/port/${id}/ficha`,
    },
  };
});
vi.mock("../../api/client", () => ({ api, ApiError }));

import { PlanningProvider, usePlanning } from "../../store/planning";
import { PortPanel } from "./PortPanel";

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
  api.getPort.mockReset(); api.savePort.mockReset(); api.clearPort.mockReset();
  api.getPort.mockResolvedValue({ plan: null, revision: 0, result: null, stale: false, dock_note: "" });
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

  it("plegar con un guardado a medio esperar no deja nada vivo ni lo manda a otra sesión", async () => {
    api.savePort.mockImplementation(eco());
    montar({});
    await pasar(200);
    act(() => plegar(false));
    await pasar(500);
    expect(api.savePort).not.toHaveBeenCalled();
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
    act(() => plegar(true));
    expect(screen.getByText("calculando…")).toBeInTheDocument();
    await pasar(400);
    expect(api.savePort).toHaveBeenCalledTimes(1);
    expect(api.savePort.mock.calls[0][1].inner_diameter_mm).toBe(14);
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
