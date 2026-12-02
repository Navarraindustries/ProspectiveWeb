/* Metric en tarjeta: la misma cifra, margen y unidad que la fila, con la
   cifra grande; y la medida que falta dice por qué y cómo conseguirla. */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Metric } from "./Metric";

describe("Metric", () => {
  it("la fila de siempre no cambia", () => {
    const { container } = render(<Metric label="Ø máx" value="7,2" unit=" mm" margin="0,5" />);
    expect(container.textContent).toBe("Ø máx7,2 ± 0,5 mm");
    expect(container.querySelector("[data-tarjeta]")).toBeNull();
  });
  it("en tarjeta: rótulo, cifra, margen y unidad", () => {
    const { container } = render(<Metric tarjeta label="Ø máx" value="7,2" unit=" mm" margin="0,5" />);
    const tarjeta = container.querySelector("[data-tarjeta]") as HTMLElement;
    expect(tarjeta).toBeTruthy();
    expect(tarjeta.textContent).toBe("Ø máx7,2 ± 0,5 mm");
    expect(screen.getByText("7,2").style.fontFamily).toBe("var(--font-mono)");
  });
  it("en tarjeta, en una columna estrecha solo la cifra no se parte: «± margen unidad» puede bajar de línea", () => {
    const { container } = render(<Metric tarjeta label="Ø máx" value="7,2" unit=" mm" margin="0,5" />);
    const cifra = screen.getByText("7,2");
    expect(cifra.style.whiteSpace).toBe("nowrap");
    // La línea que lleva cifra y margen sí puede partirse…
    expect((cifra.parentElement as HTMLElement).style.whiteSpace).not.toBe("nowrap");
    // …y lo que baja va junto: el margen con su unidad, sin la cifra.
    const resto = (container.querySelector("[data-margen]") as HTMLElement).parentElement as HTMLElement;
    expect(resto.textContent).toBe("± 0,5 mm");
    expect(resto.style.whiteSpace).toBe("nowrap");
    expect(resto.contains(cifra)).toBe(false);
  });
  it("en tarjeta sin dato: el motivo en tono de aviso y la nota debajo, sin margen", () => {
    const { container } = render(
      <Metric tarjeta sinDato label="Cuello" value="No medido" nota="Márcalo en el flujo completo" margin="0,5" />);
    const motivo = screen.getByText("No medido");
    expect(motivo.style.color).toBe("var(--warning)");
    expect(screen.getByText("Márcalo en el flujo completo")).toBeTruthy();
    expect(container.textContent).not.toContain("±");
  });
});
