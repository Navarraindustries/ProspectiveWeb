import { describe, expect, it } from "vitest";
import type { MeshLayer } from "./MeshView";
import { anilloDelVideo, capasDelVideo, type EntradaCapasVideo } from "./videoCapas";
import type { FotogramaVideo } from "./videoDirector";

const vasos: MeshLayer = { url: "/data/s/vasos.vtp", color: [0.6, 0.7, 0.7], suavizar: true };
const saco: MeshLayer = { url: "/data/s/saco.vtp", color: [0.2, 0.8, 0.4], id: "sac", silhouette: true };
const stent: MeshLayer = { url: "/data/s/stent.vtp", color: [0.9, 0.9, 0.9], id: "device-stent" };
const clip: MeshLayer[] = ["cuerpo", "hoja-a", "hoja-b"].map((p) => ({ url: `/data/s/clip-${p}.vtp`, color: [0.9, 0.8, 0.4], id: `video-clip-0-${p}` }));

const visibles = (saco: boolean, dispositivos: number[]): Pick<FotogramaVideo, "visibles"> => ({ visibles: { saco, dispositivos } });
const opacidad = (capas: MeshLayer[], id: string) => capas.find((c) => (c.id ?? c.url) === id)?.opacity;

describe("capasDelVideo", () => {
  it("nunca incluye la piel ni el hueso", () => {
    // Aunque lo que llegue del visor traiga las capas de la cabeza encendidas.
    const piel: MeshLayer = { url: "/data/s/piel.vtp", color: [1, 0.8, 0.7], id: "cabeza-piel", opacity: 0.4, entorno: true };
    const hueso: MeshLayer = { url: "/data/s/hueso.vtp", color: [1, 1, 0.9], id: "cabeza-hueso", opacity: 0.3, entorno: true };
    const entrada: EntradaCapasVideo = { vasos, saco, anilloCuello: null, dispositivos: [[stent, piel], [hueso]] };
    const capas = capasDelVideo(entrada, visibles(true, [0, 1]));
    expect(capas.map((c) => c.id)).not.toContain("cabeza-piel");
    expect(capas.map((c) => c.id)).not.toContain("cabeza-hueso");
    expect(capas.some((c) => c.entorno)).toBe(false);
  });

  it("los vasos van sin calibre ni red: el color de siempre", () => {
    const conCalibre: MeshLayer = { ...vasos, url: "/data/s/vasos.vtp#calibre", scalars: { name: "calibre_mm", secuencial: [1, 5] } };
    const [v] = capasDelVideo({ vasos: conCalibre, saco: null, anilloCuello: null, dispositivos: [] }, visibles(false, []));
    expect(v.scalars).toBeUndefined();
    expect(v.opacity).toBe(1);
    // Con nombre: la escena del vídeo siempre se rehace al entrar y avisa al cargar.
    expect(v.id).toBe("video-vasos");
  });

  it("un dispositivo aparece en su escena y se queda", () => {
    const entrada: EntradaCapasVideo = { vasos, saco, anilloCuello: null, dispositivos: [[stent], clip] };
    const antes = capasDelVideo(entrada, visibles(true, []));
    const enStent = capasDelVideo(entrada, visibles(true, [0]));
    const enClip = capasDelVideo(entrada, visibles(true, [0, 1]));
    expect(opacidad(antes, "device-stent")).toBe(0);
    expect(opacidad(antes, "video-clip-0-cuerpo")).toBe(0);
    expect(opacidad(enStent, "device-stent")).toBe(1);
    expect(opacidad(enStent, "video-clip-0-cuerpo")).toBe(0);
    expect(opacidad(enClip, "device-stent")).toBe(1);
    expect(opacidad(enClip, "video-clip-0-hoja-b")).toBe(1);
  });

  it("las capas son siempre las mismas y en el mismo orden: la escena no se rehace a mitad", () => {
    const entrada: EntradaCapasVideo = { vasos, saco, anilloCuello: null, dispositivos: [[stent], clip] };
    const ids = (f: Pick<FotogramaVideo, "visibles">) => capasDelVideo(entrada, f).map((c) => c.id ?? c.url);
    expect(ids(visibles(false, []))).toEqual(ids(visibles(true, [0, 1])));
  });

  it("el saco se ve desde la escena de la lesión; con un dispositivo, translúcido y el vaso atenuado", () => {
    const entrada: EntradaCapasVideo = { vasos, saco, anilloCuello: null, dispositivos: [[stent]] };
    expect(opacidad(capasDelVideo(entrada, visibles(false, [])), "sac")).toBe(0);
    expect(opacidad(capasDelVideo(entrada, visibles(true, [])), "sac")).toBe(1);
    const conStent = capasDelVideo(entrada, visibles(true, [0]));
    expect(opacidad(conStent, "sac")).toBe(0.5);
    expect(opacidad(conStent, "video-vasos")).toBe(0.45);
  });
});

describe("el saco cuando cierra un clip", () => {
  const fotogramas: MeshLayer[] = [0, 1, 2].map((k) => ({ url: `/data/s/saco-${k}.vtp`, color: [0.2, 0.8, 0.4], id: `video-saco-1-${k}`, silhouette: true }));
  const entrada: EntradaCapasVideo = { vasos, saco, anilloCuello: null, dispositivos: [[stent], clip], sacoFotogramas: [[], fotogramas] };

  it("se ve el fotograma constreñido del clip en curso, en lugar del saco", () => {
    const capas = capasDelVideo(entrada, { ...visibles(true, [0, 1]), sacoDeformado: { dispositivo: 1, fotograma: 2 } });
    expect(opacidad(capas, "sac")).toBe(0);
    expect(opacidad(capas, "video-saco-1-2")).toBe(0.5);
    expect(opacidad(capas, "video-saco-1-0")).toBe(0);
  });

  it("fuera de su cierre, el saco de siempre; los fotogramas siguen en la lista a 0", () => {
    const capas = capasDelVideo(entrada, { ...visibles(true, [0, 1]), sacoDeformado: null });
    expect(opacidad(capas, "sac")).toBe(0.5);
    expect(fotogramas.every((f) => opacidad(capas, f.id!) === 0)).toBe(true);
    const ids = (s: typeof capas) => s.map((c) => c.id ?? c.url);
    expect(ids(capas)).toEqual(ids(capasDelVideo(entrada, { ...visibles(true, [0, 1]), sacoDeformado: { dispositivo: 1, fotograma: 0 } })));
  });
});

describe("anilloDelVideo", () => {
  const m = { neck_valid: true, neck_mm: 4, plane_origin: { x: 1, y: 2, z: 3 }, plane_normal: { x: 0, y: 0, z: 1 } };

  it("el anillo del cuello, con el saco y solo si el cuello se midió", () => {
    expect(anilloDelVideo(m, [0, 0.7, 1], visibles(false, []))).toEqual([]);
    const anillo = anilloDelVideo(m, [0, 0.7, 1], visibles(true, []));
    expect(anillo.length).toBeGreaterThan(8);
    // En el plano del cuello y a su radio.
    for (const l of anillo) {
      expect(l.a[2]).toBeCloseTo(3);
      expect(Math.hypot(l.a[0] - 1, l.a[1] - 2)).toBeCloseTo(2);
    }
    expect(anilloDelVideo({ ...m, neck_valid: false }, [0, 0.7, 1], visibles(true, []))).toEqual([]);
    expect(anilloDelVideo({ ...m, plane_origin: null }, [0, 0.7, 1], visibles(true, []))).toEqual([]);
    expect(anilloDelVideo(null, [0, 0.7, 1], visibles(true, []))).toEqual([]);
  });
});
