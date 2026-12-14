// frontend/src/vtk/clipGizmo.ts
/* El manipulador del clip en el 3D, sin WebGL: qué asas dibujar y qué pose
   sale de cada gesto. Tres asas, una por grado de libertad que el cirujano
   ajusta a mano: la esfera verde desplaza (en el plano del cuello, o por la
   normal con Shift), el anillo ámbar gira el clip sobre su normal y la esfera
   lavanda en la punta del brazo lo inclina (acotado a 60° en el cliente: el
   servidor no pone tope).
   Todo lo que necesita del gesto se congela al empezar (DragStart): si la
   normal o el eje se recalcularan a mitad del arrastre, el punto de agarre se
   iría moviendo bajo el ratón. */
import { cifra } from "../lib/numero";
import type { PlacedClip } from "../store/planning";
import type { Handle } from "./MeshView";
import type { Vec3 } from "./geometry";
import { angleAround, pixelRay, screenToAxis, screenToPlane, screenToSphereBoth, type CameraLike, type Viewport } from "./dragController";
import { clampTilt, neckFrameAngles, neckFrameNormal } from "./clipPose";
import { HUD_HEX, hexToRgb01, planeRgb01 } from "./planeColors";

/** Asas del clip. Las esferas tenían 0,9 mm de radio: casi 2 mm sobre un saco
 *  de 8 mm, y con la cámara cerca tapaban el cuello. Con 0,55 siguen siendo
 *  fáciles de coger en el encuadre del candidato. */
export const RING_MM = 3, TILT_ARM_MM = 5, HANDLE_MM = 0.55;
/** Tope de un arrastre de desplazamiento, en los dos modos. Con Shift, a lo
 *  largo de la normal: con la vista casi paralela a la normal el rayo y el eje
 *  se cortan muy lejos y un píxel serían metros. En el plano del cuello pasa lo
 *  mismo con la vista casi de canto. */
const MOVE_MAX_MM = 50;
/** Por debajo de este |rayo·normal| el plano del cuello se ve casi de canto
 *  (≈84° o más entre el rayo y la normal) y unos píxeles serían decenas de mm:
 *  el desplazamiento en el plano se detiene y la pose se conserva hasta que la
 *  vista vuelve a servir (o se usa Shift). */
const GRAZING_MIN = 0.1;
const ROLL_HEX = "#ffc857";

export type ClipHandleId = "clip:move" | "clip:roll" | "clip:tilt";

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (v: Vec3): Vec3 | null => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : null;
};
/** Ángulo a (−180, 180], la convención de rotation_deg. */
const wrapDeg = (d: number) => { const w = ((d + 180) % 360 + 360) % 360 - 180; return w === -180 ? 180 : w; };
/** Diferencia de ángulos a (−π, π]: cruzar ±π no es una vuelta entera. */
const wrapRad = (r: number) => { const w = r - 2 * Math.PI * Math.ceil((r - Math.PI) / (2 * Math.PI)); return w; };

const dist2 = (a: Vec3, b: Vec3) => { const d = sub(a, b); return d[0] * d[0] + d[1] * d[1] + d[2] * d[2]; };
/** La cara más cercana a `ref`; en empate, la cercana a la cámara. */
function pickRoot(roots: [Vec3, Vec3] | null, ref: Vec3): Vec3 | null {
  if (!roots) return null;
  return dist2(roots[1], ref) < dist2(roots[0], ref) ? roots[1] : roots[0];
}

/** ¿Se enseñan las asas del clip? Hace falta malla en la escena, estar en
 *  Dispositivos con la pestaña de clips MONTADA (es la que recoloca al soltar:
 *  en Coils o Stents un arrastre dejaría un delta que nadie replanea), algún
 *  clip que manejar y ningún ensayo en curso (durante la maniobra el clip
 *  colocado ni se dibuja, y moverlo cambiaría la pose que se ensaya). */
export function gizmoVisible(g: {
  sceneHasMesh: boolean; step: string; clipsTabActive: boolean; hasClips: boolean; rehearsing: boolean;
}): boolean {
  return g.sceneHasMesh && g.step === "devices" && g.clipsTabActive && g.hasClips && !g.rehearsing;
}

/** El clip que lleva las asas: el que se pidió con «Mover en el 3D», o
 *  ninguno. Antes las llevaba siempre el último colocado, y como se dibujan por
 *  encima de la malla y el anillo de giro rodea el clip, un clic con arrastre
 *  para acercar la cámara cogía un asa y movía o giraba el clip sin querer. */
export function clipConAsas<T extends { key: number }>(placed: readonly T[], key: number | null): T | null {
  return key === null ? null : placed.find((c) => c.key === key) ?? null;
}

export function clipHandles(clip: PlacedClip, normal: Vec3): Handle[] {
  const p = clip.position;
  return [
    { id: "clip:move", kind: "sphere", pos: p, radiusMm: HANDLE_MM, color: hexToRgb01(HUD_HEX) },
    { id: "clip:roll", kind: "ring", pos: p, normal, radiusMm: RING_MM, color: hexToRgb01(ROLL_HEX) },
    { id: "clip:tilt", kind: "sphere", pos: add(p, normal, TILT_ARM_MM), radiusMm: HANDLE_MM, color: planeRgb01("libre"), lineTo: p },
  ];
}

export interface DragStart {
  clip: PlacedClip; normal: Vec3; axis: Vec3 | null; p0: Vec3 | null; t0: number | null; a0: number | null;
  /** Inclinar: la punta del brazo en la última pose aceptada. Decide qué cara
   *  de la esfera sigue al asa; se actualiza en cada movimiento que cuenta. */
  tip: Vec3 | null;
  /** Inclinar: de dónde se agarró la esfera a la punta. Restarlo evita que el
   *  primer movimiento salte hasta ~8,6° (el radio del asa sobre el brazo). */
  grabOffset: Vec3 | null;
}

export function beginDrag(
  id: string, clip: PlacedClip, normal: Vec3, axis: Vec3 | null,
  cam: CameraLike, vp: Viewport, px: number, py: number, shift: boolean,
): DragStart {
  const s: DragStart = { clip, normal, axis, p0: null, t0: null, a0: null, tip: null, grabOffset: null };
  if (id === "clip:move") {
    // Solo uno de los dos: el modo (plano o normal) queda fijado al empezar.
    if (shift) s.t0 = screenToAxis(cam, vp, px, py, { origin: clip.position, dir: normal });
    else s.p0 = screenToPlane(cam, vp, px, py, { origin: clip.position, normal });
  } else if (id === "clip:roll") {
    s.a0 = angleAround(cam, vp, px, py, clip.position, normal);
  } else if (id === "clip:tilt") {
    s.tip = add(clip.position, normal, TILT_ARM_MM);
    const g = pickRoot(screenToSphereBoth(cam, vp, px, py, { center: clip.position, r: TILT_ARM_MM }), s.tip);
    s.grabOffset = g ? sub(s.tip, g) : [0, 0, 0];
  }
  return s;
}

/** La pose nueva, o null si el rayo no toca lo que el asa necesita (se conserva la pose). */
export function dragPose(
  id: string, start: DragStart, cam: CameraLike, vp: Viewport, px: number, py: number, shift: boolean,
): PlacedClip | null {
  void shift;   // el modo se decidió en beginDrag
  const { clip, normal } = start;
  if (id === "clip:move") {
    if (start.p0) {
      const { dir } = pixelRay(cam, vp, px, py);
      if (Math.abs(dir[0] * normal[0] + dir[1] * normal[1] + dir[2] * normal[2]) < GRAZING_MIN) return null;
      const p = screenToPlane(cam, vp, px, py, { origin: clip.position, normal });
      if (!p) return null;
      let d = sub(p, start.p0);
      const len = Math.hypot(d[0], d[1], d[2]);
      if (len > MOVE_MAX_MM) d = [d[0] * MOVE_MAX_MM / len, d[1] * MOVE_MAX_MM / len, d[2] * MOVE_MAX_MM / len];
      return { ...clip, position: add(clip.position, d) };
    }
    if (start.t0 !== null) {
      const t = screenToAxis(cam, vp, px, py, { origin: clip.position, dir: normal });
      if (t === null) return null;
      const d = Math.max(-MOVE_MAX_MM, Math.min(MOVE_MAX_MM, t - start.t0));
      return { ...clip, position: add(clip.position, normal, d) };
    }
    return null;
  }
  if (id === "clip:roll") {
    if (start.a0 === null) return null;
    const a = angleAround(cam, vp, px, py, clip.position, normal);
    if (a === null) return null;
    return { ...clip, rotation_deg: wrapDeg(clip.rotation_deg + (wrapRad(a - start.a0) * 180) / Math.PI) };
  }
  if (id === "clip:tilt") {
    const tip = start.tip ?? add(clip.position, normal, TILT_ARM_MM);
    const off = start.grabOffset ?? [0, 0, 0];
    // La cara que sigue al punto agarrado (punta menos desplazamiento): la
    // cercana siempre reflejaba la normal con el brazo de espaldas a la cámara.
    const p = pickRoot(screenToSphereBoth(cam, vp, px, py, { center: clip.position, r: TILT_ARM_MM }), sub(tip, off));
    if (!p) return null;
    const n = norm(sub(add(p, off), clip.position));
    if (!n) return null;
    const { azimuthDeg, elevationDeg } = clampTilt(neckFrameAngles(start.axis, n));
    // La punta que se dibuja es la acotada: la siguiente elección de cara parte de ahí.
    start.tip = add(clip.position, neckFrameNormal(start.axis, azimuthDeg, elevationDeg), TILT_ARM_MM);
    return { ...clip, azimuthDeg, elevationDeg };
  }
  return null;
}

const deg = (v: number) => `${Math.round(v) || 0}°`;   // «|| 0»: sin «-0°»

export function gizmoReadout(clip: PlacedClip): string {
  return `CLIP ${clip.name} · ${clip.position.map((v) => cifra(v, 1)).join(" ")} mm · ROT ${deg(clip.rotation_deg)} · AZ ${deg(clip.azimuthDeg)} · EL ${deg(clip.elevationDeg)}`;
}
