import { describe, expect, it } from "vitest";
import type { ArteriaControl } from "../api/types";
import { arco, calcularFlujo, coloresDeControl, distanciaAlClip, nombreDeArteria } from "./flujoArterias";

const recta = (id: string, papel: "entrada" | "rama", dir: [number, number], extra: Partial<ArteriaControl> = {}): ArteriaControl => {
  const puntos = Array.from({ length: 41 }, (_, i) => [dir[0] * i * 0.5, dir[1] * i * 0.5, 0]);
  return { id, papel, nombre: "", clic: { x: 0, y: 0, z: 0 }, puntos, radios: puntos.map(() => 1), largo_mm: 20, cierre_mm: 6, diametro_mm: 2,
    une_a: null, une_mm: 0, avisos: [], ...extra };
};
const M1 = recta("m1", "entrada", [-1, 0]), A = recta("a", "rama", [1, 1]), B = recta("b", "rama", [1, -1]);
const c = (...ids: string[]) => new Set(ids);

describe("calcularFlujo", () => {
  it("con todo abierto llega a todo", () => {
    const f = calcularFlujo([M1, A, B], c(), false);
    expect(f.saco).toBe("directo");
    expect(f.sinRiego).toEqual([]);
    expect(f.recorridoSaco).toBeCloseTo(20);
    expect(f.recorrido.get("a")!.at(-1)).toBeGreaterThan(20);
  });

  it("cerrar la única que llega apaga el aneurisma y las ramas, y deja encendido lo de antes del clip", () => {
    const f = calcularFlujo([M1, A, B], c("m1"), false);
    expect(f.saco).toBe("nada");
    expect(f.sinRiego).toEqual(["a", "b"]);
    const r = f.riego.get("m1")!;
    expect(r[0]).toBe("nada");
    expect(r.at(-1)).toBe("directo");
  });

  it("con dos arterias que llegan, cerrar una no basta", () => {
    const otra = recta("otra", "entrada", [0, 1]);
    expect(calcularFlujo([M1, otra, A], c("m1"), false).saco).toBe("directo");
    expect(calcularFlujo([M1, otra, A], c("m1", "otra"), false).saco).toBe("nada");
  });

  it("con retorno por las ramas hay que cerrarlas también", () => {
    const todas = [M1, A, B];
    expect(calcularFlujo(todas, c("m1"), true).saco).toBe("retorno");
    expect(calcularFlujo(todas, c("m1", "a"), true).saco).toBe("retorno");
    expect(calcularFlujo(todas, c("m1", "a", "b"), true).saco).toBe("nada");
    expect(calcularFlujo(todas, c(), true).saco).toBe("directo");
  });

  it("una rama que sale antes del clip se salva; la que sale después, no", () => {
    const antes = recta("antes", "rama", [0, 1], { une_a: "m1", une_mm: 12 });
    const despues = recta("despues", "rama", [0, -1], { une_a: "m1", une_mm: 3 });
    const f = calcularFlujo([M1, antes, despues, A], c("m1"), false);
    expect(f.sinRiego).toEqual(["despues", "a"]);
  });

  it("cerrar una rama no apaga el aneurisma", () => {
    const f = calcularFlujo([M1, A, B], c("a"), false);
    expect(f.saco).toBe("directo");
    expect(f.sinRiego).toEqual(["a"]);
  });

  it("sin ninguna que llegue, o sin trazar todavía, nada recibe sangre", () => {
    expect(calcularFlujo([A, B], c(), false).saco).toBe("nada");
    expect(calcularFlujo([], c(), false).saco).toBe("nada");
    expect(calcularFlujo([{ ...M1, puntos: [], radios: [] }], c(), false).saco).toBe("nada");
  });
});

it("el cambio tarda en llegar lo que hay desde el clip", () => {
  const d = distanciaAlClip([M1, A], ["m1"]);
  expect(d.saco).toBeCloseTo(6);
  expect(d.puntos.get("m1")![12]).toBeCloseTo(0);
  expect(d.puntos.get("a")!.at(-1)).toBeCloseTo(6 + arco(A.puntos).at(-1)!);
});

it("colores distintos, cálidos las que llegan", () => {
  const m = coloresDeControl([M1, A, B]);
  expect(new Set(m.values()).size).toBe(3);
});

it("el nombre puesto manda", () => {
  expect(nombreDeArteria(M1, 1)).toBe("Entrada 1");
  expect(nombreDeArteria({ ...M1, nombre: "M1" }, 1)).toBe("M1");
});
