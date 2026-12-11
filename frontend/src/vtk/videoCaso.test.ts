import { describe, expect, it, vi } from "vitest";
import type { ClipAnimationResult, ClipPlanRequest, DeviceSummaryItem, MorphometryResult, PlacedClipState } from "../api/types";
import type { CameraController, CameraState, MeshLayer, PartsHandle } from "./MeshView";
import type { EntradaCapasVideo } from "./videoCapas";
import { duracionTotalMs, fotograma } from "./videoDirector";
import { VERSION_NAVARRO } from "./versionVideo";
import { DURACION_MS } from "./videoGuion";
import {
  PLAZO_MONTAR_MS, apartarModos, cajaDelVideo, crearVideoCaso, fuenteDelVideo, prepararVideo,
  type DatosVideo, type DepsVideo, type EscenaGrabable, type VideoListo,
} from "./videoCaso";

const S0: CameraState = { position: [0, 0, 100], focalPoint: [0, 0, 0], viewUp: [0, 1, 0], viewAngle: 30, parallelScale: 1 };

/** Una cámara falsa: cada vista la deja en un sitio distinto y reconocible. */
function camaraFalsa(opts: { frameLanza?: boolean } = {}) {
  let estado: CameraState = S0;
  const puesta: CameraState[] = [];
  const cam = {
    getState: vi.fn(() => estado),
    setState: vi.fn((s: CameraState) => { estado = s; puesta.push(s); }),
    setView: vi.fn(() => { estado = { ...S0, position: [0, 0, 300] }; }),
    frame: vi.fn((p: [number, number, number]) => {
      if (opts.frameLanza) throw new Error("sin escena");
      estado = { ...S0, focalPoint: p, position: [p[0], p[1], p[2] + 40] };
    }),
    lookAlong: vi.fn((_d: unknown, f: [number, number, number]) => { estado = { ...S0, focalPoint: f, position: [f[0] + 50, f[1], f[2]] }; }),
  };
  return { cam: cam as unknown as CameraController & typeof cam, puesta, estado: () => estado };
}

/** Las capas cargadas: cada una con unos pocos puntos. */
function partesFalsas() {
  const puntos = new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0]);
  const h = {
    has: vi.fn(() => true),
    getPoints: vi.fn(() => puntos.slice()),
    getPointArray: vi.fn(() => null),
    setPoints: vi.fn(),
    setMatrix: vi.fn(),
    render: vi.fn(),
  };
  return h as unknown as PartsHandle & typeof h;
}

const anim = (over: Partial<ClipAnimationResult> = {}): ClipAnimationResult => ({
  body_url: "/data/s/body.vtp", blade_a_url: "/data/s/a.vtp", blade_b_url: "/data/s/b.vtp",
  hinge: { x: 0, y: 0, z: 0 }, hinge_axis: [1, 0, 0], swing_deg: 20, mechanics_assumed: true,
  approach_entry: { x: 0, y: 0, z: 50 }, approach_target: { x: 0, y: 0, z: 5 }, approach_is_default: true,
  position: { x: 0, y: 0, z: 0 }, normal: [0, 0, 1], rotation_deg: 0, sac_frames: [], clip_name: "Clip T3",
  ...over,
} as ClipAnimationResult);

const morfo = { max_diameter_mm: 6.2, neck_mm: 3.1, dome_height_mm: 5, ar: 1.6, neck_valid: true,
  plane_origin: { x: 1, y: 2, z: 3 }, plane_normal: { x: 0, y: 0, z: 1 }, sac_mesh_url: "/data/s/saco.vtp" } as unknown as MorphometryResult;

function datos(over: Partial<DatosVideo> = {}): DatosVideo {
  const vasos: MeshLayer = { url: "/data/s/vasos.vtp", color: [0.6, 0.7, 0.7] };
  return {
    sessionId: "s1", morphometry: morfo, candidato: null, sitio: "Tronco basilar",
    entrada: [0, 0, 60], diana: [1, 2, 3],
    linea: null, extremosStent: null, mallas: { stent: null, coils: null },
    vasos, saco: { url: "/data/s/saco.vtp", color: [0.2, 0.8, 0.4], id: "sac", silhouette: true },
    lesion: { centro: [1, 2, 3], radioMm: 15 },
    colores: { clip: [0.9, 0.8, 0.4], coils: [0.8, 0.5, 0.8], stent: [0.9, 0.9, 0.9] },
    ...over,
  };
}

/** Un clip tal como lo guarda el servidor (la lista editable). */
const guardado = (k: number, over: Partial<PlacedClipState> = {}): PlacedClipState => ({
  key: k, clip_id: `t${k}`, name: `Clip T${k}`, position: [k, 0, 0], rotation_deg: 0, azimuthDeg: 0, elevationDeg: 0, ...over,
});

function deps(opts: {
  summary?: DeviceSummaryItem[]; clipAnimation?: (sid: string, req: ClipPlanRequest, opciones?: { videoSlot?: number }) => Promise<ClipAnimationResult>;
  frameLanza?: boolean; datos?: Partial<DatosVideo>; web?: { mesh_url: string | null; label: string } | null;
  webFalla?: boolean; placed?: PlacedClipState[]; meshUrls?: Record<string, string>;
} = {}) {
  const c = camaraFalsa({ frameLanza: opts.frameLanza });
  const partes = partesFalsas();
  const summary = opts.summary ?? [{ kind: "clips", label: "Clip T3", en_plan: true }] as DeviceSummaryItem[];
  // Por defecto, un clip guardado por cada clip del resumen.
  const placed = opts.placed ?? summary.filter((x) => x.kind === "clips").map((_x, k) => guardado(k));
  const d = {
    datos: datos(opts.datos),
    api: {
      placedDevices: vi.fn(async () => ({ summary, placed_clips: placed.length ? { clips: placed } : null, mesh_urls: opts.meshUrls ?? {} })),
      clipAnimation: vi.fn((sid: string, req: ClipPlanRequest, opciones?: { videoSlot?: number }) => (opts.clipAnimation ?? (async () => anim()))(sid, req, opciones)),
      webSizing: vi.fn(async () => {
        if (opts.webFalla) throw new Error("sin red");
        return { chosen: opts.web ? { shape: "SL", width_mm: 7, height_mm: 4, ...opts.web } : null };
      }),
    },
    camara: () => c.cam,
    montar: vi.fn(async (_capas: EntradaCapasVideo): Promise<PartsHandle> => partes),
    publicar: vi.fn(),
    salir: vi.fn(),
  };
  return { d: d as unknown as DepsVideo & typeof d, c, partes };
}

describe("prepararVideo", () => {
  it("Navarro: el resumen lleva la ficha del clip, partida de su nombre", async () => {
    const { d } = deps({ summary: [{ kind: "clips", label: "NAVARRO™ T3 Angulado 30° 10,0 mm", en_plan: true }] });
    const v = await prepararVideo(d, VERSION_NAVARRO);
    const r = v.guion.at(-1)!.rotulo;
    expect(r.ficha).toEqual({ ceja: "CLIP COLOCADO", clips: [{ modelo: "NAVARRO™ T3", forma: "Angulado 30°", medidaMm: 10 }] });
    expect(r.lineas).toBeUndefined();
  });

  it("pide el resumen y la animación de cada clip, y calcula las poses", async () => {
    const { d, c } = deps();
    const v = await prepararVideo(d);
    expect(d.api.placedDevices).toHaveBeenCalledWith("s1");
    expect(d.api.clipAnimation).toHaveBeenCalledTimes(1);
    expect(d.api.clipAnimation.mock.calls[0][1]).toMatchObject({ placements: [{ clip_id: "t0" }], trajectory_entry: { x: 0, y: 0, z: 60 }, trajectory_target: { x: 1, y: 2, z: 3 } });
    // Las vistas, al instante (sin volar).
    expect(c.cam.setView).toHaveBeenCalledWith("fit");
    expect(c.cam.frame.mock.calls[0]).toEqual([[1, 2, 3], 15]);
    expect(c.cam.lookAlong.mock.calls[0].length).toBe(3);
    expect(v.poses.arbol.position).toEqual([0, 0, 300]);
    expect(v.poses.lesion?.focalPoint).toEqual([1, 2, 3]);
    expect(v.poses.abordaje?.position[0]).toBeCloseTo(51);
    // El clip se ve con el corredor de lado, no a lo largo: si no, no se le ve bajar por él.
    expect(v.poses.colocacion[0]).not.toEqual(v.poses.abordaje);
    const [mira] = c.cam.lookAlong.mock.calls.at(-1)! as unknown as [[number, number, number]];
    const l = Math.hypot(1, 2, 57), eje = [1 / l, 2 / l, -57 / l];
    expect(Math.abs(mira[0] * eje[0] + mira[1] * eje[1] + mira[2] * eje[2])).toBeLessThan(0.5);
    expect(v.guion.map((e) => e.id)).toEqual(["arbol", "lesion", "abordaje", "colocacion", "resumen"]);
    expect(v.guion[1].rotulo.titulo).toBe("Aneurisma · Tronco basilar");
  });

  it("un clip cuya animación da 422 no tiene escena ni malla cocida, y va en el resumen", async () => {
    const err = Object.assign(new Error("Sin abordaje"), { status: 422 });
    const { d, partes } = deps({
      summary: [{ kind: "clips", label: "Clip T3", en_plan: true }, { kind: "clips", label: "Clip T5", en_plan: true }],
      // El primero falla; el segundo se anima.
      clipAnimation: (() => { let n = 0; return async () => { if (n++ === 0) throw err; return anim(); }; })(),
    });
    const v = await prepararVideo(d);
    const escenas = v.guion.filter((e) => e.id === "colocacion");
    expect(escenas.map((e) => e.rotulo.titulo)).toEqual(["Clip T5"]);
    expect(v.guion.at(-1)?.rotulo.lineas).toContain("· Clip T3");
    // Ninguna capa del clip que falló: la malla cocida (todos los clips juntos) no entra.
    const capas = d.montar.mock.calls[0][0];
    expect(capas.dispositivos[0]).toEqual([]);
    expect(capas.dispositivos.flat().map((l) => l.url)).not.toContain("/data/s/clips.vtp");
    partes.setMatrix.mockClear();
    v.aplicar(fotograma(v.guion, v.poses, escenas[0].inicioMs + 500));
    expect(partes.setMatrix.mock.calls.every(([id]) => String(id).startsWith("video-clip-1-"))).toBe(true);
  });

  it("el recorte de delante del clip queda más lejos que el del abordaje: no lo parte", async () => {
    const { d } = deps();
    const v = await prepararVideo(d);
    expect(v.poses.abordaje?.cercaMm).toBe(15);
    expect(v.poses.colocacion[0].cercaMm).toBe(30);
    expect(v.poses.lesion?.cercaMm).toBeUndefined();
  });

  it("mientras cierra el clip se ve el saco constreñido de su ensayo; después, sigue cerrado", async () => {
    const { d } = deps({ clipAnimation: async () => anim({ sac_frames: ["/data/s/f0.vtp", "/data/s/f1.vtp"] }) });
    const v = await prepararVideo(d);
    const capas = d.montar.mock.calls[0][0];
    expect(capas.sacoFotogramas?.[0].map((l) => l.id)).toEqual(["video-saco-0-0", "video-saco-0-1"]);
    const e = v.guion.find((x) => x.id === "colocacion")!;
    // Al principio del ensayo el clip aún no aprieta: el saco de siempre.
    v.aplicar(fotograma(v.guion, v.poses, e.inicioMs + 10), 1);
    expect(d.publicar).toHaveBeenLastCalledWith(expect.objectContaining({ sacoDeformado: null }));
    // Al final de la animación (antes del segundo quieto) el clip ya ha cerrado.
    v.aplicar(fotograma(v.guion, v.poses, e.inicioMs + e.duracionMs - DURACION_MS.quieto + 200), 2000);
    expect(d.publicar).toHaveBeenLastCalledWith(expect.objectContaining({ sacoDeformado: { dispositivo: 0, fotograma: 1 } }));
    // Revisión final (I1): el clip sigue cerrado en el resumen, y el saco con él
    // (el último fotograma), no vuelve a su forma normal.
    const resumen = v.guion.at(-1)!;
    v.aplicar(fotograma(v.guion, v.poses, resumen.inicioMs - 500), 3000);   // el vuelo hacia el resumen
    expect(d.publicar).toHaveBeenLastCalledWith(expect.objectContaining({ sacoDeformado: { dispositivo: 0, fotograma: 1 } }));
    v.aplicar(fotograma(v.guion, v.poses, resumen.inicioMs + 100), 4000);
    expect(d.publicar).toHaveBeenLastCalledWith(expect.objectContaining({ sacoDeformado: { dispositivo: 0, fotograma: 1 } }));
  });

  it("con dos clips, el saco del segundo manda en cuanto aprieta; antes, el del primero ya cerrado", async () => {
    const { d } = deps({
      summary: [{ kind: "clips", label: "Clip T0", en_plan: true }, { kind: "clips", label: "Clip T1", en_plan: true }],
      clipAnimation: async (_s, _r, o) => anim({ sac_frames: [`/data/s/v${o?.videoSlot}_f0.vtp`, `/data/s/v${o?.videoSlot}_f1.vtp`, `/data/s/v${o?.videoSlot}_f2.vtp`] }),
    });
    const v = await prepararVideo(d);
    const [, e1] = v.guion.filter((x) => x.id === "colocacion");
    v.aplicar(fotograma(v.guion, v.poses, e1.inicioMs + 10), 1);
    expect(d.publicar).toHaveBeenLastCalledWith(expect.objectContaining({ sacoDeformado: { dispositivo: 0, fotograma: 2 } }));
    v.aplicar(fotograma(v.guion, v.poses, e1.inicioMs + e1.duracionMs - 100), 2000);
    expect(d.publicar).toHaveBeenLastCalledWith(expect.objectContaining({ sacoDeformado: { dispositivo: 1, fotograma: 2 } }));
  });

  // Revisión final (C1): el vídeo pide las animaciones una tras otra y monta
  // después; si todas fueran a los mismos ficheros, todos los clips serían el último.
  it("cada clip pide su hueco y se pinta con sus propias piezas y su propio saco", async () => {
    const { d } = deps({
      summary: [{ kind: "clips", label: "Clip T0", en_plan: true }, { kind: "clips", label: "Clip T1", en_plan: true }],
      clipAnimation: async (_s, _r, o) => anim({
        body_url: `/data/s/v${o?.videoSlot}_body.vtp`, blade_a_url: `/data/s/v${o?.videoSlot}_a.vtp`, blade_b_url: `/data/s/v${o?.videoSlot}_b.vtp`,
        sac_frames: [`/data/s/v${o?.videoSlot}_f0.vtp`],
      }),
    });
    await prepararVideo(d);
    expect(d.api.clipAnimation.mock.calls.map((c) => c[2]?.videoSlot)).toEqual([0, 1]);
    const capas = d.montar.mock.calls[0][0];
    expect(capas.dispositivos.map((ls) => ls.map((l) => l.url))).toEqual([
      ["/data/s/v0_body.vtp", "/data/s/v0_a.vtp", "/data/s/v0_b.vtp"],
      ["/data/s/v1_body.vtp", "/data/s/v1_a.vtp", "/data/s/v1_b.vtp"],
    ]);
    expect(capas.sacoFotogramas?.map((ls) => ls.map((l) => l.url))).toEqual([["/data/s/v0_f0.vtp"], ["/data/s/v1_f0.vtp"]]);
  });

  // Revisión final (I2): nombre, posición, informe y vídeo, de una sola respuesta.
  it("las colocaciones salen de los clips guardados de la misma respuesta", async () => {
    const { d } = deps({
      summary: [{ kind: "clips", label: "Clip A", en_plan: true }, { kind: "clips", label: "Clip B", en_plan: true }],
      placed: [guardado(0, { clip_id: "a", name: "Clip A", position: [5, 6, 7] }), guardado(1, { clip_id: "b", name: "Clip B", position: [8, 9, 10] })],
    });
    const v = await prepararVideo(d);
    expect(d.api.clipAnimation.mock.calls.map((c) => c[1].placements[0])).toMatchObject([
      { clip_id: "a", position: { x: 5, y: 6, z: 7 } }, { clip_id: "b", position: { x: 8, y: 9, z: 10 } },
    ]);
    expect(v.guion.filter((e) => e.id === "colocacion").map((e) => e.rotulo.titulo)).toEqual(["Clip A", "Clip B"]);
  });

  it("un clip guardado sin posición válida no se pide y va en el resumen", async () => {
    const { d } = deps({ placed: [guardado(0, { position: [1, 2] })] });
    const v = await prepararVideo(d);
    expect(d.api.clipAnimation).not.toHaveBeenCalled();
    expect(v.guion.some((e) => e.id === "colocacion")).toBe(false);
    expect(v.guion.at(-1)!.rotulo.lineas).toContain("· Clip T3");
  });

  it("si el visor no monta la escena en su plazo, falla con un mensaje y deja todo como estaba", async () => {
    vi.useFakeTimers();
    try {
      const { d, c } = deps();
      d.montar.mockImplementation(() => new Promise<PartsHandle>(() => undefined));
      const p = prepararVideo(d);
      const fallo = expect(p).rejects.toThrow("La escena del vídeo no terminó de cargar");
      await vi.advanceTimersByTimeAsync(PLAZO_MONTAR_MS);
      await fallo;
      expect(d.salir).toHaveBeenCalled();
      expect(c.estado()).toEqual(S0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("un clip que atraviesa un vaso lleva el aviso rojo", async () => {
    const { d } = deps({ clipAnimation: async () => anim({ path_hits: [{ from_mm: 10, to_mm: 12 }] } as Partial<ClipAnimationResult>) });
    const v = await prepararVideo(d);
    expect(v.guion.find((e) => e.id === "colocacion")?.rotulo.aviso?.texto).toBe("Atraviesa un vaso");
  });

  // Petición de Santiago (06-12, S2): lo que conviene arreglar antes de grabar.
  describe("avisos antes de grabar", () => {
    const cruza = anim({ path_hits: [{ from_mm: 10, to_mm: 12 }] } as Partial<ClipAnimationResult>);
    const AVISO_CRUZA = "El clip «Clip T3» atraviesa un vaso. Alinéalo con el abordaje y vuelve a colocarlo para que el vídeo lo enseñe limpio.";
    const AVISO_ABORDAJE = "El caso no tiene Entrada ni Diana: el clip entra por un abordaje calculado, no por la ruta del profesional.";

    it("un clip que atraviesa un vaso en un caso sin Entrada ni Diana da los dos avisos", async () => {
      const { d } = deps({ clipAnimation: async () => cruza, datos: { entrada: null, diana: null } });
      expect((await prepararVideo(d)).avisos).toEqual([AVISO_CRUZA, AVISO_ABORDAJE]);
    });

    it("un aviso por cada clip que atraviesa; con Entrada y Diana, sin el del abordaje", async () => {
      const { d } = deps({
        summary: [{ kind: "clips", label: "Clip T3", en_plan: true }, { kind: "clips", label: "Clip T5", en_plan: true }, { kind: "clips", label: "Clip T7", en_plan: false }],
        clipAnimation: async (_s, _r, o) => (o?.videoSlot === 1 ? anim() : cruza),
      });
      expect((await prepararVideo(d)).avisos).toEqual([AVISO_CRUZA, AVISO_CRUZA.replace("Clip T3", "Clip T7")]);
    });

    it("solo falta Entrada o Diana: avisa del abordaje calculado", async () => {
      const { d } = deps({ datos: { diana: null } });
      expect((await prepararVideo(d)).avisos).toEqual([AVISO_ABORDAJE]);
    });

    it("un caso limpio, o sin clips, no da avisos", async () => {
      expect((await prepararVideo(deps().d)).avisos).toEqual([]);
      const sinClips = deps({
        summary: [{ kind: "stent", label: "Stent 4 × 20 mm", en_plan: true }],
        datos: { entrada: null, diana: null, mallas: { stent: "/data/s/stent.vtp", coils: null } },
      });
      expect((await prepararVideo(sinClips.d)).avisos).toEqual([]);
    });
  });

  it("devuelve la cámara a donde estaba", async () => {
    const { d, c } = deps();
    await prepararVideo(d);
    expect(c.estado()).toEqual(S0);
  });

  it("devuelve la cámara a donde estaba aunque una llamada falle a mitad", async () => {
    const { d, c } = deps({ frameLanza: true });
    await expect(prepararVideo(d)).rejects.toThrow("sin escena");
    expect(c.cam.setView).toHaveBeenCalled();      // ya la había movido
    expect(c.estado()).toEqual(S0);
    expect(d.salir).toHaveBeenCalled();             // y las capas, como estaban
  });

  it("el caso: endovasculares antes que los clips, los coils en una sola escena y el WEB sin plano sin colocar", async () => {
    const summary: DeviceSummaryItem[] = [
      { kind: "clips", label: "Clip T3", en_plan: false },
      { kind: "coils", label: "Coil A", en_plan: true },
      { kind: "coils", label: "Coil B", en_plan: true },
      { kind: "stent_cl", label: "FD · 4,25 × 18,4 mm", en_plan: false },
      { kind: "web", label: "WEB SL 7 × 4 mm", en_plan: false },
    ];
    const { d } = deps({ summary, web: { mesh_url: null, label: "WEB SL 7 × 4 mm" },
                         datos: { mallas: { stent: "/data/s/stent.vtp", coils: "/data/s/coils.vtp" } } });
    const v = await prepararVideo(d);
    const titulos = v.guion.filter((e) => e.id === "colocacion").map((e) => e.rotulo.titulo);
    expect(titulos).toEqual(["Coil A + Coil B", "FD · 4,25 × 18,4 mm", "Clip T3"]);
    const resumen = v.guion.at(-1)!.rotulo.lineas!;
    expect(resumen).toContain("· WEB SL 7 × 4 mm (sin plano del cuello)");
    expect(v.guion.find((e) => e.rotulo.titulo === "Coil A + Coil B")?.rotulo.esquina).toBe("ILUSTRATIVO");
    // Stent y coils, desde la lesión.
    const iStent = v.guion.find((e) => e.rotulo.titulo.startsWith("FD"))!.dispositivo!;
    expect(v.poses.colocacion[iStent]).toEqual(v.poses.lesion);
  });

  // Revisión final (menor 4): sin malla en la escena no hay escena vacía.
  it("un stent o unos coils sin malla en la escena no tienen escena y van en el resumen", async () => {
    const summary: DeviceSummaryItem[] = [
      { kind: "coils", label: "Coil A", en_plan: true },
      { kind: "stent", label: "Stent 4 × 20 mm", en_plan: false },
    ];
    const { d } = deps({ summary });
    const v = await prepararVideo(d);
    expect(v.guion.some((e) => e.id === "colocacion")).toBe(false);
    expect(v.guion.at(-1)!.rotulo.lineas).toEqual(expect.arrayContaining(["· Coil A", "· Stent 4 × 20 mm"]));
  });

  // Prueba en el navegador (B1): en el paso 4 el visor no carga las mallas de
  // dispositivos; las URL salen de la misma respuesta de /api/devices.
  it("el stent y los coils toman su malla de mesh_urls aunque el visor no la tenga", async () => {
    const summary: DeviceSummaryItem[] = [
      { kind: "stent_cl", label: "Stent guiado por centerline", en_plan: true },
      { kind: "coils", label: "Coil A", en_plan: false },
    ] as DeviceSummaryItem[];
    const { d } = deps({ summary, meshUrls: { stent: "/data/s/stent.vtp?v=1", coils: "/data/s/coils.vtp?v=1" }, datos: { mallas: { stent: null, coils: null } } });
    const v = await prepararVideo(d);
    expect(v.guion.filter((e) => e.id === "colocacion")).toHaveLength(2);
  });
  it("sin mesh_urls, las mallas del visor sirven de respaldo", async () => {
    const summary: DeviceSummaryItem[] = [{ kind: "stent", label: "Stent 4 × 20 mm", en_plan: true }] as DeviceSummaryItem[];
    const { d } = deps({ summary, datos: { mallas: { stent: "/data/s/stent.vtp", coils: null } } });
    const v = await prepararVideo(d);
    expect(v.guion.some((e) => e.id === "colocacion")).toBe(true);
  });

  // Revisión final (menor 8): los coils iguales, juntos.
  it("los coils iguales van juntos en su escena y en el resumen", async () => {
    const summary: DeviceSummaryItem[] = ["Coil A", "Coil A", "Coil B"].map((label) => ({ kind: "coils", label, en_plan: true }));
    const { d } = deps({ summary, datos: { mallas: { stent: null, coils: "/data/s/coils.vtp" } } });
    const v = await prepararVideo(d);
    expect(v.guion.find((e) => e.id === "colocacion")?.rotulo.titulo).toBe("Coil A ×2 + Coil B");
    expect(v.guion.at(-1)!.rotulo.lineas).toContain("· Coil A ×2 + Coil B");
  });

  // Revisión final (menor 5, punto de atención 1): cuello sin medir, WEB sin dónde apoyarse.
  it("con el cuello sin medir, el WEB no tiene escena aunque haya pieza", async () => {
    const { d } = deps({
      summary: [{ kind: "web", label: "WEB SL 7 × 4 mm", en_plan: true }],
      web: { mesh_url: "/data/s/web_elegido.vtp", label: "WEB SL 7 × 4 mm" },
      datos: { morphometry: { ...morfo, neck_valid: false } as MorphometryResult },
    });
    const v = await prepararVideo(d);
    expect(v.guion.some((e) => e.id === "colocacion")).toBe(false);
    expect(v.guion.at(-1)!.rotulo.lineas).toContain("· WEB SL 7 × 4 mm (sin plano del cuello)");
    expect(d.montar.mock.calls[0][0].dispositivos.flat()).toEqual([]);
  });

  // Revisión final (menor 11): un fallo de red no es «sin plano del cuello».
  it("si no se puede leer el WEB elegido, el resumen lo dice así", async () => {
    const { d } = deps({ summary: [{ kind: "web", label: "WEB SL 7 × 4 mm", en_plan: true }], webFalla: true });
    const v = await prepararVideo(d);
    const l = v.guion.at(-1)!.rotulo.lineas!;
    expect(l).toContain("· WEB SL 7 × 4 mm (no se pudo leer el WEB elegido)");
    expect(l.join()).not.toContain("sin plano del cuello");
  });

  // Revisión final (I3): el stent recto que no sigue la línea central va por su eje principal.
  it("el stent recto lejos de la línea central se abre por su eje principal, del clic distal hacia atrás", async () => {
    const { d, partes } = deps({
      summary: [{ kind: "stent", label: "Stent 4 × 20 mm", en_plan: true, diameter_mm: 4 }],
      datos: {
        mallas: { stent: "/data/s/stent.vtp", coils: null },
        linea: { points: [[50, -10, 0], [50, 10, 0]], arcMm: [0, 20] },
        extremosStent: { proximal: [20, 0, 0], distal: [0, 0, 0] },
      },
    });
    // Un tubo de radio 2 a lo largo de x, de 0 a 20.
    const tubo: number[] = [];
    for (let x = 0; x <= 20; x++) for (let k = 0; k < 8; k++) tubo.push(x, 2 * Math.cos((k / 8) * 2 * Math.PI), 2 * Math.sin((k / 8) * 2 * Math.PI));
    partes.getPoints.mockImplementation(() => new Float32Array(tubo));
    const v = await prepararVideo(d);
    const e = v.guion.find((x) => x.id === "colocacion")!;
    partes.setPoints.mockClear();
    v.aplicar(fotograma(v.guion, v.poses, e.inicioMs + (e.duracionMs - DURACION_MS.quieto) / 2));
    const out = partes.setPoints.mock.calls.at(-1)![1] as Float32Array;
    const radio = (i: number) => Math.hypot(out[3 * i + 1], out[3 * i + 2]);
    // A medio despliegue: abierto el extremo del clic distal (x = 0), plegado el otro.
    expect(radio(0)).toBeCloseTo(2, 3);
    expect(radio(tubo.length / 3 - 1)).toBeLessThan(0.51);
  });

  it("sin cuello medido el rótulo de la lesión lleva solo el Ø", async () => {
    const { d } = deps({ summary: [], datos: { morphometry: { ...morfo, neck_valid: false } as MorphometryResult } });
    const v = await prepararVideo(d);
    expect(v.guion[1].rotulo.cifras.map((c) => c.etiqueta)).toEqual(["Ø máximo"]);
  });

  it("aplicar pone las piezas y la cámara del fotograma, y avisa de lo que cambia", async () => {
    const { d, c, partes } = deps();
    const v = await prepararVideo(d);
    const e = v.guion.find((x) => x.id === "colocacion")!;
    c.cam.setState.mockClear();
    const f = fotograma(v.guion, v.poses, e.inicioMs + 200);
    v.aplicar(f);
    expect(partes.setMatrix).toHaveBeenCalledWith("video-clip-0-cuerpo", expect.any(Array));
    expect(c.cam.setState).toHaveBeenCalledWith(f.camara);
    expect(d.publicar).toHaveBeenLastCalledWith(expect.objectContaining({ rotulo: e.rotulo, visibles: f.visibles }));
    // El mismo segundo y la misma escena: no se vuelve a avisar (sería un render del visor por fotograma).
    d.publicar.mockClear();
    v.aplicar(fotograma(v.guion, v.poses, e.inicioMs + 300));
    expect(d.publicar).not.toHaveBeenCalled();
  });
});

describe("fuenteDelVideo", () => {
  it("la fuente aplica el fotograma antes de capturar", () => {
    const orden: string[] = [];
    const guion = [
      { id: "arbol" as const, inicioMs: 0, duracionMs: 6000, rotulo: { ceja: "VÍDEO DEL CASO", titulo: "Árbol vascular", cifras: [] } },
      { id: "resumen" as const, inicioMs: 7000, duracionMs: 4000, rotulo: { ceja: "VÍDEO DEL CASO", titulo: "Resumen", cifras: [] } },
    ];
    const poses = { arbol: S0, colocacion: [] };
    const aplicar = vi.fn(() => { orden.push("aplicar"); });
    const v: VideoListo = { guion, poses, aplicar, avisos: [] };
    const grab = vi.fn(() => { orden.push("grab"); return true; });
    const escena: EscenaGrabable = {
      width: 960, height: 540, grab,
      colores: { texto: "a", tenue: "b", ambar: "c", rojo: "d", fondo: "e", display: "f", mono: "g" },
    };
    let ahora = 1000;
    const src = fuenteDelVideo(v, 400, () => escena, () => ahora);
    ahora = 3400;
    const f = src.read()!;
    expect(aplicar.mock.calls[0]).toEqual([fotograma(guion, poses, 3000), 3000]);
    f.grabs[0]!({} as CanvasRenderingContext2D, f.panes[0].rect);
    expect(orden).toEqual(["aplicar", "grab"]);
    // Solo la escena, a su tamaño, con el rótulo del instante y nada del HUD de trabajo.
    expect(f).toMatchObject({ width: 960, height: 540, hudLevel: "limpio", rotulo: { r: guion[0].rotulo } });
    expect(f.panes).toEqual([{ id: "scene", rect: { x: 0, y: 0, w: 960, h: 540 } }]);
  });
});

describe("crearVideoCaso", () => {
  /** Un documento falso con su visibilitychange. */
  function doc() {
    const oyentes = new Set<() => void>();
    return {
      hidden: false,
      addEventListener: vi.fn((_t: string, f: () => void) => { oyentes.add(f); }),
      removeEventListener: vi.fn((_t: string, f: () => void) => { oyentes.delete(f); }),
      ocultar() { this.hidden = true; oyentes.forEach((f) => f()); },
      oyentes,
    };
  }
  const escena = (): EscenaGrabable => ({ width: 960, height: 540, grab: null, colores: { texto: "", tenue: "", ambar: "", rojo: "", fondo: "", display: "", mono: "" } });

  it("cancelar restaura cámara y capas", async () => {
    const { d, c } = deps();
    const control = crearVideoCaso({ deps: () => d, leerEscena: escena, now: () => 0, doc: doc() });
    const v = await control.preparar();
    const src = control.fuente(v, 0);
    src.read();                                    // la cámara ya va por el guion
    expect(c.estado()).not.toEqual(S0);
    control.cancelar();
    expect(c.estado()).toEqual(S0);
    expect(d.salir).toHaveBeenCalled();
    // Después de cancelar la fuente ya no mueve nada.
    expect(src.read()).toBeNull();
  });

  it("ocultar la pestaña cancela", async () => {
    const { d, c } = deps();
    const dd = doc();
    const control = crearVideoCaso({ deps: () => d, leerEscena: escena, now: () => 0, doc: dd });
    const alCancelar = vi.fn();
    const v = await control.preparar(alCancelar);
    control.fuente(v, 0).read();
    dd.ocultar();
    expect(alCancelar).toHaveBeenCalledTimes(1);
    expect(c.estado()).toEqual(S0);
    expect(d.salir).toHaveBeenCalled();
    expect(dd.oyentes.size).toBe(0);
  });

  it("cancelar a mitad de preparar no deja el modo vídeo puesto", async () => {
    const { d } = deps();
    let soltar: (p: PartsHandle) => void = () => undefined;
    d.montar.mockImplementation(() => new Promise<PartsHandle>((r) => { soltar = r; }));
    const control = crearVideoCaso({ deps: () => d, leerEscena: escena, now: () => 0, doc: doc() });
    const p = control.preparar();
    await vi.waitFor(() => expect(d.montar).toHaveBeenCalled());
    control.cancelar();
    soltar(partesFalsas());
    await expect(p).rejects.toThrow(/cancel/i);
    expect(d.salir).toHaveBeenCalled();
  });

  // Petición de Santiago (06-12, S2): el paso de confirmación va en la capa del modo vídeo.
  it("confirmar enseña los avisos al visor y resuelve con lo que se elija", async () => {
    const { d } = deps();
    const preguntar = vi.fn();
    const control = crearVideoCaso({ deps: () => d, leerEscena: escena, now: () => 0, doc: doc(), preguntar });
    await control.preparar();
    const p = control.confirmar(["Aviso 1", "Aviso 2"]);
    expect(preguntar).toHaveBeenLastCalledWith({ avisos: ["Aviso 1", "Aviso 2"], responder: expect.any(Function) });
    preguntar.mock.calls.at(-1)![0].responder(true);
    await expect(p).resolves.toBe(true);
    expect(preguntar).toHaveBeenLastCalledWith(null);
    expect(d.salir).not.toHaveBeenCalled();
  });

  it("cancelar o cortar con la confirmación abierta la cierra y resuelve false", async () => {
    const { d } = deps();
    const preguntar = vi.fn();
    const control = crearVideoCaso({ deps: () => d, leerEscena: escena, now: () => 0, doc: doc(), preguntar });
    await control.preparar();
    const p = control.confirmar(["Aviso"]);
    control.cancelar();
    await expect(p).resolves.toBe(false);
    expect(preguntar).toHaveBeenLastCalledWith(null);
    expect(d.salir).toHaveBeenCalledTimes(1);
    const alCancelar = vi.fn();
    await control.preparar(alCancelar);
    const q = control.confirmar(["Aviso"]);
    control.cortar();
    await expect(q).resolves.toBe(false);
    expect(alCancelar).toHaveBeenCalledTimes(1);
    // Una respuesta tardía ya no cuenta, y sin vídeo preparado no hay qué confirmar.
    preguntar.mock.calls.filter((c) => c[0]).at(-1)![0].responder(true);
    await expect(control.confirmar(["Aviso"])).resolves.toBe(false);
  });

  it("cerrar por el visor (otro paso) avisa a quien graba; cancelar él mismo, no", async () => {
    const { d } = deps();
    const control = crearVideoCaso({ deps: () => d, leerEscena: escena, now: () => 0, doc: doc() });
    const alCancelar = vi.fn();
    await control.preparar(alCancelar);
    control.cancelar();
    expect(alCancelar).not.toHaveBeenCalled();
    await control.preparar(alCancelar);
    control.cortar();
    expect(alCancelar).toHaveBeenCalledTimes(1);
  });
});

describe("cajaDelVideo", () => {
  it("16:9 exacto dentro de la celda, sin pasarse", () => {
    expect(cajaDelVideo(1000, 1000)).toEqual({ w: 992, h: 558 });
    expect(cajaDelVideo(1920, 900)).toEqual({ w: 1600, h: 900 });
    const c = cajaDelVideo(1366, 657);
    expect(c.w * 9).toBe(c.h * 16);
    expect(c.w).toBeLessThanOrEqual(1366);
    expect(c.h).toBeLessThanOrEqual(657);
  });
});

// Revisión final (menor 10): al salir del modo vídeo, el visor como estaba.
describe("apartarModos", () => {
  const setters = () => ({ oblicuo: vi.fn(), recorrido: vi.fn(), tubo: vi.fn(), marcado: vi.fn() });

  it("apaga el oblicuo, el recorrido, la vista por el tubo y el marcado, y al salir los repone", () => {
    const set = setters();
    const reponer = apartarModos({ oblicuo: true, recorrido: true, tubo: true, marcado: "neck" }, set);
    expect(set.oblicuo).toHaveBeenLastCalledWith(false);
    expect(set.recorrido).toHaveBeenLastCalledWith(false);
    expect(set.tubo).toHaveBeenLastCalledWith(false);
    expect(set.marcado).toHaveBeenLastCalledWith(null);
    reponer();
    expect(set.oblicuo).toHaveBeenLastCalledWith(true);
    expect(set.recorrido).toHaveBeenLastCalledWith(true);
    expect(set.tubo).toHaveBeenLastCalledWith(true);
    expect(set.marcado).toHaveBeenLastCalledWith("neck");
  });

  it("no toca lo que estaba apagado", () => {
    const set = setters();
    apartarModos({ oblicuo: false, recorrido: false, tubo: false, marcado: null }, set)();
    for (const f of Object.values(set)) expect(f).not.toHaveBeenCalled();
  });
});

describe("vídeo Navarro: prepararVideo", () => {
  const mixto: DeviceSummaryItem[] = [
    { kind: "clips", label: "Clip T3", en_plan: true },
    { kind: "stent_cl", label: "Stent FD 4 x 18 mm", en_plan: true },
  ];

  it("con stent y clip, solo prepara el clip: sin WEB, sin stent en las capas ni en el guion", async () => {
    const { d } = deps({ summary: mixto, datos: { mallas: { stent: "/data/s/stent.vtp", coils: null } } });
    const v = await prepararVideo(d, VERSION_NAVARRO);
    expect(d.api.webSizing).not.toHaveBeenCalled();
    expect(d.montar.mock.calls[0][0].dispositivos).toHaveLength(1);
    expect(v.guion.filter((e) => e.id === "colocacion")).toHaveLength(1);
    expect(JSON.stringify(v.guion)).not.toMatch(/Stent/);
    expect(v.version).toBe(VERSION_NAVARRO);
  });

  it("sin la animación de ningún clip no graba: error exacto y sin montar", async () => {
    const { d } = deps({ clipAnimation: async () => { throw new Error("422"); } });
    await expect(prepararVideo(d, VERSION_NAVARRO)).rejects.toThrow("Ningún clip se pudo animar: guarda el plan de clips y vuelve a intentarlo.");
    expect(d.montar).not.toHaveBeenCalled();
  });

  it("sin clips en el resumen tampoco graba", async () => {
    const { d } = deps({ summary: [{ kind: "stent", label: "Stent", en_plan: true }] });
    await expect(prepararVideo(d, VERSION_NAVARRO)).rejects.toThrow("Ningún clip se pudo animar");
    expect(d.montar).not.toHaveBeenCalled();
  });

  it("el caso sin versión sigue igual: filtra nada y totalMs es el del guion", async () => {
    const { d } = deps({ summary: mixto, datos: { mallas: { stent: "/data/s/stent.vtp", coils: null } } });
    const v = await prepararVideo(d);
    expect(d.montar.mock.calls[0][0].dispositivos).toHaveLength(2);
    expect(v.version?.id).toBe("caso");
    expect(v.totalMs).toBe(duracionTotalMs(v.guion));
  });

  it("totalMs navarro = guion + 11200", async () => {
    const { d } = deps();
    const v = await prepararVideo(d, VERSION_NAVARRO);
    expect(v.totalMs).toBe(duracionTotalMs(v.guion) + 11200);
  });
});

describe("vídeo Navarro: fuenteDelVideo y cierre", () => {
  const colores = { texto: "a", tenue: "b", ambar: "c", rojo: "d", fondo: "FONDO", display: "f", mono: "g" };
  const escena = (): EscenaGrabable => ({ width: 960, height: 540, grab: null, colores });

  it("en t=0 es entrada de logos: sin paneles, con marca y sin rótulo; el visor se queda en el fotograma 0 del caso", async () => {
    const { d } = deps();
    const v = await prepararVideo(d, VERSION_NAVARRO);
    const aplicar = vi.spyOn(v, "aplicar");
    let ahora = 0;
    const src = fuenteDelVideo(v, 0, escena, () => ahora);
    const f = src.read()!;
    expect(f.panes).toEqual([]);
    expect(f.marca).toBeTypeOf("function");
    expect(f.rotulo).toBeUndefined();
    expect(f.colors.gap).toBe("FONDO");
    expect(aplicar).toHaveBeenCalledTimes(1);
    expect(aplicar.mock.calls[0][0]).toEqual(fotograma(v.guion, v.poses, 0));
    ahora = 3000;
    src.read();
    expect(aplicar).toHaveBeenCalledTimes(1);   // el mismo tramo: no se reaplica
  });

  it("pasada la entrada, es la escena del caso con su rótulo", async () => {
    const { d } = deps();
    const v = await prepararVideo(d, VERSION_NAVARRO);
    const src = fuenteDelVideo(v, 0, escena, () => 6000 + 1);
    const f = src.read()!;
    expect(f.panes).toHaveLength(1);
    expect(f.rotulo).toBeDefined();
    expect(f.marca).toBeUndefined();
  });

  it("en la salida se aplica el último fotograma del caso una sola vez", async () => {
    const { d } = deps();
    const v = await prepararVideo(d, VERSION_NAVARRO);
    const casoMs = duracionTotalMs(v.guion);
    const aplicar = vi.spyOn(v, "aplicar");
    let ahora = 6000 + casoMs + 10;
    const src = fuenteDelVideo(v, 0, escena, () => ahora);
    expect(src.read()!.marca).toBeTypeOf("function");
    expect(aplicar.mock.calls.at(-1)![0]).toEqual(fotograma(v.guion, v.poses, casoMs));
    const n = aplicar.mock.calls.length;
    ahora += 100;
    src.read();
    expect(aplicar.mock.calls.length).toBe(n);
  });

  it("pestaña oculta durante la entrada de logos cancela como siempre", async () => {
    const { d } = deps();
    const oyentes = new Set<() => void>();
    const doc = {
      hidden: false,
      addEventListener: vi.fn((_t: string, f: () => void) => { oyentes.add(f); }),
      removeEventListener: vi.fn((_t: string, f: () => void) => { oyentes.delete(f); }),
    };
    const control = crearVideoCaso({ deps: () => d, leerEscena: escena, now: () => 0, doc });
    const alCancelar = vi.fn();
    const v = await control.preparar(alCancelar, VERSION_NAVARRO);
    const src = control.fuente(v, 0);
    expect(src.read()!.marca).toBeTypeOf("function");
    doc.hidden = true;
    oyentes.forEach((f) => f());
    expect(alCancelar).toHaveBeenCalledTimes(1);
    expect(d.salir).toHaveBeenCalled();
    expect(src.read()).toBeNull();
  });
});
