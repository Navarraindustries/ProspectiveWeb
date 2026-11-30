/* The morphometry table reports two groups that fail independently.

   The bug this pins: with an open sac mesh the backend nulls the VOLUME group
   but keeps a perfectly good neck. The table gated every field on the combined
   `reliable` flag, so it showed «—» and «sin medir» for a neck of 7.0 mm and a
   DNR of 1.58 — while the 3D legend, which consulted no flag at all, went on
   annotating those same numbers over the scene. One screen, two answers. */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const setClinicalSite = vi.fn(async (_sid: string, site: string) =>
  ({ site, cleared: [] as string[], recalculated: [] as string[], pending: [] as string[] }));
vi.mock("../../api/client", () => ({
  api: {
    morphometry: vi.fn().mockRejectedValue(new Error("no auto-run in test")),
    morphometryNeckPlane: vi.fn(),
    longitudinal: vi.fn().mockRejectedValue(new Error("sin seguimiento")),
    followupStudies: vi.fn().mockResolvedValue([]),
    setClinicalSite: (sid: string, site: string) => setClinicalSite(sid, site),
  },
}));

import { api } from "../../api/client";
import { MorphometryPanel, avisoCorteTexto, margenTexto, notaMargen, siteChangeNotice } from "./MorphometryPanel";
import { nearCut } from "./diameterCut";
import { PlanningProvider, usePlanning } from "../../store/planning";
import type { MorphometryResult } from "../../api/types";

/** An open-cap measurement: volume group nulled, neck group measured. */
const openCap: MorphometryResult = {
  volume_mm3: 0, surface_area_mm2: 225.3, eq_sphere_diam_mm: 0,
  max_diameter_mm: 11.0, bbox_w_mm: 8, bbox_h_mm: 6,
  neck_mm: 7.0, dome_height_mm: 7.9,
  dnr: 1.58, ar: 1.13, bf: 1.58,
  compactness: 0, ui: 0, ei: 0, nsi: 0, sr: 0,
  rupture_risk_label: "Moderado",
  reliable: false, volume_valid: false, neck_valid: true,
  neck_source: "auto", neck_tilt_deg: 0, warning: null,
  centroid: { x: 0, y: 0, z: 0 }, principal_axis: [0, 0, 1],
  neck_origin: { x: 0, y: 0, z: 0 },
} as unknown as MorphometryResult;

function withMorphometry(m: MorphometryResult) {
  function Seed({ children }: { children: ReactNode }) {
    const { setSession, setMorphometry, sessionId } = usePlanning();
    useEffect(() => {
      if (!sessionId) { setSession("s1"); setMorphometry(m); }
    }, [sessionId, setSession, setMorphometry]);
    return <>{children}</>;
  }
  return render(
    <PlanningProvider>
      <Seed><MorphometryPanel onNext={() => {}} /></Seed>
    </PlanningProvider>,
  );
}

describe("an open sac mesh with a valid neck", () => {
  it("still shows the neck it measured", async () => {
    withMorphometry(openCap);
    expect(await screen.findByText("7,0")).toBeInTheDocument();
  });

  it("still shows the dome height and the neck-derived ratios", async () => {
    withMorphometry(openCap);
    expect(await screen.findByText("7,9")).toBeInTheDocument();
    // DNR and BF share a definition (Ø máx / cuello), so 1.58 appears twice.
    expect(screen.getAllByText("1,58").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("1,13")).toBeInTheDocument();   // AR
  });

  it("hides the volume it could not measure", async () => {
    withMorphometry(openCap);
    await screen.findByText("7,0");
    // F1-159: el área de una malla abierta tampoco es la del saco: «—» como
    // el resto del grupo (antes salía 225.3 como si fuera una medida).
    expect(screen.queryByText("225,3")).not.toBeInTheDocument();
    expect(screen.queryByText("0,0")).not.toBeInTheDocument();
  });
});

describe("a degenerate neck on a closed sac", () => {
  const badNeck = {
    ...openCap, volume_mm3: 310.2, eq_sphere_diam_mm: 8.4, compactness: 0.72,
    neck_mm: 0, dome_height_mm: 0, dnr: 0, ar: 0, bf: 0,
    volume_valid: true, neck_valid: false,
  } as unknown as MorphometryResult;

  it("shows the volume and hides only the neck group", async () => {
    withMorphometry(badNeck);
    expect(await screen.findByText("310,2")).toBeInTheDocument();
    // The neck-derived rows must not report the zeros they were nulled to.
    expect(screen.getAllByText("sin medir").length).toBeGreaterThanOrEqual(3);
  });
});

describe("una cifra que no es un número", () => {
  const roto = {
    ...openCap, volume_valid: true, neck_valid: true,
    volume_mm3: -0, surface_area_mm2: -0.01, eq_sphere_diam_mm: NaN,
    neck_mm: NaN, dome_height_mm: NaN, dnr: NaN, ar: NaN, bf: NaN,
    compactness: NaN, ui: NaN, ei: NaN, nsi: NaN, sr: NaN, max_diameter_mm: 11.0,
  } as unknown as MorphometryResult;

  it("se pinta como «—» o «0,0», nunca como «NaN» ni «-0,0»", async () => {
    const { container } = withMorphometry(roto);
    expect(await screen.findByText("11,0")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/NaN|-0,0/);
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3);
    expect(screen.getAllByText("0,0").length).toBeGreaterThanOrEqual(2);
  });
});

describe("a fully valid measurement", () => {
  const good = {
    ...openCap, volume_mm3: 310.2, eq_sphere_diam_mm: 8.4, compactness: 0.72,
    reliable: true, volume_valid: true, neck_valid: true,
  } as unknown as MorphometryResult;

  it("reports both groups with no «sin medir» badges", async () => {
    withMorphometry(good);
    expect(await screen.findByText("7,0")).toBeInTheDocument();
    expect(screen.getByText("310,2")).toBeInTheDocument();
    expect(screen.queryByText("sin medir")).not.toBeInTheDocument();
  });
});

describe("SR con el cuello estimado", () => {
  // El SR se divide por la arteria madre, medida justo bajo el cuello: con un
  // cuello automático esa referencia es frágil y la cifra no puede salir con
  // un «Alto» que parezca un hallazgo.
  const conSr = (neck_source: "auto" | "manual", sr: number) => ({
    ...openCap, sr, neck_source,
    volume_mm3: 310.2, reliable: true, volume_valid: true, neck_valid: true,
  } as unknown as MorphometryResult);

  const indices = async () => fireEvent.click(await screen.findByText("Índices"));

  it("lo marca orientativo y dice por qué", async () => {
    withMorphometry(conSr("auto", 3.6));
    await indices();
    expect(await screen.findByText("orientativo")).toBeInTheDocument();
    expect(screen.queryByText("Alto")).not.toBeInTheDocument();
    expect(screen.getByText(/SR orientativo: el cuello está estimado/)).toBeInTheDocument();
  });

  it("con el borde marcado a mano vuelve a valorarlo", async () => {
    withMorphometry(conSr("manual", 3.6));
    await indices();
    expect(await screen.findByText("3,60")).toBeInTheDocument();
    expect(screen.queryByText("orientativo")).not.toBeInTheDocument();
    expect(screen.queryByText(/SR orientativo/)).not.toBeInTheDocument();
  });
});

/* PHASES, ELAPSS y UIATS pasaron a Decisión el 11-11 (EscalasClinicas.test.tsx). */
describe("las pestañas de Morfometría", () => {
  it("son Métricas, Índices y Seguimiento; las escalas ya no están aquí", async () => {
    withMorphometry(openCap);
    await screen.findByText("7,0");
    for (const t of ["Métricas", "Índices", "Seguimiento"]) expect(screen.getByRole("tab", { name: t })).toBeInTheDocument();
    for (const t of ["PHASES", "ELAPSS", "UIATS"]) expect(screen.queryByRole("tab", { name: t })).toBeNull();
  });
});

describe("partes finas que inflan el Ø máximo", () => {
  const inflado = {
    ...openCap, max_diameter_mm: 8.7, body_max_diameter_mm: 5.0,
    reliable: true, volume_valid: true, neck_valid: true,
    warning: "El saco aislado incluye partes finas (ramas o ruido) que inflan el Ø máximo: 8.7 mm frente a 5.0 mm del cuerpo del aneurisma.",
  } as unknown as MorphometryResult;

  it("enseña el aviso aunque el cuello sea válido, y la cifra del cuerpo", async () => {
    // El aviso solo salía con el cuello inválido: este, y los de «cuello mayor
    // que el saco» o el del recorte, llegaban y no se veían.
    withMorphometry(inflado);
    expect(await screen.findByText(/inflan el Ø máximo/)).toBeInTheDocument();
    expect(screen.getByText("Ø máximo del cuerpo (sin ramas finas)")).toBeInTheDocument();
    expect(screen.getByText("5,0")).toBeInTheDocument();
  });
});

/* F1-13 / F1-157: el Ø máximo salía como cifra firme aunque estuviera a medio
   milímetro del corte de 10 mm, o midiera vaso padre. */
describe("el Ø máximo junto a un corte", () => {
  const cerca = { ...openCap, max_diameter_mm: 9.5 } as unknown as MorphometryResult;

  it("9,5 mm muestra el aviso de corte", async () => {
    withMorphometry(cerca);
    expect(await screen.findByText(/junto al corte de 10 mm/)).toBeInTheDocument();
  });

  it("11,0 mm no avisa", async () => {
    withMorphometry(openCap);
    await screen.findByText("7,0");
    expect(screen.queryByText(/junto al corte/)).not.toBeInTheDocument();
  });

  it("dice si el Ø del cuerpo cae al otro lado del corte", async () => {
    withMorphometry({ ...openCap, max_diameter_mm: 10.9, body_max_diameter_mm: 9.5 } as unknown as MorphometryResult);
    expect((await screen.findByText(/junto al corte de 10 mm/)).textContent).toContain("Ø del cuerpo (9,5 mm)");
  });

  it("con el saco hasta el límite del recorte, las medidas son provisionales", async () => {
    withMorphometry({
      ...openCap,
      warning: "El saco aislado llega hasta el límite del recorte: el plano de cuello dejó entrar vaso padre, así que Ø máximo, volumen y los índices describen arteria además de aneurisma.",
    } as unknown as MorphometryResult);
    await screen.findByText("7,0");
    expect(screen.getAllByText("provisional").length).toBeGreaterThanOrEqual(1);
  });
});

/* F1-151 / F1-68: «Riesgo Alto» se leía como riesgo de rotura (PHASES), y es una
   etiqueta de forma. */
describe("el riesgo morfométrico", () => {
  it("la fila «Riesgo morfométrico (forma)» existe y no dice «PHASES»", async () => {
    withMorphometry(openCap);
    const rotulo = await screen.findByText("Riesgo morfométrico (forma)");
    const fila = rotulo.closest("[data-fila-riesgo]") as HTMLElement;
    expect(fila).not.toBeNull();
    expect(fila.textContent).toContain("Moderado");
    expect(fila.textContent).not.toContain("PHASES");
  });

  it("la insignia de cabecera dice «morfométrico»", async () => {
    withMorphometry(openCap);
    expect(await screen.findByText("Riesgo morfométrico moderado")).toBeInTheDocument();
  });

  it("malla abierta sin índices muestra «Sin medir»", async () => {
    withMorphometry({ ...openCap, neck_valid: false, volume_valid: false } as unknown as MorphometryResult);
    await screen.findByText("Riesgo morfométrico (forma)");
    expect(screen.getAllByText("Sin medir").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("Riesgo morfométrico moderado")).not.toBeInTheDocument();
  });
});

/* F1-162: la insignia decía «Cuello ancho» con un BF alto, que es justo el
   cuello relativamente estrecho. */
describe("el sentido del BF", () => {
  it("BF 1,65 dice «Cuello estrecho»", async () => {
    withMorphometry({ ...openCap, bf: 1.65 } as unknown as MorphometryResult);
    expect(await screen.findByText("Cuello estrecho")).toBeInTheDocument();
    expect(screen.queryByText("Cuello ancho")).not.toBeInTheDocument();
  });

  it("BF 5 no dice «Cuello ancho»", async () => {
    withMorphometry({ ...openCap, bf: 5 } as unknown as MorphometryResult);
    await screen.findByText("7,0");
    expect(screen.queryByText("Cuello ancho")).not.toBeInTheDocument();
  });
});

/* F1-160 / F1-161: la insignia y la etiqueta de riesgo cortaban en sitios
   distintos, y el corte no se veía. */
describe("un umbral por índice, a la vista", () => {
  it("el DNR lleva su umbral y su fuente en el tooltip", async () => {
    withMorphometry(openCap);
    const fila = (await screen.findByText("DNR")).closest("[title]") as HTMLElement;
    expect(fila.title).toContain("1,6");
    expect(fila.title).toContain("2,0");
  });

  it("el AR lleva su umbral en el tooltip", async () => {
    withMorphometry(openCap);
    const fila = (await screen.findByText("AR")).closest("[title]") as HTMLElement;
    expect(fila.title).toContain("1,2");
    expect(fila.title).toContain("1,6");
  });

  it("«Undulación» pasa a «Ondulación» (F1-163)", async () => {
    withMorphometry({ ...openCap, volume_valid: true } as unknown as MorphometryResult);
    fireEvent.click(await screen.findByText("Índices"));
    expect(await screen.findByText("UI · Ondulación")).toBeInTheDocument();
  });
});

/* F1-165: la localización se pedía en PHASES, ELAPSS, UIATS y Decisión, con
   cuatro listas y cuatro valores por defecto. Ahora se elige una vez. */
describe("la localización, una sola vez", () => {
  it("hay un único «Localización»", async () => {
    withMorphometry(openCap);
    await screen.findByText("7,0");
    expect(screen.getAllByLabelText("Localización")).toHaveLength(1);
  });

  it("elegirla la guarda con la sesión (PHASES la hereda en Decisión)", async () => {
    withMorphometry(openCap);
    await screen.findByText("7,0");
    fireEvent.change(screen.getByLabelText("Localización"),
      { target: { value: "Tronco basilar" } });
    expect(setClinicalSite).toHaveBeenCalledWith("s1", "Tronco basilar");
  });
});

/* F1-174: «Basilar (punta, tronco o AICA)» juntaba tres sitios con perforantes
   distintas. El menú ofrece los tres; el valor antiguo solo aparece si una
   sesión guardada lo trae, y pide precisarlo en vez de traducirse solo. */
describe("punta, tronco y AICA por separado", () => {
  const opciones = () => Array.from(
    (screen.getByLabelText("Localización") as HTMLSelectElement).options).map((o) => o.text);

  it("el menú ofrece las tres y no la entrada que las juntaba", async () => {
    withMorphometry(openCap);
    await screen.findByText("7,0");
    expect(opciones()).toEqual(expect.arrayContaining(["Punta basilar", "Tronco basilar", "AICA"]));
    expect(opciones().some((t) => t.startsWith("Basilar"))).toBe(false);
  });

  it("una sesión con el valor antiguo lo enseña sin precisar y ofrece las tres", async () => {
    withMorphometry({ ...openCap, site: "Basilar (punta, tronco o AICA)" } as MorphometryResult);
    await screen.findByText("7,0");
    const sel = screen.getByLabelText("Localización") as HTMLSelectElement;
    expect(sel.value).toBe("Basilar (punta, tronco o AICA)");
    expect(sel.options[sel.selectedIndex]!.text)
      .toBe("Basilar (sin precisar: elige punta, tronco o AICA)");
    expect(opciones()).toEqual(expect.arrayContaining(["Punta basilar", "Tronco basilar", "AICA"]));
    // No se ha guardado nada por abrir la pantalla: la traducción no es automática.
    expect(setClinicalSite).not.toHaveBeenCalledWith("s1", "Punta basilar");
  });
});

/* Revisión de la Tarea 2: cambiar la localización borraba en silencio. Ahora
   el servidor recalcula lo que cambia de categoría y la pantalla dice qué ha
   pasado con cada cosa. */
describe("cambiar la localización lo dice", () => {
  it("nombra lo borrado, lo recalculado y lo que queda sin categoría", () => {
    expect(siteChangeNotice({ cleared: ["Decisión"], recalculated: ["PHASES", "UIATS"], pending: [] }))
      .toBe("Se ha borrado: Decisión — vuelve a calcularla. Recalculados con la nueva localización: PHASES, UIATS.");
    expect(siteChangeNotice({ cleared: [], recalculated: [], pending: ["PHASES", "ELAPSS"] }))
      .toContain("Sin categoría para esta localización: PHASES, ELAPSS.");
    expect(siteChangeNotice({ cleared: [], recalculated: [], pending: [] })).toBe("");
  });

  it("el mensaje aparece bajo el selector", async () => {
    setClinicalSite.mockResolvedValueOnce(
      { site: "Tronco basilar", cleared: ["Decisión"], recalculated: ["PHASES"], pending: [] });
    withMorphometry(openCap);
    await screen.findByText("7,0");
    fireEvent.change(screen.getByLabelText("Localización"),
      { target: { value: "Tronco basilar" } });
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Se ha borrado: Decisión — vuelve a calcularla. Recalculados con la nueva localización: PHASES.");
  });
});


/* ── Arreglos F1a, tarea 19: paso 4 ───────────────────────────────────── */

let store: ReturnType<typeof usePlanning> | null = null;
function withStore(m: MorphometryResult) {
  function Seed({ children }: { children: ReactNode }) {
    const p = usePlanning();
    store = p;
    useEffect(() => {
      if (!p.sessionId) { p.setSession("s1"); p.setMorphometry(m); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [p.sessionId]);
    return <>{children}</>;
  }
  return render(<PlanningProvider><Seed><MorphometryPanel onNext={() => {}} /></Seed></PlanningProvider>);
}

const valid = {
  ...openCap, volume_mm3: 310.2, surface_area_mm2: 225.3, eq_sphere_diam_mm: 8.4, compactness: 0.72,
  ei: 0.41, nsi: 0.28, reliable: true, volume_valid: true, neck_valid: true,
} as unknown as MorphometryResult;

describe("F1-153: «Marcar cuello» dice dónde pinchar y dónde quedó", () => {
  it("tras marcar se ve la coordenada", async () => {
    withStore(openCap);
    const boton = await screen.findByRole("button", { name: /Marcar cuello/ });
    expect(boton).toHaveAttribute("title", "Haz clic en la unión del saco con el vaso");
    act(() => { store!.setNeckOrigin([1.23, 4.56, -7.89]); store!.setNeckDome([0, 9.04, 2]); });
    expect(await screen.findByText("(1,2; 4,6; −7,9) mm")).toBeInTheDocument();
    expect(screen.getByText("(0,0; 9,0; 2,0) mm")).toBeInTheDocument();
    // La muestra del color de la bola del 3D, junto a cada coordenada.
    expect(screen.getByLabelText("Color de la marca de cuello")).toHaveStyle({ background: "rgb(217, 89, 217)" });
    expect(screen.getByLabelText("Color de la marca de ápice")).toBeInTheDocument();
  });
});

describe("F1-155: el borde del cuello se marca y se termina con botones aparte", () => {
  it("tres clics y «Terminar» envían tres puntos", async () => {
    vi.mocked(api.morphometryNeckPlane).mockResolvedValue(valid);
    withStore(openCap);
    fireEvent.click(await screen.findByRole("button", { name: "Marcar borde del cuello" }));
    expect(store!.pickMode).toBe("neck_rim");
    // Los tres clics en el 3D los añade el visor al store.
    act(() => { store!.setNeckRim([[0, 3, 1], [1, 3, 0], [0, 3, -1]]); });
    expect(await screen.findByText("Marcando borde · 3 puntos")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Terminar borde" }));
    expect(store!.pickMode).toBeNull();
    expect(screen.queryByRole("button", { name: "Terminar borde" })).toBeNull();
    expect(screen.getByText("3 puntos de borde")).toBeInTheDocument();
    act(() => { store!.setNeckDome([0, 7, 0]); });
    fireEvent.click(screen.getByRole("button", { name: "Medir saco cerrado" }));
    await waitFor(() => expect(api.morphometryNeckPlane).toHaveBeenCalled());
    const body = vi.mocked(api.morphometryNeckPlane).mock.calls.at(-1)![1];
    expect(body.rim_points).toHaveLength(3);
  });
});

describe("F1-156: la medida hecha alrededor de las marcas lo dice", () => {
  it("tras medir con marcas, el rótulo dice «medida manual»", async () => {
    withStore({ ...valid, neck_source: "manual" } as MorphometryResult);
    expect(await screen.findByText(/Saco cerrado medido alrededor de las marcas/)).toBeInTheDocument();
    expect(screen.getByText("medida manual")).toBeInTheDocument();
  });
});

describe("F1-164: los índices de forma, plegados y explicados", () => {
  it("los índices de forma tienen tooltip", async () => {
    withStore(valid);
    fireEvent.click(await screen.findByText("Índices"));
    expect(screen.queryByText("EI · Elipticidad")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Más índices/ }));
    const tip = (label: string) => screen.getByText(label).closest("[title]")!.getAttribute("title");
    expect(tip("EI · Elipticidad")).toMatch(/^Elipticidad: cuánto se aparta de una semiesfera la envolvente convexa.*Alto desde 0,35/);
    expect(tip("NSI · No-esfericidad")).toMatch(/^No-esfericidad: cuánto se aparta el saco de una semiesfera/);
    expect(tip("Compacidad (Wadell)")).toBe("Wadell: 1 es una esfera; valores bajos indican lobulación");
    expect(tip("Ø esfera equivalente")).toBe("Diámetro de la esfera con el mismo volumen");
  });
});

describe("F1-166: la sesión actual en «Seguimiento»", () => {
  const entry = (session_date: string, session_label: string) => ({
    session_date, session_label, max_diameter_mm: 10.9, neck_mm: 4, volume_mm3: 300, ar: 0.91, dnr: 2,
    rupture_risk_label: "Alto",
  });
  const seguimiento = async () => fireEvent.click(await screen.findByText("Seguimiento"));

  it("con una sola sesión no hay fila sin rótulo", async () => {
    vi.mocked(api.longitudinal).mockResolvedValueOnce({
      patient_id: 1, entries: [entry("2026-10-10", "Estudio actual")], deltas: [],
      growth_alert: false, growth_alert_message: null,
    });
    withStore(valid);
    await seguimiento();
    expect(await screen.findByText(/Sin sesiones previas guardadas/)).toBeInTheDocument();
    expect(screen.queryByText("2026-10-10")).toBeNull();
  });

  it("con dos, la actual dice «esta sesión»", async () => {
    vi.mocked(api.longitudinal).mockResolvedValueOnce({
      patient_id: 1, entries: [entry("2026-04-01", "Control"), entry("2026-10-10", "Estudio actual")],
      deltas: [], growth_alert: false, growth_alert_message: null,
    });
    withStore(valid);
    await seguimiento();
    expect(await screen.findByText("esta sesión · 2026-10-10")).toBeInTheDocument();
    expect(screen.getByText("2026-04-01")).toBeInTheDocument();
  });
});

describe("F1-171: avanzar con una medida no fiable", () => {
  it("con `reliable=false` sale el aviso", async () => {
    withStore(openCap);
    const boton = await screen.findByRole("button", { name: /Continuar a decisión/ });
    expect(boton).toBeEnabled();
    expect(screen.getByText("La medida no es fiable: marca cuello y ápice antes de decidir")).toBeInTheDocument();
  });
  it("con una medida fiable no hay aviso", async () => {
    withStore(valid);
    await screen.findByRole("button", { name: /Continuar a decisión/ });
    expect(screen.queryByText(/La medida no es fiable/)).toBeNull();
  });
});

/* Navegabilidad: lo que borra la decisión pregunta antes, el cálculo que falla
   se puede repetir y el botón apagado dice por qué. */
const decision = { recommendation: "CLIPAJE", recommendation_key: "clip" } as never;

describe("cambiar la localización con una decisión calculada", () => {
  it("pregunta antes y no guarda hasta confirmar", async () => {
    setClinicalSite.mockClear();
    withStore(openCap);
    await screen.findByText("7,0");
    act(() => { store!.setTreatment(decision); });
    fireEvent.change(screen.getByLabelText("Localización"), { target: { value: "Tronco basilar" } });
    const dialogo = screen.getByRole("alertdialog", { name: "¿Cambiar la localización?" });
    expect(dialogo).toHaveTextContent("La recomendación de tratamiento");
    expect(setClinicalSite).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cambiar y borrar la decisión" }));
    await waitFor(() => expect(setClinicalSite).toHaveBeenCalledWith("s1", "Tronco basilar"));
  });

  it("sin decisión no pregunta", async () => {
    setClinicalSite.mockClear();
    withStore(openCap);
    await screen.findByText("7,0");
    fireEvent.change(screen.getByLabelText("Localización"), { target: { value: "Tronco basilar" } });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(setClinicalSite).toHaveBeenCalledWith("s1", "Tronco basilar");
  });
});

describe("volver a medir el saco con una decisión calculada", () => {
  it("pregunta antes de medir", async () => {
    vi.mocked(api.morphometryNeckPlane).mockClear();
    vi.mocked(api.morphometryNeckPlane).mockResolvedValue(valid);
    withStore(openCap);
    await screen.findByText("7,0");
    act(() => {
      store!.setTreatment(decision);
      store!.setNeckRim([[0, 3, 1], [1, 3, 0], [0, 3, -1]]);
      store!.setNeckDome([0, 7, 0]);
    });
    fireEvent.click(screen.getByRole("button", { name: "Medir saco cerrado" }));
    expect(screen.getByRole("alertdialog", { name: "¿Volver a medir el saco?" })).toHaveTextContent("recomendación de tratamiento");
    expect(api.morphometryNeckPlane).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Medir y borrar la decisión" }));
    await waitFor(() => expect(api.morphometryNeckPlane).toHaveBeenCalledTimes(1));
  });
});

describe("el cálculo automático que falla", () => {
  function sinMedida() {
    function Seed({ children }: { children: ReactNode }) {
      const p = usePlanning();
      useEffect(() => { if (!p.sessionId) p.setSession("s1"); }, [p]);
      return p.sessionId ? <>{children}</> : null;
    }
    return render(<PlanningProvider><Seed><MorphometryPanel onNext={() => {}} /></Seed></PlanningProvider>);
  }

  it("ofrece «Reintentar», que vuelve a pedirlo, y el pie dice por qué no se continúa", async () => {
    vi.mocked(api.morphometry).mockClear();
    sinMedida();
    const reintentar = await screen.findByRole("button", { name: "Reintentar" });
    expect(screen.getByText("no auto-run in test")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Continuar a decisión/ })).toBeDisabled();
    expect(screen.getByText("Sin medida no se puede decidir: reintenta el cálculo")).toBeInTheDocument();
    const antes = vi.mocked(api.morphometry).mock.calls.length;
    vi.mocked(api.morphometry).mockResolvedValueOnce(valid);
    fireEvent.click(reintentar);
    expect(await screen.findByText("7,0")).toBeInTheDocument();
    expect(vi.mocked(api.morphometry).mock.calls.length).toBe(antes + 1);
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull();
  });
});

/* P17: el Ø máximo es la mayor distancia entre dos puntos del saco; el DNR y el
   BF usan el ancho del domo paralelo al cuello, y EI y NSI necesitan el cuello
   porque se calculan sin el disco del cuello (Raghavan 2005). */
describe("P17: tamaño, ancho del domo, EI y NSI", () => {
  it("el Ø máximo dice que es la mayor distancia del saco", async () => {
    withMorphometry(openCap);
    const fila = (await screen.findByText("Ø máximo")).closest("[title]") as HTMLElement;
    expect(fila.title).toMatch(/mayor distancia entre dos puntos del saco/i);
  });

  it("enseña el ancho del domo con el cuello válido", async () => {
    withMorphometry({ ...openCap, dome_width_mm: 6.3 } as unknown as MorphometryResult);
    expect(await screen.findByText("Ancho del domo")).toBeInTheDocument();
    expect(screen.getByText("6,3")).toBeInTheDocument();
  });

  it("el DNR se explica con el ancho del domo, no con el Ø máximo", async () => {
    withMorphometry(openCap);
    const fila = (await screen.findByText("DNR")).closest("[title]") as HTMLElement;
    expect(fila.title).toContain("ancho del domo");
    expect(fila.title).not.toContain("Ø máximo ÷");
  });

  it("sin cuello, EI y NSI salen sin medir aunque el volumen valga", async () => {
    withMorphometry({
      ...openCap, volume_mm3: 310.2, volume_valid: true, neck_valid: false,
      ei: 0.2, nsi: 0.15,
    } as unknown as MorphometryResult);
    fireEvent.click(await screen.findByText("Índices"));
    // El plegable recuerda si quedó abierto (storageKey) en otra prueba.
    if (!screen.queryByText("EI · Elipticidad")) {
      fireEvent.click(screen.getByRole("button", { name: /Más índices/ }));
    }
    const ei = screen.getByText("EI · Elipticidad").closest("[title]") as HTMLElement;
    expect(ei.textContent).toContain("—");
    const nsi = screen.getByText("NSI · No-esfericidad").closest("[title]") as HTMLElement;
    expect(nsi.textContent).toContain("—");
  });
});

/* El médico que trabajó en Japón pidió que la herramienta rinda con estudios
   de 64 filas: con un vóxel de 1 mm el margen dobla al de uno de 0,5. El
   informe lo decía en una nota; la pantalla, junto a cada cifra. */
describe("el margen de error junto a cada cifra", () => {
  const margen = { lineal_mm: 0.62, volumen_mm3: 69.84, area_mm2: 33.26, dnr: 0.21, ar: 0.17, bf: 0.21 };
  const conMargen = {
    ...openCap, volume_mm3: 310.2, eq_sphere_diam_mm: 8.4, compactness: 0.72,
    volume_valid: true, neck_valid: true, margen,
  } as unknown as MorphometryResult;

  const margenes = (c: HTMLElement) => [...c.querySelectorAll("[data-margen]")].map((e) => e.textContent?.trim());

  it("cada longitud, el volumen, el área y los cocientes llevan su ±", async () => {
    const { container } = withMorphometry(conMargen);
    await screen.findByText("310,2");
    // Ø máximo, cuello y altura (0,6), volumen, área, DNR, AR y BF.
    expect(margenes(container)).toEqual(["± 0,6", "± 0,6", "± 0,6", "± 69,8", "± 33,3", "± 0,21", "± 0,17", "± 0,21"]);
  });

  it("una nota dice de dónde sale y qué no cuenta", async () => {
    const { container } = withMorphometry(conMargen);
    await screen.findByText("310,2");
    const nota = container.querySelector("[data-nota-margen]")?.textContent ?? "";
    expect(nota).toContain("0,62 mm");
    expect(nota).toContain("No cuenta el umbral de la segmentación");
  });

  it("una fila sin medir no lleva margen", async () => {
    const abierta = { ...openCap, margen: { ...margen, volumen_mm3: null, area_mm2: null } } as unknown as MorphometryResult;
    const { container } = withMorphometry(abierta);
    await screen.findByText("7,0");
    // Ø máximo, cuello, altura y los tres cocientes; ni volumen ni área.
    expect(margenes(container)).toEqual(["± 0,6", "± 0,6", "± 0,6", "± 0,21", "± 0,17", "± 0,21"]);
  });

  it("sin vóxel conocido no se inventa: ni ± ni nota", async () => {
    const { container } = withMorphometry({ ...conMargen, margen: null } as MorphometryResult);
    await screen.findByText("310,2");
    expect(container.querySelector("[data-margen]")).toBeNull();
    expect(container.querySelector("[data-nota-margen]")).toBeNull();
  });

  it("margenTexto: nada sin margen ni con uno que se redondea a cero", () => {
    expect(margenTexto(null, 1)).toBeUndefined();
    expect(margenTexto(0, 1)).toBeUndefined();
    expect(margenTexto(0.04, 1)).toBeUndefined();
    expect(margenTexto(0.62, 1)).toBe("0,6");
    expect(margenTexto(0.172, 2)).toBe("0,17");
  });

  it("notaMargen da el vóxel sin ceros de relleno", () => {
    expect(notaMargen(0.7)).toContain("(0,7 mm, su lado mayor)");
  });
});

/* El aviso del corte de PHASES decía «un error de medida de menos de 1 mm»
   justo encima de un «± 0,3» (Case 3, 30-11). Con margen conocido dice la
   distancia al corte frente a ese margen. */
describe("el aviso de corte con el margen real", () => {
  it("dentro del margen: puede caer a cualquier lado", () => {
    const t = avisoCorteTexto(10.2, 10, 0.322, null);
    expect(t).toBe("Ø máximo a 0,2 mm del corte de 10 mm de PHASES, dentro de su margen de ± 0,3 mm: puede caer a cualquier lado del corte.");
  });

  it("fuera del margen sigue avisando: el margen no cuenta la segmentación ni el cuello", () => {
    const t = avisoCorteTexto(9.4, 10, 0.322, null);
    expect(t).toContain("a 0,6 mm del corte de 10 mm");
    expect(t).toContain("fuera del margen por resolución (± 0,3 mm)");
    expect(t).toContain("umbral de la segmentación o el cuello marcado");
  });

  it("compara las cifras como se leen: a 0,3 de un ± 0,3 es dentro", () => {
    expect(avisoCorteTexto(10.34, 10, 0.32, null)).toContain("a 0,3 mm del corte de 10 mm de PHASES, dentro de su margen");
  });

  it("encima del corte lo dice así", () => {
    expect(avisoCorteTexto(10.02, 10, 0.3, null)).toContain("Ø máximo sobre el corte de 10 mm");
  });

  it("conserva la cola del Ø del cuerpo", () => {
    expect(avisoCorteTexto(10.2, 10, 0.322, 7.9)).toMatch(/, y con el Ø del cuerpo \(7,9 mm\) ya cae al otro lado\.$/);
  });

  it("sin margen, el texto de siempre", () => {
    expect(avisoCorteTexto(9.5, 10, null, null)).toBe(
      "Ø máximo junto al corte de 10 mm de PHASES: un error de medida de menos de 1 mm cambia de tramo.");
  });

  it("en el panel, con el margen de la medida", async () => {
    withMorphometry({ ...openCap, max_diameter_mm: 10.2, margen: { lineal_mm: 0.322, volumen_mm3: null, area_mm2: null, dnr: null, ar: null, bf: null } } as unknown as MorphometryResult);
    expect(await screen.findByText(/dentro de su margen de ± 0,3 mm/)).toBeInTheDocument();
    expect(screen.queryByText(/menos de 1 mm/)).not.toBeInTheDocument();
  });

  it("un vóxel grueso abre la ventana del aviso; uno fino no la estrecha", async () => {
    // 11,3 está a 1,3 del corte de 10: con ± 1,5 avisa; con ± 0,3, a 0,8, también.
    expect(nearCut(11.3, [10], 1.5)).toBe(10);
    expect(nearCut(11.3, [10])).toBeNull();
    withMorphometry({ ...openCap, max_diameter_mm: 11.3, margen: { lineal_mm: 1.5, volumen_mm3: null, area_mm2: null, dnr: null, ar: null, bf: null } } as unknown as MorphometryResult);
    expect(await screen.findByText(/a 1,3 mm del corte de 10 mm de PHASES, dentro de su margen de ± 1,5 mm/)).toBeInTheDocument();
  });

  it("con ± 0,3 el aviso sigue saliendo a 0,8 mm del corte", async () => {
    withMorphometry({ ...openCap, max_diameter_mm: 10.8, margen: { lineal_mm: 0.322, volumen_mm3: null, area_mm2: null, dnr: null, ar: null, bf: null } } as unknown as MorphometryResult);
    expect(await screen.findByText(/a 0,8 mm del corte de 10 mm de PHASES, fuera del margen/)).toBeInTheDocument();
  });
});
