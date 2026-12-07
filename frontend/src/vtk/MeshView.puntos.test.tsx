import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MeshLayer, PartsHandle } from "./MeshView";

// vtk.js no corre en jsdom (sin WebGL): cualquier llamada devuelve otro falso,
// salvo los actores, los lectores y el renderer, que guardan lo que el test mira.
const fx = vi.hoisted(() => {
  // `then` no existe: si no, esperar a un falso no acabaría nunca.
  const crea = (): unknown => new Proxy(function () { /* falso */ }, {
    get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : k === "then" ? undefined : crea()),
    apply: () => crea(),
  });
  const con = <T extends object>(claves: T): T => new Proxy(claves, {
    get: (t, k) => (typeof k === "string" && k in t ? (t as Record<string, unknown>)[k] : crea()),
  });
  interface Actor { url: () => string | undefined; pickable: boolean; useBounds: boolean; visible: boolean; opacity: number; matriz: number[] | null }
  interface Escena { actores: Set<Actor>; llamadas: { tipo: "encuadre" | "recorte"; cuentan: (string | undefined)[] }[] }
  const escenas: Escena[] = [];
  const creados: Actor[] = [];
  /** Cada fichero que se ha pedido, en orden: una malla que no se vuelve a leer no aparece dos veces. */
  const leidas: string[] = [];

  /** La malla de cada fichero: dos puntos y un campo `orden`, como los coils del servidor. */
  const lector = () => {
    let url = "";
    return con({
      setUrl: (u: string) => { url = u; return Promise.resolve(); },
      getOutputData: () => {
        const puntos = { getData: () => datos, modified: () => { fx2.modificados++; } };
        const datos = new Float32Array(url.includes("nuevo") ? [7, 8, 9, 10, 11, 12] : [1, 2, 3, 4, 5, 6]);
        fx2.puntos = datos;
        const orden = { getData: () => new Float32Array([0.25, 0.75]) };
        const campo = { getData: () => new Float32Array([0, 1]) };
        return con({
          url, getNumberOfPoints: () => 2, getBounds: () => [0, 1, 0, 1, 0, 1],
          getPoints: () => puntos, modified: () => { fx2.modificados++; },
          getPointData: () => con({ getArrayByName: (n: string) => (n === "orden" ? orden : n === "aposicion_mm" && !url.includes("sin-campo") ? campo : null) }),
        });
      },
    });
  };
  const fx2 = { modificados: 0, puntos: new Float32Array(0), conMapa: null as boolean | null };
  const mapeador = () => {
    let entrada: { url?: string } | null = null;
    return con({ setInputData: (p: { url?: string }) => { entrada = p; }, getInputData: () => entrada, setScalarVisibility: (v: boolean) => { fx2.conMapa = v; } });
  };
  const actor = () => {
    let mapper: { getInputData: () => { url?: string } | null } | null = null;
    const a: Actor = { url: () => mapper?.getInputData()?.url, pickable: true, useBounds: true, visible: true, opacity: 1, matriz: null };
    creados.push(a);
    const prop = con({ setOpacity: (o: number) => { a.opacity = o; }, getOpacity: () => a.opacity });
    return con({
      estado: a,
      setMapper: (m: typeof mapper) => { mapper = m; }, getMapper: () => mapper,
      setPickable: (v: boolean) => { a.pickable = v; }, getPickable: () => a.pickable,
      setUseBounds: (v: boolean) => { a.useBounds = v; }, getUseBounds: () => a.useBounds,
      setVisibility: (v: boolean) => { a.visible = v; }, getVisibility: () => a.visible,
      // Como vtk.js: copia lo que le dan y dice si cambió algo.
      setUserMatrix: (m: number[]) => { const antes = a.matriz; a.matriz = [...m]; return !antes || antes.some((v, i) => v !== m[i]); },
      getProperty: () => prop,
    });
  };
  const nueva = () => {
    const e: Escena = { actores: new Set(), llamadas: [] };
    escenas.push(e);
    // Lo que vtk.js cuenta para los límites: lo visible que no se ha apartado.
    const cuentan = () => [...e.actores].filter((a) => a.visible && a.useBounds).map((a) => a.url()).filter(Boolean);
    const renderer = con({
      addActor: (a: { estado: Actor }) => { e.actores.add(a.estado); },
      removeActor: (a: { estado: Actor }) => { e.actores.delete(a.estado); },
      resetCamera: () => { e.llamadas.push({ tipo: "encuadre", cuentan: cuentan() }); },
      resetCameraClippingRange: () => { e.llamadas.push({ tipo: "recorte", cuentan: cuentan() }); },
      computeVisiblePropBounds: () => [0, 100, 0, 100, 0, 100],
    });
    return con({ getRenderer: () => renderer });
  };
  const modulo = (f: () => unknown = crea) => ({ default: { newInstance: () => f() } });
  return { crea, nueva, modulo, lector, mapeador, actor, escenas, creados, leidas, fx2 };
});

vi.mock("@kitware/vtk.js/Rendering/Profiles/Geometry", () => ({}));
vi.mock("@kitware/vtk.js/Rendering/Profiles/Volume", () => ({}));
vi.mock("@kitware/vtk.js/Rendering/Misc/FullScreenRenderWindow", () => ({ default: { newInstance: () => fx.nueva() } }));
vi.mock("@kitware/vtk.js/Rendering/Core/ImageResliceMapper", () => fx.modulo());
vi.mock("@kitware/vtk.js/Rendering/Core/ImageSlice", () => fx.modulo());
vi.mock("@kitware/vtk.js/IO/XML/XMLPolyDataReader", () => fx.modulo(fx.lector));
vi.mock("@kitware/vtk.js/Rendering/Core/Mapper", () => fx.modulo(fx.mapeador));
vi.mock("@kitware/vtk.js/Rendering/Core/ColorTransferFunction", () => fx.modulo());
vi.mock("@kitware/vtk.js/Common/DataModel/Plane", () => fx.modulo());
vi.mock("@kitware/vtk.js/Common/DataModel/PolyData", () => fx.modulo());
vi.mock("@kitware/vtk.js/Common/Core/DataArray", () => fx.modulo());
vi.mock("@kitware/vtk.js/Rendering/Core/Actor", () => fx.modulo(fx.actor));
vi.mock("@kitware/vtk.js/Rendering/Core/Renderer", () => fx.modulo());
vi.mock("@kitware/vtk.js/Rendering/Core/Light", () => fx.modulo());
vi.mock("@kitware/vtk.js/Rendering/Core/CellPicker", () => fx.modulo());
vi.mock("@kitware/vtk.js/Filters/Sources/SphereSource", () => fx.modulo());
vi.mock("@kitware/vtk.js/Filters/Sources/CubeSource", () => fx.modulo());
vi.mock("@kitware/vtk.js/Filters/Sources/LineSource", () => fx.modulo());
vi.mock("@kitware/vtk.js/Filters/General/TubeFilter", () => fx.modulo());
vi.mock("@kitware/vtk.js/Filters/Core/PolyDataNormals", () => fx.modulo());
vi.mock("./OrientationInset", () => ({ createOrientationInset: () => fx.crea() }));


const { MeshView } = await import("./MeshView");

const ORIENTACION = { direction: null, manual: null };
const STENT: MeshLayer = { url: "/stent.vtp", color: [1, 1, 1], id: "device-stent", scalars: { name: "aposicion_mm", range: 1 } };

beforeEach(() => {
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
  fx.fx2.modificados = 0;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function montar(capas: MeshLayer[]) {
  const piezas: { ahora: PartsHandle | null } = { ahora: null };
  render(<MeshView layers={capas} orientation={ORIENTACION} registerParts={(h) => { piezas.ahora = h; }} />);
  await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); });
  return piezas;
}

/** Como `montar`, pero se puede cambiar de capas sobre la misma escena. */
async function montarVivo(capas: MeshLayer[]) {
  const piezas: { ahora: PartsHandle | null } = { ahora: null };
  const vista = (l: MeshLayer[]) => <MeshView layers={l} orientation={ORIENTACION} registerParts={(h) => { piezas.ahora = h; }} />;
  const cargar = () => act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); });
  const r = render(vista(capas));
  await cargar();
  return { piezas, poner: async (l: MeshLayer[]) => { r.rerender(vista(l)); await cargar(); } };
}

describe("PartsHandle: puntos de una capa con nombre", () => {
  it("getPoints da los del fichero, setPoints los cambia y null los devuelve", async () => {
    const p = await montar([STENT]);
    const h = p.ahora!;
    expect(Array.from(h.getPoints("device-stent")!)).toEqual([1, 2, 3, 4, 5, 6]);
    h.setPoints("device-stent", new Float32Array([9, 9, 9, 8, 8, 8]));
    expect(fx.fx2.modificados).toBeGreaterThan(0);
    expect(Array.from(fx.fx2.puntos)).toEqual([9, 9, 9, 8, 8, 8]);
    // Sigue dando los del fichero, no los puestos.
    expect(Array.from(h.getPoints("device-stent")!)).toEqual([1, 2, 3, 4, 5, 6]);
    h.setPoints("device-stent", null);
    expect(Array.from(fx.fx2.puntos)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Array.from(h.getPoints("device-stent")!)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("getPoints devuelve una copia", async () => {
    const h = (await montar([STENT])).ahora!;
    h.getPoints("device-stent")![0] = 99;
    expect(h.getPoints("device-stent")![0]).toBe(1);
  });

  it("getPointArray lee un campo de puntos y da null si no existe", async () => {
    const h = (await montar([STENT])).ahora!;
    expect(Array.from(h.getPointArray("device-stent", "orden")!)).toEqual([0.25, 0.75]);
    expect(h.getPointArray("device-stent", "centro")).toBeNull();
  });

  it("una capa que no existe da null y setPoints no hace nada", async () => {
    const h = (await montar([STENT])).ahora!;
    expect(h.getPoints("nada")).toBeNull();
    expect(h.getPointArray("nada", "orden")).toBeNull();
    expect(() => h.setPoints("nada", new Float32Array(6))).not.toThrow();
  });

  it("un número de puntos distinto se ignora", async () => {
    const h = (await montar([STENT])).ahora!;
    h.setPoints("device-stent", new Float32Array(3));
    expect(fx.fx2.modificados).toBe(0);
  });

  it("tras sustituir la geometría, setPoints(id, null) devuelve los del fichero NUEVO", async () => {
    const mont = await montarVivo([{ ...STENT, url: "/stent.vtp" }]);
    const h = mont.piezas.ahora!;
    h.setPoints("device-stent", new Float32Array([9, 9, 9, 8, 8, 8]));
    await mont.poner([{ ...STENT, url: "/stent-nuevo.vtp" }]);
    h.setPoints("device-stent", null);
    expect(Array.from(h.getPoints("device-stent")!)).toEqual([7, 8, 9, 10, 11, 12]);
    expect(Array.from(fx.fx2.puntos)).toEqual([7, 8, 9, 10, 11, 12]);
  });

  it("una malla sin el campo y luego otra con él: la segunda se colorea por el mapa", async () => {
    const mont = await montarVivo([{ ...STENT, url: "/stent-sin-campo.vtp" }]);
    expect(fx.fx2.conMapa).toBe(false);
    await mont.poner([{ ...STENT, url: "/stent-nuevo.vtp" }]);
    expect(fx.fx2.conMapa).toBe(true);
  });
});
