/* La foto del informe corto: solo la zona de la lesión.

   «Centrar en la lesión» encuadra un cubo alrededor y luego devuelve el
   recorte al árbol entero, para que al girar o alejarse no falte nada. Para
   una foto eso es lo que estorba: la cámara queda dentro del árbol y los
   vasos que se cruzan por delante tapan el saco. Con `soloZona` el recorte se
   queda en el cubo, que es donde lo deja `resetCamera(bounds)`. */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CameraController } from "./MeshView";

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
  // El renderer de la escena, con lo que el test mira: el encuadre y el recorte.
  const llamadas: string[] = [];
  const renderer = con({
    resetCamera: (...a: unknown[]) => { llamadas.push(a.length ? "encuadre" : "encuadre-todo"); },
    resetCameraClippingRange: () => { llamadas.push("recorte"); },
  });
  const nueva = () => con({ getRenderer: () => renderer });
  const modulo = () => ({ default: { newInstance: () => crea() } });
  return { crea, nueva, llamadas, modulo };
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

afterEach(() => { cleanup(); fx.llamadas.length = 0; });

async function camara(): Promise<CameraController> {
  let c: CameraController | null = null;
  render(<MeshView layers={[]} orientation={ORIENTACION} registerCamera={(x) => { if (x) c = x; }} />);
  await act(async () => { await Promise.resolve(); });
  expect(c).toBeTruthy();
  fx.llamadas.length = 0;
  return c!;
}

describe("MeshView: encuadre de la lesión", () => {
  it("«Centrar en la lesión» encuadra el cubo y devuelve el recorte a toda la escena", async () => {
    (await camara()).frame([0, 0, 0], 10);
    expect(fx.llamadas).toEqual(["encuadre", "recorte"]);
  });

  it("para la foto, solo la zona: el recorte se queda en el cubo encuadrado", async () => {
    (await camara()).frame([0, 0, 0], 10, { soloZona: true });
    expect(fx.llamadas).toEqual(["encuadre"]);
  });

  it("seguir el punto compartido no mueve la cámara mientras la escena carga", async () => {
    // Sin ninguna malla cargada la cámara es la de vtk por defecto, a 1 mm de
    // su foco: llevarla al punto la dejaba pegada a él, dentro del saco.
    (await camara()).focus([50, 50, 50], { volar: true });
    expect(fx.llamadas).toEqual([]);
  });
});
