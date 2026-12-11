import { describe, expect, it, vi } from "vitest";
import type { CameraController, CameraState } from "./MeshView";
import { crearSincronia } from "./compararCamara";

function estado(x: number): CameraState {
  return {
    position: [x, 0, 10],
    focalPoint: [0, 0, 0],
    viewUp: [0, 1, 0],
    viewAngle: 30,
    parallelScale: 5,
  };
}

function falsoRaf() {
  let siguiente = 1;
  const pendientes = new Map<number, () => void>();
  return {
    raf: (fn: () => void) => {
      const id = siguiente++;
      pendientes.set(id, fn);
      return id;
    },
    cancelRaf: vi.fn((id: number) => {
      pendientes.delete(id);
    }),
    fotograma() {
      const fns = [...pendientes.values()];
      pendientes.clear();
      fns.forEach((f) => f());
    },
    cuantos: () => pendientes.size,
  };
}

function controlador(x: number): CameraController & { setState: ReturnType<typeof vi.fn> } {
  return {
    getState: vi.fn(() => estado(x)),
    setState: vi.fn(),
  } as unknown as CameraController & { setState: ReturnType<typeof vi.fn> };
}

describe("crearSincronia", () => {
  it("copia a la otra en el siguiente fotograma, sin volar", () => {
    const f = falsoRaf();
    const s = crearSincronia(f);
    const c0 = controlador(1);
    const c1 = controlador(2);
    s.registrar(0, c0);
    s.registrar(1, c1);
    s.alCambiar(0);
    expect(c1.setState).not.toHaveBeenCalled();
    f.fotograma();
    expect(c1.setState).toHaveBeenCalledTimes(1);
    expect(c1.setState.mock.calls[0]).toEqual([estado(1)]);
    expect(c0.setState).not.toHaveBeenCalled();
  });

  it("sin bucle: el eco de la escena copiada no vuelve a escribir en la líder", () => {
    const f = falsoRaf();
    const s = crearSincronia(f);
    const c0 = controlador(1);
    const c1 = controlador(2);
    c1.setState.mockImplementation(() => s.alCambiar(1));
    s.registrar(0, c0);
    s.registrar(1, c1);
    s.alCambiar(0);
    f.fotograma();
    expect(f.cuantos()).toBe(0);
    f.fotograma();
    expect(c0.setState).not.toHaveBeenCalled();
    expect(c1.setState).toHaveBeenCalledTimes(1);
    // Soltada la marca, la escena 1 vuelve a poder liderar.
    s.alCambiar(1);
    f.fotograma();
    expect(c0.setState).toHaveBeenCalledTimes(1);
  });

  it("un fotograma: diez cambios seguidos hacen un solo setState", () => {
    const f = falsoRaf();
    const s = crearSincronia(f);
    const c0 = controlador(1);
    const c1 = controlador(2);
    s.registrar(0, c0);
    s.registrar(1, c1);
    for (let i = 0; i < 10; i++) s.alCambiar(0);
    f.fotograma();
    expect(c1.setState).toHaveBeenCalledTimes(1);
  });

  it("encuadrar pone el mismo estado en las dos", () => {
    const s = crearSincronia(falsoRaf());
    const c0 = controlador(1);
    const c1 = controlador(2);
    s.registrar(0, c0);
    s.registrar(1, c1);
    const e = estado(7);
    s.encuadrar(e);
    expect(c0.setState).toHaveBeenCalledWith(e);
    expect(c1.setState).toHaveBeenCalledWith(e);
  });

  it("destruir cancela el fotograma pendiente", () => {
    const f = falsoRaf();
    const s = crearSincronia(f);
    const c0 = controlador(1);
    const c1 = controlador(2);
    s.registrar(0, c0);
    s.registrar(1, c1);
    s.alCambiar(0);
    s.destruir();
    expect(f.cancelRaf).toHaveBeenCalledTimes(1);
    f.fotograma();
    expect(c1.setState).not.toHaveBeenCalled();
  });

  it("con una escena sin registrar no falla", () => {
    const f = falsoRaf();
    const s = crearSincronia(f);
    const c0 = controlador(1);
    s.registrar(0, c0);
    s.registrar(1, null);
    s.alCambiar(0);
    expect(() => f.fotograma()).not.toThrow();
    s.alCambiar(1);
    expect(() => f.fotograma()).not.toThrow();
    expect(() => s.encuadrar(estado(3))).not.toThrow();
    expect(c0.setState).toHaveBeenCalledTimes(1);
  });
});
