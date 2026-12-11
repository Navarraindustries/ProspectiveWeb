import { describe, expect, it } from "vitest";
import {
  NAVARRO_ALTO,
  NAVARRO_ANCHO,
  NAVARRO_LETRAS_D,
  NAVARRO_OVALO_D,
} from "./marcaNavarro";

/** Extrae los pares x,y de un trazo SVG con solo órdenes M y L (y Z). */
function puntos(d: string): Array<[number, number]> {
  const pares: Array<[number, number]> = [];
  for (const tramo of d.match(/[ML]\s*-?[\d.]+\s+-?[\d.]+/g) ?? []) {
    const [x, y] = tramo.slice(1).trim().split(/\s+/).map(Number);
    pares.push([x, y]);
  }
  return pares;
}

describe("marcaNavarro", () => {
  it("tiene siete letras, de la N a la O", () => {
    expect(NAVARRO_LETRAS_D).toHaveLength(7);
  });

  it("guarda las medidas del logotipo", () => {
    expect(NAVARRO_ANCHO).toBe(656.3);
    expect(NAVARRO_ALTO).toBe(100);
  });

  it("cada letra es un trazo cerrado que empieza en M y acaba en Z", () => {
    for (const d of NAVARRO_LETRAS_D) {
      expect(d.startsWith("M")).toBe(true);
      expect(d.endsWith("Z")).toBe(true);
    }
  });

  it("el óvalo tiene cuatro subtrazos", () => {
    expect(NAVARRO_OVALO_D.match(/M/g)?.length).toBe(4);
  });

  it("todas las coordenadas caen dentro de la caja del logotipo", () => {
    const todos = [NAVARRO_OVALO_D, ...NAVARRO_LETRAS_D].flatMap(puntos);
    expect(todos.length).toBeGreaterThan(0);
    for (const [x, y] of todos) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(NAVARRO_ANCHO);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(NAVARRO_ALTO);
    }
  });

  it("cada letra empieza más a la derecha que la anterior", () => {
    let xAnterior = -Infinity;
    for (const d of NAVARRO_LETRAS_D) {
      const xs = puntos(d).map(([x]) => x);
      const xMin = Math.min(...xs);
      expect(xMin).toBeGreaterThan(xAnterior);
      xAnterior = xMin;
    }
  });
});
