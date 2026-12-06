/* Ensayo de colocación — ver cómo entra el clip y se cierra sobre el cuello.

   El clip colocado se muestra como un hecho consumado: geometría ya puesta.
   Ensayar la maniobra necesita los tres momentos que importan — bajar por el
   corredor con la mordaza abierta, llegar a horcajadas del cuello, y cerrar.

   El movimiento se aplica a las matrices de los actores, no al estado de React:
   una matriz por fotograma atravesando el árbol de componentes volvería a
   pintar el espacio de trabajo sesenta veces por segundo para mover tres
   piezas. El visor publica un manejador y aquí solo se escriben matrices.

   Es una visualización de la colocación prevista, no una simulación: nada aquí
   deforma tejido, modela el aplicador ni dice si el corredor es alcanzable. */

import { mat4, vec3 } from "gl-matrix";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { ClipAnimationResult, Position3D } from "../../api/types";
import { Badge } from "../Badge";
import { Button } from "../Button";
import { Card, ErrorNote, SectionLabel } from "../PanelHead";
import { Slider } from "../Slider";
import { usePlanning } from "../../store/planning";
import type { Vec3 } from "../../vtk/geometry";
import { activeClip, neckPlacement, neckRoll, toPlacement } from "./placedClips";
import { cifraCorta } from "../../lib/numero";
import {
  largoDePolilinea, puntoDelRecorrido, puntoEnPolilinea, segundosDeViaje, tramoEnPolilinea,
  tramosDelRecorrido, VIAJE_MIN_SEG,
} from "./recorridoEnsayo";

/** Seconds the close lasts: a snap. The travel is the long one, and how long
 *  depends on the run (see `recorrido`). */
const CLOSE_SEC = 1.0;

const v = (p: Position3D) => vec3.fromValues(p.x, p.y, p.z);
const p3 = (p: Position3D): Vec3 => [p.x, p.y, p.z];
/** Ease so the run in settles rather than stopping dead. */
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/** Por dónde va ESTE ensayo y cuánto dura.
 *
 *  Con Entrada y Diana marcadas, dos tramos: por el eje del corredor hasta la
 *  altura del clip y de ahí al cuello, y el viaje dura según lo que mida (un
 *  corredor de 60 mm en los 2,4 s de siempre no se veía bajar). Con el corredor
 *  por defecto nada cambia: recta de la entrada al clip en 2,4 s. La «diana»
 *  es entonces el propio clip, que deja el pie sobre él y un solo tramo. */
function recorrido(anim: ClipAnimationResult) {
  const entrada = p3(anim.approach_entry);
  const posicion = p3(anim.position);
  const diana = anim.approach_is_default ? posicion : p3(anim.approach_target);
  // El camino del servidor (desde el 05-12-2026): por el eje del corredor y los
  // últimos milímetros con las puntas por delante, probado contra los vasos.
  // Sin él (un servidor anterior), los dos tramos de antes.
  const camino = anim.path && anim.path.length >= 2 ? anim.path.map(p3) : null;
  const { ejeMm, lateralMm } = tramosDelRecorrido(entrada, diana, posicion);
  const total = camino ? largoDePolilinea(camino) : ejeMm + lateralMm;
  const viajeSeg = anim.approach_is_default ? VIAJE_MIN_SEG : segundosDeViaje(total);
  return {
    entrada, diana, posicion, camino, largoMm: total, viajeSeg, totalSeg: viajeSeg + CLOSE_SEC,
    // Fracción del recorrido en la que deja el eje. Un tramo lateral de menos
    // de medio milímetro no se cuenta como tramo: no se vería.
    uPie: total > 1e-9 && lateralMm > 0.5 ? ejeMm / total : 1,
  };
}

/** Dónde va el clip con la fracción `u` del recorrido. */
function puntoDe(r: ReturnType<typeof recorrido>, u: number): Vec3 {
  return r.camino ? puntoEnPolilinea(r.camino, u) : puntoDelRecorrido(r.entrada, r.diana, r.posicion, u);
}

/** Milímetros del recorrido, en entero: «59», no «59,4» ni «93,013339». */
const mm = (v: number) => cifraCorta(Math.round(v));

/** «entre 12 y 18 mm, a 30 mm y entre 40 y 44 mm». */
export function tramosEnTexto(hits: { from_mm: number; to_mm: number }[]): string {
  const partes = hits.map((h) => (Math.round(h.from_mm) === Math.round(h.to_mm)
    ? `a ${mm(h.from_mm)} mm` : `entre ${mm(h.from_mm)} y ${mm(h.to_mm)} mm`));
  return partes.length <= 1 ? (partes[0] ?? "") : `${partes.slice(0, -1).join(", ")} y ${partes[partes.length - 1]}`;
}

/** La trayectoria como texto: lo que se compara es dónde están los puntos, no
 *  si el store hizo una lista nueva con los mismos números. */
const claveTrayectoria = (entrada: Vec3 | null, diana: Vec3 | null) => JSON.stringify([entrada, diana]);

/** The pose that `pose_transform` builds on the backend, as a matrix.
 *  Local +Z is turned onto the neck normal, then rolled, then translated. */
function poseMatrix(position: vec3, normal: vec3, rollDeg: number): mat4 {
  const n = vec3.normalize(vec3.create(), normal);
  const m = mat4.create();
  mat4.translate(m, m, position);
  const z = vec3.fromValues(0, 0, 1);
  const axis = vec3.cross(vec3.create(), z, n);
  const len = vec3.length(axis);
  if (len > 1e-9) {
    vec3.scale(axis, axis, 1 / len);
    mat4.rotate(m, m, Math.acos(Math.max(-1, Math.min(1, vec3.dot(z, n)))), axis);
  } else if (n[2] < 0) {
    mat4.rotate(m, m, Math.PI, vec3.fromValues(1, 0, 0));
  }
  mat4.rotateZ(m, m, (rollDeg * Math.PI) / 180);
  return m;
}

/** One blade's own turn about the hinge, in the clip's local frame. */
function bladeMatrix(hinge: vec3, axis: vec3, deg: number): mat4 {
  const m = mat4.create();
  mat4.translate(m, m, hinge);
  mat4.rotate(m, m, (deg * Math.PI) / 180, axis);
  mat4.translate(m, m, vec3.negate(vec3.create(), hinge));
  return m;
}

/** Qué fotograma del saco constreñido toca en este momento del cierre.

    `null` mientras el clip baja: durante el recorrido las hojas todavía no
    agarran nada, y enseñar el saco ya deformado diría que el clip aprieta antes
    de llegar. */
export function sacFrameFor(close: number, frames: number): number | null {
  if (frames <= 0 || close <= 0) return null;
  return Math.min(frames - 1, Math.floor(Math.min(1, close) * frames - 1e-6));
}

export function ClipRehearsal({ clipId, clipName }: { clipId: string; clipName: string }) {
  const { sessionId, morphometry, clipRehearsal, setClipRehearsal, clipParts,
          trajEntry, trajTarget, setSacFrame, deviceMeshes, placedClips, selectedClipKey } = usePlanning();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const raf = useRef<number | null>(null);
  const startedAt = useRef(0);
  // Con qué trayectoria se preparó el ensayo que hay, y si se tiró por haberla
  // cambiado (para decirlo: antes había que adivinar que tocaba prepararlo otra vez).
  const trayectoriaPreparada = useRef<string | null>(null);
  const [trayectoriaCambio, setTrayectoriaCambio] = useState(false);

  /** Put the three parts where they belong at time t (0 = start, 1 = seated). */
  const poseAt = useCallback((t: number, anim: ClipAnimationResult) => {
    if (!clipParts) return;
    const r = recorrido(anim);
    const travel = Math.min(1, (t * r.totalSeg) / r.viajeSeg);
    const close = Math.max(0, ((t * r.totalSeg) - r.viajeSeg) / CLOSE_SEC);

    // Down the corridor axis, then across to the placed pose. The orientation
    // is the final one all the way: only the position travels.
    const here = vec3.fromValues(...puntoDe(r, easeOut(travel)));
    const world = poseMatrix(here, vec3.fromValues(...(anim.normal as [number, number, number])), anim.rotation_deg);

    // Open on the way in, closed once seated.
    const open = anim.swing_deg * (1 - Math.min(1, close));
    const hinge = v(anim.hinge);
    const axis = vec3.normalize(vec3.create(), vec3.fromValues(...(anim.hinge_axis as [number, number, number])));

    // El saco constreñido no se puede mover con una matriz: es OTRA geometría
    // por cada momento del cierre, calculada en el backend. El ensayo dice cuál
    // toca y el visor la enseña.
    setSacFrame(sacFrameFor(close, anim.sac_frames.length));

    clipParts.setMatrix("clip-body", Array.from(world));
    for (const [id, sign] of [["clip-blade-a", +1], ["clip-blade-b", -1]] as const) {
      const m = mat4.multiply(mat4.create(), world, bladeMatrix(hinge, axis, sign * open));
      clipParts.setMatrix(id, Array.from(m));
    }
    clipParts.render();
  }, [clipParts, setSacFrame]);

  const stop = useCallback(() => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
    setPlaying(false);
  }, []);

  // Drive the clock. The loop reads the animation from a ref-free closure and
  // writes matrices directly; React only learns the progress for the scrubber.
  const play = useCallback((anim: ClipAnimationResult, fromT = 0) => {
    stop();
    setPlaying(true);
    const totalMs = recorrido(anim).totalSeg * 1000;
    startedAt.current = performance.now() - fromT * totalMs;
    const tick = () => {
      const t = Math.min(1, (performance.now() - startedAt.current) / totalMs);
      poseAt(t, anim);
      setProgress(t);
      if (t < 1) raf.current = requestAnimationFrame(tick);
      else { raf.current = null; setPlaying(false); }
    };
    raf.current = requestAnimationFrame(tick);
  }, [poseAt, stop]);

  const prepare = useCallback(async () => {
    if (!sessionId) return;
    setBusy(true);
    setError(null);
    try {
      // La pose del clip ACTIVO (el de las asas: el elegido o el último
      // colocado), con su posición, su normal inclinada y su giro tal como el
      // cirujano los dejó: un ensayo que acabara en otro sitio enseñaría una
      // maniobra que el plan no contiene. Sin clips en la lista, el centro del
      // cuello sin inclinar y con el giro con el que nacería el primero (palas
      // a lo largo de la arteria madre, `neckRoll`): con giro 0 se ensayaba un
      // clip cruzado respecto al que «Añadir» iba a poner después. El
      // modelo también es el del clip activo: el selector de la tarjeta vuelve
      // al primero del catálogo cuando la pestaña se monta de nuevo, y el
      // ensayo enseñaría otro clip en la pose de este. Sin lista, el de la tarjeta.
      const active = activeClip(placedClips, selectedClipKey);
      const neck = neckPlacement(morphometry);
      const pose = active
        ? toPlacement(morphometry, active)
        : { position: { x: neck.position[0], y: neck.position[1], z: neck.position[2] }, normal: [...neck.normal], rotation_deg: neckRoll(morphometry) };
      // La trayectoria con la que se pide, anotada ANTES de esperar: si se
      // mueve mientras el servidor trabaja, lo que llegue ya nace desfasado y
      // el efecto de abajo lo tira.
      const conTrayectoria = claveTrayectoria(trajEntry, trajTarget);
      const anim = await api.clipAnimation(sessionId, {
        session_id: sessionId,
        placements: [{ clip_id: active?.clip_id ?? clipId, position: pose.position, normal: pose.normal, rotation_deg: pose.rotation_deg }],
        trajectory_entry: trajEntry ? { x: trajEntry[0], y: trajEntry[1], z: trajEntry[2] } : null,
        trajectory_target: trajTarget ? { x: trajTarget[0], y: trajTarget[1], z: trajTarget[2] } : null,
      });
      trayectoriaPreparada.current = conTrayectoria;
      setTrayectoriaCambio(false);
      setClipRehearsal(anim);
      setProgress(0);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo preparar el ensayo. Vuelve a intentarlo.");
    } finally {
      setBusy(false);
    }
  }, [sessionId, clipId, morphometry, placedClips, selectedClipKey, trajEntry, trajTarget, setClipRehearsal]);

  // Marcar, mover o quitar la Entrada o la Diana tira el ensayo preparado: el
  // que hay recorre un corredor que ya no es el dibujado. Antes seguía ahí, con
  // el camino viejo, hasta que alguien salía y lo preparaba otra vez.
  useEffect(() => {
    if (!clipRehearsal || trayectoriaPreparada.current === null) return;
    if (claveTrayectoria(trajEntry, trajTarget) === trayectoriaPreparada.current) return;
    stop();
    setClipRehearsal(null);
    setTrayectoriaCambio(true);
  }, [clipRehearsal, trajEntry, trajTarget, stop, setClipRehearsal]);

  // Once the viewer has loaded the three parts, put them at the start.
  useEffect(() => {
    if (clipRehearsal && clipParts?.has("clip-body")) poseAt(0, clipRehearsal);
  }, [clipRehearsal, clipParts, poseAt]);

  // Al colocar y verificar, el ensayo se sienta en la posición final.
  //
  // Mientras hay ensayo, el visor enseña sus tres piezas EN LUGAR del clip
  // colocado (dos clips a la vez, uno congelado, sería peor). Pero si las
  // piezas se quedaron donde las dejó el ensayo —paradas en el corredor, o sin
  // haberlo reproducido— «Colocar y verificar» no cambiaba nada en pantalla y
  // parecía que el clip no se colocaba. La pose final del ensayo es la misma
  // que la del plan, así que sentarlo aquí enseña exactamente lo colocado.
  const clipsUrl = deviceMeshes.clips;
  const clipsUrlVisto = useRef<string | null>(null);
  // Al abrir el ensayo se toma nota de lo que YA estaba colocado: abrirlo sobre
  // un clip colocado antes no debe saltarse el recorrido.
  useEffect(() => {
    clipsUrlVisto.current = clipsUrl ?? null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipRehearsal]);
  useEffect(() => {
    if (!clipRehearsal || playing || clipsUrl === clipsUrlVisto.current) return;
    clipsUrlVisto.current = clipsUrl ?? null;
    if (!clipsUrl || !clipParts?.has("clip-body")) return;
    poseAt(1, clipRehearsal);
    setProgress(1);
  }, [clipsUrl, clipRehearsal, clipParts, playing, poseAt]);

  // Leaving must not strand the scene mid-manoeuvre with a floating clip.
  useEffect(() => () => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    setClipRehearsal(null);
  }, [setClipRehearsal]);

  if (!clipRehearsal) {
    return (
      <div>
        <SectionLabel>Ensayo de colocación</SectionLabel>
        <div style={{ fontSize: 12, color: "var(--muted-foreground)", margin: "4px 0 8px", lineHeight: 1.5 }}>
          Muestra cómo entra {activeClip(placedClips, selectedClipKey)?.name ?? clipName} por el corredor de abordaje, abre la mordaza
          y cierra sobre el cuello.
        </div>
        {trayectoriaCambio && (
          <div role="status" style={{ fontSize: 12, color: "var(--warning)", margin: "0 0 8px", lineHeight: 1.5 }}>
            La trayectoria cambió: el ensayo que había recorría la anterior. Prepáralo otra vez.
          </div>
        )}
        <ErrorNote>{error}</ErrorNote>
        <Button size="sm" onClick={() => void prepare()} disabled={busy}>
          {busy ? "Preparando…" : "Preparar ensayo"}
        </Button>
      </div>
    );
  }

  const tramo = recorrido(clipRehearsal);
  const viajado = Math.min(1, (progress * tramo.totalSeg) / tramo.viajeSeg);
  const u = easeOut(viajado);
  const nTramos = tramo.camino ? tramo.camino.length - 1 : 0;
  const enTramo = tramo.camino ? tramoEnPolilinea(tramo.camino, u) : 0;
  const conPuntas = !clipRehearsal.approach_is_default && nTramos >= 2;
  const phase = viajado >= 1 ? "Cerrando sobre el cuello"
    : tramo.camino
      ? (conPuntas && enTramo === nTramos - 1 ? "Entrando con las puntas por delante"
        : enTramo === 0 ? "Entrando por el corredor" : "Del corredor al cuello")
      : u >= tramo.uPie ? "Del corredor al cuello"
      : "Entrando por el corredor";
  // Por dónde va ahora, en mm, y si es uno de los tramos en los que entra en un vaso.
  const hits = clipRehearsal.path_hits ?? [];
  const mmAhora = u * tramo.largoMm;
  const enVaso = hits.some((h) => mmAhora >= h.from_mm - 0.05 && mmAhora <= h.to_mm + 0.05);

  return (
    <div>
      <SectionLabel>Ensayo de colocación</SectionLabel>
      <Card style={{ marginTop: 6 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: "var(--foreground)", flex: 1, minWidth: 0 }}>
            {clipRehearsal.clip_name}
          </div>
          {clipRehearsal.approach_is_default && <Badge variant="subtle">corredor por defecto</Badge>}
        </div>

        <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 4, lineHeight: 1.5 }}>
          {phase}
          {enVaso && <> · <span style={{ color: "var(--destructive)", fontWeight: 600 }}>Atraviesa un vaso</span></>}
          {" "}· apertura {clipRehearsal.swing_deg.toFixed(0)}° por hoja
          {/* Qué camino es, dicho: baja por el eje de lo marcado y sale de él a
              la altura del clip. No dice que el aplicador quepa por ahí. */}
          {!clipRehearsal.approach_is_default && (
            tramo.camino
              ? <> · baja por el eje de la trayectoria marcada{conPuntas ? " y entra en el cuello con las puntas por delante" : ""}</>
              : <> · baja por el eje de la trayectoria marcada{tramo.uPie < 1 ? " y de ahí va al cuello" : ""}</>
          )}
          {clipRehearsal.approach_is_default && (
            <> · sin trayectoria marcada, entra por la normal del cuello desde el lado
              opuesto al domo. Marca Entrada y Diana para usar tu abordaje real.</>
          )}
        </div>

        {/* El recorrido contra los vasos, con la mordaza abierta como se ve. Lo
            mide el servidor; aquí solo se dice. */}
        {hits.length > 0 ? (
          <div role="status" style={{ fontSize: 12, color: "var(--warning)", marginTop: 6, lineHeight: 1.5 }}>
            El recorrido atraviesa un vaso {tramosEnTexto(hits)} (de {mm(tramo.largoMm)} mm).
            Con el clip así girado no pasa limpio: prueba «Alinear con el abordaje» o mueve la Entrada.
          </div>
        ) : clipRehearsal.path_checked ? (
          <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 6, lineHeight: 1.5 }}>
            Recorrido comprobado con la mordaza abierta: no entra en ningún vaso fuera del cuello.
          </div>
        ) : clipRehearsal.path_note ? (
          <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 6, lineHeight: 1.5 }}>
            {clipRehearsal.path_note}
          </div>
        ) : null}

        <div style={{ marginTop: 10 }}>
          <Slider
            label="Momento de la maniobra" min={0} max={100} step={1}
            value={Math.round(progress * 100)} unit=" %"
            onChange={(pct) => { stop(); const t = pct / 100; setProgress(t); poseAt(t, clipRehearsal); }}
          />
        </div>

        <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
          <Button size="sm" onClick={() => (playing ? stop() : play(clipRehearsal, progress >= 1 ? 0 : progress))}>
            {playing ? "Pausar" : progress >= 1 ? "Repetir" : "Reproducir"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => { stop(); setProgress(0); poseAt(0, clipRehearsal); }}>
            Al inicio
          </Button>
          <Button size="sm" variant="ghost" onClick={() => { stop(); setClipRehearsal(null); }}>
            Salir del ensayo
          </Button>
        </div>

        {/* La mecánica de apertura no está en el STL: hay que decirlo, no
            insinuar que el movimiento está especificado. */}
        {clipRehearsal.mechanics_assumed && (
          <div style={{ fontSize: 12, color: "var(--warning)", marginTop: 10, lineHeight: 1.5 }}>
            La apertura ({clipRehearsal.swing_deg.toFixed(0)}° por hoja) está supuesta a
            partir de cómo se comportan los clips comerciales: un STL cerrado no
            registra el mecanismo. El punto de giro sí se mide sobre la pieza.
          </div>
        )}
      </Card>
    </div>
  );
}
