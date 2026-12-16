/* «Cabeza»: la piel y el cráneo de la TC como contexto translúcido del 3D.
   El deslizador va de la piel a solo los vasos (donde empieza); aquí, cuánto
   se ve cada capa en cada posición y qué capas van a la escena. El pedido de
   las mallas está en useCabeza.test.ts. */
import { describe, expect, it } from "vitest";

import { capasCabeza, conCabeza, PIEL_SOLA_FACTOR, esTc, ID_HUESO, ID_PIEL, MOTIVO_NO_TC, opacidadesCabeza, textoCabeza } from "./cabeza";
import { HUESO_COLOR, PIEL_COLOR } from "./markerColors";

const DOS = { available: true, reason: "", skin_url: "/data/s1/meshes/head_skin.vtp?v=1", bone_url: "/data/s1/meshes/head_bone.vtp?v=1" };

describe("opacidadesCabeza", () => {
  it("al final del recorrido solo se ven los vasos, como siempre", () => {
    expect(opacidadesCabeza(1)).toEqual({ piel: 0, hueso: 0 });
  });

  it("a mitad, solo el hueso translúcido", () => {
    const o = opacidadesCabeza(0.5);
    expect(o.piel).toBe(0);
    expect(o.hueso).toBeCloseTo(0.35, 9);
  });

  it("al principio, la piel y debajo el hueso", () => {
    const o = opacidadesCabeza(0);
    expect(o.piel).toBeCloseTo(0.5, 9);
    expect(o.hueso).toBeCloseTo(0.25, 9);
  });

  it("entre esos puntos va en línea recta", () => {
    const a = opacidadesCabeza(0.25);
    expect(a.piel).toBeCloseTo(0.25, 9);
    expect(a.hueso).toBeCloseTo(0.30, 9);
    const b = opacidadesCabeza(0.75);
    expect(b.piel).toBe(0);
    expect(b.hueso).toBeCloseTo(0.175, 9);
  });

  it("fuera de 0–1 se queda en el extremo, y un valor que no es número no enseña nada", () => {
    expect(opacidadesCabeza(-3)).toEqual(opacidadesCabeza(0));
    expect(opacidadesCabeza(7)).toEqual({ piel: 0, hueso: 0 });
    expect(opacidadesCabeza(Number.NaN)).toEqual({ piel: 0, hueso: 0 });
  });

  it("dice en palabras dónde está el deslizador", () => {
    expect(textoCabeza(1)).toBe("solo vasos");
    expect(textoCabeza(0.5)).toBe("hueso");
    expect(textoCabeza(0.8)).toBe("hueso");
    expect(textoCabeza(0)).toBe("piel y hueso");
  });
});

describe("piel sin hueso (RM)", () => {
  it("va más translúcida: es lo único entre la cámara y el tumor", () => {
    const [piel] = capasCabeza({ available: true, reason: "", skin_url: "/p.vtp", bone_url: null }, 0, false);
    expect(piel.opacity).toBeCloseTo(0.5 * PIEL_SOLA_FACTOR);
  });
});

describe("conCabeza", () => {
  it("TC y RM tienen cabeza (la RM, solo la piel); la angiografía no", () => {
    for (const m of ["CT", "MR", " mr "]) expect(conCabeza(m), m).toBe(true);
    for (const m of ["XA", "", null]) expect(conCabeza(m), String(m)).toBe(false);
  });
});

describe("esTc", () => {
  it("la misma regla que el servidor: la modalidad empieza por CT", () => {
    for (const m of ["CT", "ct", "CTA", " CT "]) expect(esTc(m), m).toBe(true);
    for (const m of ["XA", "MR", "", null, undefined]) expect(esTc(m), String(m)).toBe(false);
  });
});

describe("capasCabeza", () => {
  it("sin mallas no hay capas", () => {
    expect(capasCabeza(null, 0, false)).toEqual([]);
    expect(capasCabeza({ available: false, reason: MOTIVO_NO_TC, skin_url: null, bone_url: null }, 0, false)).toEqual([]);
  });

  it("dos capas con nombre, de entorno, con su color y la opacidad del deslizador; ninguna reencuadra", () => {
    const capas = capasCabeza(DOS, 0, false);
    expect(capas).toEqual([
      { id: ID_HUESO, url: DOS.bone_url, color: HUESO_COLOR, opacity: 0.25, entorno: true },
      { id: ID_PIEL, url: DOS.skin_url, color: PIEL_COLOR, opacity: 0.5, entorno: true },
    ]);
    for (const c of capas) expect(c.frame).toBeUndefined();
  });

  it("con el deslizador en «solo vasos» siguen en la escena, a opacidad 0: no se vuelven a descargar al bajarlo", () => {
    expect(capasCabeza(DOS, 1, false).map((c) => [c.id, c.opacity])).toEqual([[ID_HUESO, 0], [ID_PIEL, 0]]);
  });

  it("ocultas (la vista por el tubo, la foto del informe) no se pintan, pero no salen de la escena", () => {
    expect(capasCabeza(DOS, 0, true).map((c) => [c.id, c.opacity])).toEqual([[ID_HUESO, 0], [ID_PIEL, 0]]);
  });

  it("si el servidor solo sacó una de las dos, solo esa", () => {
    expect(capasCabeza({ ...DOS, skin_url: null, reason: "No se encontró la piel" }, 0, false).map((c) => c.id)).toEqual([ID_HUESO]);
    expect(capasCabeza({ ...DOS, bone_url: null, reason: "No se encontró hueso" }, 0, false).map((c) => c.id)).toEqual([ID_PIEL]);
  });
});
