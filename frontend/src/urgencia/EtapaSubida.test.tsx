import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../store/planning", () => ({
  usePlanning: () => ({ sessionId: null, series: null, treatmentInputs: null, setTreatmentInputs: vi.fn() }),
}));
vi.mock("../api/client", () => ({ api: { sessionIdentity: vi.fn().mockRejectedValue(new Error("x")) } }));

import { EtapaSubida } from "./EtapaSubida";
import { FormularioClinico, type DatosClinicos } from "./FormularioClinico";

const base = { error: null, subida: null, onEmpezar: vi.fn(), onAbrirCompleta: vi.fn() };

describe("EtapaSubida", () => {
  it("sin candidatos ofrece abrir en planificación completa", () => {
    render(<EtapaSubida {...base} paso="sin_candidatos" />);
    expect(screen.getByText("Abrir en planificación completa")).toBeTruthy();
  });
  it("en cola lo dice", () => {
    render(<EtapaSubida {...base} paso="en_cola" />);
    expect(screen.getByText(/En cola: otra segmentación en curso/)).toBeTruthy();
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
