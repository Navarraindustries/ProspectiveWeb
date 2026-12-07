/* La pose del ensayo del clip es una función pura de (animación, u): el
   director del vídeo la llama para cualquier u sin el panel montado. */
import { mat4, vec3 } from "gl-matrix";
import { describe, expect, it } from "vitest";
import type { ClipAnimationResult } from "../../api/types";
import { bladeMatrix, duracionDelEnsayoMs, poseDelEnsayo, poseMatrix, recorrido } from "./ensayoClip";

const anim: ClipAnimationResult = {
  body_url: "/data/anim_body.vtp?v=1",
  blade_a_url: "/data/anim_blade_a.vtp?v=1",
  blade_b_url: "/data/anim_blade_b.vtp?v=1",
  hinge: { x: 0.4, y: 0, z: 0 },
  hinge_axis: [0, 0, 1],
  swing_deg: 21,
  mechanics_assumed: true,
  sac_frames: ["/a1.vtp", "/a2.vtp", "/a3.vtp", "/a4.vtp"],
  sac_frames_note: "Ilustración geométrica.",
  approach_entry: { x: 0, y: 0, z: -24 },
  approach_target: { x: 0, y: 0, z: 0 },
  approach_is_default: true,
  position: { x: 1, y: 2, z: 3 },
  normal: [0, 0, 1],
  rotation_deg: 30,
  clip_name: "NAVARRO™ T1 Recto 10,0 mm",
};

const cerca = (a: number[], b: number[]) => {
  expect(a).toHaveLength(16);
  a.forEach((x, i) => expect(x).toBeCloseTo(b[i], 9));
};

describe("poseDelEnsayo", () => {
  it("pose en u=0 deja el cuerpo en el primer punto del recorrido", () => {
    const p = poseDelEnsayo(anim, 0);
    const entrada = recorrido(anim).entrada;
    expect([p.cuerpo[12], p.cuerpo[13], p.cuerpo[14]]).toEqual(entrada.map((c) => expect.closeTo(c, 9)));
  });

  it("pose en u=1 deja el clip en anim.position con la mordaza cerrada", () => {
    const p = poseDelEnsayo(anim, 1);
    expect(p.cuerpo[12]).toBeCloseTo(1, 9);
    expect(p.cuerpo[13]).toBeCloseTo(2, 9);
    expect(p.cuerpo[14]).toBeCloseTo(3, 9);
    const mundo = poseMatrix(vec3.fromValues(1, 2, 3), vec3.fromValues(0, 0, 1), 30);
    const cerrada = mat4.multiply(
      mat4.create(), mundo, bladeMatrix(vec3.fromValues(0.4, 0, 0), vec3.fromValues(0, 0, 1), 0));
    cerca(p.hojaA, Array.from(cerrada));
    cerca(p.hojaB, Array.from(cerrada));
  });

  it("fotogramaSaco es -1 sin sac_frames y el último en u=1 con ellos", () => {
    expect(poseDelEnsayo({ ...anim, sac_frames: [] }, 1).fotogramaSaco).toBe(-1);
    expect(poseDelEnsayo(anim, 0).fotogramaSaco).toBe(-1);
    expect(poseDelEnsayo(anim, 1).fotogramaSaco).toBe(3);
  });

  it("es pura", () => {
    const solo = poseDelEnsayo(anim, 0.3);
    const copia = structuredClone(anim);
    poseDelEnsayo(anim, 0.7);
    expect(poseDelEnsayo(anim, 0.3)).toEqual(solo);
    expect(poseDelEnsayo(anim, 0.3)).toEqual(poseDelEnsayo(anim, 0.3));
    expect(anim).toEqual(copia);
  });

  it("acota u: -0,5 es como 0 y 1,5 como 1", () => {
    expect(poseDelEnsayo(anim, -0.5)).toEqual(poseDelEnsayo(anim, 0));
    expect(poseDelEnsayo(anim, 1.5)).toEqual(poseDelEnsayo(anim, 1));
  });

  it("con el camino del servidor empieza en su primer punto y acaba en la posición con la mordaza cerrada", () => {
    const conCamino: ClipAnimationResult = {
      ...anim,
      approach_is_default: false,
      path: [{ x: 5, y: 6, z: -20 }, { x: 1, y: 2, z: -5 }, { x: 1, y: 2, z: 3 }],
    };
    const ini = poseDelEnsayo(conCamino, 0);
    expect([ini.cuerpo[12], ini.cuerpo[13], ini.cuerpo[14]]).toEqual([5, 6, -20].map((c) => expect.closeTo(c, 9)));
    const fin = poseDelEnsayo(conCamino, 1);
    expect([fin.cuerpo[12], fin.cuerpo[13], fin.cuerpo[14]]).toEqual([1, 2, 3].map((c) => expect.closeTo(c, 9)));
    cerca(fin.hojaA, fin.cuerpo);
    cerca(fin.hojaB, fin.cuerpo);
    expect(fin.fotogramaSaco).toBe(3);
  });

  it("sin camino y con diana propia va en dos tramos: por el eje y luego al clip", () => {
    const dosTramos: ClipAnimationResult = {
      ...anim,
      approach_is_default: false,
      approach_entry: { x: 0, y: 0, z: -40 },
      approach_target: { x: 0, y: 0, z: 0 },
      position: { x: 3, y: 0, z: 0 },
    };
    const r = recorrido(dosTramos);
    expect(r.camino).toBeNull();
    expect(r.uPie).toBeGreaterThan(0);
    expect(r.uPie).toBeLessThan(1);
    const ini = poseDelEnsayo(dosTramos, 0);
    expect([ini.cuerpo[12], ini.cuerpo[13], ini.cuerpo[14]]).toEqual([0, 0, -40].map((c) => expect.closeTo(c, 9)));
    const fin = poseDelEnsayo(dosTramos, 1);
    expect([fin.cuerpo[12], fin.cuerpo[13], fin.cuerpo[14]]).toEqual([3, 0, 0].map((c) => expect.closeTo(c, 9)));
    expect(duracionDelEnsayoMs(dosTramos)).toBe(r.totalSeg * 1000);
  });
});

describe("duracionDelEnsayoMs", () => {
  it("es la duración del recorrido en milisegundos", () => {
    expect(duracionDelEnsayoMs(anim)).toBe(recorrido(anim).totalSeg * 1000);
  });
});
