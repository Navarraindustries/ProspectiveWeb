/* Vista por el tubo del puerto tubular: lo que MeshView hace con su cámara.

   El plano cercano es lo que hace la vista: lo que queda antes de la profundidad
   pedida no se pinta. En esta escena el recorte se recalcula en cada remate de
   cámara (`resetCameraClippingRange`), así que el plano cercano tiene que
   ponerse DESPUÉS y nada puede recalcularlo mientras dura la vista. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CameraController } from "./MeshView";
import { camaraPorElTubo } from "./puertoVista";

// vtk.js no corre en jsdom (sin WebGL): cualquier llamada devuelve otro falso,
// salvo la cámara, que guarda de verdad lo que se le pone.
const fx = vi.hoisted(() => {
  // `then` no existe: si no, esperar a un falso (la lectura de la malla) no acabaría nunca.
  const crea = (): unknown => new Proxy(function () { /* falso */ }, {
    get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : k === "then" ? undefined : crea()),
    apply: () => crea(),
  });
  const con = (claves: Record<string, unknown>) => new Proxy(claves, {
    get: (t, k) => (typeof k === "string" && k in t ? t[k] : crea()),
  });
  // La cámara con la que nace cada escena de vtk.js, antes de encuadrar: a 1 mm del origen.
  const INICIAL = { pos: [0, 0, 1], foco: [0, 0, 0], arriba: [0, 1, 0], angulo: 30, escala: 1, recorte: [0.01, 1000], horizontal: false };
  const e = { ...INICIAL, llamadas: [] as string[] };
  const reiniciar = () => { Object.assign(e, structuredClone(INICIAL)); e.llamadas.length = 0; };
  const cam = con({
    getPosition: () => e.pos, setPosition: (x: number, y: number, z: number) => { e.pos = [x, y, z]; },
    getFocalPoint: () => e.foco, setFocalPoint: (x: number, y: number, z: number) => { e.foco = [x, y, z]; },
    getViewUp: () => e.arriba, setViewUp: (x: number, y: number, z: number) => { e.arriba = [x, y, z]; },
    getViewAngle: () => e.angulo, setViewAngle: (a: number) => { e.angulo = a; },
    getParallelScale: () => e.escala, setParallelScale: (s: number) => { e.escala = s; },
    getClippingRange: () => e.recorte,
    setClippingRange: (cerca: number, lejos: number) => { e.recorte = [cerca, lejos]; e.llamadas.push("cercano"); },
    getUseHorizontalViewAngle: () => e.horizontal, setUseHorizontalViewAngle: (v: boolean) => { e.horizontal = v; },
    getDirectionOfProjection: () => [0, 0, -1],
  });
  const renderer = con({
    getActiveCamera: () => cam,
    // El recorte automático: pega el plano cercano a la escena, como hace vtk.js.
    resetCameraClippingRange: () => { e.recorte = [0.5, 640]; e.llamadas.push("recorte"); },
    // El encuadre de la escena entera: conserva dirección y arriba, aleja la cámara.
    resetCamera: () => { e.pos = [0, 0, 300]; e.foco = [0, 0, 0]; e.escala = 80; e.llamadas.push("encuadre"); },
    computeVisiblePropBounds: () => [0, 100, 0, 100, 0, 100],
  });
  // Cada escena estrena ventana, renderer y cámara.
  const nueva = () => { Object.assign(e, structuredClone(INICIAL)); return con({ getRenderer: () => renderer }); };
  const modulo = () => ({ default: { newInstance: () => crea() } });
  return { crea, nueva, modulo, e, reiniciar };
});

vi.mock("@kitware/vtk.js/Rendering/Profiles/Geometry", () => ({}));
vi.mock("@kitware/vtk.js/Rendering/Profiles/Volume", () => ({}));
vi.mock("@kitware/vtk.js/Rendering/Misc/FullScreenRenderWindow", () => ({ default: { newInstance: () => fx.nueva() } }));
vi.mock("@kitware/vtk.js/Rendering/Core/ImageResliceMapper", () => fx.modulo());
vi.mock("@kitware/vtk.js/Rendering/Core/ImageSlice", () => fx.modulo());
vi.mock("@kitware/vtk.js/IO/XML/XMLPolyDataReader", () => fx.modulo());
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
vi.mock("./OrientationInset", () => ({ createOrientationInset: () => fx.crea() }));

const { MeshView } = await import("./MeshView");

const ORIENTACION = { direction: null, manual: null };
// Ø interior 13,5 mm, eje +x de 73 mm, a 23 mm de la entrada.
const VISTA = camaraPorElTubo([10, 20, 30], [83, 20, 30], 23, 6.75);
const e = fx.e;

beforeEach(() => {
  fx.reiniciar();
  // Sin vuelo: la cámara llega de golpe y el test no depende de fotogramas.
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function montar(): Promise<{ camara: CameraController; lienzo: HTMLElement; rehacer: () => Promise<CameraController> }> {
  let c: CameraController | null = null;
  const registrar = (x: CameraController | null) => { if (x) c = x; };
  const vista = (url: string) => <MeshView layers={[{ url, color: [1, 1, 1] }]} orientation={ORIENTACION} registerCamera={registrar} />;
  // La malla se «lee» en varios pasos asíncronos antes de encuadrar y publicar la cámara.
  const cargar = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
  const r = render(vista("/a.vtp"));
  await cargar();
  expect(c).toBeTruthy();
  expect(e.pos).toEqual([0, 0, 300]);
  e.llamadas.length = 0;
  return {
    camara: c!, lienzo: r.container.firstChild as HTMLElement,
    // Otra capa: la escena se rehace y publica un controlador nuevo.
    rehacer: async () => {
      const antes = c;
      r.rerender(vista("/b.vtp"));
      await cargar();
      expect(c).not.toBe(antes);
      return c!;
    },
  };
}

describe("MeshView: vista por el tubo", () => {
  it("pone la cámara sobre el eje a 60° y el plano cercano a la profundidad pedida, después del recorte automático", async () => {
    const { camara } = await montar();
    camara.porElTubo(VISTA);
    expect(e.pos).toEqual(VISTA.position);
    expect(e.foco).toEqual(VISTA.focalPoint);
    expect(e.arriba).toEqual(VISTA.viewUp);
    expect(e.angulo).toBe(60);
    expect(e.recorte[0]).toBeCloseTo(VISTA.cercaMm, 9);
    // El lejano, el de la escena: no se acorta.
    expect(e.recorte[1]).toBe(640);
    expect(e.llamadas.at(-1)).toBe("cercano");
  });

  it("mover la profundidad vuelve a dejar el plano cercano el último", async () => {
    const { camara } = await montar();
    camara.porElTubo(VISTA);
    e.llamadas.length = 0;
    const mas = camaraPorElTubo([10, 20, 30], [83, 20, 30], 40, 6.75);
    camara.porElTubo(mas);
    expect(e.pos).toEqual(mas.position);
    expect(e.recorte[0]).toBeCloseTo(mas.cercaMm, 9);
    expect(e.llamadas.at(-1)).toBe("cercano");
  });

  it("salir devuelve la cámara que había, con su ángulo y el recorte de la escena", async () => {
    const { camara } = await montar();
    camara.porElTubo(VISTA);
    camara.porElTubo(null);
    expect(e.pos).toEqual([0, 0, 300]);
    expect(e.foco).toEqual([0, 0, 0]);
    expect(e.arriba).toEqual([0, 1, 0]);
    expect(e.angulo).toBe(30);
    expect(e.horizontal).toBe(false);
    expect(e.recorte).toEqual([0.5, 640]);
    expect(e.llamadas.at(-1)).toBe("recorte");
  });

  it("salir sin haber entrado no mueve nada", async () => {
    const { camara } = await montar();
    camara.porElTubo(null);
    expect(e.llamadas).toEqual([]);
    expect(e.pos).toEqual([0, 0, 300]);
  });

  it("la cámara que se guarda para devolverla es la de antes de entrar, no la de dentro del tubo", async () => {
    const { camara } = await montar();
    camara.porElTubo(VISTA);
    camara.porElTubo(camaraPorElTubo([10, 20, 30], [83, 20, 30], 50, 6.75));
    expect(camara.getState()).toMatchObject({ position: [0, 0, 300], focalPoint: [0, 0, 0], viewAngle: 30 });
  });

  it("el foco compartido de los cortes no saca la cámara del tubo", async () => {
    const { camara } = await montar();
    const alSalir = vi.fn();
    camara.porElTubo(VISTA, alSalir);
    e.llamadas.length = 0;
    camara.focus([50, 50, 50]);
    expect(e.pos).toEqual(VISTA.position);
    expect(e.recorte[0]).toBeCloseTo(VISTA.cercaMm, 9);
    expect(e.llamadas).toEqual([]);
    expect(alSalir).not.toHaveBeenCalled();
  });

  it("otra vista pedida a propósito (ENCUADRAR) se lleva la cámara: la vista termina, avisa y el ángulo vuelve", async () => {
    const { camara } = await montar();
    const alSalir = vi.fn();
    camara.porElTubo(VISTA, alSalir);
    camara.setView("fit");
    expect(alSalir).toHaveBeenCalledTimes(1);
    expect(e.angulo).toBe(30);
    expect(e.horizontal).toBe(false);
    expect(e.llamadas.at(-1)).toBe("recorte");
    // Ya fuera: salir otra vez no vuelve a mover la cámara.
    e.llamadas.length = 0;
    camara.porElTubo(null);
    expect(e.llamadas).toEqual([]);
    expect(alSalir).toHaveBeenCalledTimes(1);
  });

  it("dentro del tubo el ratón no gira ni acerca la escena: el interactor recalcularía el recorte", async () => {
    const { camara, lienzo } = await montar();
    const abajo = vi.fn(), rueda = vi.fn();
    const hijo = document.createElement("div");
    lienzo.appendChild(hijo);
    hijo.addEventListener("pointerdown", abajo);
    hijo.addEventListener("wheel", rueda);
    fireEvent.pointerDown(hijo);
    fireEvent.wheel(hijo);
    expect(abajo).toHaveBeenCalledTimes(1);
    expect(rueda).toHaveBeenCalledTimes(1);
    camara.porElTubo(VISTA);
    fireEvent.pointerDown(hijo);
    fireEvent.wheel(hijo);
    expect(abajo).toHaveBeenCalledTimes(1);
    expect(rueda).toHaveBeenCalledTimes(1);
    camara.porElTubo(null);
    fireEvent.pointerDown(hijo);
    expect(abajo).toHaveBeenCalledTimes(2);
  });

  it("en una celda más alta que ancha los 60° van en horizontal: el círculo interior sigue midiendo el lado menor", async () => {
    const { camara, lienzo } = await montar();
    lienzo.getBoundingClientRect = () => ({ width: 500, height: 800 }) as DOMRect;
    camara.porElTubo(VISTA);
    expect(e.horizontal).toBe(true);
    lienzo.getBoundingClientRect = () => ({ width: 900, height: 600 }) as DOMRect;
    camara.porElTubo(VISTA);
    expect(e.horizontal).toBe(false);
  });

  it("si la celda cambia de proporción estando dentro, el ángulo cambia de lado con ella: la máscara y la cámara siguen midiendo el lado menor", async () => {
    // El observador de tamaño de la escena (followContainer), disparado a mano.
    const observadores: (() => void)[] = [];
    vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { observadores.push(cb); } observe() {} disconnect() {} });
    const { camara, lienzo } = await montar();
    const cambiarTamaño = async (width: number, height: number) => {
      lienzo.getBoundingClientRect = () => ({ width, height }) as DOMRect;
      observadores.forEach((cb) => cb());
      // El redimensionado va en el cuadro siguiente.
      await act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))); });
    };
    // Fuera del tubo el tamaño no toca el ángulo: en una celda alta sigue en vertical.
    await cambiarTamaño(500, 800);
    expect(e.horizontal).toBe(false);

    lienzo.getBoundingClientRect = () => ({ width: 900, height: 600 }) as DOMRect;
    camara.porElTubo(VISTA);
    expect(e.horizontal).toBe(false);
    e.llamadas.length = 0;
    // Se abre un panel al lado y la celda queda más alta que ancha.
    await cambiarTamaño(500, 800);
    expect(e.horizontal).toBe(true);
    await cambiarTamaño(900, 600);
    expect(e.horizontal).toBe(false);
    // Sin recalcular el recorte: el plano cercano sigue a la profundidad pedida.
    expect(e.llamadas).toEqual([]);
    expect(e.recorte[0]).toBeCloseTo(VISTA.cercaMm, 9);

    // Al salir vuelve a vertical y el tamaño deja de tocarlo.
    camara.porElTubo(null);
    await cambiarTamaño(500, 800);
    expect(e.horizontal).toBe(false);
  });

  it("si la escena se rehace dentro del tubo, la nueva hereda la cámara de antes y el controlador viejo ya no entra", async () => {
    const { camara, rehacer } = await montar();
    // La vista del profesional antes de entrar: no es el encuadre por defecto.
    camara.setState({ position: [50, 60, 70], focalPoint: [5, 6, 7], viewUp: [0, 0, 1], viewAngle: 30, parallelScale: 40 });
    camara.porElTubo(VISTA);
    const nueva = await rehacer();
    // La escena nueva arranca con la cámara de antes de entrar: ni la de dentro del tubo ni el encuadre por defecto.
    expect(e.pos).toEqual([50, 60, 70]);
    expect(e.foco).toEqual([5, 6, 7]);
    expect(e.arriba).toEqual([0, 0, 1]);
    expect(e.angulo).toBe(30);
    e.llamadas.length = 0;
    camara.porElTubo(VISTA);
    expect(e.pos).toEqual([50, 60, 70]);
    expect(e.llamadas).toEqual([]);
    // El visor vuelve a entrar con el controlador nuevo, y al salir vuelve a la misma.
    nueva.porElTubo(VISTA);
    expect(e.pos).toEqual(VISTA.position);
    nueva.porElTubo(null);
    expect(e.pos).toEqual([50, 60, 70]);
    expect(e.angulo).toBe(30);
  });
});

describe("MeshView: la cámara mientras la escena se rehace", () => {
  // La comparación lado a lado sincroniza dos escenas por su controlador. El de
  // una escena que se está rehaciendo lee y escribe la escena nueva, que aún no
  // ha cargado: su cámara es la de fábrica de vtk.js, a 1 mm del origen.
  // `rehacer` se llama sin esperar nada entre medias: cualquier `await` dejaría
  // terminar la carga (las mallas falsas se leen en pocas microtareas).
  async function cargada() {
    let c: CameraController | null = null;
    const registrar = (x: CameraController | null) => { if (x) c = x; };
    const vista = (url: string) => <MeshView layers={[{ url, color: [1, 1, 1] }]} orientation={ORIENTACION} registerCamera={registrar} />;
    const cargar = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
    const r = render(vista("/a.vtp"));
    await cargar();
    // Entra otra capa: la escena se rehace y aún no ha leído sus mallas.
    const rehacer = () => { r.rerender(vista("/b.vtp")); expect(e.pos).toEqual([0, 0, 1]); };
    return { camara: c! as CameraController, cargar, rehacer };
  }

  it("no da la cámara de fábrica: getState es null hasta que la escena encuadra", async () => {
    const { camara, cargar, rehacer } = await cargada();
    rehacer();
    expect(camara.getState()).toBeNull();
    await cargar();
    expect(camara.getState()).toMatchObject({ position: [0, 0, 300], focalPoint: [0, 0, 0] });
  });

  it("la cámara que le ponen mientras carga es la que toma al terminar, no la del encuadre de la carga", async () => {
    const { camara, cargar, rehacer } = await cargada();
    rehacer();
    camara.setState({ position: [50, 60, 70], focalPoint: [5, 6, 7], viewUp: [0, 0, 1], viewAngle: 30, parallelScale: 40 });
    await cargar();
    expect(e.pos).toEqual([50, 60, 70]);
    expect(e.foco).toEqual([5, 6, 7]);
    expect(e.arriba).toEqual([0, 0, 1]);
    expect(e.escala).toBe(40);
  });
});
