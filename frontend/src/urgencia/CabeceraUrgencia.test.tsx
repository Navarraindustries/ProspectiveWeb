/* Cabecera de la urgencia: quién, cuándo se abrió y el tiempo que lleva abierta. */
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { diaYHora } from "../lib/fecha";
import { CabeceraUrgencia, transcurrido } from "./CabeceraUrgencia";

afterEach(() => vi.useRealTimers());

describe("transcurrido", () => {
  it("mm:ss por debajo de la hora", () => {
    expect(transcurrido(0)).toBe("00:00");
    expect(transcurrido(161_000)).toBe("02:41");
  });
  it("h:mm:ss pasada la hora", () => {
    expect(transcurrido(3_725_000)).toBe("1:02:05");
  });
  it("días y horas pasado el día (urgencia reabierta)", () => {
    expect(transcurrido((2 * 24 + 3) * 3_600_000 + 59_000)).toBe("2 d 3 h");
  });
  it("una hora de apertura en el futuro (reloj desajustado) no da negativos", () => {
    expect(transcurrido(-5_000)).toBe("00:00");
  });
});

describe("CabeceraUrgencia", () => {
  const abierta = "2026-11-30T23:48:00.000Z";
  it("sin paciente: «Paciente sin identificar», la hora de apertura y el reloj que avanza", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.parse(abierta) + 161_000));
    render(<CabeceraUrgencia nombre={null} abiertaEn={abierta} />);
    expect(screen.getByRole("heading", { level: 1, name: "Urgencia" })).toBeTruthy();
    const texto = () => screen.getByTestId("cabecera-urgencia").textContent ?? "";
    expect(texto()).toContain("Paciente sin identificar");
    expect(texto()).toContain(`abierta ${diaYHora(abierta)}`);
    const reloj = screen.getByText("02:41");
    expect(reloj).toHaveStyle({ fontFamily: "var(--font-mono)" });
    expect(texto()).toContain("02:41 transcurridos");
    act(() => { vi.advanceTimersByTime(3_000); });
    expect(screen.getByText("02:44")).toBeTruthy();
  });
  it("con paciente, su nombre", () => {
    render(<CabeceraUrgencia nombre="Ana Prueba" abiertaEn={abierta} />);
    expect(screen.getByTestId("cabecera-urgencia").textContent).toContain("Ana Prueba");
    expect(screen.getByTestId("cabecera-urgencia").textContent).not.toContain("sin identificar");
  });
  it("sin hora de apertura no inventa ni hora ni reloj", () => {
    render(<CabeceraUrgencia nombre={null} abiertaEn={null} />);
    const texto = screen.getByTestId("cabecera-urgencia").textContent ?? "";
    expect(texto).not.toContain("abierta");
    expect(texto).not.toContain("transcurridos");
  });
  it("lleva la referencia del informe corto, pequeña y en mono", () => {
    render(<CabeceraUrgencia nombre={null} abiertaEn={abierta} referencia="ab12cd34" />);
    const ref = screen.getByText("ref ab12cd34");
    expect(ref).toHaveStyle({ fontFamily: "var(--font-mono)" });
    expect(ref.closest("[data-testid='cabecera-urgencia']")).toBeTruthy();
  });
  it("sin referencia no pinta «ref»", () => {
    render(<CabeceraUrgencia nombre={null} abiertaEn={abierta} />);
    expect(screen.getByTestId("cabecera-urgencia").textContent).not.toContain("ref ");
  });
  it("una hora del servidor sin zona se lee como UTC (la misma cadena que la lista)", () => {
    render(<CabeceraUrgencia nombre={null} abiertaEn="2026-11-30T23:48:00" />);
    expect(screen.getByTestId("cabecera-urgencia").textContent).toContain(`abierta ${diaYHora("2026-11-30T23:48:00")}`);
  });
});
