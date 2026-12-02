/* La caja del visor de las tres etapas (revisión final, I2): en escritorio no
   se estira con la columna, que en el resumen pasa de 1000 px; se queda arriba,
   pegada al desplazar y con el alto de la ventana, para que el visor no pase
   del pliegue y la captura del informe corto no salga alta y estrecha. */
import { describe, expect, it } from "vitest";
import { cajaVisor } from "./estiloUrgencia";

describe("cajaVisor", () => {
  it("en escritorio: arriba, pegada al desplazar y con el alto de la ventana (mínimo y máximo)", () => {
    const e = cajaVisor(false);
    expect(e).toMatchObject({ alignSelf: "start", position: "sticky", minHeight: 520 });
    expect(typeof e.top).toBe("number");
    expect(String(e.height)).toMatch(/^calc\(100dvh - \d+px\)$/);
    expect(typeof e.maxHeight).toBe("number");
    expect(e.maxHeight as number).toBeGreaterThan(520);
    // Las capas del visor (absolutas) se miden contra esta caja.
    expect(e.overflow).toBe("hidden");
  });
  it("en tableta se apila: sin pegarse ni alto de ventana, con su mínimo", () => {
    const e = cajaVisor(true);
    expect(e.position).toBe("relative");
    expect(e.minHeight).toBe(380);
    expect(e.height).toBeUndefined();
    expect(e.top).toBeUndefined();
  });
});
