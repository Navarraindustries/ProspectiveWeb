import { describe, expect, it } from "vitest";
import { EASE_EN_MOVIMIENTO, cubicBezier } from "../motion";
import { interpolateCamera } from "./cameraFlight";
import type { CameraState } from "./MeshView";
import { DURACION_MS, guionDelVideo, type CasoVideo, type DispositivoVideo } from "./videoGuion";
import { cercaEnVuelo, duracionTotalMs, fotograma, type PosesVideo } from "./videoDirector";

const cam = (x: number, y: number, z: number): CameraState => ({
  position: [x, y, z], focalPoint: [0, 0, 0], viewUp: [0, 0, 1], viewAngle: 30, parallelScale: 50,
});
const disp = (tipo: DispositivoVideo["tipo"], label: string, enPlan: boolean | null, duracionMs: number): DispositivoVideo => ({
  tipo, label, enPlan, idsCapas: [], duracionMs, atraviesaVaso: false, ilustrativo: false,
});

const caso: CasoVideo = {
  lesion: { sitio: "ACI", cifras: [] },
  hayAbordaje: true,
  cuelloMedido: true,
  estrategia: "coils",
  // El plan va primero en el guion: el índice 1 (coils) sale antes que el 0 (clip).
  dispositivos: [disp("clip", "Clip A", false, 2000), disp("coils", "Coils", true, 4000)],
};
const guion = guionDelVideo(caso);
const poses: PosesVideo = {
  arbol: cam(300, 0, 0), lesion: cam(0, 100, 0), abordaje: cam(0, 0, 80),
  colocacion: [cam(0, 0, 60), cam(0, 70, 0)],
};
const curva = cubicBezier(...EASE_EN_MOVIMIENTO);
const azimut = (c: CameraState) => (Math.atan2(c.position[1] - c.focalPoint[1], c.position[0] - c.focalPoint[0]) * 180) / Math.PI;

describe("videoDirector", () => {
  it("en t=0 la cámara es la del árbol", () => {
    const f = fotograma(guion, poses, 0);
    expect(f.camara.position).toEqual(poses.arbol.position);
    expect(f.escena).toBe(0);
    expect(f.rotulo).toBe(guion[0].rotulo);
  });

  it("durante el vuelo interpola y muestra el rótulo de la escena siguiente", () => {
    const fin = guion[0].inicioMs + guion[0].duracionMs;
    const f = fotograma(guion, poses, fin + DURACION_MS.vuelo / 2);
    const salida = fotograma(guion, poses, fin - 1e-9).camara;
    const esperado = interpolateCamera(salida, poses.lesion!, curva(0.5));
    f.camara.position.forEach((v, i) => expect(v).toBeCloseTo(esperado.position[i], 6));
    expect(f.rotulo).toBe(guion[1].rotulo);
    expect(f.escena).toBe(1);
    expect(f.dispositivo).toBeNull();
  });

  it("en árbol y lesión gira a 9°/s", () => {
    for (const i of [0, 1]) {
      const t = guion[i].inicioMs + 500;
      let d = azimut(fotograma(guion, poses, t + 1000).camara) - azimut(fotograma(guion, poses, t).camara);
      d = ((d + 540) % 360) - 180;
      expect(Math.abs(d)).toBeCloseTo(9, 1);
    }
  });

  it("colocación: u va de 0 a 1 durante la animación y se queda en 1 el segundo quieto", () => {
    const e = guion.find((x) => x.id === "colocacion")!;
    expect(e.dispositivo).toBe(1);
    expect(fotograma(guion, poses, e.inicioMs).dispositivo).toEqual({ indice: 1, u: 0 });
    expect(fotograma(guion, poses, e.inicioMs + 2000).dispositivo!.u).toBeCloseTo(0.5, 6);
    expect(fotograma(guion, poses, e.inicioMs + 4000).dispositivo!.u).toBe(1);
    expect(fotograma(guion, poses, e.inicioMs + 4500).dispositivo!.u).toBe(1);
    expect(fotograma(guion, poses, e.inicioMs + 2000).camara.position).toEqual(poses.colocacion[1].position);
  });

  it("visibles: el saco desde la lesión y cada dispositivo desde su escena hasta el final", () => {
    const les = guion.find((x) => x.id === "lesion")!;
    const cols = guion.filter((x) => x.id === "colocacion");
    expect(fotograma(guion, poses, 0).visibles).toEqual({ saco: false, dispositivos: [] });
    expect(fotograma(guion, poses, les.inicioMs).visibles.saco).toBe(true);
    expect(fotograma(guion, poses, cols[0].inicioMs + 10).visibles.dispositivos).toEqual([1]);
    expect(fotograma(guion, poses, cols[1].inicioMs + 10).visibles.dispositivos).toEqual([1, 0]);
    expect(fotograma(guion, poses, duracionTotalMs(guion)).visibles.dispositivos).toEqual([1, 0]);
  });

  it("el resumen y el vuelo hacia él mantienen la última pose", () => {
    const res = guion[guion.length - 1];
    const ultima = guion[guion.length - 2];
    const p = poses.colocacion[ultima.dispositivo!];
    expect(fotograma(guion, poses, res.inicioMs - 500).camara.position).toEqual(p.position);
    expect(fotograma(guion, poses, res.inicioMs + 1000).camara.position).toEqual(p.position);
    expect(fotograma(guion, poses, res.inicioMs - 500).rotulo).toBe(res.rotulo);
  });

  it("no depende del orden de llamada", () => {
    const a = fotograma(guion, poses, 30000);
    [0, 12345, 5500, 40000, 1].forEach((t) => fotograma(guion, poses, t));
    expect(fotograma(guion, poses, 30000)).toEqual(a);
  });

  it("después del final da el último fotograma", () => {
    const fin = duracionTotalMs(guion);
    expect(fin).toBe(guion[guion.length - 1].inicioMs + guion[guion.length - 1].duracionMs);
    expect(fotograma(guion, poses, fin + 5000)).toEqual(fotograma(guion, poses, fin));
    expect(fotograma(guion, poses, fin).escena).toBe(guion.length - 1);
  });
});

describe("recorte de delante (vista de abordaje)", () => {
  it("viaja con la pose y se abre poco a poco hacia una pose sin él", () => {
    expect(cercaEnVuelo(10, 20, 0.5)).toBe(15);
    expect(cercaEnVuelo(undefined, undefined, 0.5)).toBeUndefined();
    // Desde una pose con recorte hacia otra sin él: el radio crece hasta soltarlo.
    expect(cercaEnVuelo(10, undefined, 0)).toBe(10);
    expect(cercaEnVuelo(10, undefined, 0.5)).toBe(20);
    expect(cercaEnVuelo(10, undefined, 0.999)).toBeUndefined();
    // Hacia una pose con recorte: al llegar, el suyo.
    expect(cercaEnVuelo(undefined, 12, 1)).toBe(12);
  });

  it("la escena de abordaje y la colocación del clip desde ella lo llevan; el vuelo de la lesión al abordaje lo va cerrando", () => {
    const conCerca = { ...poses, abordaje: { ...poses.abordaje!, cercaMm: 15 }, colocacion: [{ ...poses.abordaje!, cercaMm: 15 }, poses.colocacion[1]] };
    const abordaje = guion.find((e) => e.id === "abordaje")!;
    const clip = guion.find((e) => e.id === "colocacion" && e.dispositivo === 0)!;
    expect(fotograma(guion, conCerca, abordaje.inicioMs + 100).camara.cercaMm).toBe(15);
    expect(fotograma(guion, conCerca, clip.inicioMs + 100).camara.cercaMm).toBe(15);
    const lesion = guion.find((e) => e.id === "lesion")!;
    const enVuelo = fotograma(guion, conCerca, lesion.inicioMs + lesion.duracionMs + DURACION_MS.vuelo / 2).camara.cercaMm!;
    expect(enVuelo).toBeGreaterThan(15);
    // La lesión, que no lo lleva, sigue sin él.
    expect(fotograma(guion, conCerca, lesion.inicioMs + 100).camara.cercaMm).toBeUndefined();
  });
});
