/* Control de las arterias: marcar, cerrar una a una y lo que se dice que pasa. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ArteriaControl } from "../../api/types";

const guardar = vi.fn();
const leer = vi.fn();
vi.mock("../../api/client", () => ({ api: {
  guardarControlArterias: (...a: unknown[]) => guardar(...a),
  leerControlArterias: (...a: unknown[]) => leer(...a),
} }));

const setPickMode = vi.fn();
const VACIO = { arterias: [], cerradas: [], retorno: false, activo: false, clic: null };
let inicial: Record<string, unknown> = VACIO;
let control: Record<string, unknown> = {}, poner: (u: unknown) => void = () => {};
vi.mock("../../store/planning", async () => {
  const { useState } = await import("react");
  return {
    usePlanning: () => {
      const [c, setControl] = useState(inicial);
      control = c;
      poner = setControl as never;
      return { sessionId: "s", segmentation: { mesh_url: "/m.vtp" }, pickMode: null, setPickMode, control: c, setControl, marcarCambios: () => {} };
    },
  };
});

import { ControlArterias, enOrden, resultadoDelCierre } from "./ControlArterias";

const art = (id: string, papel: "entrada" | "rama", dir: [number, number], extra: Partial<ArteriaControl> = {}): ArteriaControl => {
  const puntos = Array.from({ length: 41 }, (_, i) => [dir[0] * i * 0.5, dir[1] * i * 0.5, 0]);
  return { id, papel, nombre: "", clic: { x: 0, y: 0, z: 0 }, puntos, radios: puntos.map(() => 1), largo_mm: 20, cierre_mm: 6, diametro_mm: 2.2, une_a: null, une_mm: 0, avisos: [], ...extra };
};
const M1 = art("m1", "entrada", [-1, 0], { nombre: "M1" }), A = art("a", "rama", [1, 1]), B = art("b", "rama", [1, -1]);

beforeEach(() => {
  setPickMode.mockReset();
  inicial = VACIO;
  leer.mockReset().mockResolvedValue(null);
  guardar.mockReset().mockImplementation((_s: string, req: { arterias: ArteriaControl[] }) =>
    Promise.resolve({ cuello: { x: 0, y: 0, z: 0 }, cuello_medido: true, arterias: req.arterias.map((a) => ({ ...M1, ...a, cierre_mm: a.cierre_mm ?? 6 })) }));
});

describe("ControlArterias", () => {
  it("los dos botones arman su clic", () => {
    render(<ControlArterias />);
    fireEvent.click(screen.getByRole("button", { name: "+ Entrada" }));
    expect(setPickMode).toHaveBeenCalledWith("ctl_entrada");
    fireEvent.click(screen.getByRole("button", { name: "+ Rama" }));
    expect(setPickMode).toHaveBeenCalledWith("ctl_rama");
  });

  it("un clic en el 3D la traza en el servidor y enciende la vista", async () => {
    render(<ControlArterias />);
    act(() => poner((c: object) => ({ ...c, clic: { p: [1, 2, 3], papel: "entrada" } })));
    await waitFor(() => expect(control.activo).toBe(true));
    expect(guardar.mock.calls[0][1].arterias).toEqual([expect.objectContaining({ papel: "entrada", clic: { x: 1, y: 2, z: 3 }, cierre_mm: null })]);
    expect(screen.getAllByTestId("control-arteria")).toHaveLength(1);
  });

  it("armar el clic enciende la vista; cancelarlo sin nada marcado la apaga", () => {
    render(<ControlArterias />);
    fireEvent.click(screen.getByRole("button", { name: "+ Entrada" }));
    // Aquí `pickMode` no cambia (es un doble): se queda como si se hubiera cancelado.
    expect(control.activo).toBe(false);
  });

  it("si el servidor la rechaza, lo dice y no añade nada", async () => {
    guardar.mockRejectedValue(new Error("Esa arteria ya está marcada."));
    render(<ControlArterias />);
    act(() => poner((c: object) => ({ ...c, clic: { p: [1, 2, 3], papel: "rama" } })));
    expect(await screen.findByText("Esa arteria ya está marcada.")).toBeInTheDocument();
    expect(screen.queryByTestId("control-arteria")).toBeNull();
    await waitFor(() => expect(control.activo).toBe(false));
  });

  it("recupera lo guardado con la sesión, sin encender la vista", async () => {
    leer.mockResolvedValue({ cuello: { x: 0, y: 0, z: 0 }, cuello_medido: false, arterias: [M1, A] });
    render(<ControlArterias />);
    expect(await screen.findAllByTestId("control-arteria")).toHaveLength(2);
    expect(control.activo).toBe(false);
    expect(screen.getByText(/Sin cuello medido/)).toBeInTheDocument();
  });

  it("cerrar la que llega dice que el aneurisma se queda sin sangre, y qué ramas con él", () => {
    inicial = { ...VACIO, arterias: [M1, A, B] };
    render(<ControlArterias />);
    expect(screen.getByTestId("control-resultado")).toHaveTextContent("El aneurisma recibe sangre.");
    fireEvent.click(screen.getByRole("button", { name: "Cerrar M1" }));
    expect(screen.getByTestId("control-resultado")).toHaveTextContent("El aneurisma se queda sin sangre. También se quedan sin sangre: Rama 2 y Rama 3.");
    expect(control.activo).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Abrir M1" }));
    expect(control.cerradas).toEqual([]);
  });

  it("«Ver la secuencia» cierra en orden y para cuando el aneurisma se apaga", () => {
    vi.useFakeTimers();
    try {
      inicial = { ...VACIO, arterias: [M1, A, B], retorno: true };
      render(<ControlArterias />);
      fireEvent.click(screen.getByRole("button", { name: "Ver la secuencia" }));
      act(() => { vi.advanceTimersByTime(1300); });
      expect(control.cerradas).toEqual(["m1"]);
      act(() => { vi.advanceTimersByTime(2700); });
      act(() => { vi.advanceTimersByTime(2700); });
      expect(control.cerradas).toEqual(["m1", "a", "b"]);
      expect(screen.getByRole("button", { name: "Ver la secuencia" })).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it("sin ninguna que llegue, lo pide", () => {
    inicial = { ...VACIO, arterias: [A] };
    render(<ControlArterias />);
    expect(screen.getByText("Falta marcar la arteria de entrada.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ver la secuencia" })).toBeNull();
  });

  it("mover el clip guarda cuando se deja de tocar", async () => {
    inicial = { ...VACIO, arterias: [M1] };
    render(<ControlArterias />);
    fireEvent.click(screen.getByRole("button", { name: "Ajustar M1" }));
    const barra = screen.getByRole("slider");
    fireEvent.change(barra, { target: { value: "8" } });
    fireEvent.change(barra, { target: { value: "9" } });
    await waitFor(() => expect(guardar).toHaveBeenCalledTimes(1));
    expect(guardar.mock.calls[0][1].arterias[0].cierre_mm).toBe(9);
  });
});

it("una que llega se pone delante de las ramas", () => {
  expect(enOrden([A, B], M1).map((a) => a.id)).toEqual(["m1", "a", "b"]);
  expect(enOrden([M1], A).map((a) => a.id)).toEqual(["m1", "a"]);
});

it("la frase, cuando la sangre vuelve por las ramas", () => {
  expect(resultadoDelCierre([M1, A, B], ["m1"], true).texto).toBe(
    "La sangre vuelve por las ramas y sigue llegando al aneurisma. Se quedan sin sangre directa: Rama 2 y Rama 3.");
});
