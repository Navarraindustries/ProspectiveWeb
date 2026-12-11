import { describe, expect, it } from "vitest";
import type { ClipCandidateOut, ClipPlanResult, ClStentResult, FdOption, WebOption, WebSizingResult } from "../api/types";
import type { Candidato } from "./compararCandidatos";
import { filasDe } from "./compararTabla";

const clipC = (over: Partial<ClipCandidateOut> = {}): Candidato => ({
  tipo: "clip",
  colocado: null,
  clip: {
    clip_id: "x", clip_name: "Clip X", blade_length_mm: 9, blade_drop_mm: 2.5, safety_margin_mm: 1.2,
    closing_force_min_g: 90, closing_force_max_g: 110, force_provisional: false,
    criteria: [{ key: "k", label: "Hoja", verdict: "warn", detail: "justa" }],
    fit: { collision: false, n_contacts: 0, span_mm: 5, neck_coverage_pct: 80, clean_rolls: 3, n_rolls: 4, note: "" },
    ...over,
  } as ClipCandidateOut,
});
const fdC = (over: Partial<FdOption> = {}): Candidato => ({
  tipo: "fd",
  opcion: {
    device_id: "d", name: "FD", diameter_mm: 4, length_mm: 20, fits: true, reason: "", narrow_end_note: "",
    neck_coverage_pct: 30, neck_porosity_pct: 70, neck_pore_density: 12, deployed_length_mm: 21, elongation_pct: 5,
    ...over,
  } as FdOption,
});
const webC = (over: Partial<WebOption> = {}): Candidato => ({
  tipo: "web",
  opcion: { shape: "SL", width_mm: 7, height_mm: 4, added_mm: 1, target_height_mm: 3, dav: 1.25, label: "WEB SL 7 × 4 mm", note: "", ...over } as WebOption,
});
const fila = (fs: ReturnType<typeof filasDe>, clave: string) => fs.find((f) => f.clave === clave)!;
const previa = {
  nominal_diameter_mm: 4, length_mm: 20,
  apposition: { gap_area_pct: 12.5, max_gap_mm: 0.8, proximal_gap_mm: 0.1, distal_gap_mm: 0.2 },
  coverage: { neck_coverage_pct: 33 },
} as unknown as ClStentResult;

describe("clips", () => {
  it("sin fit dice «sin comprobar» en las filas geométricas", () => {
    const fs = filasDe(clipC({ fit: null }), clipC());
    expect(fila(fs, "cubierto").a).toBe("sin comprobar");
    expect(fila(fs, "choque").a).toBe("sin comprobar");
    expect(fila(fs, "angulos").a).toBe("sin comprobar");
    expect(fila(fs, "hoja").a).toBe("9,0 mm");
    expect(fila(fs, "cubierto").b).toBe("80,0 %");
  });
  it("fit.collision: «Choque fuera del cuello» con veredicto fail", () => {
    const c = clipC();
    if (c.tipo === "clip" && c.clip?.fit) c.clip.fit.collision = true;
    const f = fila(filasDe(c, clipC()), "choque");
    expect(f.a).toBe("Choque fuera del cuello");
    expect(f.veredictoA).toBe("fail");
    expect(f.veredictoB).toBeUndefined();
    expect(f.difiere).toBe(true);
  });
  it("criterios con su veredicto y fuerza en banda", () => {
    const fs = filasDe(clipC(), clipC());
    expect(fila(fs, "criterio:k").veredictoA).toBe("warn");
    expect(fila(fs, "fuerza").a).toBe("90–110 g");
  });
});

describe("flow diverter", () => {
  it("filas de fd con aposición desde la previa", () => {
    const fs = filasDe(fdC(), fdC({ fits: false, reason: "corto" }), { previaA: previa });
    expect(fila(fs, "cabe").a).toBe("Sí");
    expect(fila(fs, "cabe").b).toBe("No: corto");
    expect(fila(fs, "medida").etiqueta).toBe("Ø × longitud");
    expect(fila(fs, "medida").a).toBe("4 × 20 mm");
    expect(fila(fs, "cobertura").a).toBe("30,0 %");
    expect(fila(fs, "porosidad").a).toBe("70,0 %");
    expect(fila(fs, "apos_area").a).toBe("12,5 %");
    expect(fila(fs, "apos_max").a).toBe("0,8 mm");
    expect(fila(fs, "apos_area").b).toBe("—");
  });
});

describe("WEB", () => {
  it("DAV, mm añadidos e indicación igual en las dos columnas", () => {
    const g = { within_indication: true } as WebSizingResult;
    const fs = filasDe(webC(), webC({ added_mm: 2, dav: 1.5, label: "WEB SL 8 × 4 mm" }), { webGlobal: g });
    expect(fila(fs, "dav").a).toBe("1,25");
    expect(fila(fs, "anadidos").b).toBe("2,0 mm");
    expect(fila(fs, "indicacion").a).toBe("Sí");
    expect(fila(fs, "indicacion").b).toBe("Sí");
    expect(fila(fs, "indicacion").difiere).toBe(false);
  });
});

describe("colocados de familias distintas", () => {
  it("cada columna con sus filas y la otra familia en «—»", () => {
    const plan = { neck_coverage_pct: 75, collision_detected: false } as ClipPlanResult;
    const a: Candidato = { tipo: "colocado", familia: "clips", label: "2 clips" };
    const b: Candidato = { tipo: "colocado", familia: "stent", label: "Stent", diameter_mm: 4, length_mm: 20, coverage_pct: 33, kindStent: "stent_cl" };
    const fs = filasDe(a, b, { planClips: plan });
    expect(fila(fs, "cubierto").a).toBe("75,0 %");
    expect(fila(fs, "cubierto").b).toBe("—");
    expect(fila(fs, "medida").a).toBe("—");
    expect(fila(fs, "medida").b).toBe("4 × 20 mm");
    expect(fila(fs, "ajuste").b).toBe("0,33");
    expect(fila(fs, "ajuste").etiqueta).toBe("Cobertura (stent/vaso)");
    expect(fila(fs, "cobertura").b).toBe("—");
    expect(fila(fs, "apos_area").b).toBe("—");
  });
});

describe("stent recto colocado", () => {
  it("rotula su cobertura como cuello cruzado, en %", () => {
    const a: Candidato = { tipo: "colocado", familia: "stent", label: "Stent", diameter_mm: 4, length_mm: 20, coverage_pct: 100, kindStent: "stent" };
    const fs = filasDe(a, a);
    expect(fila(fs, "cuello_cruzado").etiqueta).toBe("Cuello cruzado por el dispositivo");
    expect(fila(fs, "cuello_cruzado").a).toBe("100,0 %");
    expect(fs.some((f) => f.clave === "ajuste")).toBe(false);
    expect(fila(fs, "cobertura").a).toBe("—");
  });
});

describe("difiere", () => {
  it("A igual a B: ninguna fila difiere", () => {
    for (const c of [clipC(), fdC(), webC()]) {
      expect(filasDe(c, c).some((f) => f.difiere)).toBe(false);
    }
  });
  it("marca solo las celdas distintas", () => {
    const fs = filasDe(fdC(), fdC({ neck_coverage_pct: 40 }));
    expect(fs.filter((f) => f.difiere).map((f) => f.clave)).toEqual(["cobertura"]);
  });
});

describe("nada del paciente", () => {
  it("un campo ajeno no aparece en ningún texto", () => {
    const c = fdC({ patient_name: "Zutano Fulano" } as Partial<FdOption>);
    const fs = filasDe(c, c);
    expect(JSON.stringify(fs)).not.toContain("Zutano");
  });
});
