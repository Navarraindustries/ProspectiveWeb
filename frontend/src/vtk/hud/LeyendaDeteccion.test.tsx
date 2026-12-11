import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CANDIDATE_HEX, COINCIDE_HEX, IA_HEX } from "../candidateOverlay";
import { LeyendaDeteccion } from "./LeyendaDeteccion";

describe("LeyendaDeteccion", () => {
  it("dice qué color es de quién, con los mismos colores que la escena", () => {
    render(<LeyendaDeteccion />);
    const filas = [...screen.getByTestId("leyenda-deteccion").children];
    expect(filas.map((f) => f.textContent)).toEqual(["IA", "Geometría", "Coinciden"]);
    // jsdom normaliza el hex a rgb(): se compara con lo que él mismo escribe.
    const muestra = document.createElement("i");
    const normal = (hex: string) => { muestra.style.background = hex; return muestra.style.background; };
    expect(filas.map((f) => (f.querySelector("[aria-hidden]") as HTMLElement).style.background))
      .toEqual([IA_HEX, CANDIDATE_HEX, COINCIDE_HEX].map(normal));
  });
});
