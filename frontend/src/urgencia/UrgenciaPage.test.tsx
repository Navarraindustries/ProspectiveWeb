/* La pantalla de urgencia: etapa inicial según lo que ya hay en el store. */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const planning = vi.hoisted(() => ({
  sessionId: null as string | null,
  treatment: null as unknown,
  candidates: [] as unknown[],
}));
vi.mock("../store/planning", () => ({ usePlanning: () => planning }));
vi.mock("../components/shell/AppShell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { screenFromPath } from "../store/nav";
import { UrgenciaPage } from "./UrgenciaPage";

const montar = () => render(<UrgenciaPage onContinuar={vi.fn()} onSalir={vi.fn()} onReanudar={vi.fn()} />);

beforeEach(() => {
  planning.sessionId = null; planning.treatment = null; planning.candidates = [];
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
});
