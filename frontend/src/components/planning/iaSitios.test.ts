/* De lo que responde el servidor a lo que se enseña: qué sitios son solo de la
   IA, cuáles coinciden con la lista de ahora, y las frases del bloque. */
import { describe, expect, it } from "vitest";
import type { AneurysmCandidate, IaCandidato, IaDeteccion } from "../../api/types";
import {
  calculadoEl, candidatosIa, coincidentesIa, quedaTexto, resumenIa, sinCoincidencias, sitiosSoloIa,
} from "./iaSitios";

const geo = (id: string, extra: Partial<AneurysmCandidate> = {}): AneurysmCandidate => ({
  id, center_mm: { x: 0, y: 0, z: 0 }, max_diameter_mm: 5, confidence: 0.6, dome_mesh_url: "", selected: false,
  channels: ["calibre"], patch_kind: "locator", rank: 1, veto: null, ...extra,
});
const sitio = (id: string, extra: Partial<IaCandidato> = {}): IaCandidato => ({
  id, center_mm: { x: 10, y: 20, z: 30 }, volumen_mm3: 308.4, confianza: 0.999, mesh_url: `/m/${id}.vtp`,
  en_vaso: true, coincide_con: null, distancia_mm: null, ...extra,
});
const ia = (candidatos: IaCandidato[], extra: Partial<IaDeteccion> = {}): IaDeteccion => ({
  estado: "listo", motivo: null, avance: null, candidatos, calculado_el: "2026-12-10T23:30:00", segundos: 2600, modelo: "x", ...extra,
});

describe("candidatosIa", () => {
  it("solo los de un resultado listo; sin él, siempre la misma lista vacía", () => {
    const c = [sitio("ia-001")];
    expect(candidatosIa(ia(c))).toBe(c);
    expect(candidatosIa(null)).toEqual([]);
    expect(candidatosIa(ia(c, { estado: "en_curso" }))).toBe(candidatosIa(null));
  });
});

describe("qué ve cada detector", () => {
  const tres = [sitio("ia-001", { coincide_con: "cand-001" }), sitio("ia-002"), sitio("ia-003")];

  it("los que coinciden con la lista de ahora y los que solo ve la IA, numerados desde 1", () => {
    expect([...coincidentesIa(tres, [geo("cand-001"), geo("cand-002")])]).toEqual(["cand-001"]);
    expect(sitiosSoloIa(tres, [geo("cand-001")]).map((s) => [s.c.id, s.n])).toEqual([["ia-002", 1], ["ia-003", 2]]);
  });

  it("una coincidencia con un candidato que ya no está en la lista no es coincidencia", () => {
    expect(coincidentesIa(tres, []).size).toBe(0);
    expect(sitiosSoloIa(tres, []).map((s) => s.n)).toEqual([1, 2, 3]);
  });

  it("el que ya se marcó como lesión (mismo punto, marcado a mano) lo dice", () => {
    const manual = geo("cand-006", { center_mm: { x: 10, y: 20, z: 30 }, channels: ["manual"], patch_kind: "manual" });
    expect(sitiosSoloIa([sitio("ia-001")], [manual])[0].enLista).toBe(true);
    expect(sitiosSoloIa([sitio("ia-001")], [geo("cand-001", { center_mm: { x: 10, y: 20, z: 30 } })])[0].enLista).toBe(false);
    expect(sitiosSoloIa([sitio("ia-001")], [{ ...manual, center_mm: { x: 14, y: 20, z: 30 } }])[0].enLista).toBe(false);
  });

  it("al cambiar la lista las coincidencias de antes no valen", () => {
    expect(sinCoincidencias(ia(tres))!.candidatos.every((c) => c.coincide_con === null && c.distancia_mm === null)).toBe(true);
    expect(sinCoincidencias(null)).toBeNull();
  });
});

describe("las frases", () => {
  it("cuenta los sitios y los que coinciden", () => {
    expect(resumenIa(3, 1)).toBe("La IA señala 3 sitios · 1 coincide con la geometría");
    expect(resumenIa(3, 2)).toBe("La IA señala 3 sitios · 2 coinciden con la geometría");
    expect(resumenIa(2, 0)).toBe("La IA señala 2 sitios · ninguno coincide con la geometría");
    expect(resumenIa(1, 0)).toBe("La IA señala 1 sitio · no coincide con la geometría");
    expect(resumenIa(1, 1)).toBe("La IA señala 1 sitio · coincide con la geometría");
  });
  it("sin lista geométrica con que comparar no dice cuántos coinciden", () => {
    expect(resumenIa(3, null)).toBe("La IA señala 3 sitios");
  });
  it("sin sitios lo dice", () => {
    expect(resumenIa(0, 0)).toBe("La IA no señala ningún sitio.");
  });
  it("lo que queda, en minutos", () => {
    expect(quedaTexto(null)).toBeNull();
    expect(quedaTexto(20)).toBe("queda menos de un minuto");
    expect(quedaTexto(65)).toBe("queda 1 minuto");
    expect(quedaTexto(1900)).toBe("quedan unos 32 minutos");
  });
  it("el día es el escrito: la hora ya viene en local y no se cambia de zona", () => {
    expect(calculadoEl("2026-12-10T23:30:00")).toBe("Calculado el 10-12-2026");
    expect(calculadoEl(null)).toBeNull();
    expect(calculadoEl("ayer")).toBeNull();
  });
});
