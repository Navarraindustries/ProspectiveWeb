import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PortTailorOut, TumorOut } from "../../api/types";
import { PlanningProvider, usePlanning } from "../../store/planning";
import type { PuertoLocal } from "../../vtk/puerto";
import { resumenDelAjuste, TumorPuerto } from "./TumorPuerto";

const { api } = vi.hoisted(() => ({
  api: { leerTumor: vi.fn(), subirTumor: vi.fn(), quitarTumor: vi.fn(), ajustarPuertoAlTumor: vi.fn(),
         subirCerebro: vi.fn(), quitarCerebro: vi.fn() },
}));
vi.mock("../../api/client", () => ({ api }));

const TUMOR: TumorOut = {
  tumor_mesh_url: "/m/tumor.vtp?v=1", enhancing_mesh_url: "/m/tumor_realce.vtp?v=1",
  volume_cc: 17.3, enhancing_cc: 12.6, center: { x: 100, y: 110, z: 90 }, same_series: true,
  source_name: "seg.dcm", warnings: [],
};
const AJUSTE: PortTailorOut = {
  b: { x: 10, y: 20, z: 42 }, depth_mm: 42, tumor_width_mm: [31.5, 22], model_id: "modelo_15x10x50",
  section_mm: [15, 10], roll_deg: 30, covers: false,
  warnings: ["Visto desde el tubo, el tumor mide 31,5 × 22,0 mm: más que la luz…"],
};
const CON_A: PuertoLocal = {
  a: [10, 20, 0], b: null, distanciaAcopleMm: null, origenAcople: "hueso", diametroInteriorMm: 13.5, paredMm: 1,
  modeloId: null, giroGrados: 0,
};

let visto: ReturnType<typeof usePlanning> | null = null;
function montar(puerto: PuertoLocal | null = CON_A) {
  function Semilla({ children }: { children: ReactNode }) {
    const p = usePlanning();
    useEffect(() => { visto = p; });
    useEffect(() => {
      p.setSession("s1");
      if (puerto) p.setPuerto(puerto);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return <>{children}</>;
  }
  return render(<PlanningProvider><Semilla><TumorPuerto /></Semilla></PlanningProvider>);
}

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  api.leerTumor.mockResolvedValue(null);
  api.quitarTumor.mockResolvedValue({ ok: true });
});

describe("TumorPuerto", () => {
  it("sin tumor ofrece cargarlo, y al subirlo enseña su volumen y lo que capta", async () => {
    api.subirTumor.mockResolvedValue(TUMOR);
    montar();
    const input = screen.getByLabelText("Fichero DICOM SEG del tumor");
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(["x"], "seg.dcm")] } });
    });
    expect(api.subirTumor).toHaveBeenCalledWith("s1", expect.any(File));
    expect(await screen.findByText(/17,3 cc · capta contraste 12,6 cc/)).toBeInTheDocument();
    expect(visto!.tumor).toEqual(TUMOR);
  });

  it("con el tumor se puede cargar el cerebro y quitarlo", async () => {
    api.leerTumor.mockResolvedValue(TUMOR);
    const conCerebro = { ...TUMOR, brain_mesh_url: "/m/cerebro.vtp?v=1" };
    api.subirCerebro.mockResolvedValue(conCerebro);
    api.quitarCerebro.mockResolvedValue({ ok: true });
    montar();
    expect(await screen.findByRole("button", { name: "Cargar cerebro (DICOM SEG)" })).toBeInTheDocument();
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Fichero DICOM SEG del cerebro"), { target: { files: [new File(["x"], "c.dcm")] } });
    });
    expect(api.subirCerebro).toHaveBeenCalledWith("s1", expect.any(File));
    expect(visto!.tumor?.brain_mesh_url).toBe("/m/cerebro.vtp?v=1");
    expect(screen.getByText("Cerebro a la vista, translúcido")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Quitar cerebro" }));
    await waitFor(() => expect(visto!.tumor?.brain_mesh_url).toBeNull());
    expect(api.quitarCerebro).toHaveBeenCalledWith("s1");
    expect(visto!.tumor?.volume_cc).toBe(17.3);
  });

  it("el tumor guardado aparece al abrir la sesión", async () => {
    api.leerTumor.mockResolvedValue(TUMOR);
    montar();
    expect(await screen.findByText(/17,3 cc/)).toBeInTheDocument();
  });

  it("«Ajustar al tumor» pone la boca, el modelo y el giro que propone el servidor, y lo explica", async () => {
    api.leerTumor.mockResolvedValue(TUMOR);
    api.ajustarPuertoAlTumor.mockResolvedValue(AJUSTE);
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Ajustar al tumor" }));
    await waitFor(() => expect(visto!.puerto.b).toEqual([10, 20, 42]));
    expect(api.ajustarPuertoAlTumor).toHaveBeenCalledWith("s1", { a: { x: 10, y: 20, z: 0 }, b: null });
    expect(visto!.puerto.modeloId).toBe("modelo_15x10x50");
    expect(visto!.puerto.giroGrados).toBe(30);
    expect(screen.getByRole("status")).toHaveTextContent(resumenDelAjuste(AJUSTE));
    expect(screen.getByText(/más que la luz/)).toBeInTheDocument();
  });

  it("sin entrada A no se puede ajustar", async () => {
    api.leerTumor.mockResolvedValue(TUMOR);
    montar({ ...CON_A, a: null });
    expect(await screen.findByRole("button", { name: "Ajustar al tumor" })).toBeDisabled();
  });

  it("un SEG que no vale se dice y no deja tumor", async () => {
    api.subirTumor.mockRejectedValue(new Error("La segmentación no cae sobre la serie cargada"));
    montar();
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Fichero DICOM SEG del tumor"), { target: { files: [new File(["x"], "seg.dcm")] } });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("no cae sobre la serie");
    expect(visto!.tumor).toBeNull();
  });

  it("«Quitar tumor» lo borra en el servidor y del 3D", async () => {
    api.leerTumor.mockResolvedValue(TUMOR);
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Quitar tumor" }));
    await waitFor(() => expect(visto!.tumor).toBeNull());
    expect(api.quitarTumor).toHaveBeenCalledWith("s1");
  });
});

describe("resumenDelAjuste", () => {
  it("dice la profundidad, el ancho del tumor y la sección", () => {
    expect(resumenDelAjuste({ ...AJUSTE, covers: true, tumor_width_mm: [9, 6], section_mm: [13, 8] }))
      .toBe("Boca sobre el tumor a 42,0 mm de A; visto desde el tubo, el tumor mide 9,0 × 6,0 mm; sección 13 × 8 mm, que lo abarca.");
  });
});
