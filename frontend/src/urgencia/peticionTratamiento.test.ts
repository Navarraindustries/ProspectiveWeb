import { describe, expect, it } from "vitest";
import { peticionTratamiento } from "./peticionTratamiento";

describe("peticionTratamiento", () => {
  it("no roto: WFNS y Fisher van a null aunque vengan rellenos", () => {
    const p = peticionTratamiento("s1", { roto: false, wfns: 3, fisher: 2, edad: 50 }, "Desconocida / No especificada");
    expect(p).toMatchObject({ session_id: "s1", is_ruptured: false, wfns_grade: null, fisher_grade: null, patient_age: 50 });
  });
  it("roto: conserva WFNS y Fisher", () => {
    const p = peticionTratamiento("s1", { roto: true, wfns: 3, fisher: 2, edad: null }, "Desconocida / No especificada");
    expect(p).toMatchObject({ is_ruptured: true, wfns_grade: 3, fisher_grade: 2, patient_age: null });
  });
  it("conserva comorbilidades e ictus previo de una evaluación anterior", () => {
    const p = peticionTratamiento("s1", { roto: true, wfns: null, fisher: null, edad: 1 },
      "Desconocida / No especificada", { has_comorbidities: true, prior_stroke: 2 });
    expect(p).toMatchObject({ has_comorbidities: true, prior_stroke: 2 });
  });
});
