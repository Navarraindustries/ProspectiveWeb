import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const planning = vi.hoisted(() => ({
  urgencia: true,
  sessionId: null as string | null,
  series: null as unknown,
  segmentation: null as unknown,
  treatmentInputs: null,
  setTreatmentInputs: vi.fn(),
}));
vi.mock("../store/planning", () => ({ usePlanning: () => planning }));

import { EtapaSubida } from "./EtapaSubida";
import { FormularioClinico, type DatosClinicos } from "./FormularioClinico";

const base = () => ({
  error: null as string | null, subida: null, onEmpezar: vi.fn(), onAbrirCompleta: vi.fn(), onContinuarEstudio: vi.fn(),
  datos: { roto: null, wfns: null, fisher: null, edad: null }, onDatos: vi.fn(),
});

beforeEach(() => {
  planning.urgencia = true;
  planning.sessionId = null; planning.series = null; planning.segmentation = null;
});

describe("EtapaSubida", () => {
  it("sin candidatos ofrece abrir en planificación completa, en Detección (hay malla)", () => {
    planning.sessionId = "s1"; planning.series = { series_id: "se" }; planning.segmentation = { mesh_url: "/m" };
    const p = base();
    render(<EtapaSubida {...p} paso="sin_candidatos" />);
    fireEvent.click(screen.getByRole("button", { name: "Abrir en planificación completa" }));
    expect(p.onAbrirCompleta).toHaveBeenCalledWith(2);
  });
  it("en cola lo dice", () => {
    render(<EtapaSubida {...base()} paso="en_cola" />);
    expect(screen.getByText(/En cola: otra segmentación en curso/)).toBeTruthy();
  });
  it("si falla la segmentación con la sesión creada: error, «Reintentar» y abrir en Segmentación, sin zona de subida", () => {
    planning.sessionId = "s1"; planning.series = { series_id: "se" };
    const p = { ...base(), error: "La segmentación ha fallado" };
    render(<EtapaSubida {...p} paso="error" />);
    expect(screen.getByRole("alert").textContent).toBe("La segmentación ha fallado");
    expect(screen.queryByText(/Arrastra aquí el estudio/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(p.onContinuarEstudio).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Abrir en planificación completa" }));
    expect(p.onAbrirCompleta).toHaveBeenCalledWith(1);
  });
  it("si falla la detección (ya hay malla), abrir en planificación completa va a Detección", () => {
    planning.sessionId = "s1"; planning.series = { series_id: "se" }; planning.segmentation = { mesh_url: "/m" };
    const p = { ...base(), error: "La detección ha fallado" };
    render(<EtapaSubida {...p} paso="error" />);
    fireEvent.click(screen.getByRole("button", { name: "Abrir en planificación completa" }));
    expect(p.onAbrirCompleta).toHaveBeenCalledWith(2);
  });
  it("si falla la subida (sin sesión), vuelve la zona de subida con el error y sin salida al flujo completo", () => {
    const p = { ...base(), error: "No se pudo subir" };
    render(<EtapaSubida {...p} paso="error" />);
    expect(screen.getByText(/Arrastra aquí el estudio/)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("No se pudo subir");
    expect(screen.queryByRole("button", { name: "Abrir en planificación completa" })).toBeNull();
  });
  it("una urgencia reabierta sin candidatos ofrece «Continuar con este estudio», sin volver a subir", () => {
    planning.sessionId = "s1"; planning.series = { series_id: "se" };
    const p = base();
    render(<EtapaSubida {...p} paso={null} />);
    expect(screen.queryByText(/Arrastra aquí el estudio/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continuar con este estudio" }));
    expect(p.onContinuarEstudio).toHaveBeenCalled();
    expect(p.onEmpezar).not.toHaveBeenCalled();
  });
  it("la sesión del store que no es una urgencia no se toma por estudio subido", () => {
    planning.urgencia = false; planning.sessionId = "ajena"; planning.series = { series_id: "se" };
    render(<EtapaSubida {...base()} paso={null} />);
    expect(screen.getByText(/Arrastra aquí el estudio/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continuar con este estudio" })).toBeNull();
  });
  it("«Elegir archivos» es el botón de la app", () => {
    render(<EtapaSubida {...base()} paso={null} />);
    // El Button de la app fija la altura con los tokens de control; un <button> suelto no.
    expect(screen.getByRole("button", { name: "Elegir archivos" }).getAttribute("style") ?? "").toContain("var(--control-");
  });
});

describe("FormularioClinico", () => {
  const v: DatosClinicos = { roto: false, wfns: null, fisher: null, edad: null };
  it("oculta WFNS y Fisher con roto=false", () => {
    render(<FormularioClinico valor={v} onCambio={vi.fn()} />);
    expect(screen.queryByLabelText("WFNS")).toBeNull();
    expect(screen.queryByLabelText("Fisher")).toBeNull();
  });
  it("al pasar a no roto borra WFNS y Fisher", () => {
    const onCambio = vi.fn();
    render(<FormularioClinico valor={{ roto: true, wfns: 3, fisher: 2, edad: 50 }} onCambio={onCambio} />);
    expect(screen.getByLabelText("WFNS")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("No roto"));
    expect(onCambio).toHaveBeenCalledWith({ roto: false, wfns: null, fisher: null, edad: 50 });
  });
});
