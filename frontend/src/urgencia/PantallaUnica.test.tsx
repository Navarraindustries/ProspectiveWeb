/* La pantalla única: medidas con margen, recomendación sin números, aviso sin paciente. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const planning = vi.hoisted(() => ({
  sessionId: "s1",
  urgenciaAbiertaEn: "2026-11-30T13:05:00" as string | null,
  patient: null as unknown,
  aneurysmSite: "AComA" as string | null,
  series: { modality: "CT", acquisition_date: "2026-10-02", acquisition_time: "08:15", calidad: { nivel: "bueno" } },
  morphometry: {
    max_diameter_mm: 7.2, neck_mm: 3.1, dnr: 1.9, ar: 2.1, neck_valid: true, reliable: true,
    margen: { lineal_mm: 0.5, volumen_mm3: null, area_mm2: null, dnr: 0.4, ar: 0.4, bf: null },
  },
  treatment: null as unknown,
  treatmentInputs: null as unknown,
  setTreatment: vi.fn(),
  setTreatmentInputs: vi.fn(),
  setPatient: vi.fn(),
  setCase: vi.fn(),
  setImagingStudyId: vi.fn(),
  setAneurysmSite: vi.fn(),
  marcarCambios: vi.fn(),
}));
const api = vi.hoisted(() => ({
  treatmentDecision: vi.fn(),
  shortReport: vi.fn(),
  setTeamDecision: vi.fn(),
  getTeamDecision: vi.fn(),
  setClinicalSite: vi.fn(),
  saveSession: vi.fn(),
}));
vi.mock("../store/planning", () => ({ usePlanning: () => planning }));
vi.mock("../store/auth", () => ({ useAuth: () => ({ user: { full_name: "Dra. Prueba" } }) }));
vi.mock("../api/client", () => ({ api }));
vi.mock("../vtk/Viewer", () => ({ ViewerWorkspace: () => <div data-testid="visor" /> }));
vi.mock("../components/AttachCaseSheet", () => ({
  AttachCaseSheet: ({ open, onAttached }: { open: boolean; onAttached: (r: unknown) => void }) => (open ? (
    <div>
      hoja-adjuntar
      <button onClick={() => onAttached({ patient: { id: 1, full_name: "Ana Prueba" }, case_id: 2, case_label: "c", imaging_study_id: 3 })}>
        adjuntar-ok
      </button>
    </div>
  ) : null),
}));

import { PantallaUnica } from "./PantallaUnica";
import { cajaVisor } from "./estiloUrgencia";
import type { DatosClinicos } from "./FormularioClinico";

const RESULTADO = {
  etiqueta: "Tratamiento endovascular",
  motivos: ["Motivo uno del servidor", "Motivo dos del servidor"],
  recommendation: "TRATAMIENTO ENDOVASCULAR", recommendation_key: "endo", confidence: "Alta",
  coverage_pct: 90, notes: [], clip_factors: [], endo_factors: [], missing_inputs: [],
  factors: [{ name: "Factor interno", detail: "no se muestra", votes: true, direction: "clip", source: "x" }],
  team: null,
};
const datos = (d: Partial<DatosClinicos> = {}): DatosClinicos => ({ roto: true, wfns: 2, fisher: 3, edad: 64, ...d });
const props = vi.hoisted(() => ({
  guardar: vi.fn(), onRecomendacion: vi.fn(), onDecisionEquipo: vi.fn(), onContinuar: vi.fn(),
}));
const montar = (d = datos(), onDatos = vi.fn()) =>
  render(<PantallaUnica datos={d} onDatos={onDatos} {...props} />);
const remontar = (rerender: (ui: React.ReactElement) => void, d: DatosClinicos, onDatos = vi.fn()) =>
  rerender(<PantallaUnica datos={d} onDatos={onDatos} {...props} />);
/** La tarjeta de la recomendación, si está a la vista. */
const recomendacion = () => screen.queryByRole("region", { name: "Recomendación" });
const informeBtn = () => screen.getByRole("button", { name: "Informe corto PDF" }) as HTMLButtonElement;

const ventana = { location: { href: "" }, close: vi.fn() };

beforeEach(() => {
  planning.patient = null;
  planning.treatment = null;
  planning.urgenciaAbiertaEn = "2026-11-30T13:05:00";
  props.guardar.mockReset().mockResolvedValue(undefined);
  props.onRecomendacion.mockReset();
  props.onDecisionEquipo.mockReset();
  // Como el store real: la recomendación que llega queda en el store.
  planning.setTreatment.mockImplementation((t: unknown) => { planning.treatment = t; });
  Object.values(planning).forEach((f) => typeof f === "function" && (f as ReturnType<typeof vi.fn>).mockClear());
  api.treatmentDecision.mockReset().mockResolvedValue(RESULTADO);
  api.shortReport.mockReset().mockResolvedValue({ pdf_url: "/api/files/informe.pdf" });
  api.getTeamDecision.mockReset().mockResolvedValue({ team_decision: null, decided_by: "", other_text: "" });
  api.setTeamDecision.mockReset().mockImplementation(async (_s: string, t: unknown) => t);
  ventana.location.href = "";
  ventana.close.mockClear();
  vi.stubGlobal("open", vi.fn(() => ventana));
});

describe("PantallaUnica", () => {
  it("el visor va en una caja absoluta a tamaño completo (si no, mide 0 px de alto)", () => {
    montar();
    const caja = screen.getByTestId("visor").parentElement as HTMLElement;
    expect(caja.style.position).toBe("absolute");
    expect(caja.style.inset).toBe("0");
    expect(caja.style.display).toBe("flex");
    expect(caja.style.flexDirection).toBe("column");
  });
  it("en escritorio, la caja del visor es la compartida: arriba y pegada, sin estirarse con la columna", () => {
    montar();
    const seccion = screen.getByRole("region", { name: "Visor" });
    expect(seccion.style.position).toBe("sticky");
    expect(seccion.style.alignSelf).toBe("start");
    expect(seccion.style.minHeight).toBe("520px");
    expect(seccion.style.maxHeight).toBe(`${cajaVisor(false).maxHeight as number}px`);
  });
  it("el Ø máximo lleva su margen", () => {
    const { container } = montar();
    expect(container.textContent).toContain("± 0,5");
  });
  it("no enseña porcentajes ni PHASES, ni con recomendación", async () => {
    planning.treatment = RESULTADO;
    const { container } = montar();
    expect(await screen.findByText(/Tratamiento endovascular/)).toBeTruthy();
    expect(screen.getByText("Motivo uno del servidor")).toBeTruthy();
    expect(screen.getByText("Motivo dos del servidor")).toBeTruthy();
    expect(screen.queryByText(/Factor interno/)).toBeNull();
    // Con las medidas a la vista (la cifra y su margen), la pantalla no lleva «%» ni «PHASES».
    expect(container.textContent).toContain("± 0,5");
    expect(container.textContent).not.toContain("%");
    expect(container.textContent).not.toContain("PHASES");
    expect(container.textContent).toContain(
      "Se ha confirmado una lesión; si sospechas más de un aneurisma, revísalo en el flujo completo.");
  });
  it("pasar a no roto recalcula sin WFNS ni Fisher", async () => {
    const onDatos = vi.fn();
    const { rerender } = montar(datos(), onDatos);
    await waitFor(() => expect(api.treatmentDecision).toHaveBeenCalled());
    api.treatmentDecision.mockClear();
    remontar(rerender, datos({ roto: false, wfns: null, fisher: null }), onDatos);
    await waitFor(() => expect(api.treatmentDecision).toHaveBeenCalled());
    const pedido = api.treatmentDecision.mock.calls[0]![0];
    expect(pedido).toMatchObject({ session_id: "s1", location: "AComA", is_ruptured: false, wfns_grade: null, fisher_grade: null });
    expect(pedido).not.toHaveProperty("team_decision");
  });
  it("sin «roto» respondido pide ese dato en vez de la recomendación", () => {
    planning.treatment = RESULTADO;
    montar(datos({ roto: null, wfns: null, fisher: null }));
    expect(screen.getByText("Indica si el aneurisma está roto para ver la recomendación.")).toBeTruthy();
    expect(screen.queryByText(/Tratamiento endovascular/)).toBeNull();
  });
  it("sin paciente: aviso con «Asignar paciente» dentro", () => {
    montar();
    const franja = screen.getByText("Paciente sin identificar: asígnalo cuando puedas.").closest("[role=status]") as HTMLElement;
    expect(franja).toBeTruthy();
    expect(franja.querySelector("button")?.textContent).toBe("Asignar paciente");
    fireEvent.click(screen.getByRole("button", { name: "Asignar paciente" }));
    expect(screen.getByText("hoja-adjuntar")).toBeTruthy();
  });
  it("con paciente no hay aviso ni botón", () => {
    planning.patient = { id: 1, full_name: "Ana Prueba" };
    montar();
    expect(screen.queryByText("Paciente sin identificar: asígnalo cuando puedas.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Asignar paciente" })).toBeNull();
    // El nombre lo enseña la cabecera de la página (CabeceraUrgencia.test).
  });
  it("«Informe corto PDF» pide el informe de la sesión", async () => {
    montar();
    await waitFor(() => expect(informeBtn().disabled).toBe(false));
    fireEvent.click(informeBtn());
    await waitFor(() => expect(api.shortReport).toHaveBeenCalledWith("s1", expect.anything()));
    await waitFor(() => expect(ventana.location.href).toBe("/api/files/informe.pdf"));
  });
  it("el informe corto manda las horas formateadas como la cabecera y la lista", async () => {
    const { diaYHora } = await import("../lib/fecha");
    montar();
    await waitFor(() => expect(informeBtn().disabled).toBe(false));
    fireEvent.click(informeBtn());
    const esperada = diaYHora(planning.urgenciaAbiertaEn);
    await waitFor(() => expect(api.shortReport).toHaveBeenCalledWith(
      "s1", expect.objectContaining({ horaAbierta: esperada, horaGenerada: expect.stringMatching(/^\d{1,2}\/\d{1,2} \d{1,2}:\d{2}$/) })));
  });
  it("la cabecera de la urgencia y la lista dicen la misma hora para la misma apertura", async () => {
    const { diaYHora } = await import("../lib/fecha");
    const { etiquetaUrgencia } = await import("./useUrgencia");
    // La cabecera es la de la página (CabeceraUrgencia), con la apertura del store.
    const { CabeceraUrgencia } = await import("./CabeceraUrgencia");
    const { container } = render(<CabeceraUrgencia nombre={null} abiertaEn={planning.urgenciaAbiertaEn} />);
    const hora = diaYHora(planning.urgenciaAbiertaEn)!;
    expect(container.textContent).toContain(hora);
    // La lista pinta `diaYHora(abierta_en)` y la etiqueta `Urgencia ${diaYHora(...)}`: todas la misma cadena.
    expect(etiquetaUrgencia(planning.urgenciaAbiertaEn)).toBe(`Urgencia ${hora}`);
  });
  it("«Informe corto PDF» manda la captura del visor si la hay", async () => {
    const captura = vi.fn().mockResolvedValue("data:image/png;base64,QUJD");
    Object.assign(planning, { captureViewport: captura, sceneFramer: null });
    try {
      montar();
      await waitFor(() => expect(informeBtn().disabled).toBe(false));
      fireEvent.click(informeBtn());
      await waitFor(() => expect(api.shortReport).toHaveBeenCalledWith("s1", expect.objectContaining({ screenshotB64: "QUJD" })));
    } finally {
      Object.assign(planning, { captureViewport: undefined, sceneFramer: undefined });
    }
  });
  it("si la captura falla, el informe corto se pide sin imagen", async () => {
    Object.assign(planning, { captureViewport: vi.fn().mockRejectedValue(new Error("lienzo negro")), sceneFramer: null });
    try {
      montar();
      await waitFor(() => expect(informeBtn().disabled).toBe(false));
      fireEvent.click(informeBtn());
      await waitFor(() => expect(api.shortReport).toHaveBeenCalledWith("s1", expect.objectContaining({ screenshotB64: null })));
    } finally {
      Object.assign(planning, { captureViewport: undefined, sceneFramer: undefined });
    }
  });
  it("si el informe corto falla, se cierra la pestaña y se dice", async () => {
    api.shortReport.mockRejectedValue(new Error("Falta la lesión"));
    montar();
    await waitFor(() => expect(informeBtn().disabled).toBe(false));
    fireEvent.click(informeBtn());
    await waitFor(() => expect(screen.getByText("Falta la lesión")).toBeTruthy());
    expect(ventana.close).toHaveBeenCalled();
  });
  it("si el navegador bloquea la pestaña, ofrece el enlace", async () => {
    vi.stubGlobal("open", vi.fn(() => null));
    montar();
    await waitFor(() => expect(informeBtn().disabled).toBe(false));
    fireEvent.click(informeBtn());
    const enlace = await screen.findByText("Abrir informe corto");
    expect(enlace.getAttribute("href")).toBe("/api/files/informe.pdf");
  });
  it("la recomendación anterior no se queda: si el recálculo falla, error y «Reintentar»", async () => {
    planning.treatment = RESULTADO;
    const onDatos = vi.fn();
    const { rerender } = montar(datos(), onDatos);
    await waitFor(() => expect(recomendacion()?.textContent).toContain("Tratamiento endovascular"));
    api.treatmentDecision.mockReset().mockRejectedValue(new Error("Servidor caído"));
    remontar(rerender, datos({ roto: false, wfns: null, fisher: null }), onDatos);
    // Mientras recalcula tampoco se enseña la anterior.
    expect(recomendacion()).toBeNull();
    expect(screen.queryByText(/Tratamiento endovascular/)).toBeNull();
    await waitFor(() => expect(screen.getByText("Servidor caído")).toBeTruthy());
    expect(recomendacion()).toBeNull();
    expect(screen.queryByText(/Tratamiento endovascular/)).toBeNull();
    expect(planning.setTreatment).toHaveBeenCalledWith(null);
    api.treatmentDecision.mockReset().mockResolvedValue(RESULTADO);
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await waitFor(() => expect(api.treatmentDecision).toHaveBeenCalled());
  });
  it("la edad no lanza una petición por tecla", async () => {
    const onDatos = vi.fn();
    const { rerender } = montar(datos({ edad: 6 }), onDatos);
    await waitFor(() => expect(api.treatmentDecision).toHaveBeenCalledTimes(1));
    remontar(rerender, datos({ edad: 64 }), onDatos);
    remontar(rerender, datos({ edad: 645 }), onDatos);
    expect(api.treatmentDecision).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(api.treatmentDecision).toHaveBeenCalledTimes(2));
    expect(api.treatmentDecision.mock.calls[1]![0].patient_age).toBe(645);
  });
  it("asignar el paciente guarda por la fila de la urgencia (paso 4, con el paciente)", async () => {
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Asignar paciente" }));
    fireEvent.click(screen.getByText("adjuntar-ok"));
    await waitFor(() => expect(props.guardar).toHaveBeenCalledWith(4, { patient_id: 1, study_id: 2, imaging_study_id: 3 }));
    expect(api.saveSession).not.toHaveBeenCalled();
  });
  it("si falla guardar la sesión tras asignar el paciente, lo dice", async () => {
    props.guardar.mockRejectedValue(new Error("sin red"));
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Asignar paciente" }));
    fireEvent.click(screen.getByText("adjuntar-ok"));
    await waitFor(() => expect(screen.getByText(/no se pudo guardar la sesión/)).toBeTruthy());
    expect(planning.setPatient).toHaveBeenCalled();
  });
  it("la decisión del equipo se guarda sin rellenar «quién decide» con el usuario", async () => {
    montar();
    fireEvent.change(screen.getByLabelText("Decisión del equipo"), { target: { value: "clipaje" } });
    await waitFor(() => expect(api.setTeamDecision).toHaveBeenCalledWith(
      "s1", { team_decision: "clipaje", decided_by: "", other_text: "" }));
    // Y queda en la sesión guardada.
    await waitFor(() => expect(props.onDecisionEquipo).toHaveBeenCalled());
  });
  it("cada recomendación correcta avisa a la página con su pedido (para guardarla); un fallo no", async () => {
    const onDatos = vi.fn();
    const { rerender } = montar(datos(), onDatos);
    await waitFor(() => expect(props.onRecomendacion).toHaveBeenCalledTimes(1));
    expect(props.onRecomendacion.mock.calls[0]![0]).toMatchObject({ session_id: "s1", is_ruptured: true, location: "AComA" });
    remontar(rerender, datos({ fisher: 4 }), onDatos);
    await waitFor(() => expect(props.onRecomendacion).toHaveBeenCalledTimes(2));
    api.treatmentDecision.mockReset().mockRejectedValue(new Error("Servidor caído"));
    remontar(rerender, datos({ fisher: 2 }), onDatos);
    await waitFor(() => expect(screen.getByText("Servidor caído")).toBeTruthy());
    expect(props.onRecomendacion).toHaveBeenCalledTimes(2);
  });
  it("no repite la cabecera de la página (paciente y apertura van arriba) ni enseña la hora de adquisición", () => {
    const { container } = montar();
    const texto = container.textContent ?? "";
    expect(texto).not.toMatch(/Urgencia · Paciente sin identificar/);
    expect(texto).not.toContain("02/10");
    // Lo del estudio sí queda.
    expect(texto).toContain("CT · calidad: bueno");
  });
  it("«Informe corto PDF» solo con la recomendación a la vista (recalculando, con fallo o sin ella, no)", async () => {
    let responder!: (r: unknown) => void;
    api.treatmentDecision.mockReset().mockReturnValue(new Promise((r) => { responder = r; }));
    const onDatos = vi.fn();
    const { rerender } = montar(datos(), onDatos);
    expect(informeBtn().disabled).toBe(true);                     // recalculando
    responder(RESULTADO);
    await waitFor(() => expect(informeBtn().disabled).toBe(false));
    api.treatmentDecision.mockReset().mockRejectedValue(new Error("Servidor caído"));
    remontar(rerender, datos({ fisher: 4 }), onDatos);
    await waitFor(() => expect(screen.getByText("Servidor caído")).toBeTruthy());
    expect(informeBtn().disabled).toBe(true);                     // con fallo
    planning.treatment = RESULTADO;
    remontar(rerender, datos({ roto: null, wfns: null, fisher: null }), onDatos);
    expect(informeBtn().disabled).toBe(true);                     // sin «roto» no hay recomendación a la vista
  });
  it("las medidas van en tarjetas Metric, con su margen", () => {
    const { container } = montar();
    const tarjetas = Array.from(container.querySelectorAll("[data-tarjeta]")).map((t) => t.textContent);
    expect(tarjetas).toEqual([
      "Ø máx7,2 ± 0,5 mm", "Cuello3,1 ± 0,5 mm", "DNR1,90 ± 0,40", "AR2,10 ± 0,40",
    ]);
  });
  it("sin cuello válido: el cuello dice que no se midió, DNR y AR que no hay cuello, y los tres cómo medirlo (como el PDF)", () => {
    const antes = planning.morphometry;
    planning.morphometry = { ...antes, neck_valid: false };
    try {
      const { container } = montar();
      const tarjetas = Array.from(container.querySelectorAll("[data-tarjeta]")).map((t) => t.textContent);
      expect(tarjetas).toEqual([
        "Ø máx7,2 ± 0,5 mm", "CuelloNo medidoMárcalo en el flujo completo",
        "DNRSin cuelloMárcalo en el flujo completo", "ARSin cuelloMárcalo en el flujo completo",
      ]);
    } finally {
      planning.morphometry = antes;
    }
  });
  it("la recomendación va con el sitio y el estado", async () => {
    planning.treatment = RESULTADO;
    montar();
    await waitFor(() => expect(recomendacion()?.textContent).toContain("AComA · roto"));
    expect(recomendacion()?.textContent).toContain("Tratamiento endovascular");
  });
  it("con datos que faltan, la recomendación lo avisa con lo que da el motor", async () => {
    api.treatmentDecision.mockResolvedValue({ ...RESULTADO, missing_inputs: ["cuello o relación domo-cuello"] });
    montar();
    expect(await screen.findByText("Con datos incompletos: falta cuello o relación domo-cuello.")).toBeTruthy();
  });
  it("sin datos que falten, no hay aviso", async () => {
    const { container } = montar();
    await waitFor(() => expect(recomendacion()).toBeTruthy());
    expect(container.textContent).not.toContain("datos incompletos");
  });
});
