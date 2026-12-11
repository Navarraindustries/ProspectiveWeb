import { describe, expect, it } from "vitest";
import type { AneurysmCandidate, IaCandidato } from "../api/types";
import { CANDIDATE_HEX, COINCIDE_HEX, IA_HEX } from "./candidateOverlay";
import { hexToRgb01 } from "./planeColors";
import {
  BARRIDO_MS, VUELO_MS, cronologia, cuentaTexto, fotograma, fotogramaVisita, frenteEn, guionDeteccion, quienTexto,
} from "./secuenciaDeteccion";

const geo = (id: string, rank: number, z: number, extra: Partial<AneurysmCandidate> = {}): AneurysmCandidate => ({
  id, center_mm: { x: rank, y: 0, z }, max_diameter_mm: 5, confidence: 0.6, dome_mesh_url: `/m/${id}.vtp`,
  selected: false, channels: ["calibre"], patch_kind: "locator", rank, veto: null, ...extra,
});
const sitio = (id: string, z: number, coincide: string | null = null, mesh = `/m/${id}.vtp`): IaCandidato => ({
  id, center_mm: { x: 10, y: 20, z }, volumen_mm3: 1, confianza: 0.9, mesh_url: mesh, en_vaso: true,
  coincide_con: coincide, distancia_mm: null,
});
const G = [geo("cand-001", 1, 50), geo("cand-002", 2, 80), geo("cand-003", 3, 20)];
const IA = [sitio("ia-001", 80, "cand-002"), sitio("ia-002", 30)];
// La cabeza está en z = 100 y el barrido baja: el eje es −z y el frente va de −100 a 0.
const TRAMO = { desde: -100, hasta: 0, franja: 4 };
const crono = (g: ReturnType<typeof guionDeteccion>) => cronologia(g, TRAMO, g.sitios.map((s) => -s.p[2]));
const rgb = (hex: string) => hexToRgb01(hex);

describe("guionDeteccion", () => {
  it("con IA: coinciden, luego solo IA, luego solo geometría por su puesto", () => {
    const g = guionDeteccion(G, IA);
    expect(g.conIa).toBe(true);
    expect(g.sitios.map((s) => [s.tipo, s.capa, s.rotulo])).toEqual([
      ["ambos", "cand:cand-002", "2"], ["ia", "ia:ia-002", "IA 1"], ["geo", "cand:cand-001", "1"], ["geo", "cand:cand-003", "3"],
    ]);
    // Por dónde se elige cada uno: el puesto en la lista, o marcando el punto.
    expect(g.sitios.map((s) => s.indice)).toEqual([1, null, 0, 2]);
  });
  it("sin IA: los geométricos", () => {
    const g = guionDeteccion(G, []);
    expect(g.conIa).toBe(false);
    expect(g.sitios.map((s) => s.tipo)).toEqual(["geo", "geo", "geo"]);
  });
  it("un punto marcado a mano no lo señaló ningún detector: no sale", () => {
    const manual = geo("m", 0, 30, { channels: ["manual"], patch_kind: "manual", dome_mesh_url: "", center_mm: { x: 10, y: 20, z: 30 } });
    expect(guionDeteccion([...G, manual], IA).sitios.map((s) => s.clave)).not.toContain("cand:m");
  });
  it("sin malla de zona, sin capa; sin sitios, guion vacío", () => {
    expect(guionDeteccion([], [sitio("ia-001", 1, null, "")]).sitios[0].capa).toBeNull();
    expect(guionDeteccion([], []).sitios).toEqual([]);
  });
});

describe("textos", () => {
  it("la cuenta, con su singular", () => {
    expect(cuentaTexto(guionDeteccion(G, IA))).toBe("1 coincide · 2 solo geometría · 1 solo IA");
    expect(cuentaTexto(guionDeteccion(G.slice(0, 2), [sitio("a", 1, "cand-001"), sitio("b", 1, "cand-002")]))).toBe("2 coinciden · 0 solo geometría · 0 solo IA");
  });
  it("quién lo señala", () => {
    expect((["ambos", "geo", "ia"] as const).map(quienTexto)).toEqual(["IA y geometría coinciden", "Solo la geometría", "Solo la IA"]);
  });
});

describe("parte 1, el barrido", () => {
  const g = guionDeteccion(G, IA), c = crono(g);
  it("la franja va de la cabeza hacia abajo y sale por el otro lado", () => {
    expect(frenteEn(0, TRAMO)).toBe(-104);
    expect(frenteEn(BARRIDO_MS, TRAMO)).toBe(4);
    expect(frenteEn(BARRIDO_MS / 2, TRAMO)).toBeCloseTo(-50);
  });
  it("cada sitio de la IA se enciende en violeta cuando le llega la franja, con su onda; los demás no", () => {
    const antes = fotograma(g, c, c.enciende[0]! - 50)!.f.zonas[0];
    expect([antes.opacidad, antes.rotulo, antes.onda]).toEqual([0, 0, null]);
    const luego = fotograma(g, c, c.enciende[0]! + 500)!.f.zonas[0];
    expect([luego.opacidad, luego.rotulo, luego.color]).toEqual([1, 1, rgb(IA_HEX)]);
    expect(luego.onda).toBeGreaterThan(0);
    // z = 80 cae antes que z = 30.
    expect(c.enciende[0]!).toBeLessThan(c.enciende[1]!);
    expect(frenteEn(c.enciende[0]!, TRAMO)).toBeCloseTo(-80, 1);
    const fin = fotograma(g, c, BARRIDO_MS + 100)!;
    expect(fin.f.zonas[2].opacidad).toBe(0);
    expect(fin.f.frente).toBeNull();
    expect(fin.hud.titulo).toBe("La IA recorre la cabeza corte a corte");
  });
  it("un sitio fuera del árbol también se enciende", () => {
    const c2 = cronologia(g, TRAMO, [-500, 500, 0, 0]);
    expect(c2.enciende[0]).toBe(0);
    expect(c2.enciende[1]).toBe(BARRIDO_MS);
  });
  it("sin IA se encienden los geométricos en ámbar y no hay parte 2", () => {
    const s = guionDeteccion(G, []), cs = crono(s);
    const fin = fotograma(s, cs, BARRIDO_MS + 500)!;
    expect(fin.hud.titulo).toBe("Recorriendo el árbol vascular");
    expect(fin.f.zonas.map((z) => z.color)).toEqual(G.map(() => rgb(CANDIDATE_HEX)));
    expect(cs.fin).toBe(cs.finBarrido);
    expect(fotograma(s, cs, cs.fin)).toBeNull();
  });
});

describe("parte 2, dos miradas", () => {
  const g = guionDeteccion(G, IA), c = crono(g);
  it("entra la geometría en ámbar; lo que solo ve la IA sigue violeta", () => {
    const x = fotograma(g, c, c.verde - 1)!;
    expect(x.hud).toMatchObject({ fase: "dos", titulo: "El detector geométrico, por su cuenta", cuenta: null });
    expect(x.f.zonas.map((z) => z.color)).toEqual([rgb(CANDIDATE_HEX), rgb(IA_HEX), rgb(CANDIDATE_HEX), rgb(CANDIDATE_HEX)]);
    expect(x.f.zonas.every((z) => z.opacidad === 1)).toBe(true);
  });
  it("lo que coincide pasa a verde con su onda, y sale la cuenta", () => {
    const x = fotograma(g, c, c.verde + 500)!;
    expect(x.hud.titulo).toBe("Dos miradas, los mismos sitios");
    expect(x.f.zonas[0].color).toEqual(rgb(COINCIDE_HEX));
    expect(x.f.zonas[0].onda).toBeGreaterThan(0);
    expect(x.f.zonas[2].color).toEqual(rgb(CANDIDATE_HEX));
    expect(fotograma(g, c, c.fin - 1)!.hud.cuenta).toBe("1 coincide · 2 solo geometría · 1 solo IA");
  });
  it("si no coincide ninguna lo dice", () => {
    const n = guionDeteccion(G, [sitio("ia-001", 30)]), cn = crono(n);
    expect(fotograma(n, cn, cn.verde + 100)!.hud.titulo).toBe("Dos miradas distintas");
  });
  it("todo coincide: todo verde", () => {
    const t = guionDeteccion(G, G.map((x) => sitio(`i${x.id}`, x.center_mm.z, x.id))), ct = crono(t);
    expect(fotograma(t, ct, ct.fin - 1)!.f.zonas.map((z) => z.color)).toEqual(G.map(() => rgb(COINCIDE_HEX)));
  });
  it("dura unos cinco segundos, y con muchos candidatos no se eterniza", () => {
    expect(c.fin - c.finBarrido).toBeLessThan(6500);
    const muchos = Array.from({ length: 20 }, (_, i) => geo(`c${i}`, i + 1, i));
    const m = guionDeteccion(muchos, muchos.map((x) => sitio(`i${x.id}`, 1, x.id))), cm = crono(m);
    expect(cm.fin - cm.finBarrido).toBeLessThan(9000);
  });
  it("sin lista geométrica no hay con qué comparar", () => {
    const s = guionDeteccion([], IA), cs = crono(s);
    expect(cs.fin).toBe(cs.finBarrido);
  });
});

describe("parte 3, la visita", () => {
  const g = guionDeteccion(G, IA), c = crono(g);
  const desde = fotograma(g, c, c.fin - 1)!.f;
  it("el sitio se queda encendido en su color y lo demás se atenúa", () => {
    const x = fotogramaVisita(g, desde, 1, VUELO_MS);
    expect(x.zonas[1]).toMatchObject({ opacidad: 1, rotulo: 1, color: rgb(IA_HEX) });
    expect(x.zonas[0].opacidad).toBeLessThan(0.5);
    expect(x.zonas[0].rotulo).toBe(0);
    expect(x.arbol).toBeLessThan(1);
    expect(x.frente).toBeNull();
  });
  it("sale de lo que se estaba viendo, sin saltos", () => {
    const x = fotogramaVisita(g, desde, 1, 0);
    expect(x.zonas).toEqual(desde.zonas.map((z) => ({ ...z, onda: null })));
    expect(x.arbol).toBe(desde.arbol);
  });
  it("saltando a mitad del barrido, los sitios sin encender salen igual con su color", () => {
    const x = fotogramaVisita(g, fotograma(g, c, 0)!.f, 0, VUELO_MS);
    expect(x.zonas[0]).toMatchObject({ opacidad: 1, color: rgb(COINCIDE_HEX) });
  });
  it("al llegar, una onda; después, ninguna", () => {
    expect(fotogramaVisita(g, desde, 1, VUELO_MS + 400).zonas[1].onda).toBeGreaterThan(0);
    expect(fotogramaVisita(g, desde, 1, 60000).zonas[1].onda).toBeNull();
  });
});
