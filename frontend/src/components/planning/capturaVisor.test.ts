/* Lo que el informe corto lleva del navegador: la captura del visor, con solo
   la zona de la lesión a la vista, y las dos horas. */
import { describe, expect, it, vi } from "vitest";
import { capturaVisorB64, extrasInformeCorto } from "./capturaVisor";

const PNG = "data:image/png;base64,AAA";

describe("capturaVisorB64", () => {
  it("sin opciones encuadra como siempre (el informe completo)", async () => {
    const encuadrar = vi.fn(() => undefined);
    expect(await capturaVisorB64(async () => PNG, encuadrar)).toBe("AAA");
    expect(encuadrar).toHaveBeenCalledWith(undefined);
  });
});

describe("extrasInformeCorto", () => {
  it("la foto del informe corto es la zona de la lesión, sin lo que hay delante ni detrás", async () => {
    const encuadrar = vi.fn(() => undefined);
    const extra = await extrasInformeCorto({
      captureViewport: async () => PNG, sceneFramer: encuadrar, urgenciaAbiertaEn: null,
    });
    expect(encuadrar).toHaveBeenCalledWith({ soloZona: true });
    expect(extra.screenshotB64).toBe("AAA");
    expect(extra.horaAbierta).toBeNull();
    expect(extra.horaGenerada).toMatch(/^\d{1,2}\/\d{1,2} \d{2}:\d{2}$/);
  });
});
