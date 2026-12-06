/* Los clips colocados, vistos como lo que se manda al servidor. Puro: el store
   guarda posición y ángulos, y la normal se deriva SIEMPRE del eje del cuello.
   Guardarla aparte dejaría dos verdades que podrían separarse al cambiar la
   morfometría. */
import type { ClipPlacement, MorphometryResult, PlacedClipState } from "../../api/types";
import type { PlacedClip } from "../../store/planning";
import type { Vec3 } from "../../vtk/geometry";
import { neckFrameNormal, rollAlong } from "../../vtk/clipPose";

/** El eje principal del cuello, o null si la morfometría no lo trae. */
export function neckAxis(m: MorphometryResult | null): Vec3 | null {
  const ax = m?.principal_axis;
  return ax && ax.length === 3 ? [ax[0], ax[1], ax[2]] : null;
}

/** Where to place a clip/stent: the neck centre the backend measured, with the
    principal axis as the neck-plane normal.

    The backend already knows this point exactly (it is the same one the
    perforator analysis uses). Approximating it here as centroid − axis·(dome/2)
    landed on the parent vessel instead — 0 % neck coverage — and collapsed onto
    the centroid, inside the dome, whenever the dome height was not measured.
    The approximation survives only as a fallback for older sessions whose
    morphometry predates `neck_origin`.

    Es la pose de partida de un clip recién añadido. El ensayo NO la usa si hay
    clips en la lista: anima hasta la pose del clip activo (ver `activeClip`),
    que el cirujano puede haber movido, girado e inclinado a mano. */
export function neckPlacement(m: MorphometryResult | null, caidaHojaMm = 0): { position: Vec3; normal: Vec3 } {
  const ax = neckAxis(m);
  const normal: Vec3 = ax ?? [0, 0, 1];
  // La posición de un clip es el CENTRO de su mordaza. Puesto justo en el plano
  // del cuello, la parte de la hoja que queda por debajo entra en la arteria
  // madre: en case 3 un NAVARRO recto le quitaba el 45 % de la luz a la basilar
  // (P1, 18-11). Se sube lo que baja el canto inferior de la hoja (de su
  // geometría real: 1,8 mm el T1 recto, 1,19 el T3 angulado), para que el canto
  // quede en el plano: es la misma línea de cierre que usa la oclusión. Un
  // stent (caída 0) sigue en el centro del cuello.
  const sube = ax ? Math.max(0, caidaHojaMm) : 0;
  const subir = (p: Vec3): Vec3 => [p[0] + ax![0] * sube, p[1] + ax![1] * sube, p[2] + ax![2] * sube];

  const o = m?.neck_origin;
  if (o) return { position: subir([o.x, o.y, o.z]), normal };

  const c = m?.centroid;
  const dh = m?.dome_height_mm ?? 0;
  if (c && ax) {
    return { position: subir([c.x - (ax[0] * dh) / 2, c.y - (ax[1] * dh) / 2, c.z - (ax[2] * dh) / 2]), normal };
  }
  return { position: [0, 0, 0], normal };
}

/** El giro de partida de un clip: palas paralelas a la arteria madre. Con giro
 *  0 quedaban en una dirección cualquiera del plano del cuello —la de la
 *  rotación mínima de +z a su eje— y en Case 3 cruzaban la basilar en vez de
 *  seguirla (22-11). Sin dirección medida (medidas anteriores, o un vaso sin
 *  eje claro bajo el cuello), 0 como antes. */
export function neckRoll(m: MorphometryResult | null): number {
  const d = m?.parent_direction;
  const ax = neckAxis(m);
  if (!d || !ax) return 0;
  return rollAlong(ax, [d.x, d.y, d.z]) ?? 0;
}

const snap = (v: number) => (Math.abs(v) < 1e-12 ? 0 : v);

/** La normal del clip: su inclinación en el marco del cuello. El ruido de las
 *  rotaciones (6e-17, −0) se lleva a cero: sin inclinar, lo que se manda es el
 *  eje tal cual, la misma petición que antes de que hubiera ángulos. */
export function clipNormal(m: MorphometryResult | null, c: PlacedClip): Vec3 {
  const n = neckFrameNormal(neckAxis(m), c.azimuthDeg, c.elevationDeg);
  return [snap(n[0]), snap(n[1]), snap(n[2])];
}

/** El clip que manejan las asas del 3D y que ensaya «Ensayar»: el elegido en
 *  la lista o, si no hay ninguno elegido (o ya no está), el último colocado. */
export function activeClip(placed: PlacedClip[], selectedKey: number | null): PlacedClip | null {
  return placed.find((c) => c.key === selectedKey) ?? placed.at(-1) ?? null;
}

/** El giro a (−180, 180], la convención del servidor. «Rot°» admite teclear
 *  cualquier número y /clips/plan, /clips/field y /clips/align rechazan (422)
 *  lo que salga de ±180, aunque 200° y −160° sean la misma pose. */
export function envolverGiro(d: number): number {
  const w = ((d + 180) % 360 + 360) % 360 - 180;
  return w === -180 ? 180 : w;
}

/** Lo que espera /clips/plan y /clips/field. */
export function toPlacement(m: MorphometryResult | null, c: PlacedClip): ClipPlacement {
  const [x, y, z] = c.position;
  return { clip_id: c.clip_id, position: { x, y, z }, normal: [...clipNormal(m, c)], rotation_deg: envolverGiro(c.rotation_deg) };
}

/** Un clip del store tal como se guarda con la sesión. */
export function toStoredClip(c: PlacedClip): PlacedClipState {
  return {
    key: c.key, clip_id: c.clip_id, name: c.name, position: [...c.position],
    rotation_deg: c.rotation_deg, azimuthDeg: c.azimuthDeg, elevationDeg: c.elevationDeg,
    ...(c.bladeDropMm ? { bladeDropMm: c.bladeDropMm } : {}),
  };
}

/** Lo guardado con la sesión, de vuelta como fila editable. Null si la
 *  posición no son tres números: un clip sin sitio no se puede colocar. */
export function fromStoredClip(s: PlacedClipState): PlacedClip | null {
  const [x, y, z] = s.position;
  if (s.position.length !== 3 || ![x, y, z].every(Number.isFinite)) return null;
  return {
    key: s.key, clip_id: s.clip_id, name: s.name || s.clip_id, position: [x, y, z],
    rotation_deg: s.rotation_deg, azimuthDeg: s.azimuthDeg, elevationDeg: s.elevationDeg,
    ...(s.bladeDropMm ? { bladeDropMm: s.bladeDropMm } : {}),
  };
}

/** Poses como texto: teclear «2» → «2.» → «2.0» crea listas nuevas con los
 *  mismos números y no merece otra ida y vuelta. Los ángulos cuentan: inclinar
 *  el clip cambia la pose aunque no se mueva. */
export function poseKey(clips: PlacedClip[]): string {
  return clips
    .map((c) => [c.clip_id, ...c.position.map((v) => v.toFixed(3)), c.rotation_deg, c.azimuthDeg.toFixed(1), c.elevationDeg.toFixed(1)].join(":"))
    .join("|");
}

/** ¿La lista ya no es la que se coció en las mallas vigentes? Sin plan no hay
 *  nada que esté desfasado. */
export function isStale(placed: PlacedClip[], planned: PlacedClip[] | null): boolean {
  return planned !== null && poseKey(placed) !== poseKey(planned);
}

/** ¿Enseña ya el 3D los colores del campo vigente? La respuesta del campo
 *  llega antes que su malla (.vtp), y hasta que esa malla está puesta el mapa
 *  de calor pinta la pose anterior. Si el campo no se está enseñando en un 3D
 *  montado (CALOR ○, Oblicuo, ensayo) no hay colores que esperar: manda solo
 *  la respuesta. */
export function fieldColoursOnScreen(o: { shown: boolean; fieldUrl: string | null; loadedUrl: string | null }): boolean {
  return !o.shown || !o.fieldUrl || o.loadedUrl === o.fieldUrl;
}
