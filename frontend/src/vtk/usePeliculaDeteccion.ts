/* «Ver la detección» en el visor: cuándo empieza, qué se guarda al empezar y
   cómo se devuelve todo al terminar. El guion, en secuenciaDeteccion.ts; el
   reloj, en motorDeteccion.ts; lo que se pinta, en escenaDeteccion.ts. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { AneurysmCandidate, IaCandidato, VolumeMeta } from "../api/types";
import { VER_DETECCION, type PedidoDeteccion } from "../components/planning/verDeteccion";
import type { EscenaDeteccion } from "./escenaDeteccion";
import type { Vec3 } from "./geometry";
import type { CameraController, CameraState, MeshLabel } from "./MeshView";
import { crearMotorDeteccion, type MotorDeteccion } from "./motorDeteccion";
import { HEX, guionDeteccion, type EstadoHudDeteccion, type Guion } from "./secuenciaDeteccion";

interface Voxel { x: number; y: number; z: number }

/** La película en marcha, con lo que había antes de empezar. */
interface Pelicula {
  guion: Guion;
  antes: CameraState | null;
  foco: Vec3 | null;
  voxel: Voxel;
  /** Deja las vistas como estaban, si hubo que traer el 3D al hueco grande. */
  reponer: (() => void) | null;
}

const movimientoReducido = () =>
  typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export interface OpcionesPelicula {
  /** Nada que la impida: en Detección, y sin presentación, recorrido, vídeo, tubo ni marcado. */
  puede: boolean;
  /** El 3D está en el hueco grande. */
  enGrande: boolean;
  /** Lo trae; devuelve cómo dejar las vistas como estaban. */
  agrandar: () => () => void;
  camara: CameraController | null;
  escena: RefObject<EscenaDeteccion | null>;
  /** Mientras dura, la cámara no sigue al punto compartido (lo lee el visor). */
  activa: RefObject<boolean>;
  candidatos: readonly AneurysmCandidate[];
  ia: readonly IaCandidato[];
  meta: VolumeMeta | null;
  foco: Vec3 | null;
  voxel: Voxel;
  setFocusMm: (p: Vec3, meta: VolumeMeta) => void;
  setVoxel: (v: Voxel) => void;
  avisar: (texto: string) => void;
}

export function usePeliculaDeteccion(o: OpcionesPelicula) {
  const oRef = useRef(o);
  oRef.current = o;
  // Pedida y aún sin empezar: `lista`, en cuanto la escena lo esté.
  const [pedida, setPedida] = useState<{ sola: boolean; lista: boolean; reponer: (() => void) | null } | null>(null);
  const [pelicula, setPelicula] = useState<Pelicula | null>(null);
  const [hud, setHud] = useState<EstadoHudDeteccion | null>(null);
  const viva = useRef<Pelicula | null>(null);
  const motor = useRef<MotorDeteccion | null>(null);

  /** Termina y devuelve todo. `cortada`: la escena ya no es la misma, su cámara no se toca. */
  const terminar = useCallback((cortada: boolean) => {
    const p = viva.current;
    if (!p) return;
    viva.current = null;
    motor.current?.parar();
    const { camara, meta, setFocusMm, setVoxel } = oRef.current;
    if (!cortada && p.antes) camara?.setState(p.antes, { volar: true });
    if (p.foco && meta) setFocusMm(p.foco, meta);
    setVoxel(p.voxel);
    p.reponer?.();
    setPelicula(null);
    setHud(null);
  }, []);
  const salir = useCallback(() => terminar(false), [terminar]);
  // La cámara vuelve a seguir al foco cuando el de antes ya está puesto: este
  // efecto corre después del que la mueve (el hook va detrás en el visor).
  useEffect(() => { if (!pelicula) oRef.current.activa.current = false; }, [pelicula]);

  useEffect(() => {
    const on = (e: Event) => {
      const pedido = (e as CustomEvent<PedidoDeteccion>).detail;
      if (pedido === "espera") setPedida({ sola: true, lista: false, reponer: null });
      else if (pedido === "ya") setPedida((p) => p && { ...p, lista: true });
      else if (viva.current) return;
      else if (!oRef.current.puede) oRef.current.avisar("Cierra lo que tienes abierto en el visor para ver la detección");
      else setPedida({ sola: false, lista: true, reponer: oRef.current.enGrande ? null : oRef.current.agrandar() });
    };
    window.addEventListener(VER_DETECCION, on);
    return () => window.removeEventListener(VER_DETECCION, on);
  }, []);

  // Empieza cuando la escena está: la cámara nueva avisa de que ha cargado.
  useEffect(() => {
    if (!pedida?.lista || pelicula) return;
    const { camara, puede, enGrande, candidatos, ia, foco, voxel, escena, activa } = oRef.current;
    const guion = guionDeteccion(candidatos, ia);
    if (!puede || guion.sitios.length === 0 || (pedida.sola && !enGrande)) { pedida.reponer?.(); setPedida(null); return; }
    if (!camara || !enGrande || !escena.current?.lista()) return;
    const p: Pelicula = { guion, antes: camara.getState(), foco, voxel, reponer: pedida.reponer };
    viva.current = p;
    activa.current = true;
    setPedida(null);
    setPelicula(p);
  }, [pedida, pelicula, o.camara, o.puede, o.enGrande]);

  // Con los rótulos de los sitios ya en la escena, y antes de pintar: nada asoma.
  useLayoutEffect(() => {
    if (!pelicula) return;
    const { camara, escena } = oRef.current;
    const abierta = escena.current?.abrir({ sitios: pelicula.guion.sitios, antes: pelicula.antes, alCortar: () => terminar(true) });
    if (!abierta || !camara) { terminar(false); return; }
    motor.current = crearMotorDeteccion({
      guion: pelicula.guion, escena: abierta, camara, reducido: movimientoReducido(), publicar: setHud,
      enfocar: (p) => { const { meta, setFocusMm } = oRef.current; if (meta) setFocusMm(p, meta); },
    });
    return () => { motor.current?.parar(); motor.current = null; abierta.cerrar(); };
  }, [pelicula, terminar]);

  // Otro paso, otra vista en grande o un modo que se lleva el visor la cortan.
  useEffect(() => { if (!o.puede || !o.enGrande) terminar(false); }, [o.puede, o.enGrande, terminar]);

  const rotulos = useMemo<MeshLabel[] | null>(
    () => pelicula && pelicula.guion.sitios.map((s) => ({ pos: s.p, text: s.rotulo, color: HEX[s.tipo] })),
    [pelicula],
  );
  const saltar = useCallback(() => motor.current?.saltar(), []);
  const mover = useCallback((n: number) => motor.current?.mover(n), []);

  return {
    enPelicula: pelicula !== null,
    /** La entrada de siempre espera: va a salir la película en su lugar. */
    retenida: pedida !== null,
    guion: pelicula?.guion ?? null,
    hud, rotulos, saltar, mover, salir,
  };
}
