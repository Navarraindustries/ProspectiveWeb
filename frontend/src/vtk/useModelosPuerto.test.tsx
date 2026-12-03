/* El catálogo de modelos del puerto para el visor: se pide solo si hace falta
   (el plan trae un modelo) y aún no está en el almacén. */
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PortModelOut } from "../api/types";

const { api } = vi.hoisted(() => ({ api: { portModels: vi.fn() } }));
vi.mock("../api/client", () => ({ api }));

import { PlanningProvider, usePlanning } from "../store/planning";
import { useModelosPuerto } from "./useModelosPuerto";

const MODELOS = [{ id: "tubo-70", name: "Tubo 70 mm", valid: true, mesh_url: "/api/port/models/tubo-70/mesh?v=1" }] as PortModelOut[];
const envoltorio = ({ children }: { children: ReactNode }) => <PlanningProvider>{children}</PlanningProvider>;
const montar = (haceFalta: boolean) => renderHook(
  ({ falta }: { falta: boolean }) => ({ catalogo: useModelosPuerto(falta), store: usePlanning() }),
  { wrapper: envoltorio, initialProps: { falta: haceFalta } },
);
const asentar = () => act(async () => { await Promise.resolve(); });

beforeEach(() => { api.portModels.mockReset(); api.portModels.mockResolvedValue(MODELOS); });

describe("useModelosPuerto", () => {
  it("sin modelo en el plan no pide nada: un estudio sin puerto no paga el catálogo", async () => {
    const h = montar(false);
    await asentar();
    expect(api.portModels).not.toHaveBeenCalled();
    expect(h.result.current.catalogo).toBeNull();
  });

  it("cuando hace falta lo pide una vez y lo deja en el almacén", async () => {
    const h = montar(false);
    h.rerender({ falta: true });
    await asentar();
    expect(api.portModels).toHaveBeenCalledTimes(1);
    expect(h.result.current.catalogo).toEqual(MODELOS);
    expect(h.result.current.store.modelosPuerto).toEqual(MODELOS);
    h.rerender({ falta: false });
    h.rerender({ falta: true });
    await asentar();
    expect(api.portModels).toHaveBeenCalledTimes(1);
  });

  it("si el panel ya lo dejó en el almacén, no lo pide otra vez", async () => {
    const h = montar(false);
    act(() => h.result.current.store.setModelosPuerto(MODELOS));
    h.rerender({ falta: true });
    await asentar();
    expect(api.portModels).not.toHaveBeenCalled();
    expect(h.result.current.catalogo).toEqual(MODELOS);
  });

  it("si no se puede pedir, se queda sin catálogo (el puerto genérico) y no insiste", async () => {
    api.portModels.mockRejectedValue(new Error("sin conexión"));
    const h = montar(true);
    await asentar();
    await asentar();
    expect(h.result.current.catalogo).toBeNull();
    expect(api.portModels).toHaveBeenCalledTimes(1);
  });
});
