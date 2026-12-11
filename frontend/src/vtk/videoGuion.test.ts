import { describe, expect, it } from "vitest";
import { ETIQUETA_CUELLO, ETIQUETA_DIAMETRO } from "./presentation";
import { DURACION_MS, MAX_CLIPS, TOPE_MS, agruparNombres, guionDelVideo, partirNombreClip, type CasoVideo, type DispositivoVideo } from "./videoGuion";

const dispo = (o: Partial<DispositivoVideo> = {}): DispositivoVideo => ({
  tipo: "clip", label: "Clip NAVARRO T3 30° 10 mm", enPlan: true, idsCapas: ["c1"], duracionMs: 4000,
  atraviesaVaso: false, ilustrativo: false, ...o,
});
const OD = { etiqueta: ETIQUETA_DIAMETRO, valor: "5,2", unidad: "mm" };
const CUELLO = { etiqueta: ETIQUETA_CUELLO, valor: "3,1", unidad: "mm" };
const base = (o: Partial<CasoVideo> = {}): CasoVideo => ({
  lesion: { sitio: "Aneurisma · arteria basilar", cifras: [OD, CUELLO] },
  hayAbordaje: true, cuelloMedido: true, estrategia: "stent_cl", dispositivos: [], ...o,
});

describe("guionDelVideo", () => {
  it("caso mínimo: árbol y resumen", () => {
    const g = guionDelVideo(base({ lesion: null, hayAbordaje: false, estrategia: null }));
    expect(g.map((e) => e.id)).toEqual(["arbol", "resumen"]);
    expect(g[1].rotulo.lineas).toContain("Sin dispositivo en el plan");
  });

  it("Case 3: stent y clip", () => {
    const c = base({ dispositivos: [dispo({ tipo: "clip", enPlan: false }), dispo({ tipo: "stent", label: "Stent 4,25 × 18,4 mm", enPlan: true })] });
    const g = guionDelVideo(c);
    expect(g.map((e) => e.id)).toEqual(["arbol", "lesion", "abordaje", "colocacion", "colocacion", "resumen"]);
    expect(c.dispositivos[g[3].dispositivo!].label).toBe("Stent 4,25 × 18,4 mm");
    expect(c.dispositivos[g[4].dispositivo!].tipo).toBe("clip");
    expect(g[3].rotulo.titulo).toBe("Stent 4,25 × 18,4 mm");
    expect(g[4].rotulo.ceja).toBe("ALTERNATIVA EVALUADA");
    expect(g[3].duracionMs).toBe(4000 + DURACION_MS.quieto);
  });

  it("primero el plan", () => {
    const c = base({ estrategia: "clips", dispositivos: [dispo({ tipo: "stent", label: "S", enPlan: false }), dispo({ tipo: "clip", label: "C", enPlan: true })] });
    const g = guionDelVideo(c).filter((e) => e.id === "colocacion");
    expect(g.map((e) => e.rotulo.titulo)).toEqual(["C", "S"]);
  });

  it("sin estrategia todos dicen EVALUADO", () => {
    const c = base({ estrategia: null, dispositivos: [dispo({ enPlan: null }), dispo({ tipo: "stent", enPlan: null })] });
    const g = guionDelVideo(c).filter((e) => e.id === "colocacion");
    expect(g.map((e) => e.rotulo.ceja)).toEqual(["EVALUADO", "EVALUADO"]);
  });

  it("ILUSTRATIVO solo en coils y WEB", () => {
    const c = base({ dispositivos: [
      dispo({ tipo: "clip" }), dispo({ tipo: "stent" }),
      dispo({ tipo: "coils", ilustrativo: true }), dispo({ tipo: "web", ilustrativo: true }),
    ] });
    const col = guionDelVideo(c).filter((e) => e.id === "colocacion").map((e) => e.rotulo.esquina);
    expect(col).toEqual([undefined, undefined, "ILUSTRATIVO", "ILUSTRATIVO"]);
  });

  it("clip que atraviesa un vaso", () => {
    const g = guionDelVideo(base({ dispositivos: [dispo({ atraviesaVaso: true })] }));
    expect(g.find((e) => e.id === "colocacion")!.rotulo.aviso).toEqual({ texto: "Atraviesa un vaso", tono: "rojo" });
  });

  it("cuello sin medir", () => {
    const c = base({ cuelloMedido: false, dispositivos: [dispo({ tipo: "web", label: "WEB SL 7 × 4 mm", sinColocar: true })] });
    const g = guionDelVideo(c);
    expect(g.find((e) => e.id === "lesion")!.rotulo.cifras).toEqual([OD]);
    const r = g.find((e) => e.id === "resumen")!.rotulo;
    expect(JSON.stringify(r)).not.toContain(ETIQUETA_CUELLO);
    expect(r.lineas).toContain("· WEB SL 7 × 4 mm (sin plano del cuello)");
    expect(g.some((e) => e.id === "colocacion")).toBe(false);
  });

  it("un clip sin colocar no tiene escena y va en el resumen sin la coletilla del WEB", () => {
    const g = guionDelVideo(base({ dispositivos: [dispo({ tipo: "clip", label: "Clip T3", sinColocar: true })] }));
    expect(g.some((e) => e.id === "colocacion")).toBe(false);
    expect(g.at(-1)!.rotulo.lineas).toContain("· Clip T3");
  });

  // Revisión final (menor 8): con muchos coils el resumen no cabe; los iguales van juntos.
  it("agrupa los nombres iguales", () => {
    expect(agruparNombres(["Coil A", "Coil A", "Coil B", "Coil A"])).toBe("Coil A ×3 + Coil B");
    expect(agruparNombres(["Coil A"])).toBe("Coil A");
  });

  it("el resumen agrupa los dispositivos iguales", () => {
    const c = base({ estrategia: "clips", dispositivos: [
      dispo({ label: "Clip T3" }), dispo({ label: "Clip T3" }), dispo({ label: "Clip T5" }),
    ] });
    expect(guionDelVideo(c).at(-1)!.rotulo.lineas).toEqual(["Estrategia: Clips", "En el plan", "· Clip T3 ×2", "· Clip T5"]);
  });

  // Revisión final (menor 11): la coletilla dice por qué no se coloca.
  it("un WEB sin colocar lleva su motivo si se da", () => {
    const c = base({ dispositivos: [dispo({ tipo: "web", label: "WEB SL 7 × 4 mm", sinColocar: true, nota: "no se pudo leer el WEB elegido" })] });
    const l = guionDelVideo(c).at(-1)!.rotulo.lineas!;
    expect(l).toContain("· WEB SL 7 × 4 mm (no se pudo leer el WEB elegido)");
    expect(l.join()).not.toContain("sin plano del cuello");
  });

  it("el resumen separa plan y alternativas", () => {
    const c = base({ dispositivos: [dispo({ tipo: "clip", label: "A", enPlan: false }), dispo({ tipo: "stent", label: "B", enPlan: true })] });
    const l = guionDelVideo(c).at(-1)!.rotulo.lineas!;
    expect(l).toEqual(["Estrategia: Stent sobre la línea central", "En el plan", "· B", "Alternativas evaluadas", "· A"]);
  });

  it("más de 4 clips: solo los 4 primeros", () => {
    const c = base({ dispositivos: Array.from({ length: 6 }, (_, i) => dispo({ label: `C${i}` })) });
    const g = guionDelVideo(c).filter((e) => e.id === "colocacion");
    expect(g).toHaveLength(MAX_CLIPS);
    expect(g.map((e) => e.rotulo.titulo)).toEqual(["C0", "C1", "C2", "C3"]);
  });

  it("tiempos encadenados y tope", () => {
    const c = base({ dispositivos: Array.from({ length: 4 }, () => dispo({ duracionMs: 14000 })) });
    const g = guionDelVideo(c);
    for (let i = 1; i < g.length; i++) expect(g[i].inicioMs).toBe(g[i - 1].inicioMs + g[i - 1].duracionMs + DURACION_MS.vuelo);
    const fin = g.at(-1)!.inicioMs + g.at(-1)!.duracionMs;
    expect(fin).toBeLessThanOrEqual(TOPE_MS);
    expect(g.filter((e) => e.id === "colocacion").every((e) => e.duracionMs === 15000)).toBe(true);
    expect(g[0].duracionMs).toBeLessThan(DURACION_MS.arbol);
  });

  it("si las colocaciones solas pasan del tope, no se acortan (el total puede pasarse)", () => {
    const c = base({ dispositivos: Array.from({ length: 4 }, () => dispo({ duracionMs: 20000 })) });
    const g = guionDelVideo(c);
    expect(g.filter((e) => e.id === "colocacion").every((e) => e.duracionMs === 21000)).toBe(true);
    expect(g.filter((e) => ["arbol", "lesion", "abordaje"].includes(e.id)).every((e) => e.duracionMs === 1000)).toBe(true);
    expect(g.at(-1)!.inicioMs + g.at(-1)!.duracionMs).toBeGreaterThan(TOPE_MS);
  });

  it("ventana estrecha: con un giro en su mínimo el total sigue dentro del tope", () => {
    const c = base({ dispositivos: Array.from({ length: 4 }, () => dispo({ duracionMs: 14125 })) });
    const g = guionDelVideo(c);
    expect(g.at(-1)!.inicioMs + g.at(-1)!.duracionMs).toBeLessThanOrEqual(TOPE_MS);
    expect(g.filter((e) => e.id === "colocacion").every((e) => e.duracionMs === 15125)).toBe(true);
  });

  it("sin pasarse del tope no se toca nada", () => {
    const g = guionDelVideo(base({ dispositivos: [dispo()] }));
    expect(g[0].duracionMs).toBe(DURACION_MS.arbol);
    expect(g[1].duracionMs).toBe(DURACION_MS.lesion);
  });

  it("ningún rótulo lleva datos del paciente", () => {
    const c = { ...base({ dispositivos: [dispo()] }), paciente: "Juan Pérez", caseLabel: "HC-123" } as any;
    c.lesion.nombre = "Juan Pérez";
    const txt = JSON.stringify(guionDelVideo(c));
    expect(txt).not.toContain("Juan");
    expect(txt).not.toContain("HC-123");
    expect(txt).toContain("Aneurisma · arteria basilar");
  });

  it("el resumen lleva la cautela", () => {
    expect(guionDelVideo(base()).at(-1)!.rotulo.pie).toBe("Distancias estimadas sobre imagen previa a la cirugía");
  });

  it("lesión sin sitio se titula Lesión", () => {
    const g = guionDelVideo(base({ lesion: { sitio: null, cifras: [OD] } }));
    expect(g[1].rotulo.titulo).toBe("Lesión");
  });
});

// Modo neutro (vídeo Navarro): el resumen y la colocación no hablan de estrategia ni de alternativas.
describe("guionDelVideo neutro", () => {
  it("neutro: estrategia stent con un clip colocado", () => {
    const c = base({ estrategia: "stent", dispositivos: [dispo({ tipo: "clip", label: "Clip T3", enPlan: false })] });
    const g = guionDelVideo(c, { neutro: true });
    const resumen = g.at(-1)!.rotulo;
    expect(resumen.ficha).toEqual({ ceja: "CLIP COLOCADO", clips: [{ modelo: "Clip T3" }] });
    expect(resumen.lineas).toBeUndefined();
    expect(JSON.stringify(resumen.ficha)).not.toMatch(/Estrategia|plan|Alternativa|Stent/i);
    expect(g.find((e) => e.id === "colocacion")!.rotulo.ceja).toBe("VÍDEO DEL CASO");
  });

  it("neutro: dos clips iguales", () => {
    const c = base({ dispositivos: [dispo({ label: "Clip T3" }), dispo({ label: "Clip T3" })] });
    const ficha = guionDelVideo(c, { neutro: true }).at(-1)!.rotulo.ficha!;
    expect(ficha.ceja).toBe("CLIPS COLOCADOS");
    expect(ficha.clips).toHaveLength(2);
  });

  it("neutro: la ficha de un clip sale del nombre partido", () => {
    const c = base({ dispositivos: [dispo({ label: "NAVARRO™ T3 Angulado 30° 10,0 mm" })] });
    const r = guionDelVideo(c, { neutro: true }).at(-1)!.rotulo;
    expect(r.ficha).toEqual({ ceja: "CLIP COLOCADO", clips: [{ modelo: "NAVARRO™ T3", forma: "Angulado 30°", medidaMm: 10 }] });
    expect(r.lineas).toBeUndefined();
  });

  it("neutro: los campos del dispositivo mandan sobre el nombre", () => {
    const c = base({ dispositivos: [dispo({ label: "NAVARRO™ T3 Angulado 30° 10,0 mm", forma: "Curvo", medidaMm: 8 })] });
    expect(guionDelVideo(c, { neutro: true }).at(-1)!.rotulo.ficha!.clips[0]).toEqual({ modelo: "NAVARRO™ T3", forma: "Curvo", medidaMm: 8 });
  });

  it("neutro sin clips: las líneas de hoy, sin ficha vacía", () => {
    const r = guionDelVideo(base(), { neutro: true }).at(-1)!.rotulo;
    expect(r.ficha).toBeUndefined();
    expect(r.lineas).toEqual(["Clips colocados"]);
  });

  it("sin neutro no hay ficha y las líneas salen como siempre", () => {
    const r = guionDelVideo(base({ dispositivos: [dispo({ label: "Clip T3" })] })).at(-1)!.rotulo;
    expect(r.ficha).toBeUndefined();
    expect(r.lineas).toContain("· Clip T3");
  });

  it("neutro: orden de entrada", () => {
    const c = base({ dispositivos: [dispo({ label: "A", enPlan: false }), dispo({ label: "B", enPlan: true })] });
    const t = (o?: { neutro?: boolean }) => guionDelVideo(c, o).filter((e) => e.id === "colocacion").map((e) => e.rotulo.titulo);
    expect(t({ neutro: true })).toEqual(["A", "B"]);
    expect(t()).toEqual(["B", "A"]);
  });
});

describe("partirNombreClip", () => {
  it("modelo, forma y medida", () => {
    expect(partirNombreClip("NAVARRO™ T3 Angulado 30° 10,0 mm")).toEqual({ modelo: "NAVARRO™ T3", forma: "Angulado 30°", medidaMm: 10 });
  });
  it("sin forma", () => {
    expect(partirNombreClip("NAVARRO™ T1 Recto 7 mm")).toEqual({ modelo: "NAVARRO™ T1", forma: "Recto", medidaMm: 7 });
    expect(partirNombreClip("NAVARRO™ T1 7 mm")).toEqual({ modelo: "NAVARRO™ T1", medidaMm: 7 });
  });
  it("punto decimal", () => {
    expect(partirNombreClip("X Y Curvo 12.5 mm")).toEqual({ modelo: "X Y", forma: "Curvo", medidaMm: 12.5 });
  });
  it("sin espacio antes de mm, con espacios de más y con modelo de una palabra", () => {
    expect(partirNombreClip("NAVARRO™ T3 Recto 10,0mm")).toEqual({ modelo: "NAVARRO™ T3", forma: "Recto", medidaMm: 10 });
    expect(partirNombreClip("  NAVARRO™   T3   Angulado  30°   10,0  mm ")).toEqual({ modelo: "NAVARRO™ T3", forma: "Angulado 30°", medidaMm: 10 });
    expect(partirNombreClip("Clip 8 mm")).toEqual({ modelo: "Clip", medidaMm: 8 });
  });
  it("sin medida, todo el nombre es el modelo", () => {
    expect(partirNombreClip("Clip raro")).toEqual({ modelo: "Clip raro" });
  });
});
