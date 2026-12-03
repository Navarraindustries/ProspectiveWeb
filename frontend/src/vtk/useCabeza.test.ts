/* «Cabeza»: las mallas de la piel y el cráneo se piden una sola vez, la
   primera vez que hace falta verlas, y se olvidan con la sesión o el volumen.

   Lo que una persona se va a encontrar: un estudio que no es TC, el servidor
   tardando segundos mientras se sigue moviendo el deslizador, una sola de las
   dos mallas, y cambiar de serie con el cálculo a medias (las mallas que
   llegan entonces son de la serie anterior y no se pintan). */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getHead = vi.fn();
vi.mock("../api/client", () => ({
  api: { getHead: (...a: unknown[]) => getHead(...a) },
}));

import { MOTIVO_NO_TC, MOTIVO_VOLUMEN_CAMBIO } from "./cabeza";
import { useCabeza } from "./useCabeza";

const DOS = { available: true, reason: "", skin_url: "/data/s1/meshes/head_skin.vtp?v=1", bone_url: "/data/s1/meshes/head_bone.vtp?v=1" };
/** Deja pasar las promesas pendientes (la respuesta y lo que encadena). */
const asentar = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

beforeEach(() => { getHead.mockReset(); });

describe("useCabeza", () => {
  const montar = (inicial: { sesion: string | null; version: number; modalidad: string | null } = { sesion: "s1", version: 0, modalidad: "CT" }) =>
    renderHook((p) => useCabeza(p.sesion, p.version, p.modalidad), { initialProps: inicial });

  it("de entrada está en «solo vasos» y no pide nada", async () => {
    const { result } = montar();
    await asentar();
    expect(result.current.t).toBe(1);
    expect(result.current.disponible).toBe(true);
    expect(result.current.calculando).toBe(false);
    expect(result.current.superficies).toBeNull();
    expect(getHead).not.toHaveBeenCalled();
  });

  it("si no es TC está apagado con su motivo, sin preguntar al servidor, y no se deja mover", async () => {
    const { result } = montar({ sesion: "s1", version: 0, modalidad: "XA" });
    expect(result.current.disponible).toBe(false);
    expect(result.current.motivo).toBe(MOTIVO_NO_TC);
    act(() => result.current.setT(0));
    await asentar();
    expect(result.current.t).toBe(1);
    expect(getHead).not.toHaveBeenCalled();
  });

  it("pide las mallas una sola vez, al bajar de 1; mientras llegan dice que calcula", async () => {
    let responder: (v: unknown) => void = () => undefined;
    getHead.mockReturnValueOnce(new Promise((r) => { responder = r; }));
    const { result } = montar();
    act(() => result.current.setT(0.6));
    expect(getHead).toHaveBeenCalledTimes(1);
    expect(getHead).toHaveBeenCalledWith("s1");
    expect(result.current.calculando).toBe(true);
    expect(result.current.superficies).toBeNull();
    // Seguir moviéndolo mientras calcula no vuelve a pedir.
    act(() => result.current.setT(0.2));
    act(() => result.current.setT(1));
    act(() => result.current.setT(0.4));
    await act(async () => { responder(DOS); await Promise.resolve(); });
    expect(result.current.calculando).toBe(false);
    expect(result.current.superficies).toEqual(DOS);
    expect(result.current.t).toBe(0.4);
    // Ni después: subir a 1 y volver a bajar usa las que ya tiene.
    act(() => result.current.setT(1));
    act(() => result.current.setT(0));
    await asentar();
    expect(getHead).toHaveBeenCalledTimes(1);
  });

  it("si el servidor dice que no hay, queda apagado con ese motivo y vuelve a «solo vasos»", async () => {
    getHead.mockResolvedValueOnce({ available: false, reason: "No hay volumen cargado", skin_url: null, bone_url: null });
    const { result } = montar({ sesion: "s1", version: 0, modalidad: "" });
    act(() => result.current.setT(0));
    await asentar();
    expect(result.current.disponible).toBe(false);
    expect(result.current.motivo).toBe("No hay volumen cargado");
    expect(result.current.t).toBe(1);
    expect(getHead).toHaveBeenCalledTimes(1);
  });

  it("si solo hay una de las dos, sigue vivo y dice cuál falta", async () => {
    getHead.mockResolvedValueOnce({ ...DOS, skin_url: null, reason: "No se encontró la piel: la imagen no llega al borde de la cabeza" });
    const { result } = montar();
    act(() => result.current.setT(0));
    await asentar();
    expect(result.current.disponible).toBe(true);
    expect(result.current.aviso).toBe("No se encontró la piel: la imagen no llega al borde de la cabeza");
    expect(result.current.t).toBe(0);
  });

  it("si el volumen cambió mientras se calculaba, lo vuelve a pedir una vez", async () => {
    const cambio = { available: false, reason: MOTIVO_VOLUMEN_CAMBIO, skin_url: null, bone_url: null };
    getHead.mockResolvedValueOnce(cambio).mockResolvedValueOnce(DOS);
    const { result } = montar();
    act(() => result.current.setT(0));
    await asentar();
    expect(getHead).toHaveBeenCalledTimes(2);
    expect(result.current.superficies).toEqual(DOS);
    expect(result.current.disponible).toBe(true);
  });

  it("y si vuelve a decir lo mismo, no insiste: lo enseña como motivo", async () => {
    const cambio = { available: false, reason: MOTIVO_VOLUMEN_CAMBIO, skin_url: null, bone_url: null };
    getHead.mockResolvedValue(cambio);
    const { result } = montar();
    act(() => result.current.setT(0));
    await asentar();
    expect(getHead).toHaveBeenCalledTimes(2);
    expect(result.current.disponible).toBe(false);
    expect(result.current.motivo).toBe(MOTIVO_VOLUMEN_CAMBIO);
  });

  it("si la petición falla, vuelve a «solo vasos», lo dice y el siguiente intento vuelve a pedir", async () => {
    getHead.mockRejectedValueOnce(new Error("Error 500")).mockResolvedValueOnce(DOS);
    const { result } = montar();
    act(() => result.current.setT(0));
    await asentar();
    expect(result.current.t).toBe(1);
    expect(result.current.calculando).toBe(false);
    expect(result.current.disponible).toBe(true);
    expect(result.current.aviso).toContain("Error 500");
    act(() => result.current.setT(0.3));
    await asentar();
    expect(getHead).toHaveBeenCalledTimes(2);
    expect(result.current.superficies).toEqual(DOS);
    expect(result.current.aviso).toBe("");
  });

  it("al cambiar de sesión vuelve a 1, olvida las mallas y no pide las de la nueva hasta que se baje", async () => {
    getHead.mockResolvedValue(DOS);
    const { result, rerender } = montar();
    act(() => result.current.setT(0));
    await asentar();
    expect(result.current.superficies).toEqual(DOS);
    rerender({ sesion: "s2", version: 0, modalidad: "CT" });
    // En el mismo render: ni un fotograma con las mallas de la sesión anterior.
    expect(result.current.t).toBe(1);
    expect(result.current.superficies).toBeNull();
    await asentar();
    expect(getHead).toHaveBeenCalledTimes(1);
    act(() => result.current.setT(0.5));
    await asentar();
    expect(getHead).toHaveBeenCalledTimes(2);
    expect(getHead).toHaveBeenLastCalledWith("s2");
  });

  it("al cambiar el volumen de la misma sesión (otra serie, preproceso) también", async () => {
    getHead.mockResolvedValue(DOS);
    const { result, rerender } = montar();
    act(() => result.current.setT(0));
    await asentar();
    rerender({ sesion: "s1", version: 1, modalidad: "CT" });
    expect(result.current.t).toBe(1);
    expect(result.current.superficies).toBeNull();
  });

  it("una respuesta que llega después de cambiar de serie no se pinta", async () => {
    let responder: (v: unknown) => void = () => undefined;
    getHead.mockReturnValueOnce(new Promise((r) => { responder = r; }));
    const { result, rerender } = montar();
    act(() => result.current.setT(0));
    expect(result.current.calculando).toBe(true);
    rerender({ sesion: "s1", version: 1, modalidad: "CT" });
    expect(result.current.calculando).toBe(false);
    await act(async () => { responder(DOS); await Promise.resolve(); });
    expect(result.current.superficies).toBeNull();
    expect(result.current.t).toBe(1);
  });

  it("sin sesión está apagado", () => {
    const { result } = montar({ sesion: null, version: 0, modalidad: null });
    expect(result.current.disponible).toBe(false);
    act(() => result.current.setT(0));
    expect(result.current.t).toBe(1);
    expect(getHead).not.toHaveBeenCalled();
  });
});
