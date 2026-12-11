/* «Ver la detección» sobre la escena de MeshView: pinta encima de lo que hay y,
   al cerrar, lo deja exactamente como estaba, también si la escena se rehace. */
import { act, cleanup, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EntradaCandidatos } from "./candidateReveal";
import type { EscenaDeteccion } from "./escenaDeteccion";
import type { MeshLabel, MeshLayer } from "./MeshView";
import type { Fotograma, SitioDeteccion } from "./secuenciaDeteccion";

// El falso vtk.js de MeshView.entorno.test, con lo que la película toca: color,
// opacidad y visibilidad de los actores, y planos de recorte de los mapeadores.
const fx = vi.hoisted(() => {
  const crea = (): unknown => new Proxy(function () { /* falso */ }, {
    get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : k === "then" ? undefined : crea()),
    apply: () => crea(),
  });
  const con = <T extends object>(claves: T): T => new Proxy(claves, {
    get: (t, k) => (typeof k === "string" && k in t ? (t as Record<string, unknown>)[k] : crea()),
  });
  interface Actor { url: () => string | undefined; planos: () => number; visible: boolean; opacity: number; color: number[] }
  const escenas: { actores: Set<Actor> }[] = [];
  const lector = () => {
    let url = "";
    return con({
      setUrl: (u: string) => { url = u; return Promise.resolve(); },
      getOutputData: () => con({ url, getNumberOfPoints: () => 10, getBounds: () => [0, 1, 0, 1, 0, 100] }),
    });
  };
  const mapeador = () => {
    let entrada: { url?: string } | null = null;
    const planos = new Set<unknown>();
    return con({
      planos, setInputData: (p: { url?: string }) => { entrada = p; }, getInputData: () => entrada,
      addClippingPlane: (p: unknown) => { planos.add(p); }, removeClippingPlane: (p: unknown) => planos.delete(p),
    });
  };
  const actor = () => {
    let mapper: { planos: Set<unknown>; getInputData: () => { url?: string } | null } | null = null;
    const a: Actor = { url: () => mapper?.getInputData()?.url, planos: () => mapper?.planos.size ?? 0, visible: true, opacity: 1, color: [] };
    const prop = con({ setOpacity: (o: number) => { a.opacity = o; }, setColor: (...c: number[]) => { a.color = c; } });
    return con({
      estado: a, setMapper: (m: typeof mapper) => { mapper = m; }, getMapper: () => mapper,
      setVisibility: (v: boolean) => { a.visible = v; }, getVisibility: () => a.visible, getProperty: () => prop,
    });
  };
  const nueva = () => {
    const e = { actores: new Set<Actor>() };
    escenas.push(e);
    const renderer = con({
      addActor: (a: { estado: Actor }) => { e.actores.add(a.estado); },
      removeActor: (a: { estado: Actor }) => { e.actores.delete(a.estado); },
      computeVisiblePropBounds: () => [0, 100, 0, 100, 0, 100],
    });
    return con({ getRenderer: () => renderer });
  };
  const modulo = (f: () => unknown = crea) => ({ default: { newInstance: () => f() } });
  return { crea, nueva, modulo, lector, mapeador, actor, escenas };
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

const ARBOL: MeshLayer = { url: "/arbol.vtp", color: [0.6, 0.7, 0.8], opacity: 0.45 };
const CAPAS: MeshLayer[] = [
  ARBOL,
  { id: "cand:a", url: "/a.vtp", color: [0, 0, 1], opacity: 1 },      // el elegido: el foco de la escena
  { id: "cand:b", url: "/b.vtp", color: [1, 1, 0], opacity: 0.55 },
  { id: "cand:d", url: "/d.vtp", color: [0.5, 0.5, 0], opacity: 0.35 }, // un descartado a la vista
  { id: "ia:1", url: "/ia.vtp", color: [1, 0, 1], opacity: 0.55, entorno: true },
];
const sitio = (capa: string): SitioDeteccion => ({ clave: capa, capa, rotulo: capa, p: [0, 0, 50], radioMm: 16, tipo: "geo", indice: 0 });
const SITIOS = [sitio("cand:a"), sitio("cand:b"), sitio("ia:1")];
const ROTULOS: MeshLabel[] = SITIOS.map((s) => ({ pos: s.p, text: s.rotulo, color: "#fff" }));
const cuadro = (f: Partial<Fotograma> = {}): Fotograma => ({
  frente: null, arbol: 1, zonas: SITIOS.map(() => ({ color: [0, 1, 0], opacidad: 0, rotulo: 0, onda: null })), ...f,
});

beforeEach(() => { fx.escenas.length = 0; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function montar(entrada?: EntradaCandidatos) {
  const ref = createRef<EscenaDeteccion>();
  const vista = (l: MeshLayer[], e = entrada) => (
    <MeshView layers={l} focusUrl="/a.vtp" labels={ROTULOS} orientation={{ direction: null, manual: null }} escenaDeteccion={ref} entrada={e} />
  );
  const cargar = () => act(async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); });
  const r = render(vista(CAPAS));
  await cargar();
  const alCortar = vi.fn();
  return {
    ref, alCortar, container: r.container,
    abrir: () => ref.current!.abrir({ sitios: SITIOS, antes: null, alCortar })!,
    poner: async (l: MeshLayer[], e?: EntradaCandidatos) => { r.rerender(vista(l, e)); await cargar(); },
    /** Los actores que enseñan ese fichero (el árbol, con las mitades de la película). */
    actores: (url: string) => [...fx.escenas.at(-1)!.actores].filter((a) => a.url() === url),
    foto: () => [...fx.escenas.at(-1)!.actores].map((a) => [a.url(), a.color.join(), a.opacity, a.visible, a.planos()]),
    textos: () => [...r.container.querySelectorAll("text")].map((t) => [t.style.opacity, t.style.fill]),
  };
}

describe("MeshView: «Ver la detección»", () => {
  it("el barrido: el árbol partido en dos por la franja, y las zonas como dice el fotograma", async () => {
    const m = await montar();
    const p = m.abrir();
    // De la cabeza (z = 100) a los pies.
    expect(p.eje[2]).toBe(-1);
    expect([p.tramo.desde, p.tramo.hasta]).toEqual([-100, expect.closeTo(0)]);
    act(() => p.pintar(cuadro({ frente: -50, zonas: [
      { color: [1, 0, 1], opacidad: 0.8, rotulo: 0.8, onda: null }, ...cuadro().zonas.slice(1),
    ] })));
    const [arbol, oscuro, franja] = m.actores("/arbol.vtp");
    expect([arbol.planos(), oscuro.planos(), franja.planos()]).toEqual([1, 1, 2]);
    expect([oscuro.visible, franja.visible]).toEqual([true, true]);
    expect(oscuro.color[0]).toBeCloseTo(0.6 * 0.28);
    expect(m.actores("/a.vtp")[0]).toMatchObject({ color: [1, 0, 1], opacity: 0.8, visible: true });
    expect(m.actores("/b.vtp")[0].visible).toBe(false);
    expect(m.actores("/ia.vtp")[0].visible).toBe(false);
    expect(m.actores("/d.vtp")[0].visible).toBe(false);   // los descartados no salen
    expect(m.textos()[0]).toEqual(["0.8", "rgb(255,0,255)"]);
  });

  it("al cerrar, todo exactamente como estaba", async () => {
    const m = await montar();
    const antes = m.foto(), rotulos = m.textos(), html = m.container.querySelector("svg")!.childElementCount;
    const p = m.abrir();
    act(() => p.pintar(cuadro({ frente: -50 })));
    act(() => p.pintar(cuadro({ arbol: 0.5, zonas: SITIOS.map(() => ({ color: [0, 1, 0], opacidad: 0.25, rotulo: 1, onda: 0.3 })) })));
    expect(m.foto()).not.toEqual(antes);
    act(() => p.cerrar());
    expect(m.foto()).toEqual(antes);
    expect(m.textos()).toEqual(rotulos);
    expect(m.container.querySelector("svg")!.childElementCount).toBe(html);
    // Cerrada, no pinta más; y se puede volver a abrir.
    act(() => p.pintar(cuadro({ frente: -50 })));
    expect(m.foto()).toEqual(antes);
    expect(m.abrir()).not.toBeNull();
  });

  it("cerrada a mitad del barrido, también", async () => {
    const m = await montar();
    const antes = m.foto();
    const p = m.abrir();
    act(() => p.pintar(cuadro({ frente: -50 })));
    act(() => p.cerrar());
    expect(m.foto()).toEqual(antes);
  });

  it("un cambio de aspecto a mitad no deshace la película; al cerrar queda el nuevo", async () => {
    const m = await montar();
    const p = m.abrir();
    act(() => p.pintar(cuadro()));
    await m.poner(CAPAS.map((l) => (l.id === "cand:b" ? { ...l, color: [0, 1, 0.5] as [number, number, number], opacity: 0.7 } : l)));
    expect(m.actores("/b.vtp")[0].visible).toBe(false);
    act(() => p.cerrar());
    expect(m.actores("/b.vtp")[0]).toMatchObject({ color: [0, 1, 0.5], opacity: 0.7, visible: true });
  });

  it("si la escena se rehace, se corta y avisa; la nueva nace limpia", async () => {
    const m = await montar();
    const p = m.abrir();
    act(() => p.pintar(cuadro({ frente: -50 })));
    await m.poner([{ ...ARBOL, url: "/otro.vtp" }, ...CAPAS.slice(1)]);
    expect(m.alCortar).toHaveBeenCalledTimes(1);
    expect(fx.escenas).toHaveLength(2);
    act(() => { p.pintar(cuadro()); p.cerrar(); });   // la vieja ya no toca nada
    expect(m.actores("/otro.vtp")).toHaveLength(1);
    expect(m.actores("/otro.vtp")[0]).toMatchObject({ opacity: 0.45 });
    expect(m.actores("/b.vtp")[0]).toMatchObject({ opacity: 0.55, visible: true });
  });

  it("la entrada de los candidatos espera invisible y, vista la película, ya no sale", async () => {
    const raf = vi.fn(() => 1);
    vi.stubGlobal("requestAnimationFrame", raf);
    const pasos = [{ capa: "cand:a", rotulo: 0 }, { capa: "cand:b", rotulo: 1 }];
    const m = await montar({ token: 1, pasos, retenida: true });
    expect(m.ref.current!.lista()).toBe(true);
    expect([m.actores("/a.vtp")[0].opacity, m.actores("/b.vtp")[0].opacity]).toEqual([0, 0]);
    const p = m.abrir();
    act(() => p.cerrar());
    expect([m.actores("/a.vtp")[0].opacity, m.actores("/b.vtp")[0].opacity]).toEqual([1, 0.55]);
    raf.mockClear();
    await m.poner(CAPAS, { token: 1, pasos });
    expect(m.actores("/b.vtp")[0].opacity).toBe(0.55);
  });
});
