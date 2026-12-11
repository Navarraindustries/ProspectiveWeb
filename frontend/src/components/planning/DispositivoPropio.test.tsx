/* Dispositivo propio: sin catálogo no hay tarjeta; con él, se coloca frente al cuello. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const catalogo = vi.fn(), colocar = vi.fn(), leer = vi.fn(), quitar = vi.fn();
vi.mock("../../api/client", () => ({ api: {
  dispositivosPropios: () => catalogo(), colocarDispositivoPropio: (...a: unknown[]) => colocar(...a),
  leerDispositivoPropio: () => leer(), quitarDispositivoPropio: () => quitar(),
} }));
const setPropio = vi.fn();
let centerlineMesh: string | null = "/l.vtp";
vi.mock("../../store/planning", () => ({ usePlanning: () => ({ sessionId: "s", centerlineMesh, propio: null, setPropio, marcarCambios: () => {} }) }));

import { DispositivoPropioCard } from "./DispositivoPropio";

const D = { id: "x", nombre: "Uno", diametro_mm: 5, largo_mm: 55, zona_densa_mm: [20, 35], hilos: 8, hilo_mm: 0.1,
  tramos: [{ desde_mm: 0, hasta_mm: 20, paso_mm: 10, cobertura_pct: 9.3 }, { desde_mm: 20, hasta_mm: 35, paso_mm: 1, cobertura_pct: 64.1 }] };
const R = { id: "x", nombre: "Uno", url: "/data/p.vtp", desplazamiento_mm: 0, desde_mm: 10, hasta_mm: 65, cuello_mm: 37.5,
  diametro_proximal_mm: 4, diametro_denso_mm: 4.2, diametro_distal_mm: 3.8, avisos: ["Se alargaría."] };

beforeEach(() => {
  centerlineMesh = "/l.vtp";
  for (const f of [catalogo, colocar, leer, quitar, setPropio]) f.mockReset();
  catalogo.mockResolvedValue([D]); leer.mockResolvedValue(null); colocar.mockResolvedValue(R);
});

it("sin dispositivos en el servidor no enseña nada", async () => {
  catalogo.mockResolvedValue([]);
  const { container } = render(<DispositivoPropioCard />);
  await waitFor(() => expect(catalogo).toHaveBeenCalled());
  expect(container).toBeEmptyDOMElement();
});

it("lo coloca, enseña la arteria y los avisos, y pasa la malla al visor", async () => {
  render(<DispositivoPropioCard />);
  expect(await screen.findByText(/cubre el 64 %/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Colocar frente al cuello" }));
  expect(await screen.findByText("Se alargaría.")).toBeInTheDocument();
  expect(colocar).toHaveBeenCalledWith("s", { id: "x", desplazamiento_mm: 0 });
  expect(setPropio).toHaveBeenCalledWith({ url: "/data/p.vtp" });
  expect(screen.getByRole("status")).toHaveTextContent("Ø 4,0 mm antes del cuello");
});

it("sin línea central lo pide", async () => {
  centerlineMesh = null;
  render(<DispositivoPropioCard />);
  expect(await screen.findByText(/Primero la línea central/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Colocar frente al cuello" })).toBeDisabled();
});
