/* La tarjeta de la recomendación: etiqueta, sitio y estado, motivos del
   servidor y el aviso de datos incompletos solo cuando faltan datos. */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RecomendacionUrgencia, textoDatosIncompletos } from "./RecomendacionUrgencia";

const T = { etiqueta: "Tratamiento endovascular", motivos: ["Motivo uno", "Motivo dos"], missing_inputs: [] as string[] };

describe("textoDatosIncompletos", () => {
  it("sin nada que falte no hay aviso", () => {
    expect(textoDatosIncompletos([])).toBeNull();
  });
  it("une lo que falta como se dice en castellano", () => {
    expect(textoDatosIncompletos(["localización"])).toBe("Con datos incompletos: falta localización.");
    expect(textoDatosIncompletos(["localización", "cuello", "relación domo-cuello"]))
      .toBe("Con datos incompletos: faltan localización, cuello y relación domo-cuello.");
    expect(textoDatosIncompletos(["diámetro máximo", "localización", "edad del paciente"]))
      .toBe("Con datos incompletos: faltan diámetro máximo, localización y edad del paciente.");
  });
});

describe("RecomendacionUrgencia", () => {
  it("la etiqueta destacada, el sitio con el estado y los motivos en lista", () => {
    render(<RecomendacionUrgencia t={T} sitio="AComA" roto />);
    const tarjeta = screen.getByRole("region", { name: "Recomendación" });
    expect(tarjeta.hasAttribute("data-glass")).toBe(true);
    expect(screen.getByText("Tratamiento endovascular")).toBeTruthy();
    expect(tarjeta.textContent).toContain("AComA · roto");
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Motivo uno", "Motivo dos"]);
  });
  it("no roto se dice «no roto»", () => {
    render(<RecomendacionUrgencia t={T} sitio="ACM" roto={false} />);
    expect(screen.getByRole("region", { name: "Recomendación" }).textContent).toContain("ACM · no roto");
  });
  it("el aviso de datos incompletos sale con missing_inputs", () => {
    render(<RecomendacionUrgencia t={{ ...T, missing_inputs: ["localización", "cuello", "relación domo-cuello"] }} sitio="AComA" roto />);
    expect(screen.getByText("Con datos incompletos: faltan localización, cuello y relación domo-cuello.")).toBeTruthy();
  });
  it("y no sale sin ellos", () => {
    const { container } = render(<RecomendacionUrgencia t={T} sitio="AComA" roto />);
    expect(container.textContent).not.toContain("datos incompletos");
  });
});
