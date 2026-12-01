/* El lienzo 3D se vuelve a dibujar cuando el navegador le devuelve el
   contexto WebGL.

   Chrome quita el contexto a un lienzo cuando hay demasiados abiertos o le
   falta memoria a la GPU, y lo devuelve después (vtk.js cancela el
   `webglcontextlost`, que es lo que pide la restauración). Al recuperarlo,
   vtk.js solo libera sus recursos (OpenGL/RenderWindow.restoreContext) y no
   dibuja: la escena seguía entera —actores, cámara, cubo— pero el lienzo se
   quedaba en negro hasta el siguiente `render()`, que en una escena quieta
   (confirmar la lesión) no llegaba nunca. */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// vtk.js no corre en jsdom (sin WebGL): cualquier llamada devuelve otro falso,
// salvo las claves que el test necesita ver.
const fx = vi.hoisted(() => {
  const crea = (): unknown => new Proxy(function () { /* falso */ }, {
    get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : crea()),
    apply: () => crea(),
  });
  const con = (claves: Record<string, unknown>) => new Proxy(claves, {
    get: (t, k) => (typeof k === "string" && k in t ? t[k] : crea()),
  });
  const ventanas: { lienzo: HTMLCanvasElement; render: ReturnType<typeof vi.fn> }[] = [];
  const nueva = () => {
    const lienzo = document.createElement("canvas");
    const render = vi.fn();
    ventanas.push({ lienzo, render });
    return con({
      getRenderWindow: () => con({ render }),
      getApiSpecificRenderWindow: () => con({ getCanvas: () => lienzo }),
    });
  };
  const modulo = () => ({ default: { newInstance: () => crea() } });
  return { crea, nueva, ventanas, modulo };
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

afterEach(() => { cleanup(); fx.ventanas.length = 0; });

/** Monta la escena y deja que termine su carga (sin capas, acaba enseguida). */
async function montar() {
  const vista = render(<MeshView layers={[]} orientation={ORIENTACION} />);
  await act(async () => { await Promise.resolve(); });
  return vista;
}

describe("MeshView: contexto WebGL recuperado", () => {
  it("vuelve a dibujar la escena cuando el navegador devuelve el contexto", async () => {
    await montar();
    const v = fx.ventanas[fx.ventanas.length - 1];
    expect(v).toBeTruthy();
    const antes = v.render.mock.calls.length;
    act(() => { v.lienzo.dispatchEvent(new Event("webglcontextrestored")); });
    expect(v.render.mock.calls.length).toBeGreaterThan(antes);
  });

  it("deja de escuchar al lienzo cuando la escena se va", async () => {
    const vista = await montar();
    const v = fx.ventanas[fx.ventanas.length - 1];
    vista.unmount();
    const antes = v.render.mock.calls.length;
    v.lienzo.dispatchEvent(new Event("webglcontextrestored"));
    expect(v.render.mock.calls.length).toBe(antes);
  });
});
