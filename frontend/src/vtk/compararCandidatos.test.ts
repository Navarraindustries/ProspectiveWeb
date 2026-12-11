import { describe, expect, it } from "vitest";
import type { ClipCandidateOut, DeviceSummaryItem, FdOption, WebOption } from "../api/types";
import type { PlacedClip } from "../store/planning";
import { candidatosDe, nombreDe, porDefecto } from "./compararCandidatos";
import { tramoDeOpcion } from "../components/planning/accionesPlan";

const clip = (id: string): ClipCandidateOut => ({ clip_id: id, clip_name: `Clip ${id}`, criteria: [], fit: null } as unknown as ClipCandidateOut);
const colocado = (id: string): PlacedClip =>
  ({ key: 1, clip_id: id, name: `Clip ${id}`, position: [0, 0, 0], rotation_deg: 0, azimuthDeg: 0, elevationDeg: 0 }) as PlacedClip;
const fd = (d: number, l: number, fits = true): FdOption =>
  ({ device_id: `fd${d}x${l}`, name: "FD", diameter_mm: d, length_mm: l, fits }) as FdOption;
const web = (w: number, h: number): WebOption =>
  ({ shape: "SL", width_mm: w, height_mm: h, label: `WEB SL ${w} × ${h} mm` }) as WebOption;

describe("por defecto en clips", () => {
  const datos = { clips: [clip("a"), clip("b"), clip("c")] };
  it("con un colocado: A es el colocado y B el primer candidato distinto", () => {
    const cs = candidatosDe("clips", { ...datos, clipsColocados: [colocado("b")] });
    expect(cs).toHaveLength(3);
    const [a, b] = porDefecto("clips", cs, {});
    expect(nombreDe(cs[a])).toBe("Clip b");
    expect(nombreDe(cs[b])).toBe("Clip a");
  });
  it("sin colocados: [0, 1]", () => {
    const cs = candidatosDe("clips", datos);
    expect(porDefecto("clips", cs, {})).toEqual([0, 1]);
  });
});

describe("por defecto en fd", () => {
  it("el desplegado coincide con la opción 2: A = 2 y B la siguiente que cabe", () => {
    const conTramo = (o: FdOption): FdOption => ({ ...o, deploy_arc_mm: [2, 2 + o.length_mm] });
    const cs = candidatosDe("fd", { fd: [fd(3, 10), fd(3.5, 12), fd(4, 14), fd(4.5, 16)].map(conTramo) });
    const desplegado = { diameter_mm: 4, length_mm: 14 };
    expect(porDefecto("fd", cs, { fdDesplegado: desplegado })).toEqual([2, 3]);
  });
  it("sin desplegado: la primera que cabe y la siguiente", () => {
    const cs = candidatosDe("fd", { fd: [fd(3, 10, false), fd(3.5, 12), fd(4, 14)] });
    // las que caben primero
    expect(cs.map((c) => c.tipo === "fd" && c.opcion.fits)).toEqual([true, true, false]);
    expect(porDefecto("fd", cs, {})).toEqual([0, 1]);
  });
});

describe("fd desplegado guardado", () => {
  // Lo que guarda el plan al desplegar una talla: el nombre genérico y la
  // longitud del tramo redondeado hacia fuera (tramoDeOpcion), no la desplegada
  // estimada ni la etiquetada.
  const opciones = [
    { ...fd(4, 14), name: "Pipeline", deploy_arc_mm: [12.3, 26.6], deployed_length_mm: 14.3 },
    { ...fd(4, 20), name: "Surpass", deploy_arc_mm: [10.4, 29.2], deployed_length_mm: 17.5 },
    { ...fd(4.5, 20), name: "Surpass", deploy_arc_mm: [10.4, 29.2], deployed_length_mm: 17.5 },
    { ...fd(4, 30), name: "Surpass", deploy_arc_mm: [5.6, 37.1], deployed_length_mm: 28 },
  ] as FdOption[];
  const cs = candidatosDe("fd", { fd: opciones });
  const NOMBRE_GUARDADO = "Stent guiado por centerline";
  /** El ciclo real: opción → tramoDeOpcion → longitud guardada (y el rótulo del resumen). */
  const guardadoDe = (o: FdOption) => {
    const [inicio, fin] = tramoDeOpcion(o.deploy_arc_mm);
    const largo = fin - inicio;
    return { diameter_mm: o.diameter_mm, length_mm: largo, name: `${NOMBRE_GUARDADO} · ${o.diameter_mm} × ${largo} mm` };
  };

  it.each(opciones.map((o, i) => [i, o] as const))("la opción %i desplegada es la A por defecto", (i, o) => {
    expect(porDefecto("fd", cs, { fdDesplegado: guardadoDe(o) })[0]).toBe(i);
  });
  it("con la longitud del tramo sin redondear (despliegue en tres clics)", () => {
    expect(porDefecto("fd", cs, { fdDesplegado: { diameter_mm: 4, length_mm: 18.8, name: NOMBRE_GUARDADO } })[0]).toBe(1);
  });
  it("a más de 0,5 mm de todos los tramos: la primera que cabe", () => {
    expect(porDefecto("fd", cs, { fdDesplegado: { diameter_mm: 4, length_mm: 25, name: NOMBRE_GUARDADO } })[0]).toBe(0);
    expect(porDefecto("fd", cs, { fdDesplegado: { diameter_mm: 4, length_mm: 20.6, name: NOMBRE_GUARDADO } })[0]).toBe(0);
  });
  it("con el Ø de otra talla no se confunde aunque el tramo coincida", () => {
    expect(porDefecto("fd", cs, { fdDesplegado: { diameter_mm: 4.5, length_mm: 20 } })[0]).toBe(2);
  });
  it("si dos tallas del mismo Ø tienen el mismo tramo, decide el nombre", () => {
    const dos = candidatosDe("fd", { fd: [
      { ...fd(4, 20), name: "Pipeline", deploy_arc_mm: [10.4, 29.2] },
      { ...fd(4, 20), name: "Surpass", deploy_arc_mm: [10.4, 29.2] },
    ] as FdOption[] });
    expect(porDefecto("fd", dos, { fdDesplegado: { diameter_mm: 4, length_mm: 20, name: "Surpass · 4 × 20 mm" } })[0]).toBe(1);
    expect(porDefecto("fd", dos, { fdDesplegado: { diameter_mm: 4, length_mm: 20, name: NOMBRE_GUARDADO } })[0]).toBe(0);
  });
});

describe("por defecto en web y colocados", () => {
  it("web: la elegida, y la siguiente", () => {
    const cs = candidatosDe("web", { web: [web(5, 3), web(6, 3), web(7, 4)] });
    const elegido = { shape: "SL", width_mm: 6, height_mm: 3, label: "", mesh_url: null } as const;
    expect(porDefecto("web", cs, { webElegido: elegido })).toEqual([1, 2]);
    expect(porDefecto("web", cs, {})).toEqual([0, 1]);
  });
  it("colocados: A es la familia de la estrategia y B la otra", () => {
    const colocados: DeviceSummaryItem[] = [
      { kind: "clips", label: "2 clips", en_plan: false },
      { kind: "stent_cl", label: "Stent", en_plan: true },
    ];
    const cs = candidatosDe("colocados", { colocados });
    expect(porDefecto("colocados", cs, { estrategia: "stent_cl" })).toEqual([1, 0]);
  });
});

describe("colocados: nombres y stent guardado", () => {
  it("dos clips colocados forman una columna «2 clips»; uno, su rótulo", () => {
    const dos: DeviceSummaryItem[] = [
      { kind: "clips", label: "Clip A", en_plan: true },
      { kind: "clips", label: "Clip B", en_plan: true },
    ];
    expect(candidatosDe("colocados", { colocados: dos }).map(nombreDe)).toEqual(["2 clips"]);
    expect(candidatosDe("colocados", { colocados: dos.slice(0, 1) }).map(nombreDe)).toEqual(["Clip A"]);
  });
  it("el stent lleva lo guardado del resumen", () => {
    const [c] = candidatosDe("colocados", {
      colocados: [{ kind: "stent_cl", label: "FD", en_plan: true, diameter_mm: 4, length_mm: 18.4, coverage_pct: 31.5 }],
    });
    expect(c).toMatchObject({ familia: "stent", diameter_mm: 4, length_mm: 18.4, coverage_pct: 31.5, kindStent: "stent_cl" });
  });
});
