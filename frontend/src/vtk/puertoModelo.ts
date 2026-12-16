/* El modelo del puerto tubular en la escena 3D: la malla de una pieza real, que
   el servidor sirve de su carpeta de modelos, pintada en lugar del cilindro
   genérico, y el ensayo de su colocación.

   La malla llega en un marco propio (origen en el centro de la sección de la
   punta, +Z de la punta al cabezal, +X el eje mayor del óvalo); aquí se dice
   dónde va: el origen en la boca (B), +Z hacia la entrada (A) y el giro
   alrededor de ese eje. El giro 0 no significa nada anatómico: es donde deja
   la pieza el giro más corto que lleva +Z al eje, y se ajusta a ojo.

   Es lo que se VE. La medida (separación, vasos atravesados) sigue siendo la
   del cilindro, y los cortes 2D siguen dibujando su sección.

   Puro (sin React ni vtk.js): Viewer pasa la capa a MeshView y el panel anima
   el ensayo con estas matrices. */
import type { PortModelOut } from "../api/types";
import { cifra, cifraCorta } from "../lib/numero";
import { poseMatrix, type Mat4 } from "./clipPose";
import type { Vec3 } from "./geometry";
import type { MeshLayer } from "./MeshView";
import { hexToRgb01 } from "./planeColors";
import { cilindroDe, PUERTO_HEX, type PuertoLocal } from "./puerto";

/** El nombre de la capa: con él MeshView la mueve y le cambia la malla sin
 *  rehacer la escena, y el ensayo la anima. */
export const ID_MODELO_PUERTO = "puerto-modelo";
// Casi opaca: es un objeto sólido, no un volumen de paso como el cilindro
// (OPACIDAD_PUERTO), pero del todo opaca escondía los vasos que quedan dentro
// del tubo, que es lo que se viene a mirar.
export const OPACIDAD_MODELO = 0.9;
/** El ensayo empieza con la punta a esta distancia de la entrada, sobre el eje y
 *  por fuera: lo bastante para que la pieza se vea llegar desde fuera de la cabeza. */
export const ANTES_DE_LA_ENTRADA_MM = 80;

// El lima del puerto, como el cilindro, las letras y los aros: sigue siendo «el
// puerto» y no se confunde con el dorado de los clips ni con el hueso.
const COLOR = hexToRgb01(PUERTO_HEX);

const resta = (p: Vec3, q: Vec3): Vec3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];

/** Dónde va la malla del modelo: su origen en B, su +Z hacia A y `rollDeg`
 *  alrededor de ese eje. 16 números por filas, como `MeshLayer.userMatrix`
 *  (clipPose). Con A = B no hay eje: la pieza queda en B sin inclinar. */
export function matrizDelModelo(a: Vec3, b: Vec3, rollDeg: number): Mat4 {
  return poseMatrix(b, resta(a, b), Number.isFinite(rollDeg) ? rollDeg : 0);
}

/** Lo que recorre la punta en el ensayo: de fuera de la entrada a la boca. */
export function recorridoDeColocacionMm(a: Vec3, b: Vec3): number {
  const d = resta(b, a);
  return ANTES_DE_LA_ENTRADA_MM + Math.hypot(d[0], d[1], d[2]);
}

/** Dónde está la punta cuando lleva la fracción `u` (0 a 1) del ensayo: empieza
 *  sobre el eje, `ANTES_DE_LA_ENTRADA_MM` antes de A, y acaba en B, repartido
 *  por longitud. */
export function puntaEnElEnsayo(a: Vec3, b: Vec3, u: number): Vec3 {
  const d = resta(b, a);
  const largo = Math.hypot(d[0], d[1], d[2]);
  // Con A = B no hay eje por el que venir: la punta está ya en su sitio.
  if (!(largo > 1e-9)) return [b[0], b[1], b[2]];
  const total = ANTES_DE_LA_ENTRADA_MM + largo;
  // `u > 0` también deja fuera un NaN: se queda en el inicio.
  const falta = (1 - (u > 0 ? Math.min(1, u) : 0)) * total;
  return [b[0] - (d[0] / largo) * falta, b[1] - (d[1] / largo) * falta, b[2] - (d[2] / largo) * falta];
}

/** La matriz de la pieza en ese momento del ensayo: la orientación es la final
 *  todo el camino, solo viaja la posición. */
export function matrizEnElEnsayo(a: Vec3, b: Vec3, rollDeg: number, u: number): Mat4 {
  const m = matrizDelModelo(a, b, rollDeg);
  const p = puntaEnElEnsayo(a, b, u);
  // Por filas: la traslación va en la cuarta columna.
  m[3] = p[0]; m[7] = p[1]; m[11] = p[2];
  return m;
}

const VIAJE_MIN_SEG = 4;
const VIAJE_MAX_SEG = 8;
const VELOCIDAD_MM_S = 20;

/** Cuánto dura el ensayo según lo que mide el recorrido, como el del clip
 *  (`segundosDeViaje`) pero a otra escala: aquí nunca baja de 80 mm, y con su
 *  tope de 5 s los tres largos de tubo durarían lo mismo. A 20 mm/s de media,
 *  entre 4 y 8 s. */
export function segundosDeColocacion(longitudMm: number): number {
  const s = longitudMm / VELOCIDAD_MM_S;
  return s > VIAJE_MIN_SEG ? Math.min(VIAJE_MAX_SEG, s) : VIAJE_MIN_SEG;
}

/** El modelo del catálogo que se puede pintar con ese id. Null sin modelo
 *  elegido, si ya no está en el catálogo o si su fichero no cumple la
 *  convención (no hay malla que pedir): entonces el puerto es el genérico. */
export function modeloElegido(catalogo: readonly PortModelOut[] | null, id: string | null): PortModelOut | null {
  if (!id || !catalogo) return null;
  const m = catalogo.find((x) => x.id === id);
  return m && m.valid && m.mesh_url ? m : null;
}

/** ¿Se pinta la pieza del modelo, si la hay? Dentro de la vista por el tubo no:
 *  taparía lo que se mira. En la foto del informe tampoco: casi opaca, tapa la
 *  lesión que queda junto a la boca, y a medio ensayo saldría fuera de su
 *  sitio; ahí el puerto es el cilindro translúcido de siempre
 *  (`cilindroEnEscena`, que lo pinta cuando la pieza no está a la vista). Las
 *  capturas y grabaciones de la barra superior no pasan por aquí: llevan lo
 *  que se ve. */
export function piezaALaVista(porElTubo: boolean, fotoInforme: boolean): boolean {
  return !porElTubo && !fotoInforme;
}

/** La capa de la escena 3D: la malla del modelo, colocada. De `entorno` (ver
 *  MeshLayer): la pieza envuelve los vasos y el clic de un marcado tiene que
 *  caer en ellos; mide el doble que el árbol con el cabezal y no debe dictar el
 *  encuadre; y entra, sale o cambia de modelo sin rehacer la escena. Mover A, B
 *  o el giro solo cambia la matriz: la malla no se vuelve a descargar.
 *
 *  `oculta` (cuando no está a la vista, `piezaALaVista`) la lleva a opacidad 0
 *  sin sacarla de la escena: al volver no hay que pedirla otra vez, y el ensayo
 *  que hubiera sigue donde iba. */
export function capaDelModelo(p: PuertoLocal, modelo: PortModelOut | null, oculta: boolean,
                              urlPieza: string | null = null): MeshLayer[] {
  // Con A y B a menos de 1 mm tampoco hay cilindro (`cilindroDe`): no hay eje fiable.
  if (!modelo?.mesh_url || !p.a || !p.b || !cilindroDe(p)) return [];
  // La pieza es a medida: con el plan guardado se pinta su tubo estirado hasta
  // la boca (`urlPieza`); mientras no, el modelo dibujado.
  return [{
    id: ID_MODELO_PUERTO, url: urlPieza ?? modelo.mesh_url, color: COLOR, opacity: oculta ? 0 : OPACIDAD_MODELO,
    entorno: true, userMatrix: matrizDelModelo(p.a, p.b, p.giroGrados),
  }];
}

/** La pieza a medida: el tubo del modelo, estirado o recortado hasta la boca.
 *  La regla es de Santiago (15-12-2026): el puerto se fabrica para cada
 *  paciente, así que el tubo mide la profundidad A→B. Null si falta una cifra. */
export function piezaAMedida(profundidadMm: number, largoTuboMm: number | null): string | null {
  if (largoTuboMm == null || !Number.isFinite(largoTuboMm) || !Number.isFinite(profundidadMm)) return null;
  const cambio = Math.round((profundidadMm - largoTuboMm) * 10) / 10;
  const base = `Pieza a medida: tubo de ${cifra(profundidadMm)} mm`;
  if (cambio === 0) return `${base} (el del modelo, tal cual)`;
  return `${base} (el del modelo de ${cifraCorta(largoTuboMm)} mm, ${cambio > 0 ? "alargado" : "recortado"} ${cifra(Math.abs(cambio))} mm)`;
}

/** Lo que el panel dice del largo del tubo frente a la profundidad marcada
 *  (A→B). Una resta, no un veredicto. Null si falta alguna de las dos cifras. */
export function alcanceDelTubo(profundidadMm: number, largoTuboMm: number | null): string | null {
  if (largoTuboMm == null || !Number.isFinite(largoTuboMm) || !Number.isFinite(profundidadMm)) return null;
  // A la décima, que es como se lee: «sobran 0,0 mm» no dice nada.
  const sobra = Math.round((largoTuboMm - profundidadMm) * 10) / 10;
  const base = `Profundidad ${cifra(profundidadMm)} mm: este tubo mide ${cifraCorta(largoTuboMm)} mm`;
  if (sobra < 0) return `${base}, se queda ${cifra(-sobra)} mm corto`;
  if (sobra === 0) return `${base}, alcanza justo`;
  return `${base}, alcanza, sobran ${cifra(sobra)} mm`;
}
