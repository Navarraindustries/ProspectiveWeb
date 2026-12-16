import { describe, expect, it } from "vitest";
import type { TumorOut } from "../api/types";
import type { MeshLayer } from "./MeshView";
import { ID_MODELO_PUERTO } from "./puertoModelo";
import { aLaLuz, BRILLO_PUERTO, PUERTO_AZUL, capasDelTumor, CEREBRO_OPACIDAD, ID_CEREBRO, ID_TUMOR, ID_TUMOR_REALCE, REALCE_AZUL, TEJIDO_AZUL, TUMOR_BLANCA } from "./tumorCapas";

const tumor = (realce: boolean): TumorOut => ({
  tumor_mesh_url: "/m/tumor.vtp?v=1", enhancing_mesh_url: realce ? "/m/tumor_realce.vtp?v=1" : null,
  volume_cc: 17.3, enhancing_cc: realce ? 12.6 : 0, center: { x: 1, y: 2, z: 3 }, same_series: true,
  source_name: "seg.dcm", warnings: [],
});

describe("capasDelTumor", () => {
  it("sin tumor no hay capas", () => expect(capasDelTumor(null, 0)).toEqual([]));
  it("con luz blanca, el tumor y lo que capta como tejido", () => {
    const c = capasDelTumor(tumor(true), 0);
    expect(c.map((x) => x.id)).toEqual([ID_TUMOR, ID_TUMOR_REALCE]);
    expect(c[0].color).toEqual(TUMOR_BLANCA);
    expect(c[1].brillo).toBeUndefined();
  });
  it("con luz azul, lo que capta brilla con luz propia", () => {
    const c = capasDelTumor(tumor(true), 1);
    expect(c[1].color).toEqual(REALCE_AZUL);
    expect(c[1].brillo).toBeGreaterThan(0.5);
  });
  it("un tumor que no capta es una sola capa, casi opaca", () => {
    const c = capasDelTumor(tumor(false), 1);
    expect(c).toHaveLength(1);
    expect(c[0].opacity).toBeGreaterThan(0.8);
  });
});

describe("el cerebro", () => {
  const conCerebro = { ...tumor(true), brain_mesh_url: "/m/cerebro.vtp?v=1" };
  it("va primero, translúcido y de entorno", () => {
    const c = capasDelTumor(conCerebro, 0);
    expect(c.map((l) => l.id)).toEqual([ID_CEREBRO, ID_TUMOR, ID_TUMOR_REALCE]);
    expect(c[0]).toMatchObject({ opacity: CEREBRO_OPACIDAD, entorno: true, encuadra: true });
  });
  it("dentro de la vista por el tubo se oculta sin salir de la escena", () => {
    expect(capasDelTumor(conCerebro, 0, true)[0].opacity).toBe(0);
  });
  it("con luz azul se apaga como el resto del tejido", () => {
    expect(aLaLuz(capasDelTumor(conCerebro, 1), 1)[0].color).toEqual(TEJIDO_AZUL);
  });
});

describe("aLaLuz", () => {
  const vasos: MeshLayer = { url: "/m/v.vtp", color: [1, 1, 1], scalars: { array: "colors" } };
  it("con luz blanca no toca nada", () => {
    const capas = [vasos, ...capasDelTumor(tumor(true), 0)];
    expect(aLaLuz(capas, 0)).toBe(capas);
  });
  it("con luz azul apaga lo demás a azul oscuro y deja el tumor", () => {
    const capas = aLaLuz([vasos, ...capasDelTumor(tumor(true), 1)], 1);
    expect(capas[0].color).toEqual(TEJIDO_AZUL);
    expect(capas[0].scalars).toBeUndefined();
    expect(capas[2].color).toEqual(REALCE_AZUL);
  });
});

describe("la luz a medio camino", () => {
  it("el tejido se apaga primero y el tumor se enciende al final", () => {
    const vasos: MeshLayer = { url: "/v.vtp", color: [1, 1, 1] };
    const a = aLaLuz([vasos, ...capasDelTumor(tumor(true), 0.4)], 0.4);
    // Medio apagado: ni el blanco de antes ni el azul del final.
    expect(a[0].color).not.toEqual([1, 1, 1]);
    expect(a[0].color).not.toEqual(TEJIDO_AZUL);
    // El tumor todavía no brilla.
    expect(a.find((l) => l.id === ID_TUMOR_REALCE)!.brillo).toBeUndefined();
    const b = capasDelTumor(tumor(true), 0.8).find((l) => l.id === ID_TUMOR_REALCE)!;
    expect(b.brillo).toBeGreaterThan(0.15);
    expect(b.brillo).toBeLessThan(0.9);
  });
});

describe("el puerto con luz azul", () => {
  it("no se apaga: se ilumina en azul claro, como un material que conduce la luz", () => {
    const pieza: MeshLayer = { id: ID_MODELO_PUERTO, url: "/p.vtp", color: [0.7, 0.9, 0.2], entorno: true };
    const [p] = aLaLuz([pieza], 1);
    expect(p.color).toEqual(PUERTO_AZUL);
    expect(p.brillo).toBe(BRILLO_PUERTO);
  });
});
