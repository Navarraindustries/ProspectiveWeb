/* «Ver la detección» en el visor: arranca una vez cuando toca, y al terminar lo devuelve todo. */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AneurysmCandidate, VolumeMeta } from "../api/types";
import { pedirDeteccion } from "../components/planning/verDeteccion";
import type { EscenaDeteccion } from "./escenaDeteccion";
import type { CameraController, CameraState } from "./MeshView";
import { usePeliculaDeteccion, type OpcionesPelicula } from "./usePeliculaDeteccion";

const geo = (id: string, rank: number): AneurysmCandidate => ({
  id, center_mm: { x: rank, y: 0, z: 10 * rank }, max_diameter_mm: 5, confidence: 0.6, dome_mesh_url: `/m/${id}.vtp`,
  selected: false, channels: ["calibre"], patch_kind: "locator", rank, veto: null,
});
const ANTES: CameraState = { position: [0, 0, 100], focalPoint: [0, 0, 0], viewUp: [0, 1, 0], viewAngle: 30, parallelScale: 1 };
const META = {} as VolumeMeta;

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});
afterEach(() => vi.unstubAllGlobals());

function montar(extra: Partial<OpcionesPelicula> = {}) {
  const abierta = { tramo: { desde: -50, hasta: 0, franja: 2 }, eje: [0, 0, -1] as [number, number, number], centro: [0, 0, 25] as [number, number, number], pintar: vi.fn(), cerrar: vi.fn() };
  const escena = { current: { lista: vi.fn(() => true), abrir: vi.fn<EscenaDeteccion["abrir"]>(() => abierta) } };
  const camara = { getState: vi.fn(() => ANTES), setState: vi.fn(), setView: vi.fn(), frame: vi.fn(), girar: vi.fn() };
  const f = { setFocusMm: vi.fn(), setVoxel: vi.fn(), avisar: vi.fn(), activa: { current: false } };
  const base: OpcionesPelicula = {
    puede: true, enGrande: true, agrandar: () => () => undefined, camara: camara as unknown as CameraController, escena,
    candidatos: [geo("a", 1), geo("b", 2)], ia: [], meta: META, foco: [1, 2, 3], voxel: { x: 4, y: 5, z: 6 }, ...f, ...extra,
  };
  const r = renderHook((p: OpcionesPelicula) => usePeliculaDeteccion(p), { initialProps: base });
  return { ...r, base, abierta, escena, camara, ...f, poner: (p: Partial<OpcionesPelicula>) => r.rerender({ ...base, ...p }) };
}
const pedir = (p: "boton" | "espera" | "ya") => act(() => pedirDeteccion(p));
/** La cámara, los cortes y la escena, como estaban. */
function todoComoEstaba(m: ReturnType<typeof montar>) {
  expect(m.result.current).toMatchObject({ enPelicula: false, guion: null, hud: null, rotulos: null });
  expect(m.abierta.cerrar).toHaveBeenCalled();
  expect(m.camara.girar).toHaveBeenLastCalledWith(null);
  expect(m.camara.setState).toHaveBeenLastCalledWith(ANTES, { volar: true });
  expect(m.setFocusMm).toHaveBeenLastCalledWith([1, 2, 3], META);
  expect(m.setVoxel).toHaveBeenLastCalledWith({ x: 4, y: 5, z: 6 });
  expect(m.activa.current).toBe(false);
}

describe("empezar", () => {
  it("con el botón: la película, con los rótulos de los sitios y la cámara suelta del foco", () => {
    const m = montar();
    expect(m.result.current.enPelicula).toBe(false);
    pedir("boton");
    expect(m.result.current).toMatchObject({ enPelicula: true, hud: { fase: "barrido" } });
    expect(m.result.current.rotulos!.map((r) => r.text)).toEqual(["1", "2"]);
    expect(m.abierta.pintar).toHaveBeenCalled();
    expect(m.activa.current).toBe(true);
  });

  it("sola, tras detectar: retiene la entrada de siempre y sale cuando ya se sabe con qué coincide", () => {
    const m = montar({ candidatos: [] });
    pedir("espera");
    m.poner({ candidatos: [geo("a", 1), geo("b", 2)] });
    expect(m.result.current).toMatchObject({ retenida: true, enPelicula: false });
    pedir("ya");
    expect(m.result.current).toMatchObject({ retenida: false, enPelicula: true });
    // Una vez: al salir no vuelve, ni con otra cámara ni si el paso se repite.
    act(() => m.result.current.salir());
    const otra = { ...m.camara } as unknown as CameraController, candidatos = [geo("a", 1), geo("b", 2)];
    m.poner({ candidatos, camara: otra });
    m.poner({ candidatos, camara: otra, puede: false });
    m.poner({ candidatos, camara: otra });
    expect(m.result.current).toMatchObject({ retenida: false, enPelicula: false });
    expect(m.escena.current.abrir).toHaveBeenCalledTimes(1);
  });

  it("espera a que la escena con las zonas nuevas haya cargado", () => {
    const m = montar();
    m.escena.current.lista.mockReturnValue(false);
    pedir("espera");
    pedir("ya");
    expect(m.result.current.enPelicula).toBe(false);
    m.escena.current.lista.mockReturnValue(true);
    m.poner({ camara: { ...m.camara } as unknown as CameraController });
    expect(m.result.current.enPelicula).toBe(true);
  });

  it("un «ya» sin nada en espera (reanudar, volver al paso) no hace nada", () => {
    const m = montar();
    pedir("ya");
    expect(m.result.current.enPelicula).toBe(false);
  });

  it("no empieza si algo lo impide, y el botón lo dice; sin sitios tampoco, y suelta la entrada", () => {
    const m = montar({ puede: false });
    pedir("boton");
    expect(m.avisar).toHaveBeenCalledTimes(1);
    expect(m.result.current.enPelicula).toBe(false);
    const sin = montar({ candidatos: [] });
    pedir("espera");
    pedir("ya");
    expect(sin.result.current).toMatchObject({ enPelicula: false, retenida: false });
  });

  it("con el 3D en un hueco pequeño, el botón lo trae y al salir deja las vistas como estaban; sola, no empieza", () => {
    const reponer = vi.fn(), agrandar = vi.fn(() => reponer);
    const m = montar({ enGrande: false, agrandar });
    pedir("espera");
    pedir("ya");
    expect(agrandar).not.toHaveBeenCalled();
    expect(m.result.current.retenida).toBe(false);
    pedir("boton");
    expect(agrandar).toHaveBeenCalledTimes(1);
    m.poner({ agrandar, enGrande: true });
    expect(m.result.current.enPelicula).toBe(true);
    act(() => m.result.current.salir());
    expect(reponer).toHaveBeenCalledTimes(1);
  });
});

describe("terminar lo devuelve todo", () => {
  it("al salir", () => {
    const m = montar();
    pedir("boton");
    act(() => m.result.current.salir());
    todoComoEstaba(m);
  });
  it("al salir desde la visita, habiendo pasado por varios sitios", () => {
    const m = montar();
    pedir("boton");
    act(() => m.result.current.saltar());
    act(() => m.result.current.mover(1));
    expect(m.result.current.hud).toMatchObject({ fase: "visita", sitio: 1 });
    expect(m.setFocusMm).toHaveBeenLastCalledWith([2, 0, 20], META);
    act(() => m.result.current.salir());
    todoComoEstaba(m);
  });
  it("al cambiar de paso, presentar, grabar, recorrer o marcar", () => {
    const m = montar();
    pedir("boton");
    m.poner({ puede: false });
    todoComoEstaba(m);
  });
  it("al llevar otra vista al hueco grande", () => {
    const m = montar();
    pedir("boton");
    m.poner({ enGrande: false });
    todoComoEstaba(m);
  });
  it("si la escena se rehace, se corta sin tocar la cámara de la nueva", () => {
    const m = montar();
    pedir("boton");
    act(() => m.escena.current.abrir.mock.calls[0][0].alCortar());
    expect(m.result.current.enPelicula).toBe(false);
    expect(m.camara.setState).not.toHaveBeenCalled();
    expect(m.setFocusMm).toHaveBeenLastCalledWith([1, 2, 3], META);
    expect(m.activa.current).toBe(false);
  });
  it("y se puede volver a ver", () => {
    const m = montar();
    pedir("boton");
    act(() => m.result.current.salir());
    pedir("boton");
    expect(m.result.current.enPelicula).toBe(true);
  });
  it("al desmontar no deja nada pintado", () => {
    const m = montar();
    pedir("boton");
    m.unmount();
    expect(m.abierta.cerrar).toHaveBeenCalled();
  });
});

it("con movimiento reducido, directo a la visita", () => {
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
  const m = montar();
  pedir("boton");
  expect(m.result.current.hud).toMatchObject({ fase: "visita", sitio: 0 });
  expect(m.camara.frame).toHaveBeenCalledWith([1, 0, 10], expect.any(Number), expect.objectContaining({ volar: false }));
});
