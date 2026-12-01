/* La barra de etapas de la urgencia: qué etapa está hecha, en curso o
   pendiente según la etapa de la página y el paso de la cadena. */
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { simularPantalla } from "../test/pantalla";
import { BarraEtapas, etapasUrgencia, type EntradaEtapas } from "./BarraEtapas";

const entrada = (e: Partial<EntradaEtapas> = {}): EntradaEtapas => ({
  etapa: "subida", paso: null, subida: null, conEstudio: false, conMalla: false, ...e,
});
const estados = (e: Partial<EntradaEtapas>) => etapasUrgencia(entrada(e)).map((x) => x.estado);
const linea = (e: Partial<EntradaEtapas>, i: number) => etapasUrgencia(entrada(e))[i].linea;

describe("etapasUrgencia", () => {
  it("cinco etapas, en el orden del flujo", () => {
    expect(etapasUrgencia(entrada()).map((x) => x.rotulo))
      .toEqual(["Subida", "Segmentación", "Detección", "Confirmar", "Resumen"]);
  });
  it("sin estudio ni cadena: la subida espera el estudio, sin barra de progreso", () => {
    expect(estados({})).toEqual(["en_curso", "pendiente", "pendiente", "pendiente", "pendiente"]);
    expect(linea({}, 0)).toBe("Esperando el estudio");
    expect(etapasUrgencia(entrada())[0].progreso).toBeNull();
  });
  it("subiendo: cuenta los ficheros y la barra avanza con ellos", () => {
    const [subida] = etapasUrgencia(entrada({ paso: "subiendo", subida: { enviados: 30, total: 120 } }));
    expect(subida.estado).toBe("en_curso");
    expect(subida.linea).toBe("30 de 120");
    expect(subida.progreso).toBe(25);
  });
  it("subiendo sin recuento aún: progreso indeterminado", () => {
    expect(etapasUrgencia(entrada({ paso: "subiendo" }))[0].progreso).toBe("indeterminado");
  });
  it("guardando sigue en la subida", () => {
    expect(estados({ paso: "guardando", conEstudio: true })[0]).toBe("en_curso");
    expect(linea({ paso: "guardando", conEstudio: true }, 0)).toBe("Guardando…");
  });
  it("en cola: subida hecha y la segmentación dice «En cola», sin barra que avance", () => {
    const etapas = etapasUrgencia(entrada({ paso: "en_cola", conEstudio: true }));
    expect(etapas.map((x) => x.estado)).toEqual(["hecha", "en_curso", "pendiente", "pendiente", "pendiente"]);
    expect(etapas[1].linea).toBe("En cola");
    expect(etapas[1].progreso).toBeNull();
  });
  it("segmentando y detectando avanzan una etapa cada uno, con progreso indeterminado", () => {
    const seg = etapasUrgencia(entrada({ paso: "segmentando", conEstudio: true }));
    expect(seg[1]).toMatchObject({ estado: "en_curso", linea: "Segmentando…", progreso: "indeterminado" });
    const det = etapasUrgencia(entrada({ paso: "detectando", conEstudio: true, conMalla: true }));
    expect(det.map((x) => x.estado)).toEqual(["hecha", "hecha", "en_curso", "pendiente", "pendiente"]);
    expect(det[2].linea).toBe("Buscando el saco…");
  });
  it("sin candidatos: la detección queda en fallo", () => {
    expect(estados({ paso: "sin_candidatos", conEstudio: true, conMalla: true }))
      .toEqual(["hecha", "hecha", "fallo", "pendiente", "pendiente"]);
    expect(linea({ paso: "sin_candidatos", conEstudio: true, conMalla: true }, 2)).toBe("Sin candidatos");
  });
  it("un error cae en la etapa a la que le falta su resultado", () => {
    expect(estados({ paso: "error" })[0]).toBe("fallo");
    expect(estados({ paso: "error", conEstudio: true })).toEqual(["hecha", "fallo", "pendiente", "pendiente", "pendiente"]);
    expect(estados({ paso: "error", conEstudio: true, conMalla: true })[2]).toBe("fallo");
  });
  it("urgencia reabierta sin cadena: lo hecho, hecho, y nada en curso", () => {
    expect(estados({ conEstudio: true })).toEqual(["hecha", "pendiente", "pendiente", "pendiente", "pendiente"]);
    expect(estados({ conEstudio: true, conMalla: true })).toEqual(["hecha", "hecha", "pendiente", "pendiente", "pendiente"]);
  });
  it("confirmar y resumen siguen la etapa de la página", () => {
    expect(estados({ etapa: "confirmar", conEstudio: true, conMalla: true }))
      .toEqual(["hecha", "hecha", "hecha", "en_curso", "pendiente"]);
    expect(estados({ etapa: "resumen", conEstudio: true, conMalla: true }))
      .toEqual(["hecha", "hecha", "hecha", "hecha", "en_curso"]);
  });
});

describe("BarraEtapas", () => {
  it("marca la etapa en curso con aria-current y pinta su barra de progreso", () => {
    render(<BarraEtapas {...entrada({ paso: "segmentando", conEstudio: true })} />);
    const nav = screen.getByRole("region", { name: "Etapas de la urgencia" });
    const actual = within(nav).getAllByRole("listitem").find((li) => li.getAttribute("aria-current") === "step")!;
    expect(actual.textContent).toContain("Segmentación");
    expect(actual.textContent).toContain("Segmentando…");
    expect(within(actual).getByRole("progressbar")).toBeTruthy();
    // Solo la etapa en curso lleva barra.
    expect(within(nav).getAllByRole("progressbar")).toHaveLength(1);
  });
  it("«En cola» se lee en la barra, en la fuente de las cifras", () => {
    render(<BarraEtapas {...entrada({ paso: "en_cola", conEstudio: true })} />);
    expect(screen.getByText("En cola")).toHaveStyle({ fontFamily: "var(--font-mono)" });
  });
  it("las etapas hechas lo dicen también al lector de pantalla", () => {
    render(<BarraEtapas {...entrada({ etapa: "confirmar", conEstudio: true, conMalla: true })} />);
    const items = screen.getAllByRole("listitem");
    expect(items[0].textContent).toContain("hecha");
    expect(items[0].getAttribute("data-estado")).toBe("hecha");
    expect(items[4].getAttribute("data-estado")).toBe("pendiente");
  });
  it("no es navegación (no lleva enlaces): una región con nombre y la lista de etapas", () => {
    render(<BarraEtapas {...entrada()} />);
    expect(screen.queryByRole("navigation")).toBeNull();
    const region = screen.getByRole("region", { name: "Etapas de la urgencia" });
    expect(region.tagName).toBe("SECTION");
    expect(within(region).getByRole("list")).toBeTruthy();
  });
  it("es cristal de la app (data-glass), sin colores propios", () => {
    const { container } = render(<BarraEtapas {...entrada()} />);
    const nav = container.querySelector("section")!;
    expect(nav.hasAttribute("data-glass")).toBe(true);
    expect(container.innerHTML).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});

describe("BarraEtapas en móvil", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("solo los círculos en la fila; la etapa en curso, con su línea y su barra, debajo", () => {
    simularPantalla(390);
    const { container } = render(<BarraEtapas {...entrada({ paso: "segmentando", conEstudio: true })} />);
    const items = screen.getAllByRole("listitem");
    // Ningún rótulo visible dentro de la fila (solo para el lector).
    for (const li of items) expect(li.querySelector(".truncate")).toBeNull();
    expect(within(items[1]).queryByRole("progressbar")).toBeNull();
    const detalle = container.querySelector("section > div[aria-hidden]") as HTMLElement;
    expect(detalle.textContent).toContain("Segmentación");
    expect(detalle.textContent).toContain("Segmentando…");
    expect(within(detalle).getByRole("progressbar", { hidden: true })).toBeTruthy();
    // El lector oye la etapa en curso con su línea.
    expect(items[1].textContent).toContain("en curso: Segmentando…");
  });
});
