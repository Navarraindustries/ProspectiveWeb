/* El ensayo tiene que BAJAR POR EL CORREDOR marcado, no cortar en diagonal de
   la entrada al clip: un clip que no está sobre el eje del corredor bajaba «de
   lado» y parecía que no lo seguía. */
import { describe, expect, it } from "vitest";
import type { Vec3 } from "../../vtk/geometry";
import { largoDePolilinea, pieDelRecorrido, puntoDelRecorrido, puntoEnPolilinea, segundosDeViaje, tramoEnPolilinea, tramosDelRecorrido } from "./recorridoEnsayo";

const cerca = (a: Vec3, b: Vec3, digitos = 6) => {
  expect(a[0]).toBeCloseTo(b[0], digitos);
  expect(a[1]).toBeCloseTo(b[1], digitos);
  expect(a[2]).toBeCloseTo(b[2], digitos);
};

// Corredor de 40 mm a lo largo de +z; el clip, 3 mm fuera del eje a 30 mm.
const entrada: Vec3 = [0, 0, 0];
const diana: Vec3 = [0, 0, 40];
const clip: Vec3 = [3, 0, 30];

describe("puntoDelRecorrido", () => {
  it("empieza en la entrada y acaba en la posición del clip", () => {
    cerca(puntoDelRecorrido(entrada, diana, clip, 0), entrada);
    cerca(puntoDelRecorrido(entrada, diana, clip, 1), clip);
  });

  it("pasa por el pie: el punto del eje a la altura del clip", () => {
    // 30 mm de eje y 3 de lado: el pie llega a 30/33 del recorrido.
    cerca(puntoDelRecorrido(entrada, diana, clip, 30 / 33), [0, 0, 30]);
    cerca(pieDelRecorrido(entrada, diana, clip), [0, 0, 30]);
  });

  it("reparte u por longitud: mitad de recorrido, mitad de milímetros", () => {
    // 33 mm en total; a la mitad lleva 16,5 mm, todos sobre el eje.
    cerca(puntoDelRecorrido(entrada, diana, clip, 0.5), [0, 0, 16.5]);
    // Y en el segundo tramo ya no avanza por el eje: va de lado hacia el clip.
    const p = puntoDelRecorrido(entrada, diana, clip, 31.5 / 33);
    cerca(p, [1.5, 0, 30]);
  });

  it("mientras baja no se sale del eje del corredor", () => {
    for (const u of [0.1, 0.3, 0.6, 0.9]) {
      const p = puntoDelRecorrido(entrada, diana, clip, u);
      expect(Math.hypot(p[0], p[1])).toBeLessThan(1e-9);
    }
  });

  it("con el clip sobre el eje es una recta de la entrada al clip", () => {
    const sobreEje: Vec3 = [0, 0, 25];
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      cerca(puntoDelRecorrido(entrada, diana, sobreEje, u), [0, 0, 25 * u]);
    }
  });

  it("u fuera de [0, 1] (o sin número) se acota", () => {
    cerca(puntoDelRecorrido(entrada, diana, clip, -0.5), entrada);
    cerca(puntoDelRecorrido(entrada, diana, clip, 1.7), clip);
    cerca(puntoDelRecorrido(entrada, diana, clip, Number.NaN), entrada);
  });

  it("vale para un corredor inclinado, no solo para un eje del estudio", () => {
    const e: Vec3 = [10, -5, 2], d: Vec3 = [-10, 15, 22];
    const c: Vec3 = [1, 6, 8];
    const pie = pieDelRecorrido(e, d, c);
    // El pie está en el eje y el tramo lateral es perpendicular a él.
    const eje: Vec3 = [d[0] - e[0], d[1] - e[1], d[2] - e[2]];
    const lat: Vec3 = [c[0] - pie[0], c[1] - pie[1], c[2] - pie[2]];
    expect(eje[0] * lat[0] + eje[1] * lat[1] + eje[2] * lat[2]).toBeCloseTo(0, 9);
    const { ejeMm, lateralMm } = tramosDelRecorrido(e, d, c);
    cerca(puntoDelRecorrido(e, d, c, ejeMm / (ejeMm + lateralMm)), pie);
    cerca(puntoDelRecorrido(e, d, c, 1), c);
  });
});

describe("el pie se acota al segmento entrada → diana", () => {
  it("un clip más allá de la diana: se baja hasta la diana y de ahí al clip", () => {
    const lejos: Vec3 = [2, 0, 50];
    cerca(pieDelRecorrido(entrada, diana, lejos), diana);
    const { ejeMm, lateralMm } = tramosDelRecorrido(entrada, diana, lejos);
    expect(ejeMm).toBeCloseTo(40, 9);
    expect(lateralMm).toBeCloseTo(Math.hypot(2, 10), 9);
  });

  it("un clip por detrás de la entrada: no se retrocede por el eje, se va derecho", () => {
    const detras: Vec3 = [4, 0, -3];
    cerca(pieDelRecorrido(entrada, diana, detras), entrada);
    cerca(puntoDelRecorrido(entrada, diana, detras, 0.5), [2, 0, -1.5]);
  });

  it("entrada y diana en el mismo punto: recta de la entrada al clip, sin NaN", () => {
    const p = puntoDelRecorrido(entrada, entrada, clip, 0.5);
    cerca(p, [1.5, 0, 15]);
  });

  it("entrada, diana y clip en el mismo punto: se queda ahí, sin NaN", () => {
    cerca(puntoDelRecorrido(clip, clip, clip, 0.4), clip);
  });
});

/* Un corredor marcado puede medir 15 mm o 80. Con el tiempo fijo, el largo iba
   tan deprisa que en el vídeo no se veía bajar. */
describe("segundosDeViaje", () => {
  it("un recorrido corto dura lo que duraba el ensayo de siempre", () => {
    expect(segundosDeViaje(0)).toBe(2.4);
    expect(segundosDeViaje(20)).toBe(2.4);
  });
  it("crece con la longitud, a 10 mm/s de media", () => {
    expect(segundosDeViaje(35)).toBeCloseTo(3.5, 9);
  });
  it("tiene tope: un corredor muy largo no alarga el vídeo sin fin", () => {
    expect(segundosDeViaje(60)).toBe(5);
    expect(segundosDeViaje(400)).toBe(5);
  });
  it("una longitud que no es un número no rompe el reloj", () => {
    expect(segundosDeViaje(Number.NaN)).toBe(2.4);
  });
});

describe("el camino que manda el servidor (polilínea)", () => {
  // Entrada → pie → antes del clip → clip: 30 + 4 + 6 = 40 mm.
  const camino: Vec3[] = [[0, 0, -40], [0, 0, -10], [4, 0, -10], [4, 6, -10]];

  it("mide lo que suman sus tramos", () => {
    expect(largoDePolilinea(camino)).toBeCloseTo(40, 9);
  });

  it("empieza en la entrada, acaba en el clip y reparte u por longitud", () => {
    expect(puntoEnPolilinea(camino, 0)).toEqual([0, 0, -40]);
    expect(puntoEnPolilinea(camino, 1)).toEqual([4, 6, -10]);
    // A la mitad (20 mm) aún baja por el eje: 20 mm desde la entrada.
    const medio = puntoEnPolilinea(camino, 0.5);
    expect(medio[0]).toBeCloseTo(0, 9);
    expect(medio[2]).toBeCloseTo(-20, 9);
    // A 37 mm va por el último tramo, 3 mm dentro de él.
    const casi = puntoEnPolilinea(camino, 37 / 40);
    expect(casi[0]).toBeCloseTo(4, 9);
    expect(casi[1]).toBeCloseTo(3, 9);
  });

  it("dice en qué tramo va", () => {
    expect(tramoEnPolilinea(camino, 0.1)).toBe(0);
    expect(tramoEnPolilinea(camino, 32 / 40)).toBe(1);
    expect(tramoEnPolilinea(camino, 0.99)).toBe(2);
    expect(tramoEnPolilinea(camino, 1)).toBe(2);
  });

  it("u fuera de [0, 1] o sin número se acota, y un camino de un punto se queda en él", () => {
    expect(puntoEnPolilinea(camino, -1)).toEqual([0, 0, -40]);
    expect(puntoEnPolilinea(camino, Number.NaN)).toEqual([0, 0, -40]);
    expect(puntoEnPolilinea(camino, 3)).toEqual([4, 6, -10]);
    expect(puntoEnPolilinea([[1, 2, 3]], 0.5)).toEqual([1, 2, 3]);
  });
});
