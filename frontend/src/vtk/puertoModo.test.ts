import { describe, expect, it } from "vitest";
import { alMarcarPuerto, esModoDePuerto, marcaEnLaMalla, textoDeMarcado } from "./puertoModo";
import { PUERTO_VACIO } from "./puerto";

describe("puertoModo", () => {
  it("marcar A sin B fija A y arma B", () => {
    const r = alMarcarPuerto("port_a", [1, 2, 3], PUERTO_VACIO);
    expect(r.puerto.a).toEqual([1, 2, 3]);
    expect(r.puerto.b).toBeNull();
    expect(r.siguiente).toBe("port_b");
  });

  it("marcar A cuando B ya existe desarma y conserva B", () => {
    const r = alMarcarPuerto("port_a", [1, 2, 3], { ...PUERTO_VACIO, b: [9, 9, 9] });
    expect(r.puerto.a).toEqual([1, 2, 3]);
    expect(r.puerto.b).toEqual([9, 9, 9]);
    expect(r.siguiente).toBeNull();
  });

  it("marcar B fija B, desarma y conserva A", () => {
    const r = alMarcarPuerto("port_b", [4, 5, 6], { ...PUERTO_VACIO, a: [1, 2, 3] });
    expect(r.puerto.a).toEqual([1, 2, 3]);
    expect(r.puerto.b).toEqual([4, 5, 6]);
    expect(r.siguiente).toBeNull();
  });

  it("esModoDePuerto distingue los modos del puerto", () => {
    expect(esModoDePuerto("port_a")).toBe(true);
    expect(esModoDePuerto("port_b")).toBe(true);
    expect(esModoDePuerto("traj_entry")).toBe(false);
    expect(esModoDePuerto("anot_regla")).toBe(false);
    expect(esModoDePuerto(null)).toBe(false);
  });

  it("marcaEnLaMalla: todo lo que se marca con un clic sobre la malla 3D; ni el puerto ni la región, que van en un corte", () => {
    for (const m of ["traj_entry", "traj_target", "neck_origin", "neck_dome", "neck_rim", "lesion_mark", "cl_source", "stent_saco",
      "bif_madre", "scissors", "crop_center", "erase_piece", "anot_regla", "anot_angulo", "anot_marcador"] as const) {
      expect(marcaEnLaMalla(m), m).toBe(true);
    }
    expect(marcaEnLaMalla("port_a")).toBe(false);
    expect(marcaEnLaMalla("port_b")).toBe(false);
    expect(marcaEnLaMalla("anot_region")).toBe(false);
    expect(marcaEnLaMalla(null)).toBe(false);
  });

  it("los textos del aviso hablan de un corte, no de la superficie 3D", () => {
    expect(textoDeMarcado("port_a")).toBe("Haz clic en un corte: entrada del puerto (A)");
    expect(textoDeMarcado("port_b")).toBe("Haz clic en un corte: boca del puerto (B)");
    expect(textoDeMarcado("traj_entry")).toBeNull();
    expect(textoDeMarcado(null)).toBeNull();
  });
});
