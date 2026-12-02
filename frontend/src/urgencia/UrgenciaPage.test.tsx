/* La pantalla de urgencia: etapa inicial según lo que ya hay en el store, qué
   sesión adopta (solo una urgencia) y cuándo guarda. */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const planning = vi.hoisted(() => ({
  urgencia: false,
  urgenciaAbiertaEn: null as string | null,
  urgenciaRef: null as string | null,
  sessionId: null as string | null,
  treatment: null as unknown,
  candidates: [] as unknown[],
  series: null as unknown,
  segmentation: null as unknown,
  treatmentInputs: null as unknown,
  setTreatmentInputs: vi.fn(),
  // Como el store real: reset deja el store limpio y sin la marca.
  reset: vi.fn(() => {
    planning.urgencia = false; planning.sessionId = null; planning.treatment = null;
    planning.candidates = []; planning.series = null; planning.treatmentInputs = null;
  }),
  marcarUrgencia: vi.fn((en: string | null) => { planning.urgencia = true; planning.urgenciaAbiertaEn = en; }),
}));
const trabajo = vi.hoisted(() => ({
  paso: "subiendo" as string, error: null, subida: null, guardadoFallido: false,
  empezar: vi.fn(), continuar: vi.fn(),
  guardar: vi.fn().mockResolvedValue(undefined), programarGuardado: vi.fn(),
}));
vi.mock("./useUrgencia", () => ({ useUrgencia: () => trabajo }));
const api = vi.hoisted(() => ({
  sessionIdentity: vi.fn().mockResolvedValue({ suggestion: { dob: "" } }),
  saveSession: vi.fn(),
}));
vi.mock("../api/client", () => ({ api }));
const confirmar = vi.hoisted(() => ({ props: null as null | { onConfirmada: () => void; onAbrirCompleto: (p: number) => void } }));
vi.mock("./EtapaConfirmar", () => ({
  EtapaConfirmar: (p: { onConfirmada: () => void; onAbrirCompleto: (n: number) => void }) => {
    confirmar.props = p;
    return <div>etapa-confirmar</div>;
  },
}));
type PropsPantalla = {
  datos: unknown;
  onRecomendacion: (pedido: unknown) => void;
  onDecisionEquipo: () => void;
};
const pantalla = vi.hoisted(() => ({ datos: [] as unknown[], props: null as null | PropsPantalla }));
vi.mock("./PantallaUnica", () => ({
  PantallaUnica: (p: PropsPantalla) => { pantalla.datos.push(p.datos); pantalla.props = p; return <div>pantalla-unica</div>; },
}));
vi.mock("../store/planning", () => ({ usePlanning: () => planning }));
vi.mock("../vtk/Viewer", () => ({ ViewerWorkspace: () => <div data-testid="visor" /> }));
vi.mock("../components/shell/AppShell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { screenFromPath } from "../store/nav";
import { UrgenciaPage } from "./UrgenciaPage";

const salidas = { onContinuar: vi.fn(), onAbrirCompleto: vi.fn(), onSalir: vi.fn() };
const pagina = () => <UrgenciaPage {...salidas} />;
const montar = () => render(pagina());
const etapa = () => screen.getByTestId("etapa-urgencia").textContent;
const evaluado = { session_id: "s1", location: "AComA", is_ruptured: true, wfns_grade: 2, fisher_grade: 3, patient_age: 61, has_comorbidities: false, prior_stroke: null };
/** Urgencia ya en el store (recién empezada, restaurada o de vuelta del quirófano). */
const urgenciaEnStore = (extra: Partial<typeof planning> = {}) => {
  Object.assign(planning, { urgencia: true, sessionId: "s1", series: { series_id: "se" }, ...extra });
};
const sinGuardar = () => {
  expect(trabajo.guardar).not.toHaveBeenCalled();
  expect(trabajo.programarGuardado).not.toHaveBeenCalled();
  expect(api.saveSession).not.toHaveBeenCalled();
};

beforeEach(() => {
  Object.assign(planning, {
    urgencia: false, urgenciaAbiertaEn: null, urgenciaRef: null, sessionId: null, treatment: null, candidates: [],
    series: null, segmentation: null, treatmentInputs: null,
  });
  planning.setTreatmentInputs.mockClear(); planning.reset.mockClear(); planning.marcarUrgencia.mockClear();
  trabajo.paso = "subiendo";
  trabajo.guardar.mockClear(); trabajo.programarGuardado.mockClear();
  trabajo.empezar.mockClear(); trabajo.continuar.mockClear();
  api.saveSession.mockClear();
  Object.values(salidas).forEach((f) => f.mockClear());
  pantalla.datos.length = 0; pantalla.props = null; confirmar.props = null;
});

describe("UrgenciaPage", () => {
  it("/app/urgencia es la pantalla «urgencia»", () => {
    expect(screenFromPath("/app/urgencia")).toBe("urgencia");
  });

  it("recargada a mitad de una urgencia (store vacío) vuelve a la subida sin ningún console.error", () => {
    const espia = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      montar();
      expect(etapa()).toBe("subida");
      expect(screen.getByText(/Arrastra aquí el estudio/)).toBeTruthy();
      expect(espia).not.toHaveBeenCalled();
    } finally {
      espia.mockRestore();
    }
  });

  it("con el store vacío enseña la zona de subida y abre una urgencia en el store", () => {
    montar();
    expect(screen.getByText(/Arrastra aquí el estudio/)).toBeTruthy();
    expect(planning.marcarUrgencia).toHaveBeenCalledTimes(1);
    // Sin hora: la urgencia se abre al soltar el estudio, no al entrar en la pantalla.
    expect(planning.marcarUrgencia).toHaveBeenCalledWith(null);
  });

  it("con una urgencia con tratamiento en el store empieza en el resumen, sin reiniciar el store", () => {
    urgenciaEnStore({ treatment: {} });
    montar();
    expect(etapa()).toBe("resumen");
    expect(planning.reset).not.toHaveBeenCalled();
  });

  it("una sesión normal en el store (volver con «Atrás») no se adopta: store limpio, subida y nada guardado", () => {
    Object.assign(planning, { sessionId: "normal", treatment: {}, candidates: [{}], treatmentInputs: evaluado });
    montar();
    expect(etapa()).toBe("subida");
    expect(screen.queryByText("pantalla-unica")).toBeNull();
    expect(planning.reset).toHaveBeenCalledTimes(1);
    expect(planning.marcarUrgencia).toHaveBeenCalledTimes(1);
    sinGuardar();
  });

  it("arrancando en el resumen, el formulario parte de lo ya evaluado", () => {
    urgenciaEnStore({ treatment: {}, treatmentInputs: evaluado });
    montar();
    expect(pantalla.datos.at(-1)).toEqual({ roto: true, wfns: 2, fisher: 3, edad: 61 });
  });

  it("montar una urgencia en el resumen no guarda; la recomendación de lo mismo tampoco; una nueva sí", () => {
    urgenciaEnStore({ treatment: {}, treatmentInputs: evaluado });
    const { rerender } = montar();
    rerender(pagina());
    sinGuardar();
    // El primer recálculo al montar repite lo evaluado: nada nuevo que guardar.
    act(() => pantalla.props!.onRecomendacion({ ...evaluado }));
    sinGuardar();
    act(() => pantalla.props!.onRecomendacion({ ...evaluado, fisher_grade: 4 }));
    expect(trabajo.programarGuardado).toHaveBeenCalledWith(4);
    // Tras un guardado, volver a lo de antes también es un cambio que guardar.
    act(() => pantalla.props!.onRecomendacion({ ...evaluado }));
    expect(trabajo.programarGuardado).toHaveBeenCalledTimes(2);
    expect(trabajo.guardar).not.toHaveBeenCalled();
  });

  it("cambiar la decisión del equipo guarda (con espera)", () => {
    urgenciaEnStore({ treatment: {}, treatmentInputs: evaluado });
    montar();
    act(() => pantalla.props!.onDecisionEquipo());
    expect(trabajo.programarGuardado).toHaveBeenCalledWith(4);
  });

  it("al confirmar la lesión pasa al resumen y guarda el paso 4 una vez", () => {
    urgenciaEnStore({ candidates: [{}] });
    const { rerender } = montar();
    expect(etapa()).toBe("confirmar");
    act(() => confirmar.props!.onConfirmada());
    rerender(pagina());
    expect(etapa()).toBe("resumen");
    expect(trabajo.guardar.mock.calls).toEqual([[4]]);
    // Ya en el resumen, cada recomendación se guarda.
    act(() => pantalla.props!.onRecomendacion({ ...evaluado }));
    expect(trabajo.programarGuardado).toHaveBeenCalledWith(4);
  });

  it("las salidas por fallo abren la planificación completa en el paso que dicen", () => {
    urgenciaEnStore({ candidates: [{}] });
    montar();
    act(() => confirmar.props!.onAbrirCompleto(2));
    expect(salidas.onAbrirCompleto).toHaveBeenCalledWith(2);
    expect(salidas.onContinuar).not.toHaveBeenCalled();
  });

  it("una urgencia reabierta sin candidatos ofrece «Continuar con este estudio» y lanza la cadena sin subir", () => {
    urgenciaEnStore();
    const { rerender } = montar();
    expect(etapa()).toBe("subida");
    fireEvent.click(screen.getByRole("button", { name: "Continuar con este estudio" }));
    expect(trabajo.continuar).toHaveBeenCalledTimes(1);
    expect(trabajo.empezar).not.toHaveBeenCalled();
    trabajo.paso = "listo";
    planning.candidates = [{}];
    rerender(pagina());
    expect(etapa()).toBe("confirmar");
  });

  it("con sesión y candidatos sin tratamiento empieza en confirmar", () => {
    urgenciaEnStore({ candidates: [{}] });
    montar();
    expect(etapa()).toBe("confirmar");
  });

  it("los datos clínicos sobreviven al paso a «confirmar» y se escriben en el store", () => {
    planning.urgencia = true;
    const { rerender } = montar();
    // Aún sin lanzar la cadena: el médico responde en el formulario.
    fireEvent.click(screen.getByRole("button", { name: "Roto" }));
    fireEvent.click(within(screen.getByRole("group", { name: "WFNS" })).getByRole("button", { name: "III" }));
    fireEvent.change(screen.getByLabelText("Edad (años)"), { target: { value: "54" } });
    // Se lanza la cadena y termina: se desmonta EtapaSubida.
    const entrada = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(entrada, { target: { files: [new File(["x"], "a.dcm")] } });
    expect(trabajo.empezar).toHaveBeenCalled();
    trabajo.paso = "listo";
    urgenciaEnStore({ candidates: [{}] });
    rerender(pagina());
    expect(etapa()).toBe("confirmar");
    const ultimo = planning.setTreatmentInputs.mock.calls.at(-1)![0];
    expect(ultimo).toMatchObject({
      session_id: "s1", is_ruptured: true, wfns_grade: 3, fisher_grade: null, patient_age: 54,
    });
  });

  it("no roto escribe WFNS y Fisher a null", () => {
    urgenciaEnStore();
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Roto" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Fisher" })).getByRole("button", { name: "2" }));
    fireEvent.click(screen.getByRole("button", { name: "No roto" }));
    expect(planning.setTreatmentInputs.mock.calls.at(-1)![0]).toMatchObject({
      is_ruptured: false, wfns_grade: null, fisher_grade: null,
    });
  });

  it("la cabecera dice Urgencia, el paciente y la hora de apertura del store, en todas las etapas", () => {
    urgenciaEnStore({ candidates: [{}], urgenciaAbiertaEn: "2026-11-30T23:48:00.000Z" });
    montar();
    expect(etapa()).toBe("confirmar");
    expect(screen.getByRole("heading", { level: 1, name: "Urgencia" })).toBeTruthy();
    const cabecera = screen.getByTestId("cabecera-urgencia").textContent ?? "";
    expect(cabecera).toContain("Paciente sin identificar");
    expect(cabecera).toMatch(/abierta \d{2}\/\d{2} \d{2}:\d{2}/);
    expect(cabecera).toContain("transcurridos");
  });

  it("la cabecera lleva la referencia de la urgencia; recién abierta, la de su sesión", () => {
    urgenciaEnStore({ candidates: [{}], urgenciaRef: "ab12cd34" });
    const { unmount } = montar();
    expect(screen.getByTestId("cabecera-urgencia").textContent).toContain("ref ab12cd34");
    unmount();
    urgenciaEnStore({ candidates: [{}], urgenciaRef: null, sessionId: "0123456789abcdef" });
    montar();
    expect(screen.getByTestId("cabecera-urgencia").textContent).toContain("ref 01234567");
  });

  it("al cambiar de etapa el foco va a la etapa nueva (no cae al body); al entrar no lo roba", () => {
    urgenciaEnStore({ candidates: [{}] });
    montar();
    expect(etapa()).toBe("confirmar");
    expect(document.activeElement).toBe(document.body);
    act(() => { confirmar.props!.onConfirmada(); });
    expect(etapa()).toBe("resumen");
    const nueva = screen.getByRole("region", { name: "Etapa: Resumen" });
    expect(document.activeElement).toBe(nueva);
    expect(nueva.getAttribute("tabindex")).toBe("-1");
  });

  it("la barra de etapas sigue la etapa de la página y el paso de la cadena", () => {
    planning.urgencia = true;
    const { rerender } = montar();
    const enCurso = () => within(screen.getByRole("region", { name: "Etapas de la urgencia" }))
      .getAllByRole("listitem").find((li) => li.getAttribute("aria-current") === "step")?.textContent ?? "";
    expect(enCurso()).toContain("Subida");
    // Lanzada la cadena, la barra lee el paso del trabajo.
    const entrada = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(entrada, { target: { files: [new File(["x"], "a.dcm")] } });
    trabajo.paso = "en_cola";
    urgenciaEnStore();
    rerender(pagina());
    expect(enCurso()).toContain("Segmentación");
    expect(enCurso()).toContain("En cola");
    trabajo.paso = "listo";
    urgenciaEnStore({ candidates: [{}] });
    rerender(pagina());
    expect(enCurso()).toContain("Confirmar");
  });
});
