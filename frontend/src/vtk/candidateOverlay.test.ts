/* Todos los candidatos a la vez en el 3D: la zona detectada de cada uno
   coloreada, la del elegido en azul, las demás en gris, las descartadas más
   tenues, con su número; y el clic sobre la malla que elige el más cercano. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { AneurysmCandidate, IaCandidato } from "../api/types";
import {
  CANDIDATE_HEX, CANDIDATE_OTHER_OPACITY, CANDIDATE_REJECTED_HEX, CANDIDATE_REJECTED_OPACITY, CANDIDATE_SELECTED_HEX,
  COINCIDE_HEX, IA_HEX, candidateOverlay, nearestCandidate,
} from "./candidateOverlay";
import { hexToRgb01 } from "./planeColors";
import { geometryKey, sceneKey } from "./sceneKeys";

function cand(id: string, x: number, diam = 6, extra: Partial<AneurysmCandidate> = {}): AneurysmCandidate {
  return {
    id, center_mm: { x, y: 0, z: 0 }, max_diameter_mm: diam, confidence: 0.8, dome_mesh_url: `/m/${id}.vtp`, selected: false,
    channels: ["curvatura"], patch_kind: "region", rank: 0, veto: null, ...extra,
  };
}

const aceptados = [cand("a", 0, 6, { rank: 1 }), cand("b", 20, 4, { rank: 2 })];
const descartados = [cand("d1", 40, 3, { rank: 7, veto: { reason: "borde", label: "Borde", detail: "" } })];
const base = { candidates: aceptados, rejected: descartados, showRejected: true, step: "detect", resalte: 1 };

describe("candidateOverlay", () => {
  it("fuera de Detección no dibuja nada", () => {
    const o = candidateOverlay({ ...base, selected: 0, step: "morpho" });
    expect(o.layers).toEqual([]);
    expect(o.labels).toEqual([]);
  });

  it("pinta la zona de todos los aceptados, la del elegido en azul y las demás en gris", () => {
    const o = candidateOverlay({ ...base, rejected: [], selected: 1 });
    expect(o.layers).toHaveLength(2);
    expect(o.layers[0]).toMatchObject({ url: "/m/a.vtp", color: hexToRgb01(CANDIDATE_HEX), opacity: CANDIDATE_OTHER_OPACITY, id: "cand:a" });
    expect(o.layers[1]).toMatchObject({ url: "/m/b.vtp", color: hexToRgb01(CANDIDATE_SELECTED_HEX), opacity: 1 });
    expect(o.labels.map((l) => l.text)).toEqual(["1", "2"]);
    expect(o.labels[1].color).toBe(CANDIDATE_SELECTED_HEX);
    expect(o.labels[0].color).toBe(CANDIDATE_HEX);
    expect(o.labels[0].pos).toEqual([0, 0, 0]);
  });

  it("el resalte del visor escala todas las opacidades", () => {
    const o = candidateOverlay({ ...base, rejected: [], selected: 0, resalte: 0.5 });
    expect(o.layers[0].opacity).toBe(0.5);
    expect(o.layers[1].opacity).toBeCloseTo(0.5 * CANDIDATE_OTHER_OPACITY);
  });

  it("los descartados van detrás, más tenues y con «D» delante", () => {
    const o = candidateOverlay({ ...base, selected: 0 });
    expect(o.layers).toHaveLength(3);
    expect(o.layers[2]).toMatchObject({ url: "/m/d1.vtp", color: hexToRgb01(CANDIDATE_REJECTED_HEX), opacity: CANDIDATE_REJECTED_OPACITY });
    expect(o.labels[2]).toMatchObject({ text: "D7", color: CANDIDATE_REJECTED_HEX });
  });

  it("un descartado elegido se pinta en azul y opaco", () => {
    const o = candidateOverlay({ ...base, selected: 2 });
    expect(o.layers[2]).toMatchObject({ color: hexToRgb01(CANDIDATE_SELECTED_HEX), opacity: 1 });
    expect(o.labels[2].color).toBe(CANDIDATE_SELECTED_HEX);
  });

  it("con el interruptor apagado los descartados no se dibujan, salvo el elegido", () => {
    const off = candidateOverlay({ ...base, selected: 0, showRejected: false });
    expect(off.layers).toHaveLength(2);
    const elegido = candidateOverlay({ ...base, selected: 2, showRejected: false });
    expect(elegido.layers).toHaveLength(3);
    expect(elegido.labels[2].text).toBe("D7");
  });

  it("un punto marcado a mano (sin malla ni puesto) solo lleva su «M»", () => {
    const manual = cand("m", 5, 0, { patch_kind: "manual", channels: [], rank: 0, dome_mesh_url: "" });
    const o = candidateOverlay({ ...base, candidates: [manual], rejected: [], selected: 0 });
    expect(o.layers).toEqual([]);
    expect(o.labels[0].text).toBe("M");
  });
});

describe("con la IA", () => {
  const sitio = (id: string, x: number, extra: Partial<IaCandidato> = {}): IaCandidato => ({
    id, center_mm: { x, y: 0, z: 0 }, volumen_mm3: 300, confianza: 0.99, mesh_url: `/m/${id}.vtp`,
    en_vaso: true, coincide_con: null, distancia_mm: null, ...extra,
  });
  const ia = [sitio("ia-001", 20.5, { coincide_con: "b", distancia_mm: 0.5 }), sitio("ia-002", 60), sitio("ia-003", 80)];

  it("sin IA (o sin sitios) es idéntico a hoy", () => {
    const hoy = candidateOverlay({ ...base, selected: 0 });
    expect(candidateOverlay({ ...base, selected: 0, ia: [] })).toEqual(hoy);
    expect(hoy).toEqual({
      layers: [
        { url: "/m/a.vtp", color: hexToRgb01(CANDIDATE_SELECTED_HEX), opacity: 1, id: "cand:a" },
        { url: "/m/b.vtp", color: hexToRgb01(CANDIDATE_HEX), opacity: CANDIDATE_OTHER_OPACITY, id: "cand:b" },
        { url: "/m/d1.vtp", color: hexToRgb01(CANDIDATE_REJECTED_HEX), opacity: CANDIDATE_REJECTED_OPACITY, id: "cand:d1" },
      ],
      labels: [
        { pos: [0, 0, 0], text: "1", color: CANDIDATE_SELECTED_HEX },
        { pos: [20, 0, 0], text: "2", color: CANDIDATE_HEX },
        { pos: [40, 0, 0], text: "D7", color: CANDIDATE_REJECTED_HEX },
      ],
    });
  });

  it("los sitios que solo ve la IA van en violeta, con su malla y su rótulo, detrás de los geométricos", () => {
    const o = candidateOverlay({ ...base, selected: 0, ia });
    expect(o.layers.map((l) => l.id)).toEqual(["cand:a", "cand:b", "cand:d1", "ia:ia-002", "ia:ia-003"]);
    expect(o.layers[3]).toMatchObject({ url: "/m/ia-002.vtp", color: hexToRgb01(IA_HEX), opacity: CANDIDATE_OTHER_OPACITY });
    expect(o.labels.map((l) => l.text)).toEqual(["1", "2", "D7", "IA 1", "IA 2"]);
    expect(o.labels[3]).toEqual({ pos: [60, 0, 0], text: "IA 1", color: IA_HEX });
  });

  it("el geométrico que la IA también señala va en verde, y su zona de IA no se pinta aparte", () => {
    const o = candidateOverlay({ ...base, selected: 0, ia });
    expect(o.layers[1]).toMatchObject({ id: "cand:b", color: hexToRgb01(COINCIDE_HEX), opacity: CANDIDATE_OTHER_OPACITY });
    expect(o.labels[1].color).toBe(COINCIDE_HEX);
    expect(o.layers.some((l) => l.id === "ia:ia-001")).toBe(false);
  });

  it("el elegido sigue en azul aunque coincida", () => {
    const o = candidateOverlay({ ...base, selected: 1, ia });
    expect(o.layers[1]).toMatchObject({ color: hexToRgb01(CANDIDATE_SELECTED_HEX), opacity: 1 });
    expect(o.labels[1].color).toBe(CANDIDATE_SELECTED_HEX);
  });

  it("un sitio sin vaso (sin malla) solo lleva su rótulo, y el ya marcado a mano ni eso: lleva la «M»", () => {
    const sinMalla = candidateOverlay({ ...base, selected: 0, ia: [sitio("ia-001", 60, { mesh_url: "", en_vaso: false })] });
    expect(sinMalla.layers).toHaveLength(3);
    expect(sinMalla.labels[3].text).toBe("IA 1");
    const manual = cand("m", 60, 0, { patch_kind: "manual", channels: ["manual"], rank: 0, dome_mesh_url: "" });
    const marcado = candidateOverlay({ ...base, candidates: [...aceptados, manual], rejected: [], selected: 0, ia: [sitio("ia-001", 60)] });
    expect(marcado.layers.some((l) => l.id === "ia:ia-001")).toBe(true);
    expect(marcado.labels.map((l) => l.text)).toEqual(["1", "2", "M"]);
  });

  it("fuera de Detección tampoco dibuja nada", () => {
    expect(candidateOverlay({ ...base, selected: 0, step: "morpho", ia })).toEqual({ layers: [], labels: [] });
  });

  it("que la IA llegue o se vaya no rehace la escena: solo se ponen o quitan sus zonas", () => {
    const sin = candidateOverlay({ ...base, selected: 0 }).layers;
    const con = candidateOverlay({ ...base, selected: 0, ia }).layers;
    expect(sceneKey(con)).toBe(sceneKey(sin));
    expect(geometryKey(con)).not.toBe(geometryKey(sin));
  });

  it("el violeta y el verde son los de --ia y --success del tema oscuro, que es el del visor", () => {
    const css = readFileSync(resolve(__dirname, "../styles/tokens/colors.css"), "utf8");
    const valor = (n: string) => css.match(new RegExp(`${n}:\\s*(#[0-9A-Fa-f]{6})`))?.[1].toLowerCase();
    expect(IA_HEX).toBe("#B794F6");
    expect(valor("--ia")).toBe(IA_HEX.toLowerCase());
    expect(valor("--success")).toBe(COINCIDE_HEX.toLowerCase());
  });
});

describe("nearestCandidate", () => {
  const todos = [...aceptados, ...descartados];

  it("elige el candidato cuyo saco contiene el punto pulsado", () => {
    // Radio del saco de «b» = 2 mm; el punto está a 1,5 mm de su centro.
    expect(nearestCandidate([21.5, 0, 0], todos, true)).toBe(1);
  });

  it("acepta un margen alrededor del saco", () => {
    // «d1» mide 3 mm (radio 1,5); un clic a 2,4 mm del centro aún lo elige.
    expect(nearestCandidate([42.4, 0, 0], todos, true)).toBe(2);
  });

  it("lejos de todos no elige nada", () => {
    expect(nearestCandidate([10, 0, 0], todos, true)).toBeNull();
  });

  it("con los descartados ocultos no se pueden elegir desde el 3D", () => {
    expect(nearestCandidate([40, 0, 0], todos, false, aceptados.length)).toBeNull();
    expect(nearestCandidate([0, 0, 0], todos, false, aceptados.length)).toBe(0);
  });
});
