/* La comparación con el MeshView de verdad (vtk.js falso por debajo): lo que
   pasa con las cámaras cuando cada escena se rehace al llegar su dispositivo.

   El falso de CompareView.test.tsx publica una cámara fija al montar y nunca se
   rehace; el MeshView de verdad se rehace entero al entrar una capa, estrena una
   cámara de fábrica de vtk.js (a 1 mm del origen) y avisa de ella, y su
   controlador sigue apuntando a la escena nueva mientras carga. Aquí se ve eso. */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FdOption } from "../../api/types";
import type { MeshLayer } from "../../vtk/MeshView";

type V3 = [number, number, number];

const fx = vi.hoisted(() => {
  const crea = (): unknown => new Proxy(function () { /* falso */ }, {
    get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : crea()),
    apply: () => crea(),
  });
  const con = (claves: Record<string, unknown>) => new Proxy(claves, {
    get: (t, k) => (typeof k === "string" && k in t ? t[k] : crea()),
  });

  /** Los límites de todo lo que hay en escena (el árbol entero, lejos del origen). */
  const ARBOL = [100, 200, 100, 200, 100, 200];

  /** Una cámara de vtk.js con lo que MeshView lee y escribe; avisa al cambiar. */
  function camara() {
    const s = { pos: [0, 0, 1] as number[], foco: [0, 0, 0] as number[], up: [0, 1, 0] as number[], ang: 30, ps: 1 };
    const subs: (() => void)[] = [];
    const avisar = () => { for (const f of [...subs]) f(); };
    const dop = () => {
      const d = [s.foco[0] - s.pos[0], s.foco[1] - s.pos[1], s.foco[2] - s.pos[2]];
      const n = Math.hypot(d[0], d[1], d[2]) || 1;
      return d.map((x) => x / n);
    };
    const cam = con({
      getPosition: () => [...s.pos], getFocalPoint: () => [...s.foco], getViewUp: () => [...s.up],
      getViewAngle: () => s.ang, getParallelScale: () => s.ps, getDirectionOfProjection: dop,
      getClippingRange: () => [0.1, 1000], getUseHorizontalViewAngle: () => false, getParallelProjection: () => false,
      setPosition: (x: number, y: number, z: number) => { s.pos = [x, y, z]; avisar(); },
      setFocalPoint: (x: number, y: number, z: number) => { s.foco = [x, y, z]; avisar(); },
      setViewUp: (x: number, y: number, z: number) => { s.up = [x, y, z]; avisar(); },
      setViewAngle: (a: number) => { s.ang = a; avisar(); },
      setParallelScale: (p: number) => { s.ps = p; avisar(); },
      elevation: () => avisar(), azimuth: () => avisar(), orthogonalizeViewUp: () => undefined,
      onModified: (f: () => void) => { subs.push(f); return { unsubscribe: () => { subs.splice(subs.indexOf(f), 1); } }; },
      // Para la prueba: dónde mira.
      _foco: () => [...s.foco],
      // resetCamera(b): conserva la dirección y se aleja hasta abarcar b.
      _encuadrar: (b: number[]) => {
        const c = [(b[0] + b[1]) / 2, (b[2] + b[3]) / 2, (b[4] + b[5]) / 2];
        const r = Math.hypot(b[1] - b[0], b[3] - b[2], b[5] - b[4]) / 2;
        const d = dop();
        s.foco = c;
        s.pos = [c[0] - d[0] * r * 3, c[1] - d[1] * r * 3, c[2] - d[2] * r * 3];
        avisar();
      },
    });
    return cam;
  }

  /** Cada escena construida, en orden: su contenedor y su cámara. */
  const ventanas: { contenedor: HTMLElement; cam: ReturnType<typeof camara> }[] = [];
  const nueva = (o: { container: HTMLElement }) => {
    const cam = camara();
    const enc = (cam as unknown as { _encuadrar: (b: number[]) => void })._encuadrar;
    const renderer = con({
      getActiveCamera: () => cam,
      resetCamera: (b?: number[]) => enc(b ?? ARBOL),
      computeVisiblePropBounds: () => ARBOL,
    });
    ventanas.push({ contenedor: o.container, cam });
    return con({ getRenderer: () => renderer });
  };

  /** Lo que se pide a cada lector, y cuándo contesta. */
  const pedidas: string[] = [];
  let retraso: (url: string) => Promise<void> = () => Promise.resolve();
  const lector = () => con({
    setUrl: async (url: string) => { pedidas.push(url); await retraso(url); },
    getOutputData: () => con({ getNumberOfPoints: () => 100, getBounds: () => ARBOL }),
  });
  const ponerRetraso = (f: (url: string) => Promise<void>) => { retraso = f; };

  const modulo = () => ({ default: { newInstance: () => crea() } });

  const api = {
    clipSelection: vi.fn(), fdSizing: vi.fn(), webSizing: vi.fn(), placedDevices: vi.fn(),
    clipAnimation: vi.fn(), vistaPreviaFd: vi.fn(), vistaPreviaWeb: vi.fn(), smoothMesh: vi.fn(),
  };
  const store: Record<string, unknown> = {};
  return { crea, nueva, lector, ventanas, pedidas, ponerRetraso, modulo, api, store };
});

vi.mock("@kitware/vtk.js/Rendering/Profiles/Geometry", () => ({}));
vi.mock("@kitware/vtk.js/Rendering/Profiles/Volume", () => ({}));
vi.mock("@kitware/vtk.js/Rendering/Misc/FullScreenRenderWindow", () => ({ default: { newInstance: (o: { container: HTMLElement }) => fx.nueva(o) } }));
vi.mock("@kitware/vtk.js/Rendering/Core/ImageResliceMapper", () => fx.modulo());
vi.mock("@kitware/vtk.js/Rendering/Core/ImageSlice", () => fx.modulo());
vi.mock("@kitware/vtk.js/IO/XML/XMLPolyDataReader", () => ({ default: { newInstance: () => fx.lector() } }));
vi.mock("@kitware/vtk.js/Rendering/Core/Mapper", () => fx.modulo());
vi.mock("@kitware/vtk.js/Rendering/Core/ColorTransferFunction", () => fx.modulo());
vi.mock("@kitware/vtk.js/Common/DataModel/Plane", () => fx.modulo());
vi.mock("@kitware/vtk.js/Common/DataModel/PolyData", () => fx.modulo());
vi.mock("@kitware/vtk.js/Common/Core/DataArray", () => fx.modulo());
vi.mock("@kitware/vtk.js/Rendering/Core/Actor", () => fx.modulo());
vi.mock("@kitware/vtk.js/Rendering/Core/Renderer", () => fx.modulo());
vi.mock("@kitware/vtk.js/Rendering/Core/Light", () => fx.modulo());
vi.mock("@kitware/vtk.js/Rendering/Core/CellPicker", () => fx.modulo());
vi.mock("@kitware/vtk.js/Filters/Sources/SphereSource", () => fx.modulo());
vi.mock("@kitware/vtk.js/Filters/Sources/CubeSource", () => fx.modulo());
vi.mock("@kitware/vtk.js/Filters/Sources/LineSource", () => fx.modulo());
vi.mock("@kitware/vtk.js/Filters/General/TubeFilter", () => fx.modulo());
vi.mock("@kitware/vtk.js/Filters/Core/PolyDataNormals", () => fx.modulo());
vi.mock("../../vtk/OrientationInset", () => ({ createOrientationInset: () => fx.crea() }));
vi.mock("../../api/client", () => ({ api: fx.api }));
vi.mock("../../store/planning", () => ({ usePlanning: () => fx.store }));

const { CompareView } = await import("./CompareView");

const fd = (d: number): FdOption =>
  ({ device_id: `fd${d}`, name: "FD", diameter_mm: d, length_mm: 14, fits: true, reason: "", deploy_arc_mm: [3, 19], narrow_end_note: "" }) as FdOption;

const STENT_RGB: V3 = [0.8, 0.8, 0.85];
const BASE = {
  vasos: { url: "/data/s/vasos.vtp", color: [0.6, 0.7, 0.7] as V3, opacity: 0.45 },
  saco: { url: "/data/s/saco.vtp", color: [0.2, 0.8, 0.4] as V3, opacity: 0.5, id: "sac", silhouette: true },
  // Como el visor: el stent con su mapa de aposición.
  dispositivo: (p: { id: string; url: string; userMatrix?: number[] }): MeshLayer =>
    ({ url: p.url, color: STENT_RGB, opacity: 1, id: p.id, scalars: { name: "aposicion_mm", range: 0.5, deadband: 0.1 } }),
};
const ORIENTACION = { direction: null, manual: null };
/** La lesión, lejos del origen y dentro del árbol. */
const LESION: V3 = [150, 160, 170];
const ENCUADRE = { centro: LESION, radioMm: 10 };

/** Los fotogramas, a mano: la sincronía de cámaras copia como mucho una vez por fotograma. */
let fotogramas: FrameRequestCallback[] = [];
async function pasarFotogramas(n = 3) {
  for (let i = 0; i < n; i++) {
    const ahora = fotogramas;
    fotogramas = [];
    await act(async () => { for (const f of ahora) f(performance.now()); await Promise.resolve(); });
  }
}
/** Deja correr promesas (cargas de capas, peticiones resueltas). */
async function esperar() {
  for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); });
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

/** La cámara de la escena que se ve ahora en la columna `lado`. */
function focoDe(lado: 0 | 1): number[] {
  const caja = document.querySelector(`[data-testid="comparar-columna-${lado}"]`);
  const ultima = [...fx.ventanas].reverse().find((v) => caja?.contains(v.contenedor));
  return (ultima!.cam as unknown as { _foco: () => number[] })._foco();
}
const cerca = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-6;

beforeEach(() => {
  fx.ventanas.length = 0;
  fx.pedidas.length = 0;
  fx.ponerRetraso(() => Promise.resolve());
  for (const f of Object.values(fx.api)) f.mockReset();
  for (const k of Object.keys(fx.store)) delete fx.store[k];
  Object.assign(fx.store, {
    sessionId: "s", caseId: null, morphometry: null, placedClips: [], clipPlan: null, trajEntry: null, trajTarget: null,
    clipSelection: null, setClipSelection: vi.fn(),
    deviceMeshes: { clips: null, coils: null, stent: null }, cambiosEstrategia: 0, cambiosWeb: 0,
    subirRefrescoDispositivos: vi.fn(),
  });
  fx.api.fdSizing.mockResolvedValue({ options: [fd(3.5), fd(4)] });
  fx.api.placedDevices.mockResolvedValue({ summary: [], mesh_urls: {}, strategy: null });
  fotogramas = [];
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => { fotogramas.push(f); return fotogramas.length; });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("CompareView con el MeshView de verdad: flow diverter", () => {
  it("las dos vistas previas llegan una tras otra: las dos escenas piden su stent y siguen mirando la lesión", async () => {
    const previas = [deferred<unknown>(), deferred<unknown>()];
    fx.api.vistaPreviaFd.mockImplementation((_s: string, r: { slot: 0 | 1 }) => previas[r.slot].promise);
    // La escena que se rehace tarda en cargar sus mallas (el árbol pesa).
    const cargas: { url: string; soltar: () => void }[] = [];
    let lento = false;
    fx.ponerRetraso((url) => {
      if (!lento) return Promise.resolve();
      const d = deferred<void>();
      cargas.push({ url, soltar: () => d.resolve() });
      return d.promise;
    });

    render(<CompareView familia="fd" onSalir={vi.fn()} base={BASE} orientation={ORIENTACION} encuadre={ENCUADRE} />);
    await esperar();
    await pasarFotogramas();
    // Las dos escenas cargaron vasos y saco, y miran la lesión.
    expect(cerca(focoDe(0), LESION)).toBe(true);
    expect(cerca(focoDe(1), LESION)).toBe(true);

    // Llega la vista previa de A: su escena se rehace y carga despacio.
    lento = true;
    await act(async () => { previas[0].resolve({ stent_mesh_url: "/data/s/cl_stent_cmp_0.vtp?v=1", apposition: null }); });
    await esperar();
    await pasarFotogramas();
    // Un poco después, la de B.
    await act(async () => { previas[1].resolve({ stent_mesh_url: "/data/s/cl_stent_cmp_1.vtp?v=2", apposition: null }); });
    await esperar();
    await pasarFotogramas();
    // Terminan de cargar: primero A, luego B (cada malla según se pide).
    for (let vuelta = 0; vuelta < 10 && cargas.length; vuelta++) {
      const ahora = cargas.splice(0);
      for (const c of ahora) c.soltar();
      await esperar();
      await pasarFotogramas();
    }

    expect(fx.pedidas.some((u) => u.includes("cl_stent_cmp_0"))).toBe(true);
    expect(fx.pedidas.some((u) => u.includes("cl_stent_cmp_1"))).toBe(true);
    // Ninguna se queda con la cámara de fábrica de vtk.js (en negro).
    expect(focoDe(0)).not.toEqual([0, 0, 0]);
    expect(focoDe(1)).not.toEqual([0, 0, 0]);
    expect(cerca(focoDe(0), LESION)).toBe(true);
    expect(cerca(focoDe(1), LESION)).toBe(true);
  });
});
