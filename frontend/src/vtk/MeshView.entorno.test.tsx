/* Capas de entorno: la piel y el hueso de la TC alrededor de los vasos.

   Son lo que rodea a la escena, no la escena. Lo que eso exige de MeshView:
   - llegan segundos después de pedirlas: entran sin rehacer la escena (que
     recargaría el árbol, devolvería la cámara al encuadre inicial y cortaría
     el ensayo del clip o la vista por el tubo);
   - tapan los vasos: un clic de marcado (cuello, candidato, anotación,
     trayectoria) tiene que seguir cayendo en el vaso, así que no se pinchan;
   - miden tres veces lo que el árbol: ENCUADRAR y el encuadre inicial siguen
     encuadrando los vasos, pero el recorte de la cámara sí las abarca, o la
     piel saldría cortada. */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toColumnMajor } from "./layerMatrix";
import type { CameraController, MeshLayer, PartsHandle } from "./MeshView";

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

  const lector = () => {
    let url = "";
    return con({
      setUrl: (u: string) => { url = u; leidas.push(u); return Promise.resolve(); },
      getOutputData: () => con({ url, getNumberOfPoints: () => 10, getBounds: () => [0, 1, 0, 1, 0, 1] }),
    });
  };
  const mapeador = () => {
    let entrada: { url?: string } | null = null;
    return con({ setInputData: (p: { url?: string }) => { entrada = p; }, getInputData: () => entrada });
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
  return { crea, nueva, modulo, lector, mapeador, actor, escenas, creados, leidas };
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
const ARBOL: MeshLayer = { url: "/arbol.vtp", color: [1, 1, 1] };
const PIEL = "/head_skin.vtp?v=1";
const piel = (opacity: number, url = PIEL): MeshLayer => ({ id: "cabeza-piel", url, color: [0.9, 0.7, 0.6], opacity, entorno: true });

beforeEach(() => {
  fx.escenas.length = 0;
  fx.creados.length = 0;
  fx.leidas.length = 0;
  // Sin vuelo: la cámara llega de golpe y el test no depende de fotogramas.
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function montar(capas: MeshLayer[]) {
  const camaras: CameraController[] = [];
  const registrar = (x: CameraController | null) => { if (x) camaras.push(x); };
  const piezas: { ahora: PartsHandle | null } = { ahora: null };
  const vista = (l: MeshLayer[]) => <MeshView layers={l} orientation={ORIENTACION} registerCamera={registrar} registerParts={(h) => { piezas.ahora = h; }} />;
  // Las mallas se «leen» en varios pasos asíncronos, y las de entorno después de la escena.
  const cargar = () => act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); });
  const r = render(vista(capas));
  await cargar();
  return {
    camaras,
    piezas,
    poner: async (l: MeshLayer[]) => { r.rerender(vista(l)); await cargar(); },
    /** La escena viva y el actor que enseña ese fichero en ella. */
    escena: () => fx.escenas.at(-1)!,
    actor: (url: string) => [...fx.escenas.at(-1)!.actores].find((a) => a.url() === url),
  };
}

describe("MeshView: capas de entorno", () => {
  it("llega con la escena en uso y entra sin rehacerla: misma ventana, misma cámara", async () => {
    const v = await montar([ARBOL]);
    expect(fx.escenas).toHaveLength(1);
    expect(v.camaras).toHaveLength(1);
    await v.poner([ARBOL, piel(0.5)]);
    expect(fx.escenas).toHaveLength(1);
    expect(v.camaras).toHaveLength(1);
    const a = v.actor(PIEL)!;
    expect(a).toBeTruthy();
    expect(a.opacity).toBe(0.5);
    expect(a.visible).toBe(true);
    expect(v.actor(ARBOL.url)).toBeTruthy();
  });

  it("no se pincha: el clic de marcado cae en el vaso que tapa", async () => {
    const v = await montar([ARBOL]);
    await v.poner([ARBOL, piel(0.5)]);
    expect(v.actor(PIEL)!.pickable).toBe(false);
    expect(v.actor(ARBOL.url)!.pickable).toBe(true);
  });

  it("al entrar a la vista, el recorte de la cámara se rehace para abarcarla", async () => {
    const v = await montar([ARBOL]);
    v.escena().llamadas.length = 0;
    await v.poner([ARBOL, piel(0.5)]);
    expect(v.escena().llamadas).toEqual([{ tipo: "recorte", cuentan: [ARBOL.url, PIEL] }]);
  });

  it("a opacidad 0 no se pinta ni cuenta; al subirla vuelve y el recorte la abarca otra vez", async () => {
    const v = await montar([ARBOL]);
    await v.poner([ARBOL, piel(0)]);
    const a = v.actor(PIEL)!;
    expect(a.visible).toBe(false);
    v.escena().llamadas.length = 0;
    await v.poner([ARBOL, piel(0.3)]);
    expect(v.actor(PIEL)).toBe(a);
    expect(a.visible).toBe(true);
    expect(a.opacity).toBe(0.3);
    expect(v.escena().llamadas).toEqual([{ tipo: "recorte", cuentan: [ARBOL.url, PIEL] }]);
    await v.poner([ARBOL, piel(0)]);
    expect(a.visible).toBe(false);
    expect(fx.escenas).toHaveLength(1);
  });

  it("ENCUADRAR encuadra los vasos, no la cabeza entera; el recorte de después sí la abarca", async () => {
    const v = await montar([ARBOL]);
    await v.poner([ARBOL, piel(0.5)]);
    v.escena().llamadas.length = 0;
    v.camaras[0].setView("fit");
    expect(v.escena().llamadas).toEqual([
      { tipo: "encuadre", cuentan: [ARBOL.url] },
      { tipo: "recorte", cuentan: [ARBOL.url, PIEL] },
    ]);
    // Apartarla solo dura lo que el encuadre.
    expect(v.actor(PIEL)!.useBounds).toBe(true);
  });

  it("si ya venía con la escena, tampoco cuenta en el encuadre inicial", async () => {
    const v = await montar([ARBOL, piel(0.5)]);
    expect(fx.escenas).toHaveLength(1);
    expect(v.escena().llamadas.filter((l) => l.tipo === "encuadre")).toEqual([{ tipo: "encuadre", cuentan: [ARBOL.url] }]);
    expect(v.actor(PIEL)!.pickable).toBe(false);
  });

  it("cambia de fichero en sitio (otro volumen), con el mismo actor", async () => {
    const v = await montar([ARBOL]);
    await v.poner([ARBOL, piel(0.5)]);
    const antes = [...v.escena().actores].find((a) => a.url() === PIEL)!;
    await v.poner([ARBOL, piel(0.5, "/head_skin.vtp?v=2")]);
    expect(fx.escenas).toHaveLength(1);
    expect(antes.url()).toBe("/head_skin.vtp?v=2");
    expect(v.escena().actores.has(antes)).toBe(true);
    expect(antes.pickable).toBe(false);
  });

  it("sale sin rehacer la escena", async () => {
    const v = await montar([ARBOL]);
    await v.poner([ARBOL, piel(0.5)]);
    await v.poner([ARBOL]);
    expect(fx.escenas).toHaveLength(1);
    expect(v.actor(PIEL)).toBeUndefined();
    expect(v.actor(ARBOL.url)).toBeTruthy();
    // Y puede volver.
    await v.poner([ARBOL, piel(0.4)]);
    expect(v.actor(PIEL)!.opacity).toBe(0.4);
    expect(fx.escenas).toHaveLength(1);
  });

  it("si la escena se rehace por otra cosa (otra malla de vasos), vuelve a entrar en la nueva, fuera de su encuadre", async () => {
    const v = await montar([ARBOL]);
    await v.poner([ARBOL, piel(0.5)]);
    await v.poner([{ url: "/otro_arbol.vtp", color: [1, 1, 1] }, piel(0.5)]);
    expect(fx.escenas).toHaveLength(2);
    const a = v.actor(PIEL)!;
    expect(a).toBeTruthy();
    expect(a.pickable).toBe(false);
    expect(v.escena().llamadas.filter((l) => l.tipo === "encuadre")).toEqual([{ tipo: "encuadre", cuentan: ["/otro_arbol.vtp"] }]);
  });
});

/* El modelo del puerto tubular es una capa de entorno que además se coloca: la
   malla llega en su propio marco y va a la boca del puerto con una matriz, que
   cambia al mover A, B o el giro y que el ensayo de colocación anima. */
describe("MeshView: capas de entorno con matriz", () => {
  const MODELO = "/api/port/models/tubo-70/mesh?v=1";
  // Por filas (clipPose): una traslación a (10, 20, 30).
  const EN_B = [1, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, 30, 0, 0, 0, 1];
  const EN_OTRO = [1, 0, 0, 11, 0, 1, 0, 22, 0, 0, 1, 33, 0, 0, 0, 1];
  const modelo = (userMatrix: number[] | undefined, opacity = 0.9, url = MODELO): MeshLayer =>
    ({ id: "puerto-modelo", url, color: [0.8, 1, 0.4], opacity, entorno: true, userMatrix });

  it("nace ya colocada: su matriz, por columnas como la lee vtk.js", async () => {
    const v = await montar([ARBOL]);
    await v.poner([ARBOL, modelo(EN_B)]);
    expect(fx.escenas).toHaveLength(1);
    expect(v.actor(MODELO)!.matriz).toEqual(toColumnMajor(EN_B));
    expect(v.actor(MODELO)!.pickable).toBe(false);
  });

  it("también si ya venía con la escena", async () => {
    const v = await montar([ARBOL, modelo(EN_B)]);
    expect(v.actor(MODELO)!.matriz).toEqual(toColumnMajor(EN_B));
  });

  it("cambiar la matriz mueve el actor sin volver a pedir la malla ni rehacer la escena", async () => {
    const v = await montar([ARBOL]);
    await v.poner([ARBOL, modelo(EN_B)]);
    const a = v.actor(MODELO)!;
    await v.poner([ARBOL, modelo(EN_OTRO)]);
    expect(v.actor(MODELO)).toBe(a);
    expect(a.matriz).toEqual(toColumnMajor(EN_OTRO));
    expect(fx.leidas.filter((u) => u === MODELO)).toHaveLength(1);
    expect(fx.escenas).toHaveLength(1);
  });

  it("al cambiar de modelo (otro fichero, misma capa) conserva la colocación", async () => {
    const v = await montar([ARBOL]);
    await v.poner([ARBOL, modelo(EN_B)]);
    const a = v.actor(MODELO)!;
    await v.poner([ARBOL, modelo(EN_B, 0.9, "/api/port/models/tubo-50/mesh?v=1")]);
    expect(a.url()).toBe("/api/port/models/tubo-50/mesh?v=1");
    expect(a.matriz).toEqual(toColumnMajor(EN_B));
    expect(fx.escenas).toHaveLength(1);
  });

  it("si la escena se rehace, vuelve a entrar colocada", async () => {
    const v = await montar([ARBOL]);
    await v.poner([ARBOL, modelo(EN_B)]);
    await v.poner([{ url: "/otro_arbol.vtp", color: [1, 1, 1] }, modelo(EN_B)]);
    expect(fx.escenas).toHaveLength(2);
    expect(v.actor(MODELO)!.matriz).toEqual(toColumnMajor(EN_B));
  });

  it("el ensayo la mueve por su nombre, y puede pedir que el recorte de la cámara abarque adonde la lleva", async () => {
    const v = await montar([ARBOL]);
    await v.poner([ARBOL, modelo(EN_B)]);
    const piezas = v.piezas.ahora!;
    expect(piezas.has("puerto-modelo")).toBe(true);
    // Fuera de la cabeza, donde empieza el ensayo: ya por columnas, como la da gl-matrix.
    const fuera = toColumnMajor([1, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, -150, 0, 0, 0, 1]);
    piezas.setMatrix("puerto-modelo", fuera);
    expect(v.actor(MODELO)!.matriz).toEqual(fuera);
    v.escena().llamadas.length = 0;
    // Sin pedirlo, pintar no toca el recorte (como siempre, para el ensayo del clip).
    piezas.render();
    expect(v.escena().llamadas).toEqual([]);
    piezas.render(true);
    expect(v.escena().llamadas).toEqual([{ tipo: "recorte", cuentan: [ARBOL.url, MODELO] }]);
  });

  it("la foto del informe la oculta a medio ensayo sin moverla: no se pinta, y al volver sigue donde el ensayo la tenía", async () => {
    const v = await montar([ARBOL]);
    await v.poner([ARBOL, modelo(EN_B)]);
    const a = v.actor(MODELO)!;
    const aMedias = toColumnMajor([1, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, -40, 0, 0, 0, 1]);
    v.piezas.ahora!.setMatrix("puerto-modelo", aMedias);
    // La foto: la misma capa, con su matriz de siempre, a opacidad 0.
    await v.poner([ARBOL, modelo(EN_B, 0)]);
    expect(a.visible).toBe(false);
    expect(a.matriz).toEqual(aMedias);
    // Sigue en la escena: el panel no da el ensayo por perdido.
    expect(v.piezas.ahora!.has("puerto-modelo")).toBe(true);
    await v.poner([ARBOL, modelo(EN_B)]);
    expect(v.actor(MODELO)).toBe(a);
    expect(a.visible).toBe(true);
    expect(a.opacity).toBe(0.9);
    expect(a.matriz).toEqual(aMedias);
    expect(fx.leidas.filter((u) => u === MODELO)).toHaveLength(1);
    expect(fx.escenas).toHaveLength(1);
  });
});
