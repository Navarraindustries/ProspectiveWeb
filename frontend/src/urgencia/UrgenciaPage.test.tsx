/* La pantalla de urgencia: etapa inicial según lo que ya hay en el store. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const planning = vi.hoisted(() => ({
  sessionId: null as string | null,
  treatment: null as unknown,
  candidates: [] as unknown[],
  series: null as unknown,
  treatmentInputs: null as unknown,
  setTreatmentInputs: vi.fn(),
}));
const trabajo = vi.hoisted(() => ({
  paso: "subiendo" as string, error: null, subida: null, empezar: vi.fn(), guardar: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./useUrgencia", () => ({ useUrgencia: () => trabajo }));
vi.mock("../api/client", () => ({
  api: { sessionIdentity: vi.fn().mockResolvedValue({ suggestion: { dob: "" } }) },
}));
vi.mock("./EtapaConfirmar", () => ({ EtapaConfirmar: () => <div>etapa-confirmar</div> }));
vi.mock("./PantallaUnica", () => ({ PantallaUnica: () => <div>pantalla-unica</div> }));
vi.mock("../store/planning", () => ({ usePlanning: () => planning }));
vi.mock("../components/shell/AppShell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { screenFromPath } from "../store/nav";
import { UrgenciaPage } from "./UrgenciaPage";

const montar = () => render(<UrgenciaPage onContinuar={vi.fn()} onSalir={vi.fn()} onReanudar={vi.fn()} />);

beforeEach(() => {
  planning.sessionId = null; planning.treatment = null; planning.candidates = [];
  planning.treatmentInputs = null; planning.setTreatmentInputs.mockClear();
  trabajo.paso = "subiendo";
});

describe("UrgenciaPage", () => {
  it("/app/urgencia es la pantalla «urgencia»", () => {
    expect(screenFromPath("/app/urgencia")).toBe("urgencia");
  });

  it("con el store vacío enseña la zona de subida", () => {
    montar();
    expect(screen.getByText(/Arrastra aquí el estudio/)).toBeTruthy();
  });

  it("con tratamiento en el store empieza en el resumen", () => {
    planning.sessionId = "s1"; planning.treatment = {};
    montar();
    expect(screen.getByTestId("etapa-urgencia").textContent).toBe("resumen");
  });

  it("con sesión y candidatos sin tratamiento empieza en confirmar", () => {
    planning.sessionId = "s1"; planning.candidates = [{}];
    montar();
    expect(screen.getByTestId("etapa-urgencia").textContent).toBe("confirmar");
  });

  it("los datos clínicos sobreviven al paso a «confirmar» y se escriben en el store", () => {
    planning.sessionId = "s1";
    const { rerender } = montar();
    // Aún sin lanzar la cadena: el médico responde en el formulario.
    fireEvent.click(screen.getByLabelText("Roto"));
    fireEvent.change(screen.getByLabelText("WFNS"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Edad (años)"), { target: { value: "54" } });
    // Se lanza la cadena y termina: se desmonta EtapaSubida.
    const entrada = screen.getByText("Elegir archivos").parentElement!.querySelector("input")!;
    fireEvent.change(entrada, { target: { files: [new File(["x"], "a.dcm")] } });
    expect(trabajo.empezar).toHaveBeenCalled();
    trabajo.paso = "listo";
    planning.candidates = [{}];
    rerender(<UrgenciaPage onContinuar={vi.fn()} onSalir={vi.fn()} onReanudar={vi.fn()} />);
    expect(screen.getByTestId("etapa-urgencia").textContent).toBe("confirmar");
    const ultimo = planning.setTreatmentInputs.mock.calls.at(-1)![0];
    expect(ultimo).toMatchObject({
      session_id: "s1", is_ruptured: true, wfns_grade: 3, fisher_grade: null, patient_age: 54,
    });
  });

  it("no roto escribe WFNS y Fisher a null", () => {
    planning.sessionId = "s1";
    montar();
    fireEvent.click(screen.getByLabelText("Roto"));
    fireEvent.change(screen.getByLabelText("Fisher"), { target: { value: "2" } });
    fireEvent.click(screen.getByLabelText("No roto"));
    expect(planning.setTreatmentInputs.mock.calls.at(-1)![0]).toMatchObject({
      is_ruptured: false, wfns_grade: null, fisher_grade: null,
    });
  });
});
