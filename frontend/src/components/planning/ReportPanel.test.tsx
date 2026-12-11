/* Paso de informe: la exportación de la escena a GLB. */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../api/client", () => ({
  api: {
    exportGlb: vi.fn().mockResolvedValue({
      glb_url: "/data/sessions/s1/exports/escena.glb?v=1",
      parts: ["Vaso", "Saco", "Clip"], size_kb: 1273.4,
    }),
    exportDicomSeg: vi.fn().mockResolvedValue({
      seg_url: "/data/sessions/s1/exports/segmentacion.dcm?v=1", segments: ["Vaso", "Aneurisma"],
      n_frames: 287, voxel_volumes_mm3: {}, mesh_volumes_mm3: {},
      warnings: ["Sin saco aislado: el SEG solo lleva el vaso."],
    }),
    currentLesion: vi.fn().mockResolvedValue(null), shortReport: vi.fn(), patientSheet: vi.fn(),
    exportStl: vi.fn(), report: vi.fn(), dicomSr: vi.fn(), saveSession: vi.fn(),
    listCaptures: vi.fn().mockResolvedValue([]), captureObjectUrl: vi.fn(),
    placedDevices: vi.fn().mockResolvedValue({ remaining: [], mesh_urls: {}, strategy: null, placed_counts: {} }),
    getTeamDecision: vi.fn().mockResolvedValue({ team_decision: null, decided_by: "", other_text: "" }),
  },
}));
// La cuenta es mutable: F1-221 depende del rol y del nombre de quien entra.
const auth = vi.hoisted(() => ({
  user: { username: "admin", full_name: "", role: "admin" } as Record<string, unknown>,
}));
vi.mock("../../store/auth", () => ({ useAuth: () => ({ user: auth.user }) }));
// La preparación para imprimir ya no está en el Informe (va en Fabricación).

import { api } from "../../api/client";
import { ReportPanel } from "./ReportPanel";
import { PlanningProvider, usePlanning } from "../../store/planning";
import { clearReportDrafts } from "./reportDraft";

// El borrador del informe vive en el módulo: cada prueba empieza sin el de la anterior.
afterEach(() => { clearReportDrafts(); });

function montar() {
  function Seed({ children }: { children: ReactNode }) {
    const p = usePlanning();
    useEffect(() => { if (!p.sessionId) p.setSession("s1"); }, [p]);
    return p.sessionId ? <>{children}</> : null;
  }
  return render(<PlanningProvider><Seed><ReportPanel onFinish={() => {}} /></Seed></PlanningProvider>);
}

describe("exportar la escena 3D", () => {
  it("dice qué objetos lleva y descarga con un nombre sin datos del paciente", async () => {
    montar();
    fireEvent.click(await screen.findByText("Exportar escena 3D (GLB)"));
    const link = await screen.findByText(/Descargar escena \(Vaso, Saco, Clip · 1273 KB\)/);
    expect(api.exportGlb).toHaveBeenCalledWith("s1");
    expect(link.closest("a")).toHaveAttribute("download", "prospective-escena.glb");
    expect(link.closest("a")).toHaveAttribute("href", "/data/sessions/s1/exports/escena.glb?v=1");
  });
});

describe("exportar la segmentación como DICOM SEG", () => {
  it("dice qué segmentos lleva, enseña los avisos y descarga sin datos del paciente en el nombre", async () => {
    montar();
    fireEvent.click(await screen.findByText("Generar DICOM SEG (segmentación)"));
    const link = await screen.findByText(/Descargar segmentación DICOM \(Vaso \+ Aneurisma\)/);
    expect(api.exportDicomSeg).toHaveBeenCalledWith("s1");
    expect(link.closest("a")).toHaveAttribute("download", "prospective-segmentacion.dcm");
    expect(screen.getByText(/Sin saco aislado/)).toBeInTheDocument();
  });
});

/* F1-249: reanudar volvía sin los enlaces aunque el PDF y el SR siguieran en
   disco; había que generarlos otra vez para poder descargarlos. */
describe("enlaces del informe tras reanudar", () => {
  function montarReanudada(urls: { pdf_url?: string | null; dicom_sr_url?: string | null; pdf_current?: boolean; sr_current?: boolean } | null) {
    function Seed({ children }: { children: ReactNode }) {
      const p = usePlanning();
      useEffect(() => {
        if (!p.sessionId) { p.setSession("s1"); p.setReportUrls(urls); }
      }, [p]);
      return p.sessionId ? <>{children}</> : null;
    }
    return render(<PlanningProvider><Seed><ReportPanel onFinish={() => {}} /></Seed></PlanningProvider>);
  }

  it("con el PDF y el SR en disco, enlaza a los dos", async () => {
    montarReanudada({ pdf_url: "/data/sessions/s1/reports/vieja_report.pdf?v=1", dicom_sr_url: "/data/sessions/s1/reports/vieja_sr.dcm?v=1", pdf_current: true, sr_current: true });
    const pdf = await screen.findByText(/Descargar PDF/);
    expect(pdf.closest("a")).toHaveAttribute("href", "/data/sessions/s1/reports/vieja_report.pdf?v=1");
    const sr = screen.getByText(/Descargar informe estructurado DICOM/);
    expect(sr.closest("a")).toHaveAttribute("href", "/data/sessions/s1/reports/vieja_sr.dcm?v=1");
  });

  it("sin ficheros guardados no enseña enlaces", async () => {
    montarReanudada(null);
    await screen.findByText("Generar informe PDF");
    expect(screen.queryByText(/Descargar PDF/)).toBeNull();
    expect(screen.queryByText(/Descargar informe estructurado DICOM/)).toBeNull();
  });
  it("un PDF generado con otro plan sale desfasado y ofrece regenerarlo", async () => {
    montarReanudada({ pdf_url: "/data/sessions/s1/reports/vieja_report.pdf?v=1", pdf_current: false });
    expect(await screen.findByText("Regenerar informe PDF")).toBeInTheDocument();
    expect(screen.getByText(/El plan cambió desde que se generó este archivo/)).toBeInTheDocument();
    expect(screen.queryByText(/Descargar PDF/)).toBeNull();
  });

  // Ensayo del 27-11: el PDF generado en esta sesión se perdía al salir del
  // paso, y al volver tras mover el clip no había ni enlace ni aviso.
  it("el PDF generado aquí sobrevive a salir del paso y, si el plan cambió, ofrece regenerarlo", async () => {
    vi.mocked(api.report).mockResolvedValue({ pdf_url: "/data/sessions/s1/reports/nuevo_report.pdf?v=2" } as never);
    let ctl: ReturnType<typeof usePlanning> | null = null;
    function Seed({ children, ver }: { children: ReactNode; ver: boolean }) {
      const p = usePlanning();
      ctl = p;
      useEffect(() => { if (!p.sessionId) p.setSession("s1"); }, [p]);
      return p.sessionId && ver ? <>{children}</> : null;
    }
    const arbol = (ver: boolean) => (
      <PlanningProvider><Seed ver={ver}><ReportPanel onFinish={() => {}} /></Seed></PlanningProvider>
    );
    const { rerender } = render(arbol(true));
    fireEvent.change(await screen.findByLabelText("Cirujano responsable"), { target: { value: "Dr. Prueba" } });
    fireEvent.click(screen.getByText("Generar informe PDF"));
    await screen.findByText(/Descargar PDF/);

    rerender(arbol(false));                       // a Dispositivos
    await waitFor(() => expect(ctl).not.toBeNull());
    act(() => { ctl!.setDeviceMesh("clips", "/data/sessions/s1/meshes/clips.vtp?v=9"); });   // se mueve el clip
    rerender(arbol(true));                        // de vuelta al Informe

    expect(await screen.findByText("Regenerar informe PDF")).toBeInTheDocument();
    expect(screen.getByText(/El plan cambió desde que se generó este archivo/)).toBeInTheDocument();
  });

  it("un PDF generado con el plan guardado sale al día", async () => {
    montarReanudada({ pdf_url: "/data/sessions/s1/reports/vieja_report.pdf?v=1", pdf_current: true });
    await screen.findByText(/Descargar PDF/);
    expect(screen.getByText("Generar informe PDF")).toBeInTheDocument();
  });
});

/* F1-220: el resumen decía paciente, Ø, riesgo y recomendación, pero no por
   dónde se entra, qué dispositivo se eligió ni qué decidió el equipo; y
   «Riesgo (morfometría)» se leía como el riesgo del PHASES. */
describe("«Resumen del caso»", () => {
  function montarCon(seed: (p: ReturnType<typeof usePlanning>) => void) {
    function Seed({ children }: { children: ReactNode }) {
      const p = usePlanning();
      useEffect(() => { if (!p.sessionId) { p.setSession("s1"); seed(p); } }, [p]);
      return p.sessionId ? <>{children}</> : null;
    }
    return render(<PlanningProvider><Seed><ReportPanel onFinish={() => {}} /></Seed></PlanningProvider>);
  }

  it("lista abordaje, dispositivo elegido y decisión del equipo", async () => {
    vi.mocked(api.placedDevices).mockResolvedValueOnce({
      cleared: [], remaining: ["coils"], meshes_removed: 0, mesh_urls: {},
      strategy: "coils", placed_counts: { clips: 0, coils: 3, stent: 0, stent_cl: 0 },
    });
    vi.mocked(api.getTeamDecision).mockResolvedValueOnce(
      { team_decision: "endovascular", decided_by: "Comité neurovascular", other_text: "" });
    montarCon((p) => p.setTrajSaved({
      entry: [0, 0, 0], target: [3, 4, 0], depth_mm: 62.4, angle_deg: 18.2,
      corridor: { radius_mm: 5, vessels_crossed: [], nearest_branch_mm: null, nearest_branch_calibre_mm: 0,
        dense_tissue_mm: 0, dense_tissue_measurable: true, verdict: "viable", verdict_reason: "",
        findings: [], assumptions: [] },
    }));
    expect(await screen.findByText("Abordaje")).toBeInTheDocument();
    expect(screen.getByText("Corredor libre · 62 mm · 18°")).toBeInTheDocument();
    expect(screen.getByText("Dispositivo elegido")).toBeInTheDocument();
    expect(await screen.findByText("Coils · 3 en el plan")).toBeInTheDocument();
    expect(await screen.findByText("Endovascular · por Comité neurovascular")).toBeInTheDocument();
  });

  it("sin nada de eso dice «—» en cada fila", async () => {
    montarCon(() => {});
    await screen.findByText("Abordaje");
    for (const rotulo of ["Abordaje", "Dispositivo elegido", "Decisión del equipo"]) {
      const fila = screen.getByText(rotulo).parentElement!;
      expect(fila).toHaveTextContent("—");
    }
  });

  // 13-11: con un clip colocado y sin estrategia marcada, la fila decía «—»
  // y parecía que no había dispositivo; el PDF sí lo lista, como evaluado.
  it("sin estrategia marcada, dice lo que se ha evaluado y dónde marcarla", async () => {
    vi.mocked(api.placedDevices).mockResolvedValueOnce({
      cleared: [], remaining: ["clips"], meshes_removed: 0, mesh_urls: {},
      strategy: null, placed_counts: { clips: 1, coils: 0, stent: 0, stent_cl: 0 },
    });
    montarCon(() => {});
    expect(await screen.findByText("Sin marcar · 1 clip evaluado")).toBeInTheDocument();
    expect(screen.getByText(/Márcala en Dispositivos, «Estrategia del equipo»/)).toBeInTheDocument();
  });

  it("varias familias evaluadas sin estrategia: las nombra todas, en plural", async () => {
    vi.mocked(api.placedDevices).mockResolvedValueOnce({
      cleared: [], remaining: ["clips", "coils"], meshes_removed: 0, mesh_urls: {},
      strategy: null, placed_counts: { clips: 2, coils: 3, stent: 0, stent_cl: 1 },
    });
    montarCon(() => {});
    expect(await screen.findByText("Sin marcar · 2 clips, 3 coils y 1 stent evaluados")).toBeInTheDocument();
  });

  it("con estrategia marcada no sale la ayuda", async () => {
    vi.mocked(api.placedDevices).mockResolvedValueOnce({
      cleared: [], remaining: ["clips"], meshes_removed: 0, mesh_urls: {},
      strategy: "clips", placed_counts: { clips: 1, coils: 0, stent: 0, stent_cl: 0 },
    });
    montarCon(() => {});
    expect(await screen.findByText("Clips · 1 en el plan")).toBeInTheDocument();
    expect(screen.queryByText(/Márcala en Dispositivos/)).toBeNull();
  });

  it("el riesgo de la morfometría se distingue del PHASES", async () => {
    montarCon((p) => p.setMorphometry({ max_diameter_mm: 7, rupture_risk_label: "Alto" } as never));
    expect(await screen.findByText(/Etiqueta de forma \(AR, DNR, ondulación, elipticidad, cociente de tamaño\), sin validar como\s+predicción de rotura; no es el PHASES/))
      .toBeInTheDocument();
  });
});

/* F1-221: el campo arrancaba con el nombre de la cuenta; la del administrador
   firmaba el PDF como «Administrador». */
describe("«Cirujano responsable»", () => {
  const conCuenta = (user: Record<string, unknown>) => { auth.user = user; };

  it("con la cuenta admin el campo arranca vacío y el PDF pide el nombre", async () => {
    conCuenta({ username: "admin", full_name: "Administrador", role: "admin" });
    montar();
    const campo = await screen.findByLabelText("Cirujano responsable") as HTMLInputElement;
    expect(campo.value).toBe("");
    expect(screen.getByText("Generar informe PDF").closest("button")).toBeDisabled();
    expect(screen.getByText("Escribe el cirujano responsable")).toBeInTheDocument();
    fireEvent.change(campo, { target: { value: "Dra. Ruiz" } });
    expect(screen.getByText("Generar informe PDF").closest("button")).not.toBeDisabled();
    expect(screen.queryByText("Escribe el cirujano responsable")).toBeNull();
  });

  it("una cuenta de médico con nombre lo propone", async () => {
    conCuenta({ username: "jruiz", full_name: "Dra. Ruiz", role: "medico" });
    montar();
    const campo = await screen.findByLabelText("Cirujano responsable") as HTMLInputElement;
    expect(campo.value).toBe("Dra. Ruiz");
  });

  it("una cuenta de médico sin nombre no propone el usuario", async () => {
    conCuenta({ username: "jruiz", full_name: "  ", role: "medico" });
    montar();
    const campo = await screen.findByLabelText("Cirujano responsable") as HTMLInputElement;
    expect(campo.value).toBe("");
  });
});

/* F1-239 y F1-240: el botón guarda y cierra; el pie solo promete el vínculo
   con el paciente cuando hay caso. */
describe("guardar desde el informe", () => {
  function montarConCaso(caseId: number | null) {
    function Seed({ children }: { children: ReactNode }) {
      const p = usePlanning();
      useEffect(() => { if (!p.sessionId) { p.setSession("s1"); p.setCase(caseId); } }, [p]);
      return p.sessionId ? <>{children}</> : null;
    }
    return render(<PlanningProvider><Seed><ReportPanel onFinish={() => {}} /></Seed></PlanningProvider>);
  }

  it("el botón dice «Guardar y cerrar»", async () => {
    montarConCaso(null);
    expect(await screen.findByText("Guardar y cerrar")).toBeInTheDocument();
    expect(screen.queryByText("Guardar sesión")).toBeNull();
  });

  it("sin caso no promete el vínculo y remite a «Adjuntar a un caso»", async () => {
    montarConCaso(null);
    expect(await screen.findByText(
      "Sin caso, la sesión se guarda suelta: con «Adjuntar a un caso» queda ligada al paciente",
    )).toBeInTheDocument();
    expect(screen.queryByText(/se vincula al paciente/)).toBeNull();
  });

  it("con caso dice que se vincula", async () => {
    montarConCaso(4);
    expect(await screen.findByText("La sesión se vincula al paciente y estudio en la base de datos."))
      .toBeInTheDocument();
  });

  /* «Guardar y cerrar» guardaba por su cuenta (sin vaciar las anotaciones ni
     `overwrite_origin`) y cerraba aunque fallara a medias. Ahora usa el
     guardado que presta Workspace y solo cierra si devolvió true. */
  function montarConGuardado(saver: () => Promise<boolean>, onFinish: () => void) {
    function Seed({ children }: { children: ReactNode }) {
      const p = usePlanning();
      useEffect(() => {
        if (!p.sessionId) p.setSession("s1");
        p.registerSaver(saver);
      }, [p]);
      return p.sessionId ? <>{children}</> : null;
    }
    return render(<PlanningProvider><Seed><ReportPanel onFinish={onFinish} /></Seed></PlanningProvider>);
  }

  it("guarda con el guardado común y cierra", async () => {
    const saver = vi.fn(async () => true);
    const onFinish = vi.fn();
    montarConGuardado(saver, onFinish);
    fireEvent.click(await screen.findByText("Guardar y cerrar"));
    await waitFor(() => expect(onFinish).toHaveBeenCalledTimes(1));
    expect(saver).toHaveBeenCalledTimes(1);
    expect(api.saveSession).not.toHaveBeenCalled();
  });

  it("si el guardado falla no cierra y lo dice", async () => {
    const saver = vi.fn(async () => false);
    const onFinish = vi.fn();
    montarConGuardado(saver, onFinish);
    fireEvent.click(await screen.findByText("Guardar y cerrar"));
    expect(await screen.findByText(/No se pudo guardar la sesión y no se ha cerrado/)).toBeInTheDocument();
    expect(onFinish).not.toHaveBeenCalled();
    expect(screen.getByText("Guardar y cerrar").closest("button")).not.toBeDisabled();
  });
});

/* Notas, cirujano y capturas eran estado local: cambiar de paso desmonta el
   panel y volvían en blanco. */
describe("lo escrito sobrevive a cambiar de paso", () => {
  it("al volver a montar el panel en la misma sesión siguen las notas y el cirujano", async () => {
    auth.user = { username: "jruiz", full_name: "Dra. Ruiz", role: "medico" };
    const primera = montar();
    fireEvent.change(await screen.findByLabelText("Notas clínicas"), { target: { value: "Cuello ancho" } });
    fireEvent.change(screen.getByLabelText("Cirujano responsable"), { target: { value: "Dr. Soto" } });
    primera.unmount();
    montar();
    expect((await screen.findByLabelText("Notas clínicas") as HTMLInputElement).value).toBe("Cuello ancho");
    expect((screen.getByLabelText("Cirujano responsable") as HTMLInputElement).value).toBe("Dr. Soto");
  });
});

/* F1-222: la foto del informe encuadra la lesión y devuelve la cámara. */
describe("la captura 3D del informe", () => {
  it("encuadra con el encuadrador del visor antes de capturar y restaura después", async () => {
    auth.user = { username: "jruiz", full_name: "Dra. Ruiz", role: "medico" };
    const orden: string[] = [];
    const restaurar = vi.fn(() => { orden.push("restaurar"); });
    function Seed({ children }: { children: ReactNode }) {
      const p = usePlanning();
      useEffect(() => {
        if (!p.sessionId) {
          p.setSession("s1");
          p.setCaptureViewport(async () => { orden.push("capturar"); return "data:image/png;base64,QUJD"; });
          p.registerSceneFramer(() => { orden.push("encuadrar"); return restaurar; });
        }
      }, [p]);
      return p.sessionId ? <>{children}</> : null;
    }
    vi.mocked(api.report).mockResolvedValueOnce({ pdf_url: "/x.pdf", generated_at: "" } as never);
    render(<PlanningProvider><Seed><ReportPanel onFinish={() => {}} /></Seed></PlanningProvider>);
    fireEvent.click(await screen.findByText("Generar informe PDF"));
    await screen.findByText(/Descargar PDF/);
    expect(orden).toEqual(["encuadrar", "capturar", "restaurar"]);
    expect(vi.mocked(api.report).mock.calls.at(-1)?.[0]).toMatchObject({
      screenshot_png_b64: "QUJD", surgeon_name: "Dra. Ruiz",
    });
  });
});

describe("vista previa del PDF", () => {
  function montarConPdf(urls: { pdf_url?: string | null; pdf_current?: boolean } | null) {
    function Seed({ children }: { children: ReactNode }) {
      const p = usePlanning();
      useEffect(() => {
        if (!p.sessionId) { p.setSession("s1"); p.setReportUrls(urls); }
      }, [p]);
      return p.sessionId ? <>{children}</> : null;
    }
    return render(<PlanningProvider><Seed><ReportPanel onFinish={() => {}} /></Seed></PlanningProvider>);
  }

  it("con PDF en disco lo embebe y mantiene el enlace de descarga", async () => {
    montarConPdf({ pdf_url: "/data/sessions/s1/reports/vieja_report.pdf?v=1", pdf_current: true });
    const enlace = await screen.findByText("Descargar PDF →");
    const objeto = document.querySelector('object[type="application/pdf"]');
    expect(objeto).not.toBeNull();
    expect(objeto).toHaveAttribute("data", "/data/sessions/s1/reports/vieja_report.pdf?v=1");
    expect(enlace.closest("a")).toHaveAttribute("href", "/data/sessions/s1/reports/vieja_report.pdf?v=1");
  });

  it("sin PDF no hay objeto embebido", async () => {
    montarConPdf(null);
    await screen.findByText("Generar informe PDF");
    expect(document.querySelector('object[type="application/pdf"]')).toBeNull();
  });
});

describe("informe corto", () => {
  const decision = { recommendation: "CLIPAJE", recommendation_key: "clip", confidence: "Moderada", factors: [], clip_factors: [], endo_factors: [], missing_inputs: [], notes: [] } as never;
  const confirmada = { id: 1, source: "candidate", candidate_id: "cand-001" } as never;
  function montarCorto(conDecision: boolean) {
    function Seed({ children }: { children: ReactNode }) {
      const p = usePlanning();
      useEffect(() => { if (!p.sessionId) { p.setSession("s1"); if (conDecision) p.setTreatment(decision); } }, [p]);
      return p.sessionId ? <>{children}</> : null;
    }
    return render(<PlanningProvider><Seed><ReportPanel onFinish={() => {}} /></Seed></PlanningProvider>);
  }

  it("sin lesión confirmada está apagado y dice por qué", async () => {
    vi.mocked(api.currentLesion).mockResolvedValue(null);
    montarCorto(true);
    const b = await screen.findByRole("button", { name: "Informe corto" });
    await waitFor(() => expect(api.currentLesion).toHaveBeenCalled());
    expect(b).toBeDisabled();
    expect(b).toHaveAttribute("title", expect.stringMatching(/Confirma la lesión/));
  });

  it("con lesión pero sin decisión está apagado y dice por qué", async () => {
    vi.mocked(api.currentLesion).mockResolvedValue(confirmada);
    montarCorto(false);
    const b = await screen.findByRole("button", { name: "Informe corto" });
    await waitFor(() => expect(api.currentLesion).toHaveBeenCalled());
    expect(b).toBeDisabled();
    expect(b).toHaveAttribute("title", expect.stringMatching(/decisión terapéutica/));
  });

  it("manda la captura del visor, encuadrada como la del informe completo", async () => {
    const orden: string[] = [];
    function Seed({ children }: { children: ReactNode }) {
      const p = usePlanning();
      useEffect(() => {
        if (!p.sessionId) {
          p.setSession("s1"); p.setTreatment(decision);
          p.setCaptureViewport(async () => { orden.push("capturar"); return "data:image/png;base64,QUJD"; });
          p.registerSceneFramer(() => { orden.push("encuadrar"); return () => { orden.push("restaurar"); }; });
        }
      }, [p]);
      return p.sessionId ? <>{children}</> : null;
    }
    vi.mocked(api.currentLesion).mockResolvedValue(confirmada);
    vi.mocked(api.shortReport).mockResolvedValue({ pdf_url: "/data/s1/corto.pdf" } as never);
    const abrir = vi.spyOn(window, "open").mockReturnValue({ location: { href: "" }, close: vi.fn() } as never);
    render(<PlanningProvider><Seed><ReportPanel onFinish={() => {}} /></Seed></PlanningProvider>);
    const b = await screen.findByRole("button", { name: "Informe corto" });
    await waitFor(() => expect(b).toBeEnabled());
    fireEvent.click(b);
    await waitFor(() => expect(api.shortReport).toHaveBeenCalledWith("s1", expect.objectContaining({ screenshotB64: "QUJD" })));
    expect(orden).toEqual(["encuadrar", "capturar", "restaurar"]);
    abrir.mockRestore();
  });

  it("con lesión y decisión pide el informe corto y abre el PDF", async () => {
    vi.mocked(api.currentLesion).mockResolvedValue(confirmada);
    vi.mocked(api.shortReport).mockResolvedValue({ pdf_url: "/data/s1/corto.pdf" } as never);
    const pestana = { location: { href: "" }, close: vi.fn() };
    const abrir = vi.spyOn(window, "open").mockReturnValue(pestana as never);
    montarCorto(true);
    const b = await screen.findByRole("button", { name: "Informe corto" });
    await waitFor(() => expect(b).toBeEnabled());
    fireEvent.click(b);
    await waitFor(() => expect(api.shortReport).toHaveBeenCalledWith("s1", expect.anything()));
    expect(abrir).toHaveBeenCalledWith("", "_blank");
    await waitFor(() => expect(pestana.location.href).toBe("/data/s1/corto.pdf"));
    abrir.mockRestore();
  });

  it("si falla, cierra la pestaña y enseña el error", async () => {
    vi.mocked(api.currentLesion).mockResolvedValue(confirmada);
    vi.mocked(api.shortReport).mockRejectedValue(new Error("Falta la lesión"));
    const pestana = { location: { href: "" }, close: vi.fn() };
    const abrir = vi.spyOn(window, "open").mockReturnValue(pestana as never);
    montarCorto(true);
    const b = await screen.findByRole("button", { name: "Informe corto" });
    await waitFor(() => expect(b).toBeEnabled());
    fireEvent.click(b);
    expect(await screen.findByText("Falta la lesión")).toBeInTheDocument();
    expect(pestana.close).toHaveBeenCalled();
    abrir.mockRestore();
  });
});

describe("hoja para el paciente", () => {
  const confirmada = { id: 1, source: "candidate", candidate_id: "cand-001" } as never;
  const NOMBRE = "Hoja para el paciente";
  function montarHoja(orden: string[] = []) {
    function Seed({ children }: { children: ReactNode }) {
      const p = usePlanning();
      useEffect(() => {
        if (!p.sessionId) {
          p.setSession("s1");
          p.setCaptureViewport(async () => { orden.push("capturar"); return "data:image/png;base64,QUJD"; });
          p.registerSceneFramer((o) => { orden.push(o?.soloZona ? "encuadrar zona" : "encuadrar"); return () => { orden.push("restaurar"); }; });
        }
      }, [p]);
      return p.sessionId ? <>{children}</> : null;
    }
    return render(<PlanningProvider><Seed><ReportPanel onFinish={() => {}} /></Seed></PlanningProvider>);
  }
  async function pulsar() {
    const b = await screen.findByRole("button", { name: NOMBRE });
    await waitFor(() => expect(b).toBeEnabled());
    fireEvent.click(b);
    return b;
  }

  it("sin lesión confirmada está apagado y dice por qué", async () => {
    vi.mocked(api.currentLesion).mockResolvedValue(null);
    montarHoja();
    const b = await screen.findByRole("button", { name: NOMBRE });
    await waitFor(() => expect(api.currentLesion).toHaveBeenCalled());
    expect(b).toBeDisabled();
    expect(b).toHaveAttribute("title", expect.stringMatching(/Confirma la lesión/));
  });

  it("con lesión y sin decisión ya se puede pedir: manda la foto de la lesión y el día", async () => {
    vi.mocked(api.currentLesion).mockResolvedValue(confirmada);
    vi.mocked(api.patientSheet).mockResolvedValue({ pdf_url: "/data/s1/paciente.pdf" } as never);
    const pestana = { location: { href: "" }, close: vi.fn() };
    const abrir = vi.spyOn(window, "open").mockReturnValue(pestana as never);
    const orden: string[] = [];
    montarHoja(orden);
    await pulsar();
    await waitFor(() => expect(api.patientSheet).toHaveBeenCalledWith("s1", {
      screenshotB64: "QUJD", fecha: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    }));
    expect(orden).toEqual(["encuadrar zona", "capturar", "restaurar"]);
    await waitFor(() => expect(pestana.location.href).toBe("/data/s1/paciente.pdf"));
    abrir.mockRestore();
  });

  it("mientras se genera lo dice y no se puede pulsar otra vez", async () => {
    vi.mocked(api.currentLesion).mockResolvedValue(confirmada);
    let acabar: (r: never) => void = () => {};
    vi.mocked(api.patientSheet).mockReturnValue(new Promise((r) => { acabar = r; }));
    const abrir = vi.spyOn(window, "open").mockReturnValue({ location: { href: "" }, close: vi.fn() } as never);
    montarHoja();
    const b = await pulsar();
    expect(b).toBeDisabled();
    expect(b).toHaveTextContent("Generando…");
    await waitFor(() => expect(api.patientSheet).toHaveBeenCalled());
    await act(async () => { acabar({ pdf_url: "/x.pdf" } as never); });
    expect(await screen.findByRole("button", { name: NOMBRE })).toBeEnabled();
    abrir.mockRestore();
  });

  it("si el navegador no deja abrir la pestaña, ofrece el enlace", async () => {
    vi.mocked(api.currentLesion).mockResolvedValue(confirmada);
    vi.mocked(api.patientSheet).mockResolvedValue({ pdf_url: "/data/s1/paciente.pdf" } as never);
    const abrir = vi.spyOn(window, "open").mockReturnValue(null);
    montarHoja();
    await pulsar();
    expect(await screen.findByRole("link", { name: "Abrir hoja para el paciente" })).toHaveAttribute("href", "/data/s1/paciente.pdf");
    abrir.mockRestore();
  });

  it("si falla, cierra la pestaña y enseña el error", async () => {
    vi.mocked(api.currentLesion).mockResolvedValue(confirmada);
    vi.mocked(api.patientSheet).mockRejectedValue(new Error("Falta confirmar la lesión"));
    const pestana = { location: { href: "" }, close: vi.fn() };
    const abrir = vi.spyOn(window, "open").mockReturnValue(pestana as never);
    montarHoja();
    await pulsar();
    expect(await screen.findByText("Falta confirmar la lesión")).toBeInTheDocument();
    expect(pestana.close).toHaveBeenCalled();
    abrir.mockRestore();
  });
});
