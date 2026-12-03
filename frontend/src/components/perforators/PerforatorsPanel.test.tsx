/* The list used to give a distance and a severity with nothing saying WHICH
   vessel a row meant. Clicking a row has to publish that perforator so the 3D
   scene can mark it — that hand-off is what these pin down.

   Nothing is marked until asked for: a dozen markers appearing unbidden around
   the neck cover the geometry they sit on. */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const perforators = vi.fn();
const meshNeckDetail = vi.fn();
vi.mock("../../api/client", () => ({ api: {
  perforators: (...a: unknown[]) => perforators(...a),
  meshNeckDetail: (...a: unknown[]) => meshNeckDetail(...a),
} }));

import { PerforatorsPanel } from "./PerforatorsPanel";
import { PlanningProvider, usePlanning } from "../../store/planning";
import type { PerforatorsResult, PortState } from "../../api/types";

const result: PerforatorsResult = {
  candidates: [
    {
      id: "br-001", position_mm: { x: 1, y: 2, z: 3 }, radius_mm: 0.55,
      distance_to_neck_mm: 2.1, risk_level: 1, risk_label: "Alto", risk_color: "#ef4444",
    },
    {
      id: "br-002", position_mm: { x: 4, y: 5, z: 6 }, radius_mm: 0.9,
      distance_to_neck_mm: 4.4, risk_level: 2, risk_label: "Medio", risk_color: "#eab308",
    },
  ],
  high_count: 1, medium_count: 1, low_count: 0,
  search_radius_mm: 8, zone_radii_mm: [3, 5, 8],
  calibre_floor_mm: 1.0, scanned_mesh_points: 48000,
};

/** Renders the panel with a live session, exposing the store to assertions. */
function withSession(seen: { perforators?: unknown[]; visible?: string[]; zones?: unknown }) {
  function Probe({ children }: { children: ReactNode }) {
    const { sessionId, setSession, perforators: p, visiblePerforators, perforatorZones } = usePlanning();
    useEffect(() => { if (!sessionId) setSession("s1"); }, [sessionId, setSession]);
    seen.perforators = p;
    seen.visible = visiblePerforators;
    seen.zones = perforatorZones;
    return <>{children}</>;
  }
  return render(
    <PlanningProvider>
      <Probe><PerforatorsPanel /></Probe>
    </PlanningProvider>,
  );
}

beforeEach(() => {
  perforators.mockReset();
  perforators.mockResolvedValue(result);
});

describe("afinar la zona del cuello", () => {
  it("rehace la malla: la medida del puerto tubular deja de valer y su plan se queda", async () => {
    perforators.mockResolvedValue({ ...result, neck_detail_available: true });
    meshNeckDetail.mockResolvedValue({
      mesh_url: "/m2.vtp", vertices: 10, faces: 20, neck_source: "morfometria", radius_mm: 10,
      added_vertices: 5, branches_in_zone_before: 1, branches_in_zone: 2,
    });
    const visto: { puertoEstado?: PortState | null } = {};
    function Puerto() {
      const { puertoEstado, setPuertoEstado } = usePlanning();
      useEffect(() => {
        setPuertoEstado({ plan: { a: { x: 0, y: 0, z: 1 }, b: { x: 0, y: 0, z: 9 } }, revision: 3,
                          result: { depth_mm: 8 }, stale: false, dock_note: "" } as unknown as PortState);
      }, []); // eslint-disable-line react-hooks/exhaustive-deps
      visto.puertoEstado = puertoEstado;
      return null;
    }
    render(
      <PlanningProvider>
        <Puerto />
        <Sesion><PerforatorsPanel /></Sesion>
      </PlanningProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /cuello/i }));
    await waitFor(() => expect(meshNeckDetail).toHaveBeenCalled());
    await waitFor(() => expect(visto.puertoEstado?.result).toBeNull());
    expect(visto.puertoEstado?.plan).not.toBeNull();
    expect(visto.puertoEstado?.revision).toBe(3);
  });
});

function Sesion({ children }: { children: ReactNode }) {
  const { sessionId, setSession } = usePlanning();
  useEffect(() => { if (!sessionId) setSession("s1"); }, [sessionId, setSession]);
  return <>{children}</>;
}

describe("cómo se nombra lo que se ha encontrado", () => {
  it("no promete perforantes, que la imagen no resuelve", async () => {
    withSession({});
    expect(await screen.findByText(/Ramas cerca del cuello/)).toBeInTheDocument();
    expect(screen.queryByText(/^Perforantes/)).not.toBeInTheDocument();
  });

  it("enseña el calibre medido de cada rama", async () => {
    // Antes todas las filas llevaban 0.4 mm: una constante que el API declaraba
    // como «estimated vessel radius» y que nadie había medido.
    withSession({});
    expect(await screen.findByText("⌀1,1")).toBeInTheDocument();
    expect(screen.getByText("⌀1,8")).toBeInTheDocument();
  });

  it("por debajo del límite de la imagen no da cifra, da «menos de»", async () => {
    // Case 3: una rama «⌀0,5» junto al texto «por debajo de 1,0 mm la imagen
    // no resuelve un vaso» se contradecía.
    perforators.mockResolvedValue({ ...result, calibre_floor_mm: 1.5 });
    withSession({});
    expect(await screen.findByText("⌀<1,5")).toBeInTheDocument();     // 1,1 mm
    expect(screen.getByText("⌀1,8")).toBeInTheDocument();
  });
});

describe("handing the perforators to the 3D scene", () => {
  it("publishes the candidates so the viewer can mark them", async () => {
    const seen: { perforators?: unknown[] } = {};
    withSession(seen);
    await waitFor(() => expect(seen.perforators).toHaveLength(2));
  });

  it("publishes the risk zones instead of letting the legend invent them", async () => {
    // The viewer legend read «3–6mm / >6mm» for a computation using 3/5/8.
    const seen: { zones?: unknown } = {};
    withSession(seen);
    await waitFor(() => expect(seen.zones).toEqual([3, 5, 8]));
  });

  it("states the real bands in the panel too", async () => {
    withSession({});
    expect(await screen.findByText(/alta <3 mm/)).toBeInTheDocument();
    expect(screen.getByText(/media 3–5 mm/)).toBeInTheDocument();
  });
});

describe("showing and hiding", () => {
  it("shows none until the user asks", async () => {
    // The whole point of the default: the markers sit on the neck, so putting
    // them all on screen unbidden hides what the user came to look at.
    const seen: { perforators?: unknown[]; visible?: string[] } = {};
    withSession(seen);
    await waitFor(() => expect(seen.perforators).toHaveLength(2));
    expect(seen.visible).toEqual([]);
  });

  it("clicking a row shows that perforator", async () => {
    const seen: { visible?: string[] } = {};
    withSession(seen);
    fireEvent.click(await screen.findByRole("button", { name: /br-002/ }));
    await waitFor(() => expect(seen.visible).toEqual(["br-002"]));
  });

  it("clicking it again hides it", async () => {
    const seen: { visible?: string[] } = {};
    withSession(seen);
    const row = await screen.findByRole("button", { name: /br-001/ });
    fireEvent.click(row);
    await waitFor(() => expect(seen.visible).toEqual(["br-001"]));
    fireEvent.click(row);
    await waitFor(() => expect(seen.visible).toEqual([]));
  });

  it("several can be shown at once, to compare them", async () => {
    const seen: { visible?: string[] } = {};
    withSession(seen);
    fireEvent.click(await screen.findByRole("button", { name: /br-001/ }));
    fireEvent.click(await screen.findByRole("button", { name: /br-002/ }));
    await waitFor(() => expect(seen.visible).toEqual(["br-001", "br-002"]));
  });

  it("hiding one leaves the others on screen", async () => {
    const seen: { visible?: string[] } = {};
    withSession(seen);
    fireEvent.click(await screen.findByRole("button", { name: /br-001/ }));
    fireEvent.click(await screen.findByRole("button", { name: /br-002/ }));
    fireEvent.click(await screen.findByRole("button", { name: /br-001/ }));
    await waitFor(() => expect(seen.visible).toEqual(["br-002"]));
  });

  it("«Mostrar todas» switches every marker on, and off again", async () => {
    const seen: { visible?: string[] } = {};
    withSession(seen);
    const toggle = await screen.findByRole("button", { name: /Mostrar todas/ });
    fireEvent.click(toggle);
    await waitFor(() => expect(seen.visible).toEqual(["br-001", "br-002"]));
    fireEvent.click(await screen.findByRole("button", { name: /Ocultar todas/ }));
    await waitFor(() => expect(seen.visible).toEqual([]));
  });

  it("exposes the shown/hidden state to assistive technology", async () => {
    withSession({});
    const row = await screen.findByRole("button", { name: /br-001/ });
    expect(row).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(row);
    await waitFor(() => expect(row).toHaveAttribute("aria-pressed", "true"));
  });
});

describe("when there is nothing to show", () => {
  it("says so instead of rendering an empty list", async () => {
    perforators.mockResolvedValue({ ...result, candidates: [], high_count: 0, medium_count: 0 });
    withSession({});
    expect(await screen.findByText(/Ninguna rama visible/)).toBeInTheDocument();
  });

  it("does not let an empty list read as «there are no perforators»", async () => {
    // Una perforante mide 0,1–0,5 mm y la angiografía no la resuelve, así que
    // no llega a la malla. Callar el suelo de calibre convierte «no se ven» en
    // «no hay», que es lo contrario de lo que el barrido puede afirmar.
    perforators.mockResolvedValue({ ...result, candidates: [], high_count: 0, medium_count: 0 });
    withSession({});
    expect(await screen.findByText(/no resuelve un vaso/)).toBeInTheDocument();
    expect(screen.getByText(/1,0 mm/)).toBeInTheDocument();
  });

  it("explains what to run first when there is no mesh yet (422)", async () => {
    perforators.mockRejectedValue(Object.assign(new Error("No segmented mesh found."), { status: 422 }));
    withSession({});
    expect(await screen.findByText(/ejecuta primero la detección/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull();
  });

  /* Cualquier fallo salía como «ejecuta primero la detección…», también con el
     servidor caído y la detección hecha, y sin forma de repetir la lectura. */
  it("otro fallo se dice como error, con «Reintentar» que vuelve a leer", async () => {
    perforators.mockRejectedValueOnce(Object.assign(new Error("Fallo interno"), { status: 500 }));
    withSession({});
    expect(await screen.findByRole("alert")).toHaveTextContent("No se pudieron leer las ramas: Fallo interno");
    expect(screen.queryByText(/ejecuta primero la detección/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(await screen.findByRole("button", { name: /br-002/ })).toBeInTheDocument();
    expect(perforators).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

/* F1-167: «br-001 ⌀1.4 3.7 mm Medio» no decía de qué era «Medio» ni que la
   fila encendía algo en el 3D. */
describe("lo que dice cada fila", () => {
  it("la zona dice que es por distancia al cuello, no un riesgo medido (P16)", async () => {
    withSession({});
    const alta = await screen.findByText("cerca del clip: zona alta");
    expect(screen.getByText("cerca del clip: zona media")).toBeInTheDocument();
    expect(alta.getAttribute("title")).toMatch(/No es una probabilidad/);
    expect(screen.queryByText("Medio")).toBeNull();
    expect(screen.queryByText(/riesgo para el clip/)).toBeNull();
  });

  it("encender una fila la resalta en el 3D y lo dice", async () => {
    const seen: { visible?: string[] } = {};
    withSession(seen);
    const row = await screen.findByRole("button", { name: /br-002/ });
    expect(row).toHaveAttribute("aria-pressed", "false");
    expect(row.getAttribute("title")).toMatch(/^Resaltar br-002 en el visor 3D/);
    fireEvent.click(row);
    await waitFor(() => expect(seen.visible).toEqual(["br-002"]));
    expect(row).toHaveAttribute("aria-pressed", "true");
    expect(row.getAttribute("title")).toMatch(/^Quitar el resalte de br-002 en el visor 3D/);
  });
});
