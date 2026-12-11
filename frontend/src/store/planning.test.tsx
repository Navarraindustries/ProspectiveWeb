/* The planning store holds one patient's study while the pipeline runs, so what
   it forgets between studies is a patient-safety question, not a tidiness one. */

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { PlanningProvider, useCursor, usePlanning, type Vec3 } from "./planning";
import type { IaDeteccion, MorphometryResult, PortState, SegmentResult, VolumeMeta } from "../api/types";
import { PUERTO_VACIO } from "../vtk/puerto";

const wrapper = ({ children }: { children: ReactNode }) => (
  <PlanningProvider>{children}</PlanningProvider>
);

const fakeMesh: SegmentResult = {
  mesh_url: "/data/x.vtp", voxel_fraction: 0.01, strategy: "dsa", is_dsa: true,
  vertices: 100, faces: 200, kept_fraction: 1, fragments_removed: 0,
  largest_removed_mm3: 0, downsample_factor: 1,
  main_tree_applied: false, main_tree_warning: "", main_tree_removed: 0,
};

const fakeMorpho = { max_diameter_mm: 7.5 } as unknown as MorphometryResult;

describe("switching to another study", () => {
  it("forgets the previous patient's mesh, candidates and morphometry", () => {
    // Regression: the old mesh stayed on screen while the MPR already showed the
    // new study, so measurements of one patient sat next to images of another.
    const { result } = renderHook(() => usePlanning(), { wrapper });

    act(() => {
      result.current.setSession("sesion-1");
      result.current.setSegmentation(fakeMesh);
      result.current.setMorphometry(fakeMorpho);
      result.current.setSelectedCandidate(2);
    });
    expect(result.current.segmentation).not.toBeNull();

    act(() => result.current.reset());

    expect(result.current.sessionId).toBeNull();
    expect(result.current.segmentation).toBeNull();
    expect(result.current.morphometry).toBeNull();
    expect(result.current.candidates).toEqual([]);
  });

  it("also forgets which case and acquisition were being planned", () => {
    // Otherwise "Guardar progreso" on the next study would file it under the
    // previous patient's case.
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => {
      result.current.setCase(42, "Aneurisma ACM");
      result.current.setImagingStudyId(7);
    });
    act(() => result.current.reset());

    expect(result.current.caseId).toBeNull();
    expect(result.current.caseLabel).toBe("");
    expect(result.current.imagingStudyId).toBeNull();
  });

  it("forgets the patient too (FE-1)", () => {
    // «Prueba rápida sin paciente» después de un caso de A dejaba a A en el
    // store: la cabecera decía «Sesión», pero el PDF y el SR salían con su
    // nombre y las escalas precargaban su edad.
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => result.current.setPatient({ id: 3, full_name: "Paciente A" } as never));
    act(() => result.current.reset());
    expect(result.current.patient).toBeNull();
  });
});

describe("la IA de la detección", () => {
  const ia: IaDeteccion = {
    estado: "listo", motivo: null, avance: null, candidatos: [], calculado_el: "2026-12-10T11:01:00", segundos: 1, modelo: "x",
  };
  it("se vacía al cambiar de sesión y al cambiar la malla, y no cuenta como cambio sin guardar", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    expect(result.current.iaDeteccion).toBeNull();
    for (const vaciar of ["reset", "resetDownstream", "olvidarLoDeLaMalla"] as const) {
      act(() => result.current.setIaDeteccion(ia));
      expect(result.current.iaDeteccion).toEqual(ia);
      expect(result.current.dirty).toBe(false);
      act(() => result.current[vaciar]());
      expect(result.current.iaDeteccion, vaciar).toBeNull();
    }
  });
});

describe("la marca de urgencia", () => {
  it("la pone marcarUrgencia, la quita reset y no la toca resetDownstream", () => {
    // La pantalla de urgencia solo adopta la sesión del store si la lleva.
    const { result } = renderHook(() => usePlanning(), { wrapper });
    expect(result.current.urgencia).toBe(false);
    act(() => {
      result.current.setSession("u1");
      result.current.marcarUrgencia("2026-11-30T13:05:00");
    });
    expect(result.current.urgencia).toBe(true);
    expect(result.current.urgenciaAbiertaEn).toBe("2026-11-30T13:05:00");
    act(() => result.current.resetDownstream());
    expect(result.current.urgencia).toBe(true);
    act(() => result.current.reset());
    expect(result.current.urgencia).toBe(false);
    expect(result.current.urgenciaAbiertaEn).toBeNull();
  });
});

describe("desmarcarUrgencia", () => {
  it("quita la marca, la hora y la referencia sin tocar la sesión", () => {
    // Subir otro estudio en el quirófano: la sesión nueva no es la urgencia.
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => {
      result.current.setSession("u1");
      result.current.marcarUrgencia("2026-11-30T13:05:00", "ab12cd34");
    });
    act(() => result.current.desmarcarUrgencia());
    expect(result.current.urgencia).toBe(false);
    expect(result.current.urgenciaAbiertaEn).toBeNull();
    expect(result.current.urgenciaRef).toBeNull();
    expect(result.current.sessionId).toBe("u1");
  });
});

describe("re-running a step", () => {
  it("clears everything downstream of the segmentation", () => {
    // Detection, morphometry and the plan are all derived from the mesh; keeping
    // them after a re-segmentation would show numbers from a mesh that is gone.
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => {
      result.current.setMorphometry(fakeMorpho);
      result.current.setSelectedCandidate(3);
      result.current.setCenterlineMesh("/data/cl.vtp");
    });

    act(() => result.current.resetDownstream());

    expect(result.current.morphometry).toBeNull();
    expect(result.current.candidates).toEqual([]);
    expect(result.current.centerlineMesh).toBeNull();
  });

  it("un recorte olvida el clip, su verificación y los perforantes, pero no la malla (FE-11)", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    const malla = { mesh_url: "/m/vessel_tree.vtp", vertices: 10, faces: 20 } as unknown as SegmentResult;
    act(() => {
      result.current.setSegmentation(malla);
      result.current.setMorphometry(fakeMorpho);
      result.current.setPlacedClips([{ key: "c1" } as never]);
      result.current.setPerforators([{ id: "p1" } as never]);
      result.current.setDeviceMesh("clips", "/m/clips_placed.vtp");
      result.current.setTrajEntry([1, 2, 3]);
    });

    act(() => result.current.olvidarLoDeLaMalla());

    expect(result.current.morphometry).toBeNull();
    expect(result.current.placedClips).toEqual([]);
    expect(result.current.perforators).toEqual([]);
    expect(result.current.deviceMeshes.clips ?? null).toBeNull();
    expect(result.current.segmentation?.mesh_url).toBe("/m/vessel_tree.vtp");
    expect(result.current.trajEntry).toEqual([1, 2, 3]);      // lo eligió el cirujano
  });

  it("keeps the patient and the session across a downstream reset", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => {
      result.current.setSession("sesion-viva");
      result.current.setCase(9, "Caso");
    });
    act(() => result.current.resetDownstream());

    expect(result.current.sessionId).toBe("sesion-viva");
    expect(result.current.caseId).toBe(9);
  });
});

describe("3D picking modes", () => {
  it("holds one pick mode at a time", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => result.current.setPickMode("cl_source"));
    expect(result.current.pickMode).toBe("cl_source");
    act(() => result.current.setPickMode(null));
    expect(result.current.pickMode).toBeNull();
  });
});

describe("placed devices", () => {
  it("keeps one slot per family so a clip and a stent coexist", () => {
    // The store used to hold a single device URL, so planning a stent after a
    // clip hid the clip in the viewer while the report still listed both.
    const { result } = renderHook(() => usePlanning(), { wrapper });

    act(() => {
      result.current.setDeviceMesh("clips", "/data/s/meshes/clips_placed.vtp");
      result.current.setDeviceMesh("stent", "/data/s/meshes/stent_deployed.vtp");
    });

    expect(result.current.deviceMeshes.clips).toContain("clips_placed");
    expect(result.current.deviceMeshes.stent).toContain("stent_deployed");
    expect(result.current.deviceMeshes.coils).toBeNull();
  });

  it("clears one family without touching the others", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => {
      result.current.setDeviceMesh("clips", "/data/a.vtp");
      result.current.setDeviceMesh("coils", "/data/b.vtp");
    });

    act(() => result.current.clearDeviceMeshes("clips"));

    expect(result.current.deviceMeshes.clips).toBeNull();
    expect(result.current.deviceMeshes.coils).toBe("/data/b.vtp");
  });

  it("clears every family when no kind is given", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => {
      result.current.setDeviceMesh("clips", "/data/a.vtp");
      result.current.setDeviceMesh("stent", "/data/b.vtp");
    });

    act(() => result.current.clearDeviceMeshes());

    expect(result.current.deviceMeshes).toEqual({ clips: null, coils: null, stent: null });
  });

  it("forgets the devices when the study is reset", () => {
    // Otherwise the next patient's scene opens with the previous plan's hardware.
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => result.current.setDeviceMesh("clips", "/data/a.vtp"));

    act(() => result.current.reset());

    expect(result.current.deviceMeshes.clips).toBeNull();
  });
});

describe("puerto tubular", () => {
  const marcado = { ...PUERTO_VACIO, a: [1, 2, 3] as [number, number, number], b: [4, 5, 6] as [number, number, number] };
  const estado = { marker: "calculo" } as unknown as PortState;
  const conPuerto = () => {
    const h = renderHook(() => usePlanning(), { wrapper });
    act(() => { h.result.current.setPuerto(marcado); h.result.current.setPuertoEstado(estado); });
    expect(h.result.current.puerto.a).toEqual([1, 2, 3]);
    return h.result;
  };

  it("reset (otra sesión u otro paciente) olvida los puntos y el cálculo", () => {
    const result = conPuerto();
    act(() => result.current.reset());
    expect(result.current.puerto).toEqual(PUERTO_VACIO);
    expect(result.current.puertoEstado).toBeNull();
  });

  it("olvidarPuerto olvida los puntos y el cálculo", () => {
    const result = conPuerto();
    act(() => result.current.olvidarPuerto());
    expect(result.current.puerto).toEqual(PUERTO_VACIO);
    expect(result.current.puertoEstado).toBeNull();
  });

  // El plan del puerto no depende de la malla: se marca incluso sin segmentación.
  // La medida sí (la separación y los vasos atravesados son de la malla anterior),
  // y el servidor la quita a la vez: el panel y la ficha no pueden contradecirse.
  const medido = {
    plan: { a: { x: 1, y: 2, z: 3 }, b: { x: 4, y: 5, z: 6 } }, revision: 3,
    result: { depth_mm: 5.2 }, stale: false, dock_note: "",
  } as unknown as PortState;
  it.each(["resetDownstream", "olvidarLoDeLaMalla"] as const)(
    "%s (otra malla, otro volumen preprocesado) conserva el plan y quita la medida",
    (accion) => {
      const result = conPuerto();
      act(() => result.current.setPuertoEstado(medido));
      act(() => result.current[accion]());
      expect(result.current.puerto).toEqual(marcado);
      expect(result.current.puertoEstado?.plan).toEqual(medido.plan);
      expect(result.current.puertoEstado?.revision).toBe(3);
      expect(result.current.puertoEstado?.result).toBeNull();
    },
  );

  it("sin nada medido no inventa un estado", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => result.current.resetDownstream());
    act(() => result.current.olvidarLoDeLaMalla());
    expect(result.current.puertoEstado).toBeNull();
  });
});

describe("unsaved-changes flag", () => {
  it("starts clean and only turns dirty on a real result", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    expect(result.current.dirty).toBe(false);

    act(() => result.current.setSession("sesion-1"));
    expect(result.current.dirty).toBe(false); // opening a session is not a change

    act(() => result.current.setSegmentation(fakeMesh));
    expect(result.current.dirty).toBe(true);
  });

  it("FE-8: la trayectoria, la lista de clips y la decisión del equipo también cuentan", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => result.current.setTrajSaved({ entry: [0, 0, 0], target: [0, 0, 1], depth_mm: 1, angle_deg: 0, corridor: null } as never));
    expect(result.current.dirty).toBe(true);
    act(() => result.current.markSaved());
    act(() => result.current.setPlacedClips([]));
    expect(result.current.dirty).toBe(true);
    act(() => result.current.markSaved());
    act(() => result.current.marcarCambios());
    expect(result.current.dirty).toBe(true);
  });

  it("goes clean again after a save", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => result.current.setMorphometry(fakeMorpho));
    expect(result.current.dirty).toBe(true);

    act(() => result.current.markSaved());
    expect(result.current.dirty).toBe(false);
  });

  it("lets a rehydrated session be marked clean", () => {
    // Resuming replays the saved results through the same setters a real edit
    // uses, so the store came back dirty and leaving immediately asked to
    // confirm before the user had touched anything. App calls markSaved() once
    // the rehydration finishes, which is what this guarantees is possible.
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => {
      result.current.setSegmentation(fakeMesh);
      result.current.setMorphometry(fakeMorpho);
      result.current.markSaved();
    });

    expect(result.current.dirty).toBe(false);
    expect(result.current.segmentation).not.toBeNull();
  });

  it("forgets unsaved changes when the study is reset", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => result.current.setSegmentation(fakeMesh));
    act(() => result.current.reset());
    expect(result.current.dirty).toBe(false);
  });
});

const meta = {
  shape: [100, 200, 300], spacing: [0.5, 0.25, 0.25], wc: 0, ww: 1, modality: "XA",
  direction: null, orientation_known: false, orientation_manual: null, origin_mm: [0, 0, 0],
  intensity_range: [0, 1], cache_key: "1", full_stride: 1,
} as VolumeMeta;

describe("foco compartido del visor", () => {
  it("setFocusMm sets both the focus point and the crosshair voxel", () => {
    const { result } = renderHook(() => useCursor(), { wrapper });
    act(() => result.current.setFocusMm([7.5, 10, 3.5], meta));
    expect(result.current.focusPoint).toEqual([7.5, 10, 3.5]);
    expect(result.current.mprVoxel).toEqual({ x: 30, y: 40, z: 7 });
  });
  it("syncViews defaults to on and resetDownstream keeps it", () => {
    const { result } = renderHook(() => ({ p: usePlanning(), c: useCursor() }), { wrapper });
    act(() => result.current.c.setFocusMm([1, 1, 1], meta));
    expect(result.current.p.syncViews).toBe(true);
    act(() => result.current.p.resetDownstream());
    expect(result.current.p.syncViews).toBe(true);
    expect(result.current.c.focusPoint).toBeNull();
  });
  it("FE-18: mover el cursor no repinta a quien solo lee el estado general", () => {
    let pintadasPlanning = 0;
    let pintadasCursor = 0;
    const { result } = renderHook(() => {
      const c = useCursor();
      return c;
    }, { wrapper: ({ children }: { children: ReactNode }) => (
      <PlanningProvider>
        <SoloPlanning onPintar={() => { pintadasPlanning += 1; }} />
        <SoloCursor onPintar={() => { pintadasCursor += 1; }} />
        {children}
      </PlanningProvider>
    ) });
    const antesP = pintadasPlanning, antesC = pintadasCursor;
    act(() => result.current.setMprVoxel({ x: 1, y: 2, z: 3 }));
    act(() => result.current.setMprVoxel({ x: 4, y: 5, z: 6 }));
    expect(pintadasCursor - antesC).toBe(2);
    expect(pintadasPlanning - antesP).toBe(0);
  });
  it("resegmenting keeps the hand-fixed orientation; a full reset clears it", () => {
    // Es del volumen, no de la malla: resetDownstream no la toca.
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => result.current.setOrientationManual({ anteriorEdge: "right", firstSliceSuperior: true }));
    act(() => result.current.resetDownstream());
    expect(result.current.orientationManual).toEqual({ anteriorEdge: "right", firstSliceSuperior: true });
    act(() => result.current.reset());
    expect(result.current.orientationManual).toBeNull();
  });
});

describe("funciones que registra el visor", () => {
  it("keeps the registered capture and centring functions themselves, not what they return", () => {
    // Regresión: pasadas tal cual a un setter de useState, React las llamaba
    // como actualizador y guardaba su resultado (la captura era una Promise).
    const { result } = renderHook(() => usePlanning(), { wrapper });
    const capture = async () => "data:image/png;base64,AAA";
    let centred = 0;
    const center = () => { centred++; };
    act(() => result.current.setCaptureViewport(capture));
    act(() => result.current.setCenterOnLesion(center));
    expect(result.current.captureViewport).toBe(capture);
    expect(result.current.centerOnLesion).toBe(center);
    expect(centred).toBe(0);
    act(() => result.current.setCenterOnLesion(null));
    expect(result.current.centerOnLesion).toBeNull();
  });

  it("guarda el puente de «Ver por el eje» sin ejecutarlo al registrarlo", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    expect(result.current.verPorElEje).toBeNull();
    let llamadas = 0;
    const ver = () => { llamadas++; };
    act(() => result.current.setVerPorElEje(ver));
    expect(result.current.verPorElEje).toBe(ver);
    expect(llamadas).toBe(0);
    act(() => result.current.setVerPorElEje(null));
    expect(result.current.verPorElEje).toBeNull();
  });

  it("guarda la captura del caso sin ejecutarla al registrarla", () => {
    // El mismo pie que arriba, y aquí duele más: si React la llamara al
    // registrarla, cada vez que el visor se monta se archivaría una captura
    // en el caso sin que nadie la haya pedido.
    const { result } = renderHook(() => usePlanning(), { wrapper });
    let veces = 0;
    const capturar = async () => { veces++; return { destino: "saved" as const }; };
    act(() => result.current.setCaptureCase(capturar));
    expect(result.current.captureCase).toBe(capturar);
    expect(veces).toBe(0);
    act(() => result.current.setCaptureCase(null));
    expect(result.current.captureCase).toBeNull();
  });
});

describe("volume version", () => {
  it("bumpVolumeVersion increments", () => {
    // El visor vuelve a pedir la meta cuando sube: otra serie o un preproceso
    // cambian el volumen sin cambiar de sesión.
    const { result } = renderHook(() => usePlanning(), { wrapper });
    const before = result.current.volumeVersion;
    act(() => result.current.bumpVolumeVersion());
    expect(result.current.volumeVersion).toBe(before + 1);
    act(() => result.current.bumpVolumeVersion());
    expect(result.current.volumeVersion).toBe(before + 2);
  });

  it("bumpVolumeVersion deja mipWindow en null y mipLocal en false", () => {
    // Cambiar de serie o preprocesar no pasa por reset(): la ventana del MIP y
    // LOCAL eran del volumen anterior (spec §3.3, §6).
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => {
      result.current.setMipWindow({ wc: 300, ww: 600 });
      result.current.setMipLocal(true);
    });
    expect(result.current.mipWindow).toEqual({ wc: 300, ww: 600 });
    expect(result.current.mipLocal).toBe(true);
    act(() => result.current.bumpVolumeVersion());
    expect(result.current.mipWindow).toBeNull();
    expect(result.current.mipLocal).toBe(false);
  });
});

describe("modo y preajuste de la vista VOLUMEN", () => {
  it("empieza en MIP con «Vasos» y los setters no tocan el modo del MIP", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    expect(result.current.volumeMode).toBe("mip");
    expect(result.current.volumePreset).toBe("Vasos");
    act(() => {
      result.current.setVolumeMode("compuesto");
      result.current.setVolumePreset("Hueso");
    });
    expect(result.current.volumeMode).toBe("compuesto");
    expect(result.current.volumePreset).toBe("Hueso");
    expect(result.current.mipMode).toBe("acumulado");
  });

  it("vuelve a los valores por defecto al cambiar de estudio", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => {
      result.current.setVolumeMode("compuesto");
      result.current.setVolumePreset("Cerebro");
    });
    act(() => result.current.reset());
    expect(result.current.volumeMode).toBe("mip");
    expect(result.current.volumePreset).toBe("Vasos");
  });
});

describe("plano libre, recorte y ventana por preajuste", () => {
  it("arrancan en sus valores por defecto", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    expect(result.current.freePlane).toEqual({ azimuthDeg: 0, elevationDeg: 0, offsetMm: 0 });
    expect(result.current.clipMode).toBe("eje");
    expect(result.current.cutFaceVisible).toBe(true);
    expect(result.current.volumeWindows).toEqual({});
  });
  it("setFreePlane acota los ángulos y setVolumeWindow guarda por preajuste y borra con null", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    // La elevación del plano llega a ±180° (un recorrido de vaso pasa de 90°, UNI-87).
    act(() => result.current.setFreePlane({ azimuthDeg: 400, elevationDeg: -200, offsetMm: 1 }));
    expect(result.current.freePlane).toEqual({ azimuthDeg: 180, elevationDeg: -180, offsetMm: 1 });
    act(() => result.current.setVolumeWindow("Hueso", { wc: 1, ww: 2 }));
    expect(result.current.volumeWindows).toEqual({ Hueso: { wc: 1, ww: 2 } });
    act(() => result.current.setVolumeWindow("Hueso", null));
    expect(result.current.volumeWindows).toEqual({});
  });
  it("cambiar de estudio los devuelve a los valores por defecto", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => {
      result.current.setClipMode("libre"); result.current.setCutFaceVisible(false);
      result.current.setFreePlane({ azimuthDeg: 10, elevationDeg: 10, offsetMm: 2 });
      result.current.setVolumeWindow("Hueso", { wc: 1, ww: 2 });
    });
    act(() => result.current.reset());
    expect(result.current.clipMode).toBe("eje"); expect(result.current.cutFaceVisible).toBe(true);
    expect(result.current.freePlane).toEqual({ azimuthDeg: 0, elevationDeg: 0, offsetMm: 0 });
    expect(result.current.volumeWindows).toEqual({});
  });
  it("slices3dMeshVisible arranca en true y se reinicia", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    expect(result.current.slices3dMeshVisible).toBe(true);
    act(() => result.current.setSlices3dMeshVisible(false));
    act(() => result.current.reset());
    expect(result.current.slices3dMeshVisible).toBe(true);
  });
});

describe("clips colocados", () => {
  it("arrancan vacíos, se escriben con función o lista y se reinician con la sesión", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    expect(result.current.placedClips).toEqual([]); expect(result.current.selectedClipKey).toBeNull(); expect(result.current.plannedClips).toBeNull();
    act(() => result.current.setPlacedClips([{ key: 1, clip_id: "a", name: "A", position: [0, 0, 0], rotation_deg: 0, azimuthDeg: 0, elevationDeg: 0 }]));
    act(() => result.current.setPlacedClips((p) => p.map((c) => ({ ...c, rotation_deg: 15 }))));
    expect(result.current.placedClips[0].rotation_deg).toBe(15);
    act(() => result.current.setSelectedClipKey(1));
    act(() => result.current.reset());
    expect(result.current.placedClips).toEqual([]); expect(result.current.selectedClipKey).toBeNull();
  });
  it("limpiar los clips vacía la lista y lo planificado", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => { result.current.setPlacedClips([{ key: 1, clip_id: "a", name: "A", position: [0, 0, 0], rotation_deg: 0, azimuthDeg: 0, elevationDeg: 0 }]); result.current.setPlannedClips(result.current.placedClips); });
    act(() => result.current.clearDeviceMeshes("clips"));
    expect(result.current.placedClips).toEqual([]); expect(result.current.plannedClips).toBeNull();
  });
});

describe("candidatos descartados", () => {
  it("los descartados se guardan aparte y el índice elegido recorre la lista combinada", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    const c = (id: string) => ({ id, center_mm: { x: 0, y: 0, z: 0 }, max_diameter_mm: 3, confidence: 0.5, dome_mesh_url: "", selected: false, channels: [], patch_kind: "region" as const, rank: 1, veto: null });
    act(() => { result.current.setCandidates([c("cand-001")]); result.current.setRejectedCandidates([{ ...c("cand-002"), veto: { reason: "borde", label: "Recorte de la malla", detail: "" } }]); });
    expect(result.current.allCandidates.map((x) => x.id)).toEqual(["cand-001", "cand-002"]);
    act(() => result.current.setSelectedCandidate(1));
    expect(result.current.allCandidates[result.current.selectedCandidate!].id).toBe("cand-002");
    act(() => result.current.reset());
    expect(result.current.rejectedCandidates).toEqual([]);
  });

  it("con aceptados vacíos (reanudar) el índice recorre solo los descartados", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    const r = { id: "cand-001", center_mm: { x: 0, y: 0, z: 0 }, max_diameter_mm: 3, confidence: 0.5, dome_mesh_url: "", selected: false, channels: [], patch_kind: "region" as const, rank: 1, veto: { reason: "isla" as const, label: "Isla", detail: "" } };
    act(() => { result.current.setCandidates([]); result.current.setRejectedCandidates([r]); });
    expect(result.current.allCandidates.map((x) => x.id)).toEqual(["cand-001"]);
  });
  it("cine y focusedPane arrancan vacíos y se reinician", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    expect(result.current.cine).toBeNull(); expect(result.current.focusedPane).toBeNull();
    act(() => { result.current.setCine({ pane: "axial", fps: 8, bounce: true }); result.current.setFocusedPane("axial"); });
    act(() => result.current.reset());
    expect(result.current.cine).toBeNull();
    expect(result.current.focusedPane).toBeNull();
  });
});

describe("superposición de seguimiento", () => {
  it("se olvida al resegmentar: el mapa es de la malla que había", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => result.current.setFollowup({ mapUrl: "/data/m.vtp", ghostUrl: null, range: 1, noise: 0.3 }));
    expect(result.current.followup).not.toBeNull();
    act(() => result.current.resetDownstream());
    expect(result.current.followup).toBeNull();
  });
});

describe("anotaciones", () => {
  it("arrancan vacías, setAnnotations marca la sesión sucia y acepta función", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    expect(result.current.annotations).toEqual([]); expect(result.current.annotationDraft).toEqual([]); expect(result.current.dirty).toBe(false);
    const a = { id: "1", kind: "regla" as const, points: [[0, 0, 0], [1, 0, 0]] as Vec3[], plane: null, label: "R1", note: "", visible: true, created_at: "", created_by: "" };
    act(() => result.current.setAnnotations([a]));
    act(() => result.current.setAnnotations((p) => p.map((x) => ({ ...x, label: "cuello" }))));
    expect(result.current.annotations[0].label).toBe("cuello"); expect(result.current.dirty).toBe(true);
  });
  it("resetDownstream las conserva, clearAnnotations las vacía; cambiar de modo vacía el borrador", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => { result.current.setPickMode("anot_regla"); result.current.setAnnotationDraft([[1, 1, 1]]); result.current.setSelectedAnnotation("x"); });
    act(() => result.current.setPickMode("neck_rim"));
    expect(result.current.annotationDraft).toEqual([]);
    const m = { id: "1", kind: "marcador" as const, points: [[0, 0, 0]] as Vec3[], plane: null, label: "M1", note: "", visible: true, created_at: "", created_by: "" };
    act(() => { result.current.setAnnotations([m]); result.current.setSelectedAnnotation("1"); });
    // La primera segmentación, «Descartar»… pasan por aquí y no deben borrar
    // lo medido sobre los cortes.
    act(() => result.current.resetDownstream());
    expect(result.current.annotations).toEqual([m]); expect(result.current.selectedAnnotation).toBe("1");
    act(() => { result.current.setNoteFocusRequest("1"); result.current.clearAnnotations(); });
    expect(result.current.annotations).toEqual([]); expect(result.current.selectedAnnotation).toBeNull();
    expect(result.current.noteFocusRequest).toBeNull();
  });
  it("reset vacía la lista, el estado de guardado y la lectura fallida", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    expect(result.current.annotationsLoadState).toBe("cargado");
    act(() => {
      result.current.setAnnotationsLoaded([{ id: "1", kind: "marcador", points: [[0, 0, 0]], plane: null, label: "M1", note: "", visible: true, created_at: "", created_by: "" }]);
      result.current.setAnnotationsSync("error");
      result.current.setAnnotationsLoadState("error");
    });
    act(() => result.current.reset());
    expect(result.current.annotations).toEqual([]);
    expect(result.current.annotationsSync).toBe("guardado");
    expect(result.current.annotationsLoadedRef.current).toBeNull();
    // Una sesión nueva no tiene archivo: vacía ES su lista.
    expect(result.current.annotationsLoadState).toBe("cargado");
    act(() => result.current.setAnnotationsLoadState("pendiente"));
    act(() => result.current.setAnnotationsLoaded([]));
    expect(result.current.annotationsLoadState).toBe("cargado");
  });
});

describe("VOLUMEN abre en «Vasos»", () => {
  it("el preajuste inicial y el de después de reset es Vasos", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    expect(result.current.volumePreset).toBe("Vasos");
    act(() => result.current.setVolumePreset("Hueso"));
    act(() => result.current.reset());
    expect(result.current.volumePreset).toBe("Vasos");
  });
});

describe("la línea central recorrible", () => {
  const track = { points: [[0, 0, 0], [0, 0, 1]] as Vec3[], radiiMm: [1, 1], arcMm: [0, 1] };
  it("se guarda y se va con el tubo", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => { result.current.setCenterlineMesh("/cl.vtp"); result.current.setCenterline(track); });
    expect(result.current.centerline).toEqual(track);
    act(() => result.current.setCenterlineMesh(null));
    expect(result.current.centerline).toBeNull();
  });
  it("resetDownstream la olvida", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => result.current.setCenterline(track));
    act(() => result.current.resetDownstream());
    expect(result.current.centerline).toBeNull();
  });
  it("al perder la línea central el recorrido vuelve a PLANO", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => { result.current.setCenterline(track); result.current.setObliqueWalk("vaso"); });
    act(() => result.current.setCenterline(null));
    expect(result.current.obliqueWalk).toBe("plano");
  });
});

/* F1-165: la localización se elige una vez (Morfometría) y la heredan PHASES,
   ELAPSS, UIATS y Decisión desde el store; vuelve con la medida al reanudar. */
describe("la localización del aneurisma", () => {
  it("vuelve con la morfometría al reanudar y no se pierde con una medida sin ella", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => result.current.setMorphometry(
      { ...fakeMorpho, site: "Basilar (punta, tronco o AICA)" } as MorphometryResult));
    expect(result.current.aneurysmSite).toBe("Basilar (punta, tronco o AICA)");
    act(() => result.current.setMorphometry(fakeMorpho));
    expect(result.current.aneurysmSite).toBe("Basilar (punta, tronco o AICA)");
  });

  it("es del estudio: otro estudio arranca sin ella", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => result.current.setAneurysmSite("ACM — Arteria Cerebral Media"));
    expect(result.current.aneurysmSite).toBe("ACM — Arteria Cerebral Media");
    act(() => result.current.reset());
    expect(result.current.aneurysmSite).toBeNull();
  });
});

/* El visor recibe los clics con una función memorizada: si suma el punto sobre
   su copia de la lista, cada clic sustituye al anterior. Pasó con el borde del
   cuello (nunca pasaba de «1 punto · faltan 2») y con la tijera. */
describe("puntos que se suman clic a clic", () => {
  it("el borde del cuello acumula los puntos aunque quien los añade tenga una copia vieja", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    // Como el visor: la función se fija al armar la herramienta, con la lista vacía.
    const anadir = result.current.setNeckRim;
    const p: Vec3[] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
    for (const q of p) act(() => anadir((prev) => [...prev, q]));
    expect(result.current.neckRim).toEqual(p);
  });

  it("la tijera también", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    const anadir = result.current.setScissorsPoints;
    const p: Vec3[] = [[0, 0, 0], [2, 0, 0], [2, 2, 0]];
    for (const q of p) act(() => anadir((prev) => [...prev, q]));
    expect(result.current.scissorsPoints).toEqual(p);
  });
});

describe("la vista por el tubo del puerto", () => {
  // Dentro de la vista la cámara no se toca: el clic de un marcado sobre la malla
  // no llegaría a ella, y antes se perdía sin avisar.
  it("armar un marcado sobre la malla saca de la vista", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    for (const modo of ["traj_entry", "neck_origin", "lesion_mark", "anot_regla", "anot_marcador", "stent_prox"] as const) {
      act(() => result.current.setVistaTubo(true));
      expect(result.current.vistaTubo).toBe(true);
      act(() => result.current.setPickMode(modo));
      expect(result.current.vistaTubo, modo).toBe(false);
      expect(result.current.pickMode).toBe(modo);
      act(() => result.current.setPickMode(null));
    }
  });

  it("los marcados que van en un corte (A y B del puerto, la región) no sacan, ni desarmar", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => result.current.setVistaTubo(true));
    for (const modo of ["port_a", "port_b", "anot_region", null] as const) {
      act(() => result.current.setPickMode(modo));
      expect(result.current.vistaTubo, String(modo)).toBe(true);
      expect(result.current.pickMode).toBe(modo);
    }
  });

  it("entrar con un marcado sobre la malla armado lo desarma, con su borrador", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => { result.current.setPickMode("anot_angulo"); result.current.setAnnotationDraft([[1, 2, 3]]); });
    act(() => result.current.setVistaTubo(true));
    expect(result.current.vistaTubo).toBe(true);
    expect(result.current.pickMode).toBeNull();
    expect(result.current.annotationDraft).toEqual([]);
  });

  it("entrar con A o B del puerto armado lo deja armado; salir no toca el marcado", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => result.current.setPickMode("port_b"));
    act(() => result.current.setVistaTubo(true));
    expect(result.current.pickMode).toBe("port_b");
    act(() => result.current.setVistaTubo(false));
    expect(result.current.pickMode).toBe("port_b");
    act(() => result.current.setPickMode("traj_target"));
    act(() => result.current.setVistaTubo(false));
    expect(result.current.pickMode).toBe("traj_target");
  });

  it("armar y entrar en el mismo gesto: manda lo último que se pide", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    act(() => { result.current.setPickMode("traj_entry"); result.current.setVistaTubo(true); });
    expect(result.current.vistaTubo).toBe(true);
    expect(result.current.pickMode).toBeNull();
    act(() => { result.current.setVistaTubo(true); result.current.setPickMode("traj_entry"); });
    expect(result.current.vistaTubo).toBe(false);
    expect(result.current.pickMode).toBe("traj_entry");
  });

  it("la profundidad es una, la del store: arranca en la entrada y se va con el puerto y con la sesión", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    expect(result.current.profundidadPuerto).toBe(0);
    act(() => result.current.setProfundidadPuerto(23.5));
    expect(result.current.profundidadPuerto).toBe(23.5);
    // Entrar o salir de la vista no la mueve: el corte y la cámara comparten la misma.
    act(() => result.current.setVistaTubo(true));
    act(() => result.current.setVistaTubo(false));
    expect(result.current.profundidadPuerto).toBe(23.5);
    act(() => result.current.olvidarPuerto());
    expect(result.current.profundidadPuerto).toBe(0);
    act(() => result.current.setProfundidadPuerto(12));
    act(() => result.current.reset());
    expect(result.current.profundidadPuerto).toBe(0);
  });

  it("el visor dice si hay escena 3D que la enseñe; de entrada, no", () => {
    const { result } = renderHook(() => usePlanning(), { wrapper });
    expect(result.current.puedeVerPorElTubo).toBe(false);
    act(() => result.current.setPuedeVerPorElTubo(true));
    expect(result.current.puedeVerPorElTubo).toBe(true);
  });
});

function SoloPlanning({ onPintar }: { onPintar: () => void }) {
  usePlanning();
  onPintar();
  return null;
}

function SoloCursor({ onPintar }: { onPintar: () => void }) {
  useCursor();
  onPintar();
  return null;
}
