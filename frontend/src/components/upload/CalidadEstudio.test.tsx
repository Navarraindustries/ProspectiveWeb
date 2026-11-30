/* Semáforo de calidad del estudio en el paso de carga. */

import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CalidadEstudio, etiquetaCalidad } from "./CalidadEstudio";
import type { CalidadEstudio as Calidad } from "../../api/types";

const limitada: Calidad = {
  nivel: "limitado",
  resumen: "Cortes de 1,5 mm; píxel de 0,45 mm; cubre 120 mm.",
  equipo: "GE MEDICAL SYSTEMS LightSpeed VCT",
  grosor_corte_mm: 1.5,
  cobertura_mm: 120,
  motivos: [
    { nivel: "limitado", codigo: "grosor",
      texto: "Cortes de 1,5 mm: un aneurisma de 3 mm ocupa unos 2 cortes. Puede pasar inadvertido y su cuello medirse con error." },
  ],
  recomendacion: "Pide al centro la reconstrucción axial en cortes finos (0,6-0,75 mm, con solapamiento y filtro de tejido blando).",
};

describe("CalidadEstudio", () => {
  it("dice el nivel, el equipo, el motivo y qué pedir al centro", () => {
    render(<CalidadEstudio calidad={limitada} />);
    const caja = screen.getByRole("region", { name: "Calidad del estudio" });
    expect(within(caja).getByText("Limitada")).toBeTruthy();
    expect(within(caja).getByText(limitada.resumen)).toBeTruthy();
    expect(within(caja).getByText("Equipo: GE MEDICAL SYSTEMS LightSpeed VCT")).toBeTruthy();
    expect(within(caja).getByText(/ocupa unos 2 cortes/)).toBeTruthy();
    expect(within(caja).getByText("Para un estudio mejor:")).toBeTruthy();
    // Limitada no bloquea: se puede seguir, con el margen dicho.
    expect(within(caja).getByText(/Puedes seguir con este estudio/)).toBeTruthy();
  });

  it("buena: sin avisos ni recomendación; las notas van aparte", () => {
    render(<CalidadEstudio calidad={{
      nivel: "bueno", resumen: "Cortes de 0,6 mm; píxel de 0,4 mm; 1,5 T; cubre 95 mm.", equipo: "",
      motivos: [{ nivel: "bueno", codigo: "campo", texto: "Resonancia de 1,5 T: a 3 T se ven mejor los aneurismas de menos de 3 mm." }],
      recomendacion: null,
    }} />);
    expect(screen.getByText("Buena")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.getByText(/a 3 T se ven mejor/)).toBeTruthy();
    expect(screen.queryByText("Para un estudio mejor:")).toBeNull();
    expect(screen.queryByText(/Equipo:/)).toBeNull();
    expect(screen.queryByText(/Puedes seguir/)).toBeNull();
  });

  it("no apta: manda a elegir otra serie", () => {
    render(<CalidadEstudio calidad={{
      nivel: "no_apto", resumen: "", equipo: "",
      motivos: [{ nivel: "no_apto", codigo: "derivada", texto: "Imagen derivada (MIP o render de volumen), no los cortes originales." }],
    }} />);
    expect(screen.getByText("No apta para 3D")).toBeTruthy();
    expect(screen.getByText(/elígela en el desplegable/)).toBeTruthy();
  });

  it("la etiqueta corta del desplegable", () => {
    expect(etiquetaCalidad("aceptable")).toBe("Aceptable");
    expect(etiquetaCalidad("no_apto")).toBe("No apta para 3D");
  });
});
