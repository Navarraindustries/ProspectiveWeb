import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
vi.mock("../vtk/Viewer", () => ({ ViewerWorkspace: ({ step }: { step: string }) => <div data-testid="visor" data-step={step} /> }));
const lectura = vi.hoisted(() => ({ ficheros: vi.fn() }));
vi.mock("../components/upload/leerCarpeta", async (orig) => ({
  ...(await orig<typeof import("../components/upload/leerCarpeta")>()),
  ficherosDeEntradas: lectura.ficheros,
}));

import { simularPantalla } from "../test/pantalla";
import { EtapaSubida } from "./EtapaSubida";
import { cajaVisor } from "./estiloUrgencia";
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
  it("en cuanto hay estudio, el visor ocupa el sitio de la zona de subida (sin malla, el paso de segmentación)", () => {
    planning.sessionId = "s1"; planning.series = { series_id: "se" };
    render(<EtapaSubida {...base()} paso="segmentando" />);
    expect(screen.getByTestId("visor").getAttribute("data-step")).toBe("segment");
    expect(screen.queryByText(/Arrastra aquí el estudio/)).toBeNull();
  });
  it("sin estudio no hay visor: la zona de subida", () => {
    render(<EtapaSubida {...base()} paso={null} />);
    expect(screen.queryByTestId("visor")).toBeNull();
  });
  it("subiendo (aún sin serie) enseña la espera con su barra, no la zona de subida", () => {
    render(<EtapaSubida {...base()} paso="subiendo" subida={{ enviados: 3, total: 10 }} />);
    expect(screen.queryByText(/Arrastra aquí el estudio/)).toBeNull();
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(screen.getByText(/3 de 10/)).toBeTruthy();
  });
  it("el semáforo de calidad va en la columna, junto a los datos clínicos", () => {
    planning.sessionId = "s1";
    planning.series = { series_id: "se", calidad: { nivel: "aceptable", motivos: [], resumen: "Cortes de 0,9 mm" } };
    render(<EtapaSubida {...base()} paso="segmentando" />);
    const columna = screen.getByRole("complementary", { name: "Estudio y datos clínicos" });
    expect(within(columna).getByRole("region", { name: "Calidad del estudio" })).toBeTruthy();
    expect(within(columna).getByRole("form", { name: "Datos clínicos" })).toBeTruthy();
  });
  it("en tableta, visor (o zona de subida) y columna se apilan", () => {
    simularPantalla(768);
    try {
      render(<EtapaSubida {...base()} paso={null} />);
      const rejilla = screen.getByRole("region", { name: "Estudio" }).parentElement as HTMLElement;
      expect(rejilla.style.gridTemplateColumns).toBe("minmax(0, 1fr)");
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("en escritorio, la caja del visor es la compartida: arriba y pegada, sin estirarse con la columna", () => {
    render(<EtapaSubida {...base()} paso={null} />);
    const seccion = screen.getByRole("region", { name: "Estudio" });
    expect(seccion.style.position).toBe("sticky");
    expect(seccion.style.alignSelf).toBe("start");
    expect(seccion.style.minHeight).toBe("520px");
    expect(seccion.style.maxHeight).toBe(`${cajaVisor(false).maxHeight as number}px`);
  });
  it("en tableta la caja del visor no se pega ni toma el alto de la ventana", () => {
    simularPantalla(768);
    try {
      render(<EtapaSubida {...base()} paso={null} />);
      const seccion = screen.getByRole("region", { name: "Estudio" });
      expect(seccion.style.position).toBe("relative");
      expect(seccion.style.minHeight).toBe("380px");
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("«Elegir archivos» es el botón de la app", () => {
    render(<EtapaSubida {...base()} paso={null} />);
    // El Button de la app fija la altura con los tokens de control; un <button> suelto no.
    expect(screen.getByRole("button", { name: "Elegir archivos" }).getAttribute("style") ?? "").toContain("var(--control-");
  });
});

describe("EtapaSubida: carpetas", () => {
  const carpeta = { isFile: false, isDirectory: true } as FileSystemEntry;
  const soltarCarpeta = () => {
    const zona = screen.getByText(/Arrastra aquí el estudio/).parentElement as HTMLElement;
    fireEvent.drop(zona, { dataTransfer: { items: [{ webkitGetAsEntry: () => carpeta }], files: [] } });
  };
  it("soltar una carpeta empieza con los ficheros de dentro", async () => {
    const files = [new File(["x"], "IM1.dcm"), new File(["x"], "IM2.dcm")];
    lectura.ficheros.mockResolvedValue(files);
    const p = base();
    render(<EtapaSubida {...p} paso={null} />);
    soltarCarpeta();
    await waitFor(() => expect(p.onEmpezar).toHaveBeenCalledWith(files));
    expect(lectura.ficheros).toHaveBeenCalledWith([carpeta]);
  });
  it("soltar ficheros sueltos (sin entradas) sigue funcionando", () => {
    const f = new File(["x"], "IM1.dcm");
    const p = base();
    render(<EtapaSubida {...p} paso={null} />);
    const zona = screen.getByText(/Arrastra aquí el estudio/).parentElement as HTMLElement;
    fireEvent.drop(zona, { dataTransfer: { items: [], files: [f] } });
    expect(p.onEmpezar).toHaveBeenCalledWith([f]);
  });
  it("un fallo leyendo la carpeta dice que no se pudo leer, no que el servidor no responde", async () => {
    lectura.ficheros.mockRejectedValue(new Error("NotReadableError"));
    const p = base();
    render(<EtapaSubida {...p} paso={null} />);
    soltarCarpeta();
    expect((await screen.findByRole("alert")).textContent).toBe("No se pudieron leer los ficheros: NotReadableError");
    expect(p.onEmpezar).not.toHaveBeenCalled();
  });
  it("soltar una carpeta vacía (o ilegible) lo dice, en vez de no hacer nada", async () => {
    lectura.ficheros.mockResolvedValue([]);
    const p = base();
    render(<EtapaSubida {...p} paso={null} />);
    soltarCarpeta();
    expect((await screen.findByRole("alert")).textContent).toBe("No se encontraron ficheros en lo que soltaste.");
    expect(p.onEmpezar).not.toHaveBeenCalled();
  });
  it("soltar sin entradas ni ficheros también lo dice", () => {
    const p = base();
    render(<EtapaSubida {...p} paso={null} />);
    const zona = screen.getByText(/Arrastra aquí el estudio/).parentElement as HTMLElement;
    fireEvent.drop(zona, { dataTransfer: { items: [], files: [] } });
    expect(screen.getByRole("alert").textContent).toBe("No se encontraron ficheros en lo que soltaste.");
    expect(p.onEmpezar).not.toHaveBeenCalled();
  });
  it("«Elegir carpeta» es un selector de carpeta junto a «Elegir archivos»", () => {
    const { container } = render(<EtapaSubida {...base()} paso={null} />);
    expect(screen.getByRole("button", { name: "Elegir carpeta" })).toBeTruthy();
    expect(container.querySelector("input[webkitdirectory]")).not.toBeNull();
  });
});

describe("FormularioClinico", () => {
  const v: DatosClinicos = { roto: false, wfns: null, fisher: null, edad: null };
  const grupo = (nombre: string) => screen.getByRole("group", { name: nombre });
  it("oculta WFNS y Fisher con roto=false", () => {
    render(<FormularioClinico valor={v} onCambio={vi.fn()} />);
    expect(screen.queryByRole("group", { name: "WFNS" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Fisher" })).toBeNull();
  });
  it("al pasar a no roto borra WFNS y Fisher", () => {
    const onCambio = vi.fn();
    render(<FormularioClinico valor={{ roto: true, wfns: 3, fisher: 2, edad: 50 }} onCambio={onCambio} />);
    expect(grupo("WFNS")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "No roto" }));
    expect(onCambio).toHaveBeenCalledWith({ roto: false, wfns: null, fisher: null, edad: 50 });
  });
  it("roto, WFNS I–V y Fisher 1–4 son pastillas de la app, con «Sin dato»", () => {
    const onCambio = vi.fn();
    const valor = { roto: true, wfns: null, fisher: 2, edad: null };
    render(<FormularioClinico valor={valor} onCambio={onCambio} />);
    expect(within(grupo("¿Aneurisma roto?")).getByRole("button", { name: "Roto" })).toHaveAttribute("aria-pressed", "true");
    expect(within(grupo("WFNS")).getAllByRole("button").map((b) => b.textContent))
      .toEqual(["I", "II", "III", "IV", "V", "Sin dato"]);
    expect(within(grupo("Fisher")).getAllByRole("button").map((b) => b.textContent))
      .toEqual(["1", "2", "3", "4", "Sin dato"]);
    // Sin WFNS, la pastilla pulsada es «Sin dato»; Fisher 2, la suya.
    expect(within(grupo("WFNS")).getByRole("button", { name: "Sin dato" })).toHaveAttribute("aria-pressed", "true");
    expect(within(grupo("Fisher")).getByRole("button", { name: "2" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(grupo("WFNS")).getByRole("button", { name: "IV" }));
    expect(onCambio).toHaveBeenLastCalledWith({ ...valor, wfns: 4 });
    fireEvent.click(within(grupo("Fisher")).getByRole("button", { name: "Sin dato" }));
    expect(onCambio).toHaveBeenLastCalledWith({ ...valor, fisher: null });
  });
  it("pulsar la pastilla ya elegida no cambia nada (no recalcula)", () => {
    const onCambio = vi.fn();
    render(<FormularioClinico valor={{ roto: true, wfns: 2, fisher: null, edad: null }} onCambio={onCambio} />);
    fireEvent.click(within(grupo("¿Aneurisma roto?")).getByRole("button", { name: "Roto" }));
    fireEvent.click(within(grupo("WFNS")).getByRole("button", { name: "II" }));
    fireEvent.click(within(grupo("Fisher")).getByRole("button", { name: "Sin dato" }));
    expect(onCambio).not.toHaveBeenCalled();
    cleanup();
    render(<FormularioClinico valor={{ roto: false, wfns: null, fisher: null, edad: null }} onCambio={onCambio} />);
    fireEvent.click(screen.getByRole("button", { name: "No roto" }));
    expect(onCambio).not.toHaveBeenCalled();
  });
  it("sin responder, ni Roto ni No roto están pulsados", () => {
    render(<FormularioClinico valor={{ roto: null, wfns: null, fisher: null, edad: null }} onCambio={vi.fn()} />);
    for (const b of within(grupo("¿Aneurisma roto?")).getAllByRole("button")) expect(b).toHaveAttribute("aria-pressed", "false");
  });
  it("«Roto» pulsado va en el tono destructivo de los tokens", () => {
    render(<FormularioClinico valor={{ roto: true, wfns: null, fisher: null, edad: null }} onCambio={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Roto" })).toHaveStyle({ background: "var(--destructive)" });
  });
  it("la edad es el campo de la app y vacía vuelve a null", () => {
    const onCambio = vi.fn();
    render(<FormularioClinico valor={{ roto: null, wfns: null, fisher: null, edad: 50 }} onCambio={onCambio} />);
    const edad = screen.getByLabelText("Edad (años)");
    fireEvent.change(edad, { target: { value: "" } });
    expect(onCambio).toHaveBeenLastCalledWith({ roto: null, wfns: null, fisher: null, edad: null });
    fireEvent.change(edad, { target: { value: "71" } });
    expect(onCambio).toHaveBeenLastCalledWith({ roto: null, wfns: null, fisher: null, edad: 71 });
  });
});
