/* The rehearsal has to end where the plan puts the clip, and it has to admit
   which part of the motion is assumed. Those two are what make it usable for
   rehearsing rather than merely pretty. */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const clipAnimation = vi.fn();
vi.mock("../../api/client", () => ({
  api: {
    clipAnimation: (...a: unknown[]) => clipAnimation(...a),
    clipRecommendations: vi.fn().mockResolvedValue([]),
    listCustomClips: vi.fn().mockResolvedValue([]),
  },
}));

import { ClipRehearsal, sacFrameFor, tramosEnTexto } from "./ClipRehearsal";
import { PlanningProvider, usePlanning } from "../../store/planning";
import type { ClipAnimationResult, MorphometryResult } from "../../api/types";

const anim: ClipAnimationResult = {
  body_url: "/data/anim_body.vtp?v=1",
  blade_a_url: "/data/anim_blade_a.vtp?v=1",
  blade_b_url: "/data/anim_blade_b.vtp?v=1",
  hinge: { x: 0.4, y: 0, z: 0 },
  hinge_axis: [0, 0, 1],
  swing_deg: 21,
  mechanics_assumed: true,
  sac_frames: ["/data/anim_sac_1.vtp", "/data/anim_sac_2.vtp",
               "/data/anim_sac_3.vtp", "/data/anim_sac_4.vtp"],
  sac_frames_note: "Ilustración geométrica.",
  approach_entry: { x: 0, y: 0, z: -24 },
  approach_target: { x: 0, y: 0, z: 0 },
  approach_is_default: true,
  position: { x: 1, y: 2, z: 3 },
  normal: [0, 0, 1],
  rotation_deg: 0,
  clip_name: "NAVARRO™ T1 Recto 10,0 mm",
};

const morpho = {
  neck_origin: { x: 1, y: 2, z: 3 },
  principal_axis: [0, 0, 1],
  centroid: { x: 1, y: 2, z: 5 },
  dome_height_mm: 4,
} as unknown as MorphometryResult;

function withSession(seen: { rehearsal?: unknown } = {}) {
  function Seed({ children }: { children: ReactNode }) {
    const { sessionId, setSession, setMorphometry, clipRehearsal } = usePlanning();
    useEffect(() => {
      if (!sessionId) { setSession("s1"); setMorphometry(morpho); }
    }, [sessionId, setSession, setMorphometry]);
    seen.rehearsal = clipRehearsal;
    return <>{children}</>;
  }
  return render(
    <PlanningProvider>
      <Seed><ClipRehearsal clipId="navarro:t1:0:10.0" clipName="NAVARRO T1 10 mm" /></Seed>
    </PlanningProvider>,
  );
}

beforeEach(() => {
  clipAnimation.mockReset();
  clipAnimation.mockResolvedValue(anim);
});

describe("preparing the rehearsal", () => {
  it("offers it before anything is fetched", async () => {
    withSession();
    expect(await screen.findByRole("button", { name: /Preparar ensayo/ })).toBeInTheDocument();
  });

  it("asks the backend for the clip that is actually selected", async () => {
    withSession();
    fireEvent.click(await screen.findByRole("button", { name: /Preparar ensayo/ }));
    await waitFor(() => expect(clipAnimation).toHaveBeenCalled());
    const [sid, req] = clipAnimation.mock.calls[0] as [string, Record<string, unknown>];
    expect(sid).toBe("s1");
    const placements = req.placements as Array<Record<string, unknown>>;
    expect(placements[0].clip_id).toBe("navarro:t1:0:10.0");
  });

  it("ends the run where the plan puts the clip", async () => {
    // A rehearsal that finished anywhere else would show a manoeuvre the plan
    // does not agree with.
    withSession();
    fireEvent.click(await screen.findByRole("button", { name: /Preparar ensayo/ }));
    await waitFor(() => expect(clipAnimation).toHaveBeenCalled());
    const [, req] = clipAnimation.mock.calls[0] as [string, Record<string, unknown>];
    const placements = req.placements as Array<Record<string, unknown>>;
    expect(placements[0].position).toEqual(morpho.neck_origin);
  });

  it("ensaya el clip activo (su modelo, no el de la tarjeta) en la pose que se dejó a mano", async () => {
    // Tras volver a la pestaña, el selector de la tarjeta vuelve al primero
    // del catálogo; el ensayo tiene que ser el del clip colocado.
    const movido = { key: 2, clip_id: "navarro:t4:0:7.0:3.0", name: "NAVARRO T4 Fenestrado 7 mm", position: [4, 5, 6] as [number, number, number], rotation_deg: 30, azimuthDeg: 0, elevationDeg: 20 };
    const otro = { ...movido, key: 1, position: [9, 9, 9] as [number, number, number], rotation_deg: 0, elevationDeg: 0 };
    function Seed({ children }: { children: ReactNode }) {
      const { sessionId, setSession, setMorphometry, setPlacedClips, setSelectedClipKey } = usePlanning();
      useEffect(() => {
        if (!sessionId) { setSession("s1"); setMorphometry(morpho); setPlacedClips([otro, movido]); setSelectedClipKey(2); }
      }, [sessionId, setSession, setMorphometry, setPlacedClips, setSelectedClipKey]);
      return <>{children}</>;
    }
    render(<PlanningProvider><Seed><ClipRehearsal clipId="navarro:t1:0:10.0" clipName="NAVARRO T1 10 mm" /></Seed></PlanningProvider>);
    fireEvent.click(await screen.findByRole("button", { name: /Preparar ensayo/ }));
    await waitFor(() => expect(clipAnimation).toHaveBeenCalled());
    const [, req] = clipAnimation.mock.calls[0] as [string, { placements: Array<{ clip_id: string; position: unknown; normal: number[]; rotation_deg: number }> }];
    const p = req.placements[0];
    expect(p.clip_id).toBe("navarro:t4:0:7.0:3.0");
    expect(p.position).toEqual({ x: 4, y: 5, z: 6 });
    expect(p.rotation_deg).toBe(30);
    // Inclinada 20° respecto al eje del cuello (+z): ya no es el eje tal cual.
    expect(p.normal[2]).toBeCloseTo(Math.cos((20 * Math.PI) / 180), 6);
    expect(Math.hypot(p.normal[0], p.normal[1])).toBeCloseTo(Math.sin((20 * Math.PI) / 180), 6);
  });

  it("hands the three moving parts to the viewer", async () => {
    const seen: { rehearsal?: unknown } = {};
    withSession(seen);
    fireEvent.click(await screen.findByRole("button", { name: /Preparar ensayo/ }));
    await waitFor(() => expect(seen.rehearsal).not.toBeNull());
  });
});

describe("what the rehearsal admits", () => {
  it("says the opening is assumed, not specified", async () => {
    // A closed STL records no mechanism; implying otherwise would be a claim
    // about a part nobody has characterised.
    withSession();
    fireEvent.click(await screen.findByRole("button", { name: /Preparar ensayo/ }));
    expect(await screen.findByText(/está supuesta/)).toBeInTheDocument();
    expect(screen.getByText(/no registra el mecanismo/)).toBeInTheDocument();
  });

  it("flags a corridor it invented for want of a marked one", async () => {
    withSession();
    fireEvent.click(await screen.findByRole("button", { name: /Preparar ensayo/ }));
    expect(await screen.findByText("corredor por defecto")).toBeInTheDocument();
    expect(screen.getByText(/Marca Entrada y Diana/)).toBeInTheDocument();
  });

  it("says nothing about a default when the corridor was marked", async () => {
    clipAnimation.mockResolvedValue({ ...anim, approach_is_default: false });
    withSession();
    fireEvent.click(await screen.findByRole("button", { name: /Preparar ensayo/ }));
    await screen.findByText(/apertura 21/);
    expect(screen.queryByText("corredor por defecto")).not.toBeInTheDocument();
  });
});

describe("driving it", () => {
  it("can be played and scrubbed", async () => {
    withSession();
    fireEvent.click(await screen.findByRole("button", { name: /Preparar ensayo/ }));
    expect(await screen.findByRole("button", { name: /Reproducir/ })).toBeInTheDocument();
    const slider = screen.getByRole("slider");
    fireEvent.change(slider, { target: { value: "80" } });
    expect(slider).toHaveValue("80");
  });

  it("leaves the rehearsal and puts the scene back", async () => {
    // Otherwise the viewer keeps three loose parts where the placed clip was.
    const seen: { rehearsal?: unknown } = {};
    withSession(seen);
    fireEvent.click(await screen.findByRole("button", { name: /Preparar ensayo/ }));
    await waitFor(() => expect(seen.rehearsal).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Salir del ensayo/ }));
    await waitFor(() => expect(seen.rehearsal).toBeNull());
  });

  it("reports a failure instead of pretending it prepared", async () => {
    clipAnimation.mockRejectedValue(new Error("malla ilegible"));
    withSession();
    fireEvent.click(await screen.findByRole("button", { name: /Preparar ensayo/ }));
    await waitFor(() => expect(screen.getByText(/malla ilegible/)).toBeInTheDocument());
  });
});

/* El saco estrechándose durante el cierre.
 *
 * Pedido como ILUSTRACIÓN: solo geometría, sin propiedades físicas ni mecánicas
 * del clip ni de su material. La deformación no se puede mover con una matriz
 * —es otra geometría por cada momento del cierre, calculada en el backend— así
 * que el ensayo dice qué fotograma toca y el visor lo enseña. */
describe("qué fotograma del saco constreñido toca", () => {
  it("mientras el clip baja, ninguno", () => {
    // Enseñar el saco ya deformado durante el recorrido diría que el clip
    // aprieta antes de llegar.
    expect(sacFrameFor(0, 4)).toBeNull();
    expect(sacFrameFor(-0.2, 4)).toBeNull();
  });

  it("recorre los fotogramas conforme se cierra", () => {
    expect(sacFrameFor(0.1, 4)).toBe(0);
    expect(sacFrameFor(0.5, 4)).toBe(1);
    expect(sacFrameFor(0.8, 4)).toBe(3);
    expect(sacFrameFor(1, 4)).toBe(3);
  });

  it("no se pasa del último aunque el reloj se pase", () => {
    expect(sacFrameFor(2.5, 4)).toBe(3);
  });

  it("sin fotogramas —no hay saco aislado— no se enseña nada", () => {
    expect(sacFrameFor(1, 0)).toBeNull();
  });
});

/* El ensayo y la trayectoria de abordaje.
 *
 * Con Entrada y Diana marcadas el clip baja POR EL EJE del corredor hasta su
 * altura y de ahí va al cuello. Antes iba en diagonal de la entrada al clip, y
 * un ensayo ya preparado no se enteraba de que la trayectoria se había movido. */
describe("el ensayo y la trayectoria marcada", () => {
  // Corredor de 30 mm por −z → 0 y el clip 3 mm fuera del eje, a z = −10… el
  // recorrido mide 30 + 3 = 33 mm: 3,3 s de viaje y 1 s de cierre.
  const marcado: ClipAnimationResult = {
    ...anim, approach_is_default: false,
    approach_entry: { x: 0, y: 0, z: -40 }, approach_target: { x: 0, y: 0, z: 0 },
    position: { x: 3, y: 0, z: -10 },
  };

  function conTrayectoria(seen: { rehearsal?: unknown; matrices: Record<string, number[] | null> }, morfo: MorphometryResult = morpho) {
    function Seed({ children }: { children: ReactNode }) {
      const { sessionId, setSession, setMorphometry, registerClipParts, setTrajEntry, setTrajTarget, clipRehearsal } = usePlanning();
      useEffect(() => {
        if (sessionId) return;
        setSession("s1");
        setMorphometry(morfo);
        registerClipParts({ has: () => true, getPoints: () => null, getPointArray: () => null, setPoints: () => {}, setMatrix: (id, m) => { seen.matrices[id] = m; }, render: () => {} });
      }, [sessionId, setSession, setMorphometry, registerClipParts]);
      seen.rehearsal = clipRehearsal;
      return (
        <>
          <button type="button" onClick={() => setTrajEntry([0, 0, -40])}>marcar-entrada</button>
          <button type="button" onClick={() => setTrajTarget([0, 0, 0])}>marcar-diana</button>
          <button type="button" onClick={() => setTrajEntry([5, 0, -40])}>mover-entrada</button>
          <button type="button" onClick={() => setTrajEntry([0, 0, -40])}>misma-entrada</button>
          {children}
        </>
      );
    }
    return render(
      <PlanningProvider>
        <Seed><ClipRehearsal clipId="navarro:t1:0:10.0" clipName="NAVARRO T1 10 mm" /></Seed>
      </PlanningProvider>,
    );
  }
  const cuerpo = (seen: { matrices: Record<string, number[] | null> }) => {
    const m = seen.matrices["clip-body"]!;
    return [m[12], m[13], m[14]];
  };

  it("la petición lleva la entrada y la diana cuando están marcadas", async () => {
    conTrayectoria({ matrices: {} });
    fireEvent.click(await screen.findByText("marcar-entrada"));
    fireEvent.click(screen.getByText("marcar-diana"));
    fireEvent.click(screen.getByRole("button", { name: /Preparar ensayo/ }));
    await waitFor(() => expect(clipAnimation).toHaveBeenCalled());
    const [, req] = clipAnimation.mock.calls[0] as [string, Record<string, unknown>];
    expect(req.trajectory_entry).toEqual({ x: 0, y: 0, z: -40 });
    expect(req.trajectory_target).toEqual({ x: 0, y: 0, z: 0 });
  });

  it("con un solo punto marcado manda ese punto y nada más: el servidor cae al corredor por defecto, y se dice", async () => {
    conTrayectoria({ matrices: {} });
    fireEvent.click(await screen.findByText("marcar-entrada"));
    fireEvent.click(screen.getByRole("button", { name: /Preparar ensayo/ }));
    await waitFor(() => expect(clipAnimation).toHaveBeenCalled());
    const [, req] = clipAnimation.mock.calls[0] as [string, Record<string, unknown>];
    expect(req.trajectory_entry).toEqual({ x: 0, y: 0, z: -40 });
    expect(req.trajectory_target).toBeNull();
    expect(await screen.findByText("corredor por defecto")).toBeInTheDocument();
  });

  it("baja por el eje del corredor y solo al final sale hacia el clip", async () => {
    clipAnimation.mockResolvedValue(marcado);
    const seen = { matrices: {} as Record<string, number[] | null> };
    conTrayectoria(seen);
    fireEvent.click(await screen.findByText("marcar-entrada"));
    fireEvent.click(screen.getByText("marcar-diana"));
    fireEvent.click(screen.getByRole("button", { name: /Preparar ensayo/ }));
    await screen.findByText(/Momento de la maniobra/);

    // Recién preparado, en la entrada marcada.
    expect(cuerpo(seen)[0]).toBeCloseTo(0, 6);
    expect(cuerpo(seen)[2]).toBeCloseTo(-40, 6);

    // Al 20 % de la maniobra (0,86 s de 4,3) lleva el 59,6 % del recorrido:
    // 19,66 mm, todos sobre el eje. En diagonal ya iría 1,8 mm fuera de él.
    const slider = screen.getByRole("slider");
    fireEvent.change(slider, { target: { value: "20" } });
    const u = 1 - Math.pow(1 - (0.2 * 4.3) / 3.3, 3);
    expect(cuerpo(seen)[0]).toBeCloseTo(0, 6);
    expect(cuerpo(seen)[1]).toBeCloseTo(0, 6);
    expect(cuerpo(seen)[2]).toBeCloseTo(-40 + u * 33, 4);
    expect(screen.getByText(/Entrando por el corredor/)).toBeInTheDocument();

    // Al 65 % (2,8 s) ya dejó el eje: mismo z que el clip, a medio camino de lado.
    fireEvent.change(slider, { target: { value: "65" } });
    expect(cuerpo(seen)[2]).toBeCloseTo(-10, 6);
    expect(cuerpo(seen)[0]).toBeGreaterThan(0);
    expect(cuerpo(seen)[0]).toBeLessThan(3);
    expect(screen.getByText(/Del corredor al cuello/)).toBeInTheDocument();

    // Y termina donde el plan pone el clip.
    fireEvent.change(slider, { target: { value: "100" } });
    expect(cuerpo(seen)).toEqual([3, 0, -10]);
    expect(screen.getByText(/Cerrando sobre el cuello/)).toBeInTheDocument();
  });

  // Desde el 05-12-2026 el servidor manda el camino y lo prueba contra los vasos.
  const conCamino = (extra: Partial<ClipAnimationResult> = {}): ClipAnimationResult => ({
    ...marcado,
    // Entrada → pie → antes del clip → clip: 30 + 4 + 6 = 40 mm; el último, puntas por delante.
    path: [{ x: 0, y: 0, z: -40 }, { x: 0, y: 0, z: -10 }, { x: 3, y: -6, z: -10 }, { x: 3, y: 0, z: -10 }],
    path_length_mm: 40, path_checked: true, path_hits: [], path_note: "",
    ...extra,
  });
  const preparar = async (a: ClipAnimationResult, seen = { matrices: {} as Record<string, number[] | null> }) => {
    clipAnimation.mockResolvedValue(a);
    conTrayectoria(seen);
    fireEvent.click(await screen.findByText("marcar-entrada"));
    fireEvent.click(screen.getByText("marcar-diana"));
    fireEvent.click(screen.getByRole("button", { name: /Preparar ensayo/ }));
    await screen.findByText(/Momento de la maniobra/);
    return seen;
  };

  it("con el camino del servidor, el clip va por él y el último tramo entra con las puntas por delante", async () => {
    const seen = await preparar(conCamino());
    const slider = screen.getByRole("slider");
    // El viaje dura 4 s de 5 (40 mm a 10 mm/s, más 1 s de cierre). Al 99 % del
    // viaje (u = 1 − 0,01³) va por el último tramo.
    fireEvent.change(slider, { target: { value: "79" } });
    expect(screen.getByText(/Entrando con las puntas por delante/)).toBeInTheDocument();
    expect(cuerpo(seen)[0]).toBeCloseTo(3, 6);
    expect(cuerpo(seen)[1]).toBeLessThan(0);
    fireEvent.change(slider, { target: { value: "100" } });
    expect(cuerpo(seen)).toEqual([3, 0, -10]);
  });

  it("si el recorrido cruza un vaso, dice entre qué milímetros y lo marca mientras pasa", async () => {
    await preparar(conCamino({ path_hits: [{ from_mm: 12, to_mm: 18 }] }));
    expect(screen.getByText(/atraviesa un vaso entre 12 y 18 mm/)).toBeInTheDocument();
    expect(screen.getByText(/Alinear con el abordaje/)).toBeInTheDocument();
    const slider = screen.getByRole("slider");
    // 15 mm de 40: u = 0,375 → t de viaje con u = 1 − (1 − t)³ → t ≈ 0,145 → 11,6 % del total.
    fireEvent.change(slider, { target: { value: "12" } });
    expect(screen.getByText(/Atraviesa un vaso/)).toBeInTheDocument();
    fireEvent.change(slider, { target: { value: "60" } });
    expect(screen.queryByText(/^Atraviesa un vaso/)).not.toBeInTheDocument();
  });

  it("los tramos se dicen en milímetros enteros, y uno de un solo punto es «a N mm»", () => {
    expect(tramosEnTexto([{ from_mm: 59, to_mm: 59 }, { from_mm: 62, to_mm: 69.8 }, { from_mm: 85.3, to_mm: 90.1 }]))
      .toBe("a 59 mm, entre 62 y 70 mm y entre 85 y 90 mm");
    expect(tramosEnTexto([{ from_mm: 12, to_mm: 18 }])).toBe("entre 12 y 18 mm");
  });

  it("comprobado y sin choques, lo dice", async () => {
    await preparar(conCamino());
    expect(screen.getByText(/no entra en ningún vaso/)).toBeInTheDocument();
  });

  it("sin comprobar, dice por qué y no presume de libre", async () => {
    await preparar(conCamino({ path_checked: false, path_note: "Sin el cuello medido no se puede separar." }));
    expect(screen.getByText(/Sin el cuello medido no se puede separar/)).toBeInTheDocument();
    expect(screen.queryByText(/no entra en ningún vaso/)).not.toBeInTheDocument();
  });

  it("mover la trayectoria con el ensayo preparado lo tira, y dice por qué", async () => {
    clipAnimation.mockResolvedValue(marcado);
    const seen = { matrices: {} as Record<string, number[] | null>, rehearsal: undefined as unknown };
    conTrayectoria(seen);
    fireEvent.click(await screen.findByText("marcar-entrada"));
    fireEvent.click(screen.getByText("marcar-diana"));
    fireEvent.click(screen.getByRole("button", { name: /Preparar ensayo/ }));
    await screen.findByText(/Momento de la maniobra/);

    fireEvent.click(screen.getByText("mover-entrada"));
    expect(await screen.findByRole("button", { name: /Preparar ensayo/ })).toBeInTheDocument();
    expect(seen.rehearsal).toBeNull();
    expect(screen.getByText(/La trayectoria cambió/)).toBeInTheDocument();

    // Preparado otra vez, lleva la entrada nueva y el aviso se va.
    fireEvent.click(screen.getByRole("button", { name: /Preparar ensayo/ }));
    await screen.findByText(/Momento de la maniobra/);
    const [, req] = clipAnimation.mock.calls[1] as [string, Record<string, unknown>];
    expect(req.trajectory_entry).toEqual({ x: 5, y: 0, z: -40 });
    expect(screen.queryByText(/La trayectoria cambió/)).not.toBeInTheDocument();
  });

  it("marcar la trayectoria DESPUÉS de preparar también lo tira", async () => {
    // Preparado sin trayectoria (corredor por defecto): al marcarla, el ensayo
    // que hay no es el del abordaje que ahora se ve dibujado.
    const seen = { matrices: {} as Record<string, number[] | null>, rehearsal: undefined as unknown };
    conTrayectoria(seen);
    fireEvent.click(await screen.findByRole("button", { name: /Preparar ensayo/ }));
    await screen.findByText(/Momento de la maniobra/);
    fireEvent.click(screen.getByText("marcar-entrada"));
    expect(await screen.findByRole("button", { name: /Preparar ensayo/ })).toBeInTheDocument();
    expect(seen.rehearsal).toBeNull();
  });

  it("volver a poner el mismo punto no tira nada", async () => {
    clipAnimation.mockResolvedValue(marcado);
    const seen = { matrices: {} as Record<string, number[] | null>, rehearsal: undefined as unknown };
    conTrayectoria(seen);
    fireEvent.click(await screen.findByText("marcar-entrada"));
    fireEvent.click(screen.getByText("marcar-diana"));
    fireEvent.click(screen.getByRole("button", { name: /Preparar ensayo/ }));
    await screen.findByText(/Momento de la maniobra/);
    fireEvent.click(screen.getByText("misma-entrada"));
    expect(screen.getByText(/Momento de la maniobra/)).toBeInTheDocument();
    expect(seen.rehearsal).not.toBeNull();
  });

  it("sin clip colocado manda el giro del cuello (palas a lo largo de la arteria madre), no 0", async () => {
    // Con giro 0 el ensayo enseñaba el clip cruzado respecto a como nace al
    // añadirlo: la maniobra ensayada no era la que luego se colocaba.
    const conArteria = { ...morpho, parent_direction: { x: 1, y: 1, z: 0 } } as unknown as MorphometryResult;
    conTrayectoria({ matrices: {} }, conArteria);
    fireEvent.click(await screen.findByRole("button", { name: /Preparar ensayo/ }));
    await waitFor(() => expect(clipAnimation).toHaveBeenCalled());
    const [, req] = clipAnimation.mock.calls[0] as [string, { placements: Array<{ rotation_deg: number }> }];
    expect(req.placements[0].rotation_deg).toBe(45);
  });
});

/* Colocar y verificar con un ensayo abierto.
 *
 * Mientras hay ensayo el visor enseña sus tres piezas EN LUGAR del clip
 * colocado, así que si las piezas se quedan donde las dejó el recorrido,
 * «Colocar y verificar» no cambia nada en pantalla y parece que el clip no se
 * coloca. Reportado así por el usuario probando el caso real. */
describe("al colocar el clip con el ensayo abierto", () => {
  function conPiezas(seen: { matrices: Record<string, number[] | null> }) {
    function Seed({ children }: { children: ReactNode }) {
      const { sessionId, setSession, setMorphometry, registerClipParts, setDeviceMesh } = usePlanning();
      useEffect(() => {
        if (sessionId) return;
        setSession("s1");
        setMorphometry(morpho);
        registerClipParts({
          has: () => true,
          getPoints: () => null, getPointArray: () => null, setPoints: () => {},
          setMatrix: (id, m) => { seen.matrices[id] = m; },
          render: () => {},
        });
      }, [sessionId, setSession, setMorphometry, registerClipParts]);
      return (
        <>
          <button type="button" onClick={() => setDeviceMesh("clips", "/data/clips.vtp?v=9")}>
            colocar-de-mentira
          </button>
          {children}
        </>
      );
    }
    return render(
      <PlanningProvider>
        <Seed><ClipRehearsal clipId="navarro:t1:0:10.0" clipName="NAVARRO T1 10 mm" /></Seed>
      </PlanningProvider>,
    );
  }

  it("sienta las piezas en la pose del plan", async () => {
    const seen = { matrices: {} as Record<string, number[] | null> };
    conPiezas(seen);
    fireEvent.click(await screen.findByText("Preparar ensayo"));
    await screen.findByText(/Momento de la maniobra/);

    // Recién preparado, el clip está en la entrada del corredor (z = −24).
    const entrada = seen.matrices["clip-body"];
    expect(entrada).toBeTruthy();
    expect(entrada![14]).toBeCloseTo(-24, 3);

    fireEvent.click(screen.getByText("colocar-de-mentira"));

    // Colocado: las piezas se sientan donde el plan pone el clip (1, 2, 3).
    await waitFor(() => {
      const m = seen.matrices["clip-body"]!;
      expect([m[12], m[13], m[14]]).toEqual([1, 2, 3]);
    });
    // Y la maniobra queda contada como terminada: cerrando, no entrando.
    expect(screen.getByText(/Cerrando sobre el cuello/)).toBeInTheDocument();
  });

  it("abrir el ensayo sobre un clip ya colocado no se salta el recorrido", () => {
    // Si sentara siempre que hay clip colocado, preparar el ensayo despues de
    // haberlo colocado empezaria por el final y no habria nada que ver.
    const seen = { matrices: {} as Record<string, number[] | null> };
    conPiezas(seen);
    fireEvent.click(screen.getByText("colocar-de-mentira"));
    return (async () => {
      fireEvent.click(await screen.findByText("Preparar ensayo"));
      await screen.findByText(/Momento de la maniobra/);
      expect(seen.matrices["clip-body"]![14]).toBeCloseTo(-24, 3);
      expect(screen.getByText(/Entrando por el corredor/)).toBeInTheDocument();
    })();
  });
});
