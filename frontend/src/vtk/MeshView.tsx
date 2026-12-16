/* MeshView — render real .vtp meshes served by the backend with vtk.js.

   Loads the vessel tree plus any highlighted candidate dome / device / centreline,
   on the black clinical surface. Optionally supports point picking on the mesh
   surface (for centreline endpoints) and small sphere markers. */

import { followContainer, pixelesDelLienzo } from "./followContainer";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { toPixels } from "./planeTrace";
import { esDeEntorno, geometryKey, sceneKey } from "./sceneKeys";
import type { PlaneOutline } from "./planeOutlines";
import { markerRadiusMm, RULER_BEAD_RATIO, RULER_TUBE_RATIO } from "./markerSize";

import "@kitware/vtk.js/Rendering/Profiles/Geometry";
// Los cortes de «Cortes 3D» usan el mapper de reslice, que registra este perfil.
import "@kitware/vtk.js/Rendering/Profiles/Volume";
import vtkImageResliceMapper from "@kitware/vtk.js/Rendering/Core/ImageResliceMapper";
import vtkImageSlice from "@kitware/vtk.js/Rendering/Core/ImageSlice";
import type vtkImageData from "@kitware/vtk.js/Common/DataModel/ImageData";
import vtkFullScreenRenderWindow from "@kitware/vtk.js/Rendering/Misc/FullScreenRenderWindow";
import vtkXMLPolyDataReader from "@kitware/vtk.js/IO/XML/XMLPolyDataReader";
import vtkMapper from "@kitware/vtk.js/Rendering/Core/Mapper";
import vtkColorTransferFunction from "@kitware/vtk.js/Rendering/Core/ColorTransferFunction";
import vtkPlane from "@kitware/vtk.js/Common/DataModel/Plane";
import vtkPolyData from "@kitware/vtk.js/Common/DataModel/PolyData";
import vtkDataArray from "@kitware/vtk.js/Common/Core/DataArray";
import vtkActor from "@kitware/vtk.js/Rendering/Core/Actor";
import vtkRenderer from "@kitware/vtk.js/Rendering/Core/Renderer";
import vtkLight from "@kitware/vtk.js/Rendering/Core/Light";
import vtkCellPicker from "@kitware/vtk.js/Rendering/Core/CellPicker";
import vtkSphereSource from "@kitware/vtk.js/Filters/Sources/SphereSource";
import vtkCubeSource from "@kitware/vtk.js/Filters/Sources/CubeSource";
import vtkLineSource from "@kitware/vtk.js/Filters/Sources/LineSource";
import vtkTubeFilter from "@kitware/vtk.js/Filters/General/TubeFilter";
import vtkPolyDataNormals from "@kitware/vtk.js/Filters/Core/PolyDataNormals";
import type { Bounds, Vector3 } from "@kitware/vtk.js/types";
import { createOrientationInset, type OrientationInset } from "./OrientationInset";
import { captureRenderWindow, type CapturableWindow, type CaptureFn } from "./captureRenderWindow";
import { lookAlongUp, resolveView, standardViewInVolume, type Orientation, type Vec3 } from "./geometry";
import { IDENTITY } from "./clipPose";
import { MAPA_DIVERGENTE } from "./mapaDivergente";
import { matrixAfterSwap, shouldApplyMatrix, toColumnMajor } from "./layerMatrix";
import { chooseHandle, nextDrag, type DragEvent, type DragState } from "./handleDrag";
import { cameraLike, type CameraLike, type Viewport } from "./dragController";
import type { SlicePlaneSpec } from "./slicePlanes";
import { flightDurationMs, interpolateCamera } from "./cameraFlight";
import type { CamaraTubo } from "./puertoVista";
import { duracionEntrada, progresoEntrada, type EntradaCandidatos } from "./candidateReveal";
import type { CenterlineTrack } from "./centerlineWalk";
import { montarPelicula, type EscenaDeteccion } from "./escenaDeteccion";
import type { MontajeEnEscena } from "./escenaControl";
import { frenteBarrido, superiorEnMalla, tramoBarrido } from "./meshSweep";
import { urlSuave } from "./mallaSuave";
import { esCapaCalibre, MAPA_SECUENCIAL, pedirCalibre } from "./mapaCalibre";
import {
  ANGULO_ENDOSCOPIO, ARRANQUE_TECLAS_S, GIRO_MS, MIRADA_AL_FRENTE, MM_POR_RUEDA, PAUSA_REBOBINADO_MS, RAPIDO_X, SIN_TECLAS, ZAMBULLIDA_MS,
  finDeLinea, girarMirada, giroFinal, pasoPaseo, poseConMirada, velocidadObjetivo, walkPose,
  type Mirada, type ModoPaseo, type Teclas, type WalkPose,
} from "./vesselWalk";
import { cubicBezier, EASE_EN_MOVIMIENTO } from "../motion";

/** Curva del vuelo de cámara: --ease-in-out, lo que se desplaza en pantalla. */
const curvaVuelo = cubicBezier(...EASE_EN_MOVIMIENTO);
/** Distancia (mm) a la que un punto de la pared toma el color de una marca durante el recorrido. */
const MARCA_MM = 0.7;

/** Pinta en la pared (una copia de su malla, con colores por punto) los puntos
 *  que están a menos de MARCA_MM de alguna de las `marcas`; `deshacer` devuelve
 *  la malla y el modo de color del mapper. Rejilla de 1 mm para no comparar
 *  cada punto de la pared con cada punto de la marca. */
function pintarPared(p: { a: vtkActor; mapper: vtkMapper; original: vtkPolyData; trabajo: vtkPolyData }, marcas: vtkActor[], deshacer: (() => void)[]) {
  const celda = 1;
  const clave = (x: number, y: number, z: number) => `${Math.floor(x / celda)},${Math.floor(y / celda)},${Math.floor(z / celda)}`;
  const rejilla = new Map<string, { pts: number[]; color: number[] }[]>();
  for (const m of marcas) {
    const pd = (m.getMapper() as vtkMapper | null)?.getInputData() as vtkPolyData | undefined;
    const arr = pd?.getPoints()?.getData() as Float32Array | undefined;
    if (!arr) continue;
    const color = m.getProperty().getColor().map((c) => Math.round(c * 255));
    for (let i = 0; i < arr.length; i += 3) {
      const k = clave(arr[i], arr[i + 1], arr[i + 2]);
      let lista = rejilla.get(k);
      if (!lista) { lista = []; rejilla.set(k, lista); }
      let g = lista.find((x) => x.color === color);
      if (!g) { g = { pts: [], color }; lista.push(g); }
      g.pts.push(arr[i], arr[i + 1], arr[i + 2]);
    }
  }
  const pts = p.trabajo.getPoints().getData() as Float32Array;
  const n = pts.length / 3;
  const base = p.a.getProperty().getColor().map((c) => Math.round(c * 255));
  const colores = new Uint8Array(n * 3);
  const r2 = MARCA_MM * MARCA_MM;
  for (let i = 0; i < n; i++) {
    const x = pts[3 * i], y = pts[3 * i + 1], z = pts[3 * i + 2];
    let col = base;
    const cx = Math.floor(x / celda), cy = Math.floor(y / celda), cz = Math.floor(z / celda);
    busca: for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const lista = rejilla.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!lista) continue;
      for (const g of lista) {
        for (let j = 0; j < g.pts.length; j += 3) {
          const ex = g.pts[j] - x, ey = g.pts[j + 1] - y, ez = g.pts[j + 2] - z;
          if (ex * ex + ey * ey + ez * ez < r2) { col = g.color; break busca; }
        }
      }
    }
    colores[3 * i] = col[0]; colores[3 * i + 1] = col[1]; colores[3 * i + 2] = col[2];
  }
  const copia = vtkPolyData.newInstance();
  copia.setPoints(p.trabajo.getPoints());
  copia.setPolys(p.trabajo.getPolys());
  const normales = p.trabajo.getPointData().getNormals();
  if (normales) copia.getPointData().setNormals(normales);
  copia.getPointData().setScalars(vtkDataArray.newInstance({ name: "marcas", numberOfComponents: 3, values: colores }));
  type ConColor = vtkMapper & {
    getScalarVisibility(): boolean; getColorMode(): number; getScalarMode(): number;
    setColorMode(v: number): void; setScalarMode(v: number): void;
    setColorModeToDirectScalars(): void; setScalarModeToUsePointData(): void;
  };
  const m = p.mapper as ConColor;
  const antes = { vis: m.getScalarVisibility(), color: m.getColorMode(), modo: m.getScalarMode() };
  m.setInputData(copia);
  m.setScalarVisibility(true);
  m.setColorModeToDirectScalars();
  m.setScalarModeToUsePointData();
  deshacer.push(() => { m.setScalarVisibility(antes.vis); m.setColorMode(antes.color); m.setScalarMode(antes.modo); });
}
/** Pintadas por segundo del giro lento (espera de la segmentación, presentación). */
const GIRO_FPS = 24;
const movimientoReducido = () =>
  typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Un asa que se puede agarrar con el ratón (el clip, sus planos). Se dibuja en
 *  la capa superior, encima de la malla, porque el asa suele quedar dentro del
 *  vaso o detrás del saco y con prueba de profundidad no se podría coger. */
export interface Handle {
  id: string;
  kind: "sphere" | "ring" | "square";
  pos: Vec3;
  /** Normal del plano del anillo; las esferas y los cuadrados no la usan. */
  normal?: Vec3;
  radiusMm: number;
  color: [number, number, number];
  /** Segmento guía de `pos` a este punto (el asa unida a lo que mueve). */
  lineTo?: Vec3;
}

export interface HandleDragEvent {
  id: string;
  phase: "start" | "move" | "end" | "cancel";
  /** Píxel CSS respecto a la esquina superior izquierda del lienzo. */
  px: number;
  py: number;
  shift: boolean;
  camera: CameraLike;
  viewport: Viewport;
}

const NO_HANDLES: Handle[] = [];
const NO_LABELS: MeshLabel[] = [];

/** Los tres cortes de índice en gris dentro de la escena (modo «Cortes 3D»):
 *  dónde va cada uno, el volumen que remuestrean y la ventana de los cortes. */
export interface SlicePlanesProp {
  specs: SlicePlaneSpec[];
  image: vtkImageData;
  wc: number;
  ww: number;
}

interface SliceActor {
  plane: ReturnType<typeof vtkPlane.newInstance>;
  mapper: ReturnType<typeof vtkImageResliceMapper.newInstance>;
  actor: ReturnType<typeof vtkImageSlice.newInstance>;
}

export interface MeshLayer {
  url: string;
  /** RGB 0–1 */
  color: Vector3;
  opacity?: number;
  /** Names this layer's actor so it can be moved after loading — how the clip
   *  rehearsal animates the body and the two blades without refetching. */
  id?: string;
  /** Dibuja además un contorno de la malla en el color de la capa (un casco
   *  invertido, ver el efecto de escena). Lo pide el saco: translúcido sobre
   *  el árbol, su borde se perdía y no se sabía dónde acababa el aneurisma. */
  silhouette?: boolean;
  /** La cámara encuadra esta capa al montar la escena, sin cambiarle el
   *  aspecto. Sin esto, al medir el saco la vista saltaba al árbol entero
   *  justo cuando hay que mirar lo que se acaba de medir. */
  frame?: boolean;
  /** Color por vértice en vez del color sólido de la capa, de dos maneras:
   *  - `{ array }`: color directo RGB (uint8×3) que ya trae el .vtp. Lo pide
   *    el mapa de calor del clip: el servidor decide el color de cada punto.
   *  - `{ name, range }`: un campo de puntos pasado por una escala azul
   *    (negativo) · gris (0) · rojo (positivo) que satura en ±`range`. Lo usan
   *    los mapas de cambio del seguimiento, aposición y cobertura. Por debajo
   *    de `deadband` en valor absoluto se pinta gris: es ruido de la
   *    comparación, no cambio.
   *  - `{ name, secuencial }`: un campo de puntos por la escala secuencial
   *    (mapaCalibre) entre los dos valores; fuera, el color del extremo. Lo
   *    usa el mapa de calibre del árbol. */
  scalars?: { array: string } | {
    name: string; range: number; deadband?: number;
    /** Rojo para lo negativo y azul para lo positivo. */
    invert?: boolean } | { name: string; secuencial: readonly [number, number] };
  /** Matriz de usuario 4×4 que mueve el actor sin recargar la malla: el clip
   *  colocado sigue al arrastre así, y el modelo del puerto va a su sitio.
   *  16 números POR FILAS, como las construye `clipPose` (la traslación en la
   *  cuarta columna); aquí se trasponen para vtk.js (`toColumnMajor`).
   *  undefined = identidad. Solo la admiten las capas con `id`, que son las
   *  que tienen actor con nombre; en una capa sin `id` se ignora. */
  userMatrix?: number[];
  /** Se ve la copia suavizada que da el servidor (mallaSuave): sin picos ni
   *  aristas por fuera ni por dentro. La capa sigue llamándose por `url`. */
  suavizar?: boolean;
  /** Capa de entorno: lo que rodea a la escena (la piel y el hueso de la TC),
   *  no la escena. Se ve y nada más:
   *  - no se pincha: tapa los vasos, y el clic de marcado tiene que caer en ellos;
   *  - no dicta el encuadre (ni el inicial ni ENCUADRAR) ni el tamaño de las marcas;
   *  - entra, sale y cambia de fichero sin rehacer la escena (ver `sceneKeys.ts`);
   *  - a opacidad 0 no se pinta.
   *  Necesita `id`; sin él es una capa más. El color es el de la capa: no
   *  admite `scalars`, `silhouette`, `frame` ni `suavizar`. Sí `userMatrix`:
   *  el modelo del puerto tubular es una capa de entorno colocada. */
  entorno?: boolean;
  /** Capa de entorno que SÍ cuenta para ENCUADRAR: el cerebro alrededor de un
   *  tumor, que sin vasos es el contexto que hay que ver entero. */
  encuadra?: boolean;
  /** Luz propia de la capa (ambiente, 0 a 1; el material normal lleva 0,15):
   *  lo que brilla por sí mismo, como lo que capta con la luz azul del tumor. */
  brillo?: number;
}

/** Vista por el tubo: vtk.js aplica el ángulo de visión al alto de la celda. En
 *  una celda más alta que ancha el círculo interior del tubo mediría el alto y
 *  se saldría por los lados: ahí el ángulo va en horizontal, y el círculo sigue
 *  midiendo el lado menor, que es lo que dibuja la máscara (HudTubo). */
const anguloEnHorizontal = (r: { width: number; height: number }) => r.width < r.height;

/** Una capa de entorno a opacidad 0 deja de ser visible para vtk.js, que si no
 *  la manda igual al pase translúcido (una cabeza entera a pantalla completa
 *  para no pintar nada) y la cuenta en el recorte. Devuelve si acaba de aparecer. */
function verEntorno(actor: vtkActor, opacidad: number): boolean {
  const ver = opacidad > 0;
  const aparece = ver && !actor.getVisibility();
  actor.setVisibility(ver);
  return aparece;
}

/** Imperative handle for moving named layers, published while the scene lives.
 *  Animation runs through this instead of React state: a matrix per frame
 *  through the component tree would re-render the whole workspace 60 times a
 *  second to move three actors. */
export interface PartsHandle {
  /** La matriz tal como la lee vtk.js (por columnas, como las de gl-matrix): a
   *  diferencia de `MeshLayer.userMatrix`, aquí no se traspone. */
  setMatrix(id: string, matrix: number[] | null): void;
  /** Pinta. Con `abarcar`, rehace antes el recorte de la cámara: vtk.js no lo
   *  recalcula al pintar, y una pieza llevada fuera de lo que había en escena
   *  (el modelo del puerto empieza su ensayo fuera de la cabeza) saldría
   *  cortada hasta el siguiente gesto. Dentro del vaso y por el tubo no lo toca. */
  render(abarcar?: boolean): void;
  has(id: string): boolean;
  /** Copia de los puntos de la capa tal como vienen del fichero (nunca los que
   *  `setPoints` haya puesto). null si la capa no existe. */
  getPoints(id: string): Float32Array | null;
  /** Copia de un campo de puntos de la capa (`orden`, `centro`…). null si no existe. */
  getPointArray(id: string, nombre: string): Float32Array | null;
  /** Pone los puntos de la capa (mismo número que los del fichero). null vuelve
   *  a los del fichero. No pinta: pinta `render()`. */
  setPoints(id: string, pts: Float32Array | null): void;
}

export interface MeshMarker {
  pos: [number, number, number];
  color: Vector3;
  /** Multiplier on the shared marker radius. Lets one marker in a set stand out
   *  (a selected perforator) without breaking the scale everything else uses. */
  scale?: number;
  /** En la capa de encima, como el punto compartido: se ve aunque quede
   *  dentro del vaso o del saco. Lo pide el final de la línea central, que
   *  cae en el punto más hondo del saco y la superficie lo tapaba. */
  encima?: boolean;
}

/** El punto compartido de los cortes. No es un marcador más: se dibuja en una
 *  capa propia encima de la malla (ver el efecto de escena), porque el punto
 *  que se busca suele estar DENTRO del vaso o del saco, y una esfera con
 *  prueba de profundidad quedaba tapada justo ahí. Radio fijo en mm: debe
 *  verse igual aunque cambie el tamaño de la escena. */
export interface MeshFocus {
  pos: Vec3;
  color: Vector3;
  radiusMm: number;
}

export interface MeshLine {
  a: [number, number, number];
  b: [number, number, number];
  color: Vector3;
  /** Radio en mm. Una regla es una línea, pero el corredor de abordaje es un
   *  VOLUMEN: el clip y el aplicador tienen que caber por él, y dibujarlo como
   *  un hilo no enseña eso. Por defecto, el grosor de regla de siempre. */
  radiusMm?: number;
  /** Translúcido para el corredor, que si no tapa la malla que hay detrás. */
  opacity?: number;
  /** Multiplica el grosor de regla por defecto (sin `radiusMm`): la anotación
   *  seleccionada destaca sin que el visor tenga que saber la escala de la escena. */
  scale?: number;
  /** Esferas («perlas») en los dos extremos. Por defecto sí, como siempre; el dial de
   *  medida las apaga porque son cientos de líneas cortas y las perlas lo ensuciarían. */
  beads?: boolean;
  /** Tapas en los dos extremos del tubo. Por defecto sí; la vista por el tubo las
   *  quita del puerto, porque la de la boca es un velo translúcido justo sobre lo que se mira. */
  tapas?: boolean;
}

/** Una polilínea de grosor constante (la línea central): un solo tubo que
 *  sigue todos los puntos, sin perlas ni juntas entre tramos. */
export interface MeshTrazo {
  points: Vec3[];
  color: Vector3;
  radiusMm: number;
}

/** Rótulo en pantalla anclado a un punto de la escena (mm). */
export interface MeshLabel { pos: Vec3; text: string; color: string }

/** Standard viewpoints, named for the MPR planes the rest of the app uses.
 *  They are defined in patient (LPS) terms and mapped into mesh coordinates
 *  (voxel·spacing, x = columnas, y = filas, z = cortes) through the effective
 *  orientation: +z is superior only when the volume says so. */
export type CameraView =
  | "fit" | "axial" | "axial_inf" | "coronal" | "coronal_post" | "sagital" | "sagital_izq";

/** Cómo llega la cámara: de golpe (por defecto: sincronías, capturas, restaurar)
 *  o volando (`volar`), cuando el profesional pide ir a otra vista con un clic. */
export interface CameraMove { volar?: boolean; /** Duración fija del vuelo (ms); si no, la del esfuerzo. */ ms?: number }

/** Cómo encuadra `frame`. Con `soloZona` el recorte se queda en el cubo
 *  encuadrado: lo que hay delante y detrás de la zona no se pinta. Es para una
 *  foto (la del informe corto), no para trabajar: al girar faltaría árbol. */
export interface EncuadreLesion extends CameraMove { soloZona?: boolean }

/** Llegada de la malla segmentada (meshSweep): una vez por `token`, la capa
 *  de `url` aparece de pies a cabeza con una franja de `color` en el frente. */
export interface BarridoMalla { token: number; url: string; color: [number, number, number] }

/** Cómo va el recorrido, para su barra: avanza (o rebobina) solo, quieto a
 *  mitad, o quieto al final. */
export type EstadoRecorrido = "andando" | "pausa" | "fin";

/** Recorrido por dentro del vaso (vesselWalk): la cámara avanza por la línea
 *  central desde `desdeMm` hasta el final, mirando por delante. Mientras dura,
 *  las teclas la adelantan o la retrasan y arrastrar gira la mirada sin
 *  pararla ni sacarla de la línea (17-11). */
export interface RecorridoVaso {
  track: CenterlineTrack;
  desdeMm: number;
  /** Cómo llega a su sitio antes de avanzar: zambulléndose desde la vista de
   *  fuera (empezar) o con un vuelo corto. */
  llegada: "zambullida" | "vuelo";
  /** Capas que no se pintan mientras dura (la propia línea central, que va por dentro). */
  ocultar?: string[];
  /** Capas que se pintan opacas mientras dura (la pared del vaso). */
  opacas?: string[];
  /** Capas que salen de la misma superficie que el vaso (zona del candidato,
   *  saco medido): mientras dura se pintan sobre la propia pared y se ocultan. */
  marcar?: string[];
  alAvanzar?: (mm: number) => void;
  /** Cada vez que cambia el estado (andando / pausa / fin). */
  alEstado?: (e: EstadoRecorrido) => void;
  /** «corte»: la escena se rehízo (otro paso, otra capa) y el recorrido se fue con ella. */
  alParar?: (motivo: "corte") => void;
}

/** El recorrido en marcha: dónde va (`s`, mm) y a qué velocidad, qué lo
 *  mueve (modo automático, teclas) y hacia dónde se mira. `raf` es null
 *  mientras la cámara se zambulle hasta el origen. */
interface PaseoVivo {
  raf: number | null;
  r: RecorridoVaso;
  L: number;
  s: number;
  v: number;
  modo: ModoPaseo;
  teclas: Teclas;
  mirada: Mirada;
  /** Milisegundos de la vuelta de 360° al llegar; null si no está dando la vuelta. */
  giroMs: number | null;
  /** Pausa en el origen tras rebobinar (ms). */
  esperaMs: number;
  up: Vec3;
  /** Hay que volver a colocar la cámara y pintar. */
  sucio: boolean;
  estado: EstadoRecorrido | null;
}

/** Lo que MeshView publica para mover su cámara desde fuera. */
export interface CameraController {
  setView(v: CameraView, move?: CameraMove): void;
  /** Lleva el punto focal a `p` conservando distancia y orientación. */
  focus(p: Vec3, move?: CameraMove): void;
  /** Encuadra un cubo de lado 2·radiusMm centrado en `p`. */
  frame(p: Vec3, radiusMm: number, move?: EncuadreLesion): void;
  /** Mira a lo largo de `dir` hacia `focal`, encuadrando un cubo de lado 2·radiusMm (spec §4.2). */
  lookAlong(dir: Vec3, focal: Vec3, radiusMm: number, move?: CameraMove): void;
  /** La cámara tal como está, para devolverla luego (F1-222: la foto del
   *  informe encuadra la lesión y deja la vista como el profesional la tenía).
   *  Dentro de la vista por el tubo es la de antes de entrar: la de dentro no
   *  es una vista a la que volver. */
  getState(): CameraState | null;
  setState(s: CameraState, move?: CameraMove): void;
  /** Empieza (o sigue) el recorrido por dentro del vaso. */
  recorrer(r: RecorridoVaso): void;
  /** Para el recorrido donde va; la cámara se queda dentro y se puede seguir
   *  moviendo con las teclas y mirando alrededor. */
  pausarRecorrido(): void;
  /** Vuelve a avanzar solo; desde el final, rebobina por dentro del vaso
   *  hasta el origen y vuelve a avanzar. */
  seguirRecorrido(): void;
  /** Teclas de avance pulsadas ahora mismo (las pone la barra del recorrido). */
  teclasRecorrido(t: Teclas): void;
  /** La mirada vuelve a la marcha (doble clic o tecla). */
  mirarAlFrente(): void;
  /** Lleva la cámara a `mm` de la línea y se queda allí en pausa (clic en la
   *  vista longitudinal del IVUS virtual). */
  irARecorrido(mm: number): void;
  /** Termina el recorrido: devuelve las capas como estaban y vuela a `volverA`. */
  salirRecorrido(volverA: CameraState | null): void;
  /** Giro lento alrededor del foco (modo presentación); null lo para. Tocar
   *  el visor lo para y llama a `alParar`. Espera mientras haya un vuelo o un recorrido. */
  girar(gradosPorSegundo: number | null, alParar?: () => void): void;
  /** Vista por el tubo del puerto tubular: la cámara va a `v` (puertoVista) con el
   *  plano cercano en `v.cercaMm`, y se queda ahí: ni el ratón ni el foco
   *  compartido la mueven. La primera llamada guarda la cámara que había y entra
   *  volando; las siguientes (otra profundidad) van de golpe. null sale y vuelve
   *  volando a la guardada. Si otra vista pedida a propósito (ENCUADRAR, la
   *  lesión, el recorrido) se lleva la cámara, la vista termina y se llama a `alSalir`. */
  porElTubo(v: CamaraTubo | null, alSalir?: () => void): void;
}

/** Lo que hace falta para devolver la cámara exactamente a donde estaba. */
export interface CameraState {
  position: Vec3;
  focalPoint: Vec3;
  viewUp: Vec3;
  viewAngle: number;
  parallelScale: number;
  /** Lo que hay entre la cámara y la zona de radio `cercaMm` alrededor del foco
   *  no se pinta, como en la vista de abordaje (`lookAlong`). La pone el vídeo
   *  del caso en esa pose; `getState` no la devuelve. */
  cercaMm?: number;
}

export interface CropPreview {
  center: [number, number, number];
  radius: number;               // sphere radius / box half-side (mm)
  shape: "sphere" | "box";
  invert: boolean;              // true = the ROI is REMOVED (red), else kept (cyan)
}

interface Handles {
  fsrw: vtkFullScreenRenderWindow;
  renderer: ReturnType<vtkFullScreenRenderWindow["getRenderer"]>;
  /** Capa 1, sin prueba de profundidad contra la malla: solo el punto del foco. */
  overlay: vtkRenderer;
  focusActor: vtkActor;
  focusSphere: ReturnType<typeof vtkSphereSource.newInstance>;
  /** Copia la cámara principal a la de la capa y ajusta su recorte al punto. */
  syncOverlay: () => void;
  renderWindow: ReturnType<vtkFullScreenRenderWindow["getRenderWindow"]>;
  actors: vtkActor[];
  actorByUrl: Map<string, vtkActor>;   // for incremental opacity/color updates
}

/** Opacidad del contorno (casco invertido) de una capa: 0,6 con la capa opaca
 *  y proporcional a ella si se atenúa. Con la capa opaca, las caras traseras
 *  del casco que caen dentro del perfil quedan tapadas por la superficie y
 *  solo se ve el anillo. Con la capa translúcida (el saco al 35 % mientras se
 *  marca el cuello) esas caras se ven A TRAVÉS de ella: un casco al 0,6
 *  volvía a llenar el saco de verde plano, lo mismo que se quería evitar. */
function outlineOpacity(layerOpacity: number): number {
  return 0.6 * layerOpacity;
}

export function MeshView({
  layers,
  markers = [],
  focus = null,
  trazo = null,
  planes = [],
  lines = [],
  labels = NO_LABELS,
  cropPreview = null,
  boxPreview = null,
  referenceDiameterMm = null,
  pickMode = false,
  onPick,
  onPickMiss,
  focusUrl,
  registerCapture,
  registerCamera,
  registerParts,
  preserveCamera = false,
  anchoMinimoPx = null,
  orientation,
  onCameraChange,
  insetRaised = false,
  showInset = true,
  entrada,
  barrido,
  escenaDeteccion,
  montaje = null,
  handles: handleList = NO_HANDLES,
  onHandleDrag,
  onHandleDoubleClick,
  onLayerLoaded,
  slicePlanes = null,
}: {
  layers: MeshLayer[];
  markers?: MeshMarker[];
  /** El punto compartido de los cortes, visible siempre encima de la malla. */
  focus?: MeshFocus | null;
  lines?: MeshLine[];
  /** La línea central como trazo fino de grosor fijo (no seleccionable). */
  trazo?: MeshTrazo | null;
  /** Rótulos de las anotaciones: texto HTML/SVG encima del lienzo, no actores,
   *  para que se lean igual a cualquier zoom. Se recolocan con cada cambio de cámara. */
  labels?: MeshLabel[];
  /** Los planos de corte como rectángulos sin iluminación y no seleccionables. */
  planes?: PlaneOutline[];
  /** Translucent sphere/box preview of the crop ROI (null to hide). */
  cropPreview?: CropPreview | null;
  /** Caja de recorte: los seis límites, en mm de mundo. Recorta EN VIVO por sus
   *  seis planos y además se dibuja, que es lo que el corte por plano nunca
   *  hizo — allí solo desaparecía geometría y no se veía por dónde cortaba. */
  boxPreview?: { min: [number, number, number]; max: [number, number, number] } | null;
  /** Diameter of the structure being marked (mm). Markers scale to it so they
   *  stay smaller than the vessel or dome they sit on. */
  referenceDiameterMm?: number | null;
  /** When true, a left click on the mesh reports the world position via onPick. */
  pickMode?: boolean;
  onPick?: (xyz: [number, number, number]) => void;
  /** Called when a pick click lands on empty space (no surface hit). */
  onPickMiss?: () => void;
  /** URL of a layer to frame the camera on and highlight (e.g. the selected
   *  aneurysm candidate). The view zooms to its region — with local context —
   *  and the layer is lit to stand out. */
  focusUrl?: string;
  /** Registers a function that captures the live viewport as a PNG data URL
   *  (used to embed the 3D scene in the PDF report). Published once the scene
   *  is on screen; called with null on unmount. */
  registerCapture?: (fn: CaptureFn | null) => void;
  /** Registers a camera controller so the viewer can offer standard views, a
   *  «fit to scene», and centre the shared focus point. Published once the
   *  scene is on screen; called with null on unmount. */
  registerCamera?: (c: CameraController | null) => void;
  /** Publishes a handle for moving named layers, for the clip rehearsal. */
  registerParts?: (h: PartsHandle | null) => void;
  /** Keep the camera across scene rebuilds — used by the live threshold preview so
   *  the view doesn't jump back to the default framing on every mesh update. */
  preserveCamera?: boolean;
  /** El lienzo dibuja al menos a este ancho en píxeles reales, aunque el
   *  recuadro mida menos (el vídeo del caso, a 1920). null: el de la pantalla. */
  anchoMinimoPx?: number | null;
  /** Orientación del volumen (DICOM, manual o asumida): la usa el recuadro
   *  del maniquí para saber hacia dónde mira el paciente. */
  orientation: Orientation;
  /** Avisa de cada cambio de cámara (dirección de proyección y up), para la
   *  cinta de rumbo que el visor dibuja sobre la escena. */
  onCameraChange?: (dir: Vec3, up: Vec3) => void;
  /** Sube el recuadro del maniquí por encima de la leyenda de abajo a la
   *  derecha (dispositivos, bandas de perforantes) para no taparla. */
  insetRaised?: boolean;
  /** El recuadro del maniquí; false con el HUD limpio (el CSS no llega a vtk). */
  showInset?: boolean;
  /** Entrada escalonada de los candidatos (candidateReveal): se reproduce una
   *  vez por `token`, cuando sus capas están cargadas. */
  entrada?: EntradaCandidatos;
  /** Llegada de la malla recién segmentada (meshSweep). */
  barrido?: BarridoMalla;
  /** Por donde «Ver la detección» pinta sobre la escena (escenaDeteccion). */
  escenaDeteccion?: Ref<EscenaDeteccion>;
  /** Algo que se pinta sobre la escena ya montada, sin rehacerla (escenaControl). */
  montaje?: MontajeEnEscena | null;
  /** Asas agarrables en la capa superior. Con la lista vacía el ratón es todo
   *  de la cámara, igual que antes de que existieran. */
  handles?: Handle[];
  /** Ciclo de arrastre de un asa: start al pulsar encima con el botón
   *  izquierdo, move mientras se arrastra, end al soltar y cancel con Escape.
   *  Durante el arrastre la cámara no se mueve. */
  onHandleDrag?: (e: HandleDragEvent) => void;
  /** Doble clic sobre un asa. No llega a la celda (que si no promovería la vista). */
  onHandleDoubleClick?: (id: string) => void;
  /** Una capa con nombre ya ENSEÑA este fichero: se llama tras ponerle la
   *  geometría y pintar, al montar la escena y en cada cambio de geometría.
   *  El visor lo usa para saber cuándo están en pantalla los colores nuevos
   *  del mapa de calor, que llegan después de la respuesta del campo. */
  onLayerLoaded?: (id: string, url: string) => void;
  /** Modo «Cortes 3D»: los tres cortes de índice remuestreados en gris en su
   *  posición real. null = escena normal, sin cortes. */
  slicePlanes?: SlicePlanesProp | null;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const handles = useRef<Handles | null>(null);
  // Vuelo de cámara en curso: el fotograma pedido y a dónde llega. Vive en la
  // vista y no en la escena porque el controlador se vuelve a publicar en cada
  // reconstrucción y tiene que poder parar el vuelo que dejó el anterior.
  const vueloRef = useRef<{ raf: number; hasta: CameraState } | null>(null);
  // El recorrido por dentro del vaso en marcha (`raf` null mientras se
  // zambulle) y cómo deshacer lo que cambió en las capas para recorrerlo.
  const recorridoRef = useRef<PaseoVivo | null>(null);
  const capasRecorrido = useRef<(() => void) | null>(null);
  /** La cámara de antes de entrar al vaso. Si la escena se rehace con el
   *  recorrido en marcha (cambio de paso), es la que hereda la escena nueva:
   *  con `preserveCamera` se conservaba la de dentro del vaso. */
  const camaraAntesRecorrido = useRef<CameraState | null>(null);
  // El giro lento del modo presentación.
  const giroRef = useRef<{ raf: number; alParar?: () => void } | null>(null);
  // La vista por el tubo en curso: la cámara de antes de entrar y la pedida.
  // Mientras no es null, nada más mueve la cámara ni recalcula su recorte.
  const tuboRef = useRef<{ antes: CameraState; vista: CamaraTubo; alSalir?: () => void } | null>(null);
  /** La escena se rehízo dentro de la vista por el tubo: la nueva arranca con la
   *  cámara de antes de entrar (guardada en `savedCamera`), pida o no `preserveCamera`. */
  const heredaCamara = useRef(false);
  /** La escena de ahora ya cargó y encuadró. Mientras no, su cámara es la de
   *  fábrica de vtk.js (a 1 mm del origen, mirando a la nada): el controlador no
   *  la da (`getState` → null) y una cámara que le pongan (`setState`) espera a
   *  que termine. Lo comparte el controlador de cada reconstrucción, que lee
   *  siempre la escena de ahora: sin esto, la comparación lado a lado copiaba
   *  la cámara de fábrica de la escena que se rehacía a la otra (las dos en negro). */
  const camaraEncuadrada = useRef(false);
  // Set once the geometry is on screen; markers re-render at the new size.
  const [sceneDiagonal, setSceneDiagonal] = useState(0);
  const markerActors = useRef<vtkActor[]>([]);
  const trazoActor = useRef<vtkActor | null>(null);
  const planeActors = useRef<vtkActor[]>([]);
  // Los tres cortes del modo «Cortes 3D», con el volumen para el que se crearon.
  const sliceActors = useRef<{ image: vtkImageData; items: SliceActor[] } | null>(null);
  // Actors that carry a layer id, so the rehearsal can move them by name.
  const namedActors = useRef<Map<string, vtkActor>>(new Map());
  // Los puntos de cada actor con nombre tal como vinieron del fichero, para
  // devolverlos con `setPoints(id, null)`. Se guardan al primer uso, antes de
  // que nada los toque, y se olvidan al cambiar la geometría del actor.
  const puntosDeFichero = useRef<WeakMap<vtkActor, Float32Array>>(new WeakMap());
  // El contorno de cada capa que lo pide, por id (o URL), para que siga los
  // cambios de color y opacidad de su capa sin reconstruir la escena.
  const outlineActors = useRef<Map<string, vtkActor>>(new Map());
  // Qué fichero tiene cargado ahora mismo cada capa CON NOMBRE. Una capa con
  // nombre puede cambiar de geometría sin reconstruir la escena.
  const loadedUrlById = useRef<Map<string, string>>(new Map());
  // Los actores de las capas de entorno, por id (también están en `namedActors`).
  // Se añaden cuando la escena ya cargó y encuadró (`escenaLista`): antes
  // entrarían en el encuadre inicial y en la escala de las marcas.
  const entornoActors = useRef<Map<string, vtkActor>>(new Map());
  const escenaLista = useRef(false);
  /** Una capa de entorno acaba de aparecer: el recorte de la cámara era el de
   *  los vasos y la cortaría hasta el siguiente gesto. Dentro del vaso y por el
   *  tubo el recorte lo pone a mano quien lleva la cámara: ahí no se toca. */
  const abarcarEntorno = (h: Handles) => {
    if (tuboRef.current || recorridoRef.current) return;
    h.renderer.resetCameraClippingRange();
  };
  // Las capas del último render: el cambio de geometría es asíncrono y, al
  // terminar, tiene que aplicar la matriz de ESE momento, no la de cuando
  // empezó la descarga (el arrastre pudo seguir mientras tanto).
  const latestLayers = useRef(layers);
  latestLayers.current = layers;
  // Capas con nombre a las que el efecto de la matriz puso una matriz propia
  // (ver ese efecto); el cambio de geometría también la consulta.
  const matrixIds = useRef<Set<string>>(new Set());
  // Sube al terminar de cargar la escena: el cambio de geometría en sitio se
  // reintenta entonces, porque hasta ese momento no hay actores que tocar.
  const [sceneEpoch, setSceneEpoch] = useState(0);
  const boxActor = useRef<vtkActor | null>(null);
  const cropActor = useRef<vtkActor | null>(null);
  const layerMappers = useRef<vtkMapper[]>([]);
  const registerCaptureRef = useRef(registerCapture);
  registerCaptureRef.current = registerCapture;
  const registerCameraRef = useRef(registerCamera);
  registerCameraRef.current = registerCamera;
  const registerPartsRef = useRef(registerParts);
  registerPartsRef.current = registerParts;
  // Camera params kept across scene rebuilds (for the live preview).
  const savedCamera = useRef<{ position: number[]; focalPoint: number[]; viewUp: number[]; parallelScale: number } | null>(null);
  const preserveCameraRef = useRef(preserveCamera);
  preserveCameraRef.current = preserveCamera;
  const anchoMinimoRef = useRef(anchoMinimoPx);
  anchoMinimoRef.current = anchoMinimoPx;
  /** Rehace el tamaño del lienzo de la escena montada (densidad y ancho mínimo). */
  const redimensionar = useRef<(() => void) | null>(null);
  // La escena no se rehace al cambiar la orientación o el oyente: se leen de
  // refs en el efecto de escena y un efecto aparte actualiza el recuadro.
  const orientationRef = useRef(orientation);
  orientationRef.current = orientation;
  const onCameraChangeRef = useRef(onCameraChange);
  onCameraChangeRef.current = onCameraChange;
  const insetRef = useRef<OrientationInset | null>(null);

  // Asas: sus actores en la capa superior y, para resolver el pick, de qué asa
  // es cada actor. Los límites de todas juntas los lee `syncOverlay` para que
  // el recorte de la capa las abarque (ver allí).
  const handleActors = useRef<vtkActor[]>([]);
  const handleIdByActor = useRef<Map<vtkActor, string>>(new Map());
  const handleKindByActor = useRef<Map<vtkActor, string>>(new Map());
  const handleBounds = useRef<number[] | null>(null);
  // Marcadores `encima`: sus actores en la capa superior y sus límites, que
  // `syncOverlay` suma al recorte de la capa como los de las asas.
  const markerEncimaActors = useRef<vtkActor[]>([]);
  const markerEncimaBounds = useRef<number[] | null>(null);
  // Lo último que llegó por props, leído desde los oyentes del puntero, que
  // viven mientras el componente y no se rehacen en cada render.
  const onHandleDragRef = useRef(onHandleDrag);
  onHandleDragRef.current = onHandleDrag;
  const onHandleDoubleClickRef = useRef(onHandleDoubleClick);
  onHandleDoubleClickRef.current = onHandleDoubleClick;
  const onLayerLoadedRef = useRef(onLayerLoaded);
  onLayerLoadedRef.current = onLayerLoaded;

  // Rótulos: se escriben en el DOM a mano en cada cambio de cámara. Con estado
  // de React, girar la escena repintaría el componente entero en cada fotograma.
  const labelSvg = useRef<SVGSVGElement>(null);
  const labelsRef = useRef(labels);
  labelsRef.current = labels;
  const layersRef = useRef(layers);
  layersRef.current = layers;
  const focusUrlRef = useRef(focusUrl);
  focusUrlRef.current = focusUrl;
  // Entrada de los candidatos: la pedida, la última ya reproducida, la que va
  // en curso y los rótulos que aún esperan su turno (ocultos).
  const entradaRef = useRef(entrada);
  entradaRef.current = entrada;
  const entradaHecha = useRef<number | null>(null);
  const entradaViva = useRef<{ raf: number; fin: () => void; cortar: () => void } | null>(null);
  const rotulosOcultos = useRef<Set<number>>(new Set());
  // Barrido de llegada: el pedido, el último hecho, el que va en curso y el
  // plano que tiene oculta la malla que lo espera (puesto al cargarla).
  const barridoRef = useRef(barrido);
  barridoRef.current = barrido;
  const barridoHecho = useRef<number | null>(null);
  const barridoVivo = useRef<{ raf: number; fin: () => void; cortar: () => void } | null>(null);
  const barridoPlano = useRef<{
    url: string; mapper: vtkMapper; plano: ReturnType<typeof vtkPlane.newInstance>;
    poly: ReturnType<typeof vtkPolyData.newInstance>; eje: Vec3; tramo: ReturnType<typeof tramoBarrido>;
  } | null>(null);
  const barridoPendiente = (url: string) => {
    const b = barridoRef.current;
    return !!b && b.url === url && b.token !== barridoHecho.current && !movimientoReducido();
  };
  const placeLabels = useRef(() => {
    const svg = labelSvg.current, h = handles.current, el = containerRef.current;
    if (!svg || !h || !el) return;
    const w = el.clientWidth, ht = el.clientHeight;
    const list = labelsRef.current;
    svg.querySelectorAll("text").forEach((t, i) => {
      const l = list[i];
      if (!l || w < 1 || ht < 1) { t.setAttribute("display", "none"); return; }
      const d = h.renderer.worldToNormalizedDisplay(l.pos[0], l.pos[1], l.pos[2], w / ht);
      // Fuera de [0, 1] en profundidad: detrás de la cámara (o fuera de su recorte).
      if (!(d[2] >= 0 && d[2] <= 1)) { t.setAttribute("display", "none"); return; }
      const p = toPixels([d[0], d[1]], w, ht);
      t.setAttribute("x", (p.x + 6).toFixed(1));
      t.setAttribute("y", (p.y - 6).toFixed(1));
      t.removeAttribute("display");
      if (rotulosOcultos.current.has(i)) t.style.opacity = "0";
    });
  }).current;

  /** Una capa que tiene que nacer invisible porque su entrada aún no ha pasado. */
  const entradaPendiente = (id: string | undefined) => {
    const e = entradaRef.current;
    return !!id && !!e && e.token !== entradaHecha.current && !movimientoReducido() && e.pasos.some((p) => p.capa === id);
  };

  /** Reproduce la entrada si hay una pendiente y sus capas ya están en escena.
   *  Fotograma a fotograma escribe opacidades en los actores, en los rótulos y
   *  en un halo por candidato; sin estado de React (como los rótulos). */
  const reproducirEntrada = () => {
    const e = entradaRef.current, h = handles.current, el = containerRef.current;
    if (!e || !h || !el || e.retenida || e.token === entradaHecha.current || entradaViva.current) return;
    if (e.pasos.length === 0 || movimientoReducido()) { entradaHecha.current = e.token; rotulosOcultos.current.clear(); placeLabels(); return; }
    if (e.pasos.some((p) => p.capa && !namedActors.current.has(p.capa))) return;   // la escena aún carga
    const token = e.token, pasos = e.pasos, svg = labelSvg.current;
    const objetivo = (id: string) => layersRef.current.find((l) => l.id === id)?.opacity ?? 1;
    const halos = pasos.map((p) => {
      if (!svg) return null;
      const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      c.setAttribute("fill", "none");
      c.setAttribute("stroke", labelsRef.current[p.rotulo]?.color ?? "currentColor");
      c.setAttribute("stroke-width", "2");
      c.setAttribute("display", "none");
      svg.appendChild(c);
      return c;
    });
    const opacidad = (p: (typeof pasos)[number], k: number) => {
      if (!p.capa) return;
      const o = objetivo(p.capa);
      namedActors.current.get(p.capa)?.getProperty().setOpacity(o * k);
      outlineActors.current.get(p.capa)?.getProperty().setOpacity(outlineOpacity(o) * k);
    };
    const quitarHalos = () => { for (const c of halos) c?.remove(); };
    const viva = {
      raf: 0,
      // Termina de golpe (al llegar o al tocar el visor): todo a su opacidad.
      fin: () => {
        cancelAnimationFrame(viva.raf);
        entradaViva.current = null;
        entradaHecha.current = token;
        rotulosOcultos.current.clear();
        for (const p of pasos) opacidad(p, 1);
        labelSvg.current?.querySelectorAll("text").forEach((t) => { t.style.opacity = ""; });
        quitarHalos();
        handles.current?.renderWindow.render();
      },
      // La escena se rehace a mitad: se corta sin darla por vista; la escena
      // nueva nace con las capas invisibles y la vuelve a reproducir.
      cortar: () => { cancelAnimationFrame(viva.raf); entradaViva.current = null; quitarHalos(); },
    };
    entradaViva.current = viva;
    const total = duracionEntrada(pasos.length);
    // Tiempo acumulado con un tope de 50 ms por fotograma: el primero, con la
    // escena recién cargada, puede tardar medio segundo y se comería los
    // primeros candidatos; así la secuencia se ve entera aunque vaya lenta.
    let t = 0, previo: number | null = null;
    const paso = (ahora: number) => {
      if (handles.current !== h) return;
      t += previo === null ? 0 : Math.min(50, ahora - previo);
      previo = ahora;
      if (t >= total) { viva.fin(); return; }
      const w = el.clientWidth, ht = el.clientHeight;
      const textos = labelSvg.current?.querySelectorAll("text");
      pasos.forEach((p, i) => {
        const { aparicion, halo } = progresoEntrada(t, i);
        if (aparicion > 0) rotulosOcultos.current.delete(p.rotulo);
        opacidad(p, aparicion);
        const txt = textos?.[p.rotulo];
        if (txt) txt.style.opacity = String(aparicion);
        const c = halos[i], l = labelsRef.current[p.rotulo];
        if (!c) return;
        if (halo === null || !l || w < 1 || ht < 1) { c.setAttribute("display", "none"); return; }
        const d = h.renderer.worldToNormalizedDisplay(l.pos[0], l.pos[1], l.pos[2], w / ht);
        if (!(d[2] >= 0 && d[2] <= 1)) { c.setAttribute("display", "none"); return; }
        const px = toPixels([d[0], d[1]], w, ht);
        // Se abre rápido y se apaga despacio: radio con curva de salida, opacidad lineal.
        const abre = 1 - (1 - halo) * (1 - halo);
        c.setAttribute("cx", px.x.toFixed(1));
        c.setAttribute("cy", px.y.toFixed(1));
        c.setAttribute("r", (4 + 18 * abre).toFixed(1));
        c.setAttribute("opacity", (0.9 * (1 - halo)).toFixed(3));
        c.removeAttribute("display");
      });
      h.renderWindow.render();
      viva.raf = requestAnimationFrame(paso);
    };
    viva.raf = requestAnimationFrame(paso);
  };
  const reproducirEntradaRef = useRef(reproducirEntrada);
  reproducirEntradaRef.current = reproducirEntrada;

  /** El barrido de llegada (meshSweep): mueve el plano que oculta la malla de
   *  los pies a la cabeza, con una franja sin luz entre dos planos que siguen
   *  al frente. Al acabar quita los planos: la malla queda como cualquier otra. */
  const reproducirBarrido = () => {
    const b = barridoRef.current, h = handles.current, bp = barridoPlano.current;
    if (!b || !h || b.token === barridoHecho.current || barridoVivo.current) return;
    if (movimientoReducido()) { barridoHecho.current = b.token; return; }
    if (!bp || bp.url !== b.url) return;   // la malla aún carga: vuelve con la época
    const token = b.token, { mapper, plano, poly, eje, tramo } = bp;
    const en = (d: number): [number, number, number] => [eje[0] * d, eje[1] * d, eje[2] * d];
    const franjaMapper = vtkMapper.newInstance();
    franjaMapper.setInputData(poly);
    franjaMapper.setScalarVisibility(false);
    const abajo = vtkPlane.newInstance({ normal: [eje[0], eje[1], eje[2]], origin: en(tramo.desde - 2 * tramo.franja) });
    const arriba = vtkPlane.newInstance({ normal: [-eje[0], -eje[1], -eje[2]], origin: en(tramo.desde - tramo.franja) });
    franjaMapper.addClippingPlane(abajo);
    franjaMapper.addClippingPlane(arriba);
    const franja = vtkActor.newInstance();
    franja.setMapper(franjaMapper);
    franja.setPickable(false);
    franja.getProperty().setColor(...b.color);
    franja.getProperty().setLighting(false);
    h.renderer.addActor(franja);
    let t = 0, previo: number | null = null;
    const vivo = {
      raf: 0,
      fin: () => {
        cancelAnimationFrame(vivo.raf);
        mapper.removeAllClippingPlanes();
        h.renderer.removeActor(franja);
        barridoPlano.current = null;
        barridoVivo.current = null;
        barridoHecho.current = token;
        h.renderWindow.render();
      },
      // La escena se va con sus actores: no hay nada que devolver.
      cortar: () => { cancelAnimationFrame(vivo.raf); barridoVivo.current = null; barridoPlano.current = null; },
    };
    const paso = (ahora: number) => {
      if (handles.current !== h) { vivo.cortar(); return; }
      t += previo === null ? 0 : Math.min(50, ahora - previo);
      previo = ahora;
      const { frente, fin } = frenteBarrido(t, tramo);
      plano.setOrigin(...en(frente));
      arriba.setOrigin(...en(frente));
      abajo.setOrigin(...en(frente - tramo.franja));
      h.renderWindow.render();
      if (fin) { vivo.fin(); return; }
      vivo.raf = requestAnimationFrame(paso);
    };
    barridoVivo.current = vivo;
    vivo.raf = requestAnimationFrame(paso);
  };
  const reproducirBarridoRef = useRef(reproducirBarrido);
  reproducirBarridoRef.current = reproducirBarrido;
  // «Ver la detección»: la película abierta sobre esta escena, si hay una.
  const peliculaViva = useRef<{ repintar: () => void; cortar: () => void; antes: CameraState | null } | null>(null);
  /** Cada capa, con el color y la opacidad que pide ahora. La del foco conserva
   *  su realce salvo que se pida (`conFoco`: la película se lo quitó). */
  const aplicarAspecto = (h: Handles, conFoco = false): boolean => {
    let hay = false, aparece = false;
    for (const l of latestLayers.current) {
      // Por nombre primero: una capa con nombre cambia de URL sin reconstruir
      // la escena, así que `actorByUrl` la tendría con la URL vieja.
      const actor = (l.id ? namedActors.current.get(l.id) : undefined) ?? h.actorByUrl.get(l.url);
      if (!actor) continue;
      const prop = actor.getProperty();
      const foco = !!focusUrlRef.current && l.url === focusUrlRef.current;
      if (!foco || conFoco) {
        prop.setColor(...l.color);
        prop.setOpacity(foco ? 1 : l.opacity ?? 1);
        if (!foco) prop.setAmbient(l.brillo ?? 0.15);
      }
      if (esDeEntorno(l)) { if (verEntorno(actor, l.opacity ?? 1)) aparece = true; }
      else if (conFoco) actor.setVisibility(true);
      const outline = outlineActors.current.get(l.id ?? l.url);
      if (outline) {
        outline.getProperty().setColor(...l.color);
        outline.getProperty().setOpacity(outlineOpacity(l.opacity ?? 1));
      }
      hay = true;
    }
    if (aparece) abarcarEntorno(h);
    return hay;
  };
  useImperativeHandle(escenaDeteccion, (): EscenaDeteccion => ({
    lista: () => escenaLista.current,
    abrir: ({ sitios, antes, alCortar }) => {
      const h = handles.current, el = containerRef.current;
      // El árbol es la capa que abre la lista, sin nombre.
      const url = latestLayers.current.find((l) => !l.id)?.url;
      const arbol = url ? h?.actorByUrl.get(url) : undefined;
      if (!h || !el || !arbol || !escenaLista.current || peliculaViva.current) return null;
      // La película sustituye a la entrada de los candidatos, que ya no tiene nada que enseñar.
      entradaViva.current?.cortar();
      barridoVivo.current?.fin();
      entradaHecha.current = entradaRef.current?.token ?? entradaHecha.current;
      rotulosOcultos.current.clear();
      const capas = new Set(sitios.map((s) => s.capa));
      const m = montarPelicula({
        renderer: h.renderer, arbol, sitios, superior: superiorEnMalla(orientationRef.current),
        aspectoArbol: () => {
          const l = latestLayers.current.find((x) => x.url === url);
          return { color: (l?.color ?? [1, 1, 1]) as Vec3, opacidad: l?.opacity ?? 1 };
        },
        zona: (capa) => namedActors.current.get(capa),
        otras: () => [...namedActors.current].flatMap(([id, a]) => (/^(cand|ia):/.test(id) && !capas.has(id) ? [a] : [])),
        svg: () => labelSvg.current,
        px: (p) => {
          const w = el.clientWidth, ht = el.clientHeight;
          if (w < 1 || ht < 1) return null;
          const d = h.renderer.worldToNormalizedDisplay(p[0], p[1], p[2], w / ht);
          return d[2] >= 0 && d[2] <= 1 ? toPixels([d[0], d[1]], w, ht) : null;
        },
      });
      let ultimo: Parameters<typeof m.pintar>[0] | null = null;
      const viva = {
        antes,
        repintar: () => { if (ultimo) m.pintar(ultimo); },
        // La escena se va con sus actores.
        cortar: () => { peliculaViva.current = null; m.quitar(false); alCortar(); },
      };
      peliculaViva.current = viva;
      return {
        tramo: m.tramo, eje: m.eje, centro: m.centro,
        pintar: (f, giro = 0) => {
          if (peliculaViva.current !== viva) return;
          ultimo = f;
          m.pintar(f);
          // Un vuelo o el giro lento ya pintan: pintar dos veces por fotograma los haría ir a tirones.
          if (vueloRef.current || giroRef.current) return;
          if (giro) {
            const cam = h.renderer.getActiveCamera();
            cam.azimuth(giro);
            cam.orthogonalizeViewUp();
            h.renderer.resetCameraClippingRange();
            h.renderer.updateLightsGeometryToFollowCamera();
          }
          h.renderWindow.render();
        },
        cerrar: () => {
          if (peliculaViva.current !== viva) return;
          peliculaViva.current = null;
          m.quitar(true);
          aplicarAspecto(h, true);
          h.renderWindow.render();
        },
      };
    },
    // Todo lo que usa se lee de refs: la misma para toda la vida del componente.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);
  const labelKey = labels.map((l) => `${l.pos.join(",")}|${l.text}|${l.color}`).join(";");

  // Latest pick config, read inside the vtk interactor callback without
  // forcing the scene to rebuild when the pick mode toggles.
  const pickModeRef = useRef(pickMode);
  const onPickRef = useRef(onPick);
  const onPickMissRef = useRef(onPickMiss);
  pickModeRef.current = pickMode;
  onPickRef.current = onPick;
  onPickMissRef.current = onPickMiss;

  // Serialise layers + overlays so each effect only re-runs when it must. The
  // scene rebuilds ONLY when the geometry (URLs) or focus changes — NOT on an
  // opacity/color tweak (those update the existing actors incrementally). This
  // keeps a heavy mesh from reloading (and flashing black) when the pick mode
  // just dims it.
  //
  // Una capa CON NOMBRE tampoco reconstruye la escena al cambiar de fichero:
  // su geometría se sustituye en sitio, más abajo. La regla y el porqué están
  // en `sceneKeys.ts`, con su prueba. Las capas de entorno no cuentan en `key`:
  // tienen su propio efecto, que las pone y las quita sobre la escena que hay.
  const key = sceneKey(layers, focusUrl);
  const geoKey = geometryKey(layers);
  const entornoKey = layers.filter(esDeEntorno).map((l) => `${l.id}=${l.url}`).join(";");
  const appearanceKey = layers.map((l) => `${l.id ?? l.url}|${l.color.join(",")}|${l.opacity ?? 1}|${l.brillo ?? ""}`).join(";");
  const markerKey = markers.map((m) => `${m.pos.join(",")}|${m.color.join(",")}|${m.scale ?? 1}|${m.encima ? 1 : 0}`).join(";");
  const focusKey = focus ? `${focus.pos.join(",")}|${focus.color.join(",")}|${focus.radiusMm}` : "";
  const planeKey = planes.map((p) => p.corners.flat().join(",") + "|" + p.color.join(",")).join(";");
  const lineKey = lines
    .map((l) => `${l.a.join(",")}-${l.b.join(",")}|${l.color.join(",")}|${l.radiusMm ?? ""}|${l.opacity ?? ""}|${l.scale ?? 1}|${l.beads === false ? 0 : 1}|${l.tapas === false ? 0 : 1}`)
    .join(";");
  const handleKey = handleList
    .map((g) => `${g.id}|${g.kind}|${g.pos.join(",")}|${g.normal?.join(",") ?? ""}|${g.radiusMm}|${g.color.join(",")}|${g.lineTo?.join(",") ?? ""}`)
    .join(";");
  const userMatrixKey = layers.map((l) => l.userMatrix?.join(",") ?? "").join(";");
  const cropKey = cropPreview
    ? `${cropPreview.center.join(",")}|${cropPreview.radius}|${cropPreview.shape}|${cropPreview.invert}`
    : "";

  // ── Scene: render window + mesh layers + surface picking ──────────────── #
  useEffect(() => {
    // Los mismos Map toda la vida del componente (nunca se reasignan).
    const nombrados = namedActors.current, contornos = outlineActors.current, deEntorno = entornoActors.current;
    const idPorActor = handleIdByActor.current, tipoPorActor = handleKindByActor.current;
    const container = containerRef.current;
    if (!container) return;
    escenaLista.current = false;
    camaraEncuadrada.current = false;

    const fsrw = vtkFullScreenRenderWindow.newInstance({
      container,
      containerStyle: { width: "100%", height: "100%", position: "absolute", inset: "0" },
      background: [0, 0, 0],
    });
    const renderer = fsrw.getRenderer();
    const renderWindow = fsrw.getRenderWindow();
    // Hasta que la escena carga y encuadra, su cámara es la de vtk por defecto
    // (a 1 mm del origen): no es una vista que conservar.
    let encuadrada = false;

    // Capa del punto compartido. Un segundo renderer en la capa 1 conserva el
    // color de la escena (setLayer(1) ya lo pide) pero NO su profundidad: lo
    // que dibuja queda encima de la malla aunque el punto esté dentro del vaso.
    // No es interactivo, así que el interactor, la rotación y la selección de
    // puntos siguen yendo al renderer principal; y su actor no está en este,
    // así que no cuenta para ENCUADRAR ni para la escala de los marcadores.
    // Cámara: una propia que copia la principal en cada cambio (como el
    // recuadro del maniquí) en vez de compartir la misma. Compartida, el
    // recorte cercano/lejano lo fijaría solo la malla, y un punto fuera de
    // sus límites en profundidad (hueso, otra rama) quedaría recortado. Con
    // cámara propia la capa ajusta su recorte al punto sin tocar la escena.
    if (renderWindow.getNumberOfLayers() < 2) renderWindow.setNumberOfLayers(2);
    const overlay = vtkRenderer.newInstance();
    overlay.setLayer(1);
    overlay.setPreserveColorBuffer(true);
    overlay.setPreserveDepthBuffer(false);
    overlay.setInteractive(false);
    renderWindow.addRenderer(overlay);
    const focusSphere = vtkSphereSource.newInstance({ radius: 0.6, thetaResolution: 16, phiResolution: 16 });
    const focusMapper = vtkMapper.newInstance();
    focusMapper.setInputConnection(focusSphere.getOutputPort());
    const focusActor = vtkActor.newInstance();
    focusActor.setMapper(focusMapper);
    // Sin luz: un punto de color plano se lee como punto, no como otra bola.
    focusActor.getProperty().setLighting(false);
    focusActor.setPickable(false);
    focusActor.setVisibility(false);
    overlay.addActor(focusActor);
    const syncOverlay = () => {
      const src = renderer.getActiveCamera(), dst = overlay.getActiveCamera();
      dst.setPosition(...(src.getPosition() as Vector3));
      dst.setFocalPoint(...(src.getFocalPoint() as Vector3));
      dst.setViewUp(...(src.getViewUp() as Vector3));
      dst.setViewAngle(src.getViewAngle());
      dst.setParallelProjection(src.getParallelProjection());
      dst.setParallelScale(src.getParallelScale());
      // La vista por el tubo pone el ángulo en horizontal en una celda alta.
      dst.setUseHorizontalViewAngle(src.getUseHorizontalViewAngle());
      // El recorte se ajusta a lo que la capa dibuja: el punto y las asas. Las
      // asas no cuentan para los límites (setUseBounds(false)), así que entran
      // aquí a mano; si no, un asa lejos del punto en profundidad quedaría
      // recortada, y tampoco se podría pinchar (el rayo del picker va del
      // plano cercano al lejano). Sin nada visible el recorte queda como esté.
      let b: Bounds | null = focusActor.getVisibility() ? [...focusActor.getBounds()] as Bounds : null;
      for (const hb of [handleBounds.current, markerEncimaBounds.current]) {
        if (!hb) continue;
        b = b
          ? [Math.min(b[0], hb[0]), Math.max(b[1], hb[1]), Math.min(b[2], hb[2]), Math.max(b[3], hb[3]), Math.min(b[4], hb[4]), Math.max(b[5], hb[5])]
          : [...hb] as Bounds;
      }
      if (b) overlay.resetCameraClippingRange(b);
    };
    const overlaySub = renderer.getActiveCamera().onModified(syncOverlay);
    syncOverlay();
    const labelSub = renderer.getActiveCamera().onModified(placeLabels);

    handles.current = {
      fsrw, renderer, renderWindow, actors: [], actorByUrl: new Map(),
      overlay, focusActor, focusSphere, syncOverlay,
    };
    const propios = handles.current;
    // La rejilla del visor mueve la escena entre la principal y una celda
    // lateral sin remontarla, así que el lienzo tiene que seguir a su celda
    // (y no tocarse con el recuadro a 0: ver followContainer).
    // vtk.js da al lienzo el recuadro por la densidad de la pantalla; con un
    // ancho mínimo se agranda el búfer después (el CSS sigue al 100 %).
    const ajustarPixeles = () => {
      const r = container.getBoundingClientRect();
      if (!anchoMinimoRef.current || r.width < 1 || r.height < 1) return;
      const px = pixelesDelLienzo(r.width, r.height, window.devicePixelRatio || 1, anchoMinimoRef.current);
      fsrw.getApiSpecificRenderWindow().setSize(px.w, px.h);
    };
    redimensionar.current = () => { fsrw.resize(); ajustarPixeles(); renderWindow.render(); };
    ajustarPixeles();
    const conMinimo = { resize: () => { fsrw.resize(); ajustarPixeles(); }, getRenderWindow: () => fsrw.getRenderWindow() };
    const stopFollowing = followContainer(container, conMinimo, (r) => {
      // Dentro de la vista por el tubo el lado del ángulo se eligió con la
      // proporción de la celda al entrar: si cambia (se abre un panel, otra
      // distribución), el círculo interior dejaría de medir el lado menor, que
      // es lo que sigue dibujando la máscara. El recorte no se toca.
      if (tuboRef.current) renderer.getActiveCamera().setUseHorizontalViewAngle(anguloEnHorizontal(r));
    });
    // El navegador puede quitarle el contexto WebGL al lienzo (demasiados
    // abiertos, memoria de la GPU) y devolvérselo luego. Al recuperarlo,
    // vtk.js solo libera sus recursos (OpenGL/RenderWindow.restoreContext,
    // que escucha antes que esto) y no dibuja: la escena seguía entera pero
    // el lienzo quedaba en negro, cubo incluido, hasta el siguiente render.
    const lienzo: HTMLCanvasElement | null = fsrw.getApiSpecificRenderWindow()?.getCanvas?.() ?? null;
    const alRecuperarContexto = () => renderWindow.render();
    lienzo?.addEventListener("webglcontextrestored", alRecuperarContexto);

    // Dos luces que siguen la cámara: una principal y un relleno opuesto al 35 %.
    // Con la única luz de cabeza de vtk.js el lado en sombra del vaso era negro y
    // las bifurcaciones no se leían. Van en este efecto, que estrena renderer en
    // cada reconstrucción: así nunca se acumulan luces de una escena anterior.
    renderer.removeAllLights();
    // El tipo va por su método: los .d.ts declaran `lightType` como un enum que
    // en tiempo de ejecución no existe (vtk.js usa la cadena).
    const keyLight = vtkLight.newInstance({ intensity: 1.0, position: [1, 1, 1] as Vector3 });
    const fillLight = vtkLight.newInstance({ intensity: 0.35, position: [-1, -0.5, -1] as Vector3 });
    keyLight.setLightTypeToCameraLight(); fillLight.setLightTypeToCameraLight();
    renderer.addLight(keyLight); renderer.addLight(fillLight);
    // Translucidez: vtk.js no hace depth peeling. `setUseDepthPeeling` y sus
    // dos compañeros solo existen como propiedades del renderer y ningún pase
    // los lee (comprobado en vtk.js 36.2: Rendering/Core/Renderer.js). El orden
    // lo resuelve `OrderIndependentTranslucentPass`, que ForwardPass solo
    // ejecuta cuando hay algún actor translúcido, así que no hay nada que
    // encender ni que pagar en las escenas opacas.

    const inset = createOrientationInset(renderWindow, renderer, orientationRef.current);
    insetRef.current = inset;
    const reportCamera = () => {
      const cam = renderer.getActiveCamera();
      onCameraChangeRef.current?.(cam.getDirectionOfProjection() as Vec3, cam.getViewUp() as Vec3);
    };
    const camSub = renderer.getActiveCamera().onModified(reportCamera);
    reportCamera();

    let cancelled = false;

    // Surface point picking — set up immediately so it survives async loads.
    const picker = vtkCellPicker.newInstance();
    picker.setTolerance(0.001);
    const interactor = fsrw.getInteractor();
    const pickSub = interactor.onLeftButtonPress((callData) => {
      if (!pickModeRef.current || !onPickRef.current) return;
      if (callData.pokedRenderer !== renderer) return;
      const pos = callData.position;
      // vtk.js lanza al cruzar una malla con polígonos y tiras a la vez (el
      // servidor ya no las manda así). Si vuelve a pasar con otra, el clic no
      // puede morir callado: se dice como un clic fuera de la malla.
      try {
        picker.pick([pos.x, pos.y, 0], renderer);
      } catch (err) {
        console.warn("Selección de punto fallida", err);
        onPickMissRef.current?.();
        return;
      }
      const hits = picker.getPickedPositions();
      if (hits && hits.length > 0) {
        const [x, y, z] = hits[0];
        onPickRef.current([x, y, z]);
      } else {
        // Clicked empty space: without feedback the tool looks broken ("I click
        // and nothing happens"), so tell the caller the pick missed the surface.
        onPickMissRef.current?.();
      }
    });

    // Expose a viewport-capture function (PNG data URL) for the PDF report.
    // La misma que usan los demás visores, que además sabe copiarse para
    // grabar (`grab`). Lee `handles.current` en cada llamada: la escena se
    // rehace sin volver a registrar la captura.
    const capture = captureRenderWindow(
      () => (handles.current?.fsrw as unknown as CapturableWindow) ?? null,
      () => handles.current?.renderWindow.render(),
    );

    // ── Movimientos de cámara: colocar y rematar, de golpe o volando ── #
    type Cam = ReturnType<Handles["renderer"]["getActiveCamera"]>;
    const leer = (cam: Cam): CameraState => ({
      position: [...cam.getPosition()] as Vec3,
      focalPoint: [...cam.getFocalPoint()] as Vec3,
      viewUp: [...cam.getViewUp()] as Vec3,
      viewAngle: cam.getViewAngle(),
      parallelScale: cam.getParallelScale(),
    });
    const escribir = (cam: Cam, st: CameraState) => {
      cam.setPosition(...st.position);
      cam.setFocalPoint(...st.focalPoint);
      cam.setViewUp(...st.viewUp);
      cam.setViewAngle(st.viewAngle);
      cam.setParallelScale(st.parallelScale);
    };
    const rematarComun = (h: Handles) => {
      h.renderer.resetCameraClippingRange();
      h.renderer.updateLightsGeometryToFollowCamera();
      h.renderWindow.render();
    };
    /** Remate de la vista de abordaje: lo que hay entre la cámara y la zona de
     *  radio `r` alrededor de `focal` no se pinta. Con el clip colocado, la
     *  cámara caía dentro de la malla del clip o del aplicador y la celda salía
     *  verde de borde a borde (auditoría F3). Girar o desplazar vuelve a
     *  calcular el recorte normal. */
    const recortarDelante = (h: Handles, focal: Vec3, r: number) => {
      const cam = h.renderer.getActiveCamera();
      h.renderer.resetCameraClippingRange();
      const pos = cam.getPosition();
      const dist = Math.hypot(pos[0] - focal[0], pos[1] - focal[1], pos[2] - focal[2]);
      const [, lejos] = cam.getClippingRange();
      if (dist > r) cam.setClippingRange(Math.max(0.1, dist - r), Math.max(lejos, dist + r));
      h.renderer.updateLightsGeometryToFollowCamera();
      h.renderWindow.render();
    };
    /** Como `rematarComun`, sin tocar el recorte que dejó `colocar`. */
    const rematarEnZona = (h: Handles) => {
      h.renderer.updateLightsGeometryToFollowCamera();
      h.renderWindow.render();
    };
    const pararVuelo = () => {
      const v = vueloRef.current;
      if (v) { cancelAnimationFrame(v.raf); vueloRef.current = null; }
    };
    // ── Vista por el tubo (puerto tubular) ── #
    /** Remate de la vista por el tubo: el recorte automático da el plano lejano
     *  y el cercano se pone DESPUÉS, a la profundidad pedida. vtk.js no recalcula
     *  el recorte al pintar; lo hacen el remate común, el interactor al girar o
     *  acercar y el ensanche de «Cortes 3D», y los tres se apartan mientras dura
     *  la vista (ver `mover`, `quietoEnTubo` y el efecto de los cortes). */
    const rematarTubo = (h: Handles) => {
      const t = tuboRef.current;
      if (!t) { rematarComun(h); return; }
      const cam = h.renderer.getActiveCamera();
      h.renderer.resetCameraClippingRange();
      const [, lejos] = cam.getClippingRange();
      cam.setClippingRange(t.vista.cercaMm, Math.max(lejos, t.vista.cercaMm + 1));
      h.renderer.updateLightsGeometryToFollowCamera();
      h.renderWindow.render();
    };
    /** Otro movimiento se lleva la cámara: la vista por el tubo termina aquí, sin
     *  volar a la de antes (ya va a otro sitio), y avisa a quien la pidió. El
     *  ángulo de visión sí vuelve: un encuadre con los 60° del tubo se quedaría
     *  en gran angular. */
    const soltarTubo = (cam: Cam) => {
      const t = tuboRef.current;
      if (!t) return;
      tuboRef.current = null;
      cam.setViewAngle(t.antes.viewAngle);
      cam.setUseHorizontalViewAngle(false);
      t.alSalir?.();
    };
    /** `colocar` deja la cámara en su sitio final sin pintar; `rematar` ajusta
     *  recorte y luces y pinta. Con `volar`, la cámara recorre el camino desde
     *  donde estaba (cameraFlight) y remata al llegar. Un vuelo nuevo, tocar el
     *  visor o rehacer la escena paran el anterior allí donde iba. `deTubo`: el
     *  movimiento es de la propia vista por el tubo; cualquier otro la termina. */
    const mover = (colocar: (cam: Cam, h: Handles) => void, rematar: (h: Handles) => void, move?: CameraMove, deTubo = false) => {
      pararVuelo();
      const h = handles.current; if (!h) return;
      const cam = h.renderer.getActiveCamera();
      const desde = leer(cam);
      // Después de leer `desde`: así el vuelo de salida también lleva el ángulo de 60° al de antes.
      if (!deTubo) soltarTubo(cam);
      colocar(cam, h);
      const hasta = leer(cam);
      const ms = move?.volar && !movimientoReducido() ? (move.ms ?? flightDurationMs(desde, hasta)) : 0;
      if (ms === 0) { rematar(h); return; }
      escribir(cam, desde);
      let t0: number | null = null;
      const paso = (ahora: number) => {
        if (handles.current !== h) { vueloRef.current = null; return; }
        if (t0 === null) t0 = ahora;
        const k = Math.min(1, (ahora - t0) / ms);
        if (k >= 1) {
          vueloRef.current = null;
          escribir(cam, hasta);
          rematar(h);
          return;
        }
        escribir(cam, interpolateCamera(desde, hasta, curvaVuelo(k)));
        rematarComun(h);
        vueloRef.current = { raf: requestAnimationFrame(paso), hasta };
      };
      vueloRef.current = { raf: requestAnimationFrame(paso), hasta };
    };
    // Tocar el visor (girar, desplazar, rueda) para el vuelo donde va: la
    // cámara es del profesional en cuanto la toca. Dentro del vaso no: allí
    // arrastrar gira la mirada y la rueda avanza (ver «mandos del recorrido»).
    const pararRecorrido = (motivo?: "corte") => {
      const r = recorridoRef.current;
      if (!r) return;
      if (r.raf !== null) cancelAnimationFrame(r.raf);
      recorridoRef.current = null;
      if (motivo) r.r.alParar?.(motivo);
    };
    const pararGiro = (avisar: boolean) => {
      const g = giroRef.current;
      if (!g) return;
      cancelAnimationFrame(g.raf);
      giroRef.current = null;
      if (avisar) g.alParar?.();
    };
    const pararPorToque = () => {
      if (recorridoRef.current) return;   // dentro del vaso, tocar es mirar
      if (tuboRef.current) return;        // por el tubo, tocar no hace nada: parar el vuelo de entrada dejaría la cámara a medio camino
      pararVuelo(); entradaViva.current?.fin(); barridoVivo.current?.fin(); pararGiro(true);
    };
    // Por el tubo la cámara va sobre el eje y la lleva el deslizador de
    // profundidad. Girar, desplazar o acercar con el ratón la sacarían del tubo,
    // y el interactor de vtk.js recalcula el recorte al terminar cada gesto: el
    // plano cercano se perdería. Se cortan antes de que le lleguen. Con ellos se
    // va también el clic de un marcado sobre la malla: por eso el store no deja
    // que convivan (armar uno saca de la vista; ver `setPickMode` en planning).
    const quietoEnTubo = (e: Event) => {
      if (!tuboRef.current) return;
      e.stopPropagation();
      if (e.cancelable) e.preventDefault();
    };
    // ── Mandos del recorrido con el puntero ──
    // Arrastrar gira la mirada sin parar el recorrido ni salir de la línea; la
    // rueda adelanta o retrasa la cámara; doble clic vuelve a mirar al frente.
    // Se cortan antes de que lleguen al interactor de vtk, que orbitaría la
    // cámara alrededor del foco y la sacaría del vaso.
    let arrastre: { x: number; y: number; id: number } | null = null;
    const soltarMirada = () => {
      arrastre = null;
      window.removeEventListener("pointermove", moverMirada, true);
      window.removeEventListener("pointerup", soltarMirada, true);
      window.removeEventListener("pointercancel", soltarMirada, true);
    };
    const moverMirada = (e: PointerEvent) => {
      if (!arrastre || e.pointerId !== arrastre.id) return;
      const p = recorridoRef.current;
      if (!p) { soltarMirada(); return; }
      e.stopPropagation();
      p.mirada = girarMirada(p.mirada, e.clientX - arrastre.x, e.clientY - arrastre.y);
      arrastre.x = e.clientX; arrastre.y = e.clientY;
      p.sucio = true;
    };
    const bajarEnRecorrido = (e: PointerEvent) => {
      if (!recorridoRef.current) return;
      e.stopPropagation();
      e.preventDefault();
      if (e.pointerType === "mouse" && e.button !== 0) return;   // ni desplazar ni acercar
      soltarMirada();
      arrastre = { x: e.clientX, y: e.clientY, id: e.pointerId };
      window.addEventListener("pointermove", moverMirada, true);
      window.addEventListener("pointerup", soltarMirada, true);
      window.addEventListener("pointercancel", soltarMirada, true);
    };
    const ruedaEnRecorrido = (e: WheelEvent) => {
      const p = recorridoRef.current;
      if (!p) return;
      e.stopPropagation();
      e.preventDefault();
      const mm = (-e.deltaY / 100) * MM_POR_RUEDA;
      p.modo = "quieto"; p.giroMs = null; p.esperaMs = 0; p.v = 0;
      p.s = Math.min(p.L, Math.max(0, p.s + mm));
      p.sucio = true;
    };
    const dobleClicEnRecorrido = (e: MouseEvent) => {
      const p = recorridoRef.current;
      if (!p) return;
      e.stopPropagation();
      p.mirada = MIRADA_AL_FRENTE; p.sucio = true;
    };
    /** Para recorrer el vaso por dentro: la línea central (que va por el eje)
     *  y el punto compartido (que se pinta encima de todo) se apagan, y la pared
     *  se pinta opaca. Una sola vez por recorrido; `salirRecorrido` lo deshace
     *  con la opacidad que la capa pida entonces, no con la de antes. */
    const prepararCapasRecorrido = (h: Handles, ocultar: string[], opacas: string[], marcar: string[]) => {
      if (capasRecorrido.current) return;
      const deshacer: (() => void)[] = [];
      const capaDe = (url: string) => layersRef.current.find((l) => l.url === url);
      const actorDe = (url: string) => { const id = capaDe(url)?.id; return (id ? namedActors.current.get(id) : undefined) ?? h.actorByUrl.get(url); };
      const apagar = (a: vtkActor | undefined) => {
        if (!a || !a.getVisibility()) return;
        a.setVisibility(false);
        deshacer.push(() => a.setVisibility(true));
      };
      for (const url of ocultar) {
        apagar(actorDe(url));
        apagar(outlineActors.current.get(capaDe(url)?.id ?? url));
      }
      const paredes: { a: vtkActor; mapper: vtkMapper; original: vtkPolyData; trabajo: vtkPolyData }[] = [];
      for (const url of opacas) {
        const a = actorDe(url); if (!a) continue;
        a.getProperty().setOpacity(1);
        deshacer.push(() => a.getProperty().setOpacity(capaDe(url)?.opacity ?? 1));
        // Sin normales por vértice cada triángulo se sombrea plano: desde fuera
        // no se nota, pero a un milímetro de la pared el vaso parece una cueva
        // de facetas. Se calculan para el recorrido y se devuelve la malla tal cual.
        const mapper = a.getMapper() as vtkMapper | null;
        const poly = mapper?.getInputData() as vtkPolyData | undefined;
        if (!mapper || !poly) continue;
        let trabajo = poly;
        if (!poly.getPointData().getNormals()) {
          const normales = vtkPolyDataNormals.newInstance({ computePointNormals: true, computeCellNormals: false });
          normales.setInputData(poly);
          trabajo = normales.getOutputData();
          mapper.setInputData(trabajo);
        }
        deshacer.push(() => { if (mapper.getInputData() !== poly) mapper.setInputData(poly); });
        paredes.push({ a, mapper, original: poly, trabajo });
      }
      // La zona del candidato y el saco salen de la misma superficie que el vaso,
      // pero de otra malla (en TC, la copia diezmada): a un milímetro de la pared
      // las dos se cruzan y el saco se veía a parches grises (Zenodo 002, 12-11).
      // Así que se pintan SOBRE la pared: los puntos del vaso a menos de
      // MARCA_MM de su malla toman su color, y la malla aparte se oculta.
      const marcas = marcar.map((u) => actorDe(u)).filter((a): a is vtkActor => !!a && a.getVisibility());
      if (marcas.length > 0) for (const p of paredes) pintarPared(p, marcas, deshacer);
      for (const m of marcas) apagar(m);
      for (const url of marcar) apagar(outlineActors.current.get(capaDe(url)?.id ?? url));
      // El saco y las demás marcas salen de la misma superficie que el vaso:
      // con la pared opaca y la cámara a un milímetro, las dos mallas se pisan a
      // parches. Durante el recorrido las marcas se adelantan en profundidad.
      type ConDesfase = vtkMapper & {
        getResolveCoincidentTopology(): number; setResolveCoincidentTopology(v: number): void;
        getRelativeCoincidentTopologyPolygonOffsetParameters(): { factor: number; offset: number };
        setRelativeCoincidentTopologyPolygonOffsetParameters(factor: number, offset: number): void;
      };
      const deLaPared = new Set(opacas.map((u) => actorDe(u)?.getMapper()).filter(Boolean));
      for (const a of h.actors) {
        const m = a.getMapper() as ConDesfase | null;
        if (!m || deLaPared.has(m) || typeof m.setRelativeCoincidentTopologyPolygonOffsetParameters !== "function") continue;
        const modo = m.getResolveCoincidentTopology(), antes = { ...m.getRelativeCoincidentTopologyPolygonOffsetParameters() };
        m.setResolveCoincidentTopology(1);   // Resolve.PolygonOffset
        m.setRelativeCoincidentTopologyPolygonOffsetParameters(-2, -8);
        deshacer.push(() => { m.setResolveCoincidentTopology(modo); m.setRelativeCoincidentTopologyPolygonOffsetParameters(antes.factor, antes.offset); });
      }
      // En TC la zona del candidato sale de la copia diezmada de la malla y la
      // pared, de la malla completa: se cruzan unas décimas de milímetro y desde
      // dentro el saco se veía a parches grises (Zenodo 002, 12-11). Encogida un
      // 7 % hacia su centro queda delante de la pared vista desde dentro; desde
      // fuera no se ve porque solo dura el recorrido.
      apagar(h.focusActor);
      capasRecorrido.current = () => deshacer.forEach((f) => f());
    };
    container.addEventListener("pointerdown", pararPorToque, { capture: true });
    container.addEventListener("wheel", pararPorToque, { capture: true, passive: true });
    container.addEventListener("pointerdown", bajarEnRecorrido, { capture: true });
    container.addEventListener("wheel", ruedaEnRecorrido, { capture: true, passive: false });
    container.addEventListener("pointerdown", quietoEnTubo, { capture: true });
    container.addEventListener("wheel", quietoEnTubo, { capture: true, passive: false });
    container.addEventListener("dblclick", dobleClicEnRecorrido, { capture: true });

    // Standard viewpoints. resetCamera() preserves the view direction and up
    // vector, so pointing the camera and refitting is all it takes. Without this
    // the only way back from a lost orientation was to change step and return.
    const setView = (view: CameraView, move?: CameraMove) => {
      const h0 = handles.current; if (!h0) return;
      // Segundo clic en la misma vista: la cara contraria (spec §5). Si la
      // cámara aún vuela, cuenta la vista a la que va, no la de en medio.
      const enVuelo = vueloRef.current?.hasta;
      const mira: Vec3 = enVuelo
        ? [enVuelo.focalPoint[0] - enVuelo.position[0], enVuelo.focalPoint[1] - enVuelo.position[1], enVuelo.focalPoint[2] - enVuelo.position[2]]
        : (h0.renderer.getActiveCamera().getDirectionOfProjection() as Vec3);
      mover((cam, h) => {
        if (view !== "fit") {
          const target = resolveView(view, mira, orientationRef.current);
          // La cámara se pone del lado contrario a donde mira.
          const { direction: dop, viewUp: up } = standardViewInVolume(target, orientationRef.current);
          const dir: Vec3 = [-dop[0], -dop[1], -dop[2]];
          cam.setFocalPoint(0, 0, 0);
          cam.setPosition(dir[0], dir[1], dir[2]);
          cam.setViewUp(up[0], up[1], up[2]);
        }
        // La piel y el hueso (capas de entorno) no dictan el encuadre: ENCUADRAR
        // sigue encuadrando los vasos, no la cabeza entera. Se apartan solo
        // mientras se encuadra; el remate recalcula el recorte con ellas dentro.
        const encuadran = new Set(latestLayers.current.filter((l) => l.encuadra && l.id).map((l) => l.id as string));
        const entorno = [...entornoActors.current].filter(([id]) => !encuadran.has(id)).map(([, a]) => a);
        for (const a of entorno) a.setUseBounds(false);
        h.renderer.resetCamera();
        for (const a of entorno) a.setUseBounds(true);
      }, rematarComun, move);
    };
    // Centrar en un punto (vistas sincronizadas): el foco se desplaza y la
    // cámara con él, así que ni el zoom ni la orientación cambian.
    const controller: CameraController = {
      setView,
      focus: (p: Vec3, move?: CameraMove) => {
        // «Centrar en la lesión» y ABORDAJE vuelan y además mueven el punto
        // compartido al mismo sitio, que llega aquí un render después: si el
        // vuelo ya va a ese foco no hay nada que hacer, y pararlo dejaría la
        // cámara sin acercarse.
        const va = vueloRef.current?.hasta.focalPoint;
        if (va && Math.hypot(va[0] - p[0], va[1] - p[1], va[2] - p[2]) < 1e-3) return;
        // Por el tubo la cámara no sigue al foco: un clic en un corte para
        // orientarse la sacaría del eje. Es una sincronía, no una vista pedida.
        if (tuboRef.current) return;
        // La escena aún carga: su cámara es la de vtk por defecto, a 1 mm de su
        // foco, y el vuelo seguía después de encuadrar y la dejaba pegada al
        // punto, dentro del saco (de Dispositivos a Detección, 10-12). Al
        // terminar de cargar, quien sigue al foco lo vuelve a pedir.
        if (!camaraEncuadrada.current) return;
        mover((cam) => {
          const f = cam.getFocalPoint(), pos = cam.getPosition();
          cam.setFocalPoint(p[0], p[1], p[2]);
          cam.setPosition(pos[0] + (p[0] - f[0]), pos[1] + (p[1] - f[1]), pos[2] + (p[2] - f[2]));
        }, (h) => {
          h.renderer.resetCameraClippingRange();
          h.renderWindow.render();
        }, move);
      },
      // «Centrar en la lesión»: además encuadra un cubo de 2·r alrededor.
      // resetCamera(bounds) ajusta también los planos de recorte al cubo: al
      // alejarse o girar, el resto del árbol quedaba cortado. El remate los
      // recalcula con lo que de verdad hay en escena. Para una foto
      // (`soloZona`) se dejan en el cubo a propósito: con la cámara dentro
      // del árbol, los vasos que se cruzan por delante tapaban el saco.
      frame: (p: Vec3, r: number, move?: EncuadreLesion) => {
        mover((_cam, h) => {
          h.renderer.resetCamera([p[0] - r, p[0] + r, p[1] - r, p[1] + r, p[2] - r, p[2] + r]);
        }, move?.soloZona ? rematarEnZona : rematarComun, move);
      },
      // Durante un vuelo, la cámara «tal como está» es a donde llega: quien la
      // guarda para devolverla (la foto del informe) quiere la vista pedida.
      getState: () => {
        const h = handles.current; if (!h || !camaraEncuadrada.current) return null;
        return tuboRef.current?.antes ?? vueloRef.current?.hasta ?? leer(h.renderer.getActiveCamera());
      },
      setState: (st: CameraState, move?: CameraMove) => {
        if (handles.current && !camaraEncuadrada.current) {
          // La escena aún carga: la cámara pedida es la que tomará al terminar
          // (como la heredada de la vista por el tubo). Puesta ahora, la pisaría
          // el encuadre de la carga.
          savedCamera.current = { position: [...st.position], focalPoint: [...st.focalPoint], viewUp: [...st.viewUp], parallelScale: st.parallelScale };
          heredaCamara.current = true;
          return;
        }
        const r = st.cercaMm;
        mover((cam) => escribir(cam, st), r ? (h) => recortarDelante(h, st.focalPoint, r) : rematarComun, move);
      },
      // Vista de abordaje: desde fuera, por el corredor, hacia la diana.
      lookAlong: (dir: Vec3, focal: Vec3, r: number, move?: CameraMove) => {
        mover((cam, h) => {
          const up = lookAlongUp(dir, orientationRef.current);
          cam.setFocalPoint(focal[0], focal[1], focal[2]);
          cam.setPosition(focal[0] - dir[0], focal[1] - dir[1], focal[2] - dir[2]);
          cam.setViewUp(up[0], up[1], up[2]);
          // resetCamera(bounds) conserva dirección y arriba: solo aleja la cámara hasta encuadrar el cubo.
          h.renderer.resetCamera([focal[0] - r, focal[0] + r, focal[1] - r, focal[1] + r, focal[2] - r, focal[2] + r]);
        }, (h) => recortarDelante(h, focal, r), move);
      },
      // ── Recorrido por dentro del vaso ── #
      // Un solo bucle mientras dura: avance o rebobinado solos, las teclas
      // (mandan sobre lo automático y lo paran), la mirada arrastrada y la
      // vuelta de 360° al llegar se suman en cada fotograma. Sigue vivo en
      // pausa y al final para que teclas y mirada respondan siempre (17-11).
      recorrer: (r: RecorridoVaso) => {
        pararRecorrido();
        pararVuelo();
        const h = handles.current; if (!h) return;
        const cam = h.renderer.getActiveCamera();
        // Solo al entrar: un salto dentro del mismo recorrido vuelve a llamar aquí.
        // (Desde la vista por el tubo, la de antes de entrar en ella: `mover` la termina más abajo.)
        if (!capasRecorrido.current) camaraAntesRecorrido.current = tuboRef.current?.antes ?? leer(cam);
        prepararCapasRecorrido(h, r.ocultar ?? [], r.opacas ?? [], r.marcar ?? []);
        // Dentro del vaso la pared está a un milímetro: el recorte automático
        // dejaría el plano cercano por delante de ella y se vería a través.
        const b = h.renderer.computeVisiblePropBounds();
        const lejos = Math.max(100, 2 * Math.hypot(b[1] - b[0], b[3] - b[2], b[5] - b[4]));
        const L = finDeLinea(r.track);
        const colocar = (q: WalkPose) => {
          cam.setPosition(...q.position);
          cam.setFocalPoint(...q.focalPoint);
          cam.setViewUp(...q.viewUp);
          cam.setViewAngle(ANGULO_ENDOSCOPIO);
        };
        const pintar = () => {
          cam.setClippingRange(0.1, lejos);
          h.renderer.updateLightsGeometryToFollowCamera();
          h.renderWindow.render();
        };
        const p: PaseoVivo = {
          raf: null, r, L, s: Math.min(Math.max(0, r.desdeMm), L), v: 0, modo: "avance",
          teclas: SIN_TECLAS, mirada: MIRADA_AL_FRENTE, giroMs: null, esperaMs: 0,
          up: [...cam.getViewUp()] as Vec3, sucio: true, estado: null,
        };
        recorridoRef.current = p;
        const arrancar = () => {
          if (recorridoRef.current !== p) return;
          let previo: number | null = null;
          const paso = (ahora: number) => {
            if (handles.current !== h || recorridoRef.current !== p) return;
            const dt = previo === null ? 0 : Math.min(0.1, (ahora - previo) / 1000);
            previo = ahora;
            const t = p.teclas;
            const manual = t.adelante !== t.atras;
            // Una tecla de avance para lo automático (y la vuelta final): a partir
            // de ahí manda el profesional hasta que pulse «Seguir».
            if (manual && (p.modo !== "quieto" || p.giroMs !== null)) { p.modo = "quieto"; p.giroMs = null; p.esperaMs = 0; }
            let objetivo = velocidadObjetivo(p.modo, t);
            if (p.esperaMs > 0) { p.esperaMs -= dt * 1000; if (!manual) objetivo = 0; }
            const antes = p.s;
            const st = pasoPaseo(p.s, p.v, dt, objetivo, p.L, manual ? ARRANQUE_TECLAS_S : undefined);
            p.s = st.s; p.v = st.v;
            if (p.modo === "avance" && p.s >= p.L) { p.modo = "quieto"; p.giroMs = movimientoReducido() ? null : 0; }
            if (p.modo === "rebobinado" && p.s <= 0) { p.modo = "avance"; p.esperaMs = PAUSA_REBOBINADO_MS; }
            let giro = 0;
            if (p.giroMs !== null) {
              p.giroMs += dt * 1000;
              if (p.giroMs >= GIRO_MS) p.giroMs = null; else giro = giroFinal(p.giroMs);
              p.sucio = true;
            }
            if (p.s !== antes) p.sucio = true;
            if (p.sucio) {
              const pose = walkPose(r.track, p.s, p.up);
              p.up = pose.viewUp;
              colocar(poseConMirada(pose, { guinada: p.mirada.guinada + giro, cabeceo: p.mirada.cabeceo }));
              pintar();
              r.alAvanzar?.(p.s);
              p.sucio = false;
            }
            const estado: EstadoRecorrido = p.modo !== "quieto" || p.giroMs !== null ? "andando" : p.s >= p.L - 1e-6 ? "fin" : "pausa";
            if (estado !== p.estado) { p.estado = estado; r.alEstado?.(estado); }
            p.raf = requestAnimationFrame(paso);
          };
          p.raf = requestAnimationFrame(paso);
        };
        const inicio = walkPose(r.track, p.s, p.up);
        p.up = inicio.viewUp;
        mover(() => colocar(inicio), () => { pintar(); arrancar(); },
          { volar: true, ms: r.llegada === "zambullida" ? ZAMBULLIDA_MS : undefined });
      },
      pausarRecorrido: () => {
        const p = recorridoRef.current; if (!p) return;
        p.modo = "quieto"; p.giroMs = null; p.esperaMs = 0;
      },
      seguirRecorrido: () => {
        const p = recorridoRef.current; if (!p) return;
        p.giroMs = null;
        // Desde el final, rebobina por dentro del vaso mirando hacia delante
        // (un vídeo hacia atrás) y vuelve a avanzar.
        if (p.s >= p.L - 1e-6) { p.modo = "rebobinado"; p.mirada = MIRADA_AL_FRENTE; } else p.modo = "avance";
        p.sucio = true;
      },
      teclasRecorrido: (t: Teclas) => {
        const p = recorridoRef.current; if (!p) return;
        const antes = p.teclas;
        p.teclas = t;
        // Cada pulsación nueva mueve al menos lo que un clic de rueda: con solo
        // la velocidad, un toque corto apenas desplazaba la cámara (22-11).
        // Mantenerla pulsada sigue avanzando a velocidad de crucero.
        const sentido = t.adelante && !antes.adelante ? 1 : t.atras && !antes.atras ? -1 : 0;
        if (sentido !== 0 && t.adelante !== t.atras) {
          p.modo = "quieto"; p.giroMs = null; p.esperaMs = 0;
          p.s = Math.min(p.L, Math.max(0, p.s + sentido * MM_POR_RUEDA * (t.rapido ? RAPIDO_X : 1)));
          p.sucio = true;
        }
      },
      mirarAlFrente: () => {
        const p = recorridoRef.current; if (!p) return;
        p.mirada = MIRADA_AL_FRENTE; p.sucio = true;
      },
      irARecorrido: (mm: number) => {
        const p = recorridoRef.current; if (!p || !Number.isFinite(mm)) return;
        p.s = Math.min(Math.max(0, mm), p.L); p.v = 0;
        p.modo = "quieto"; p.giroMs = null; p.esperaMs = 0; p.sucio = true;
      },
      girar: (gradosPorSegundo: number | null, alParar?: () => void) => {
        pararGiro(false);
        if (gradosPorSegundo === null || movimientoReducido()) return;
        const h = handles.current; if (!h) return;
        const este = { raf: 0, alParar };
        let previo: number | null = null;
        const paso = (ahora: number) => {
          if (handles.current !== h || giroRef.current !== este) return;
          // Como mucho GIRO_FPS pintadas por segundo: el giro es lento y no se
          // nota, y pintar a 60 fps durante una espera de minutos le quitaba
          // CPU a la propia segmentación en un equipo sin GPU (12-11, Zenodo
          // 002: 25 min en vez de ~4). Tope de 100 ms: un tirón no da medio giro.
          if (previo !== null && ahora - previo < 1000 / GIRO_FPS) { este.raf = requestAnimationFrame(paso); return; }
          const dt = previo === null ? 0 : Math.min(100, ahora - previo);
          previo = ahora;
          // Un vuelo, el recorrido o la vista por el tubo mandan sobre la cámara: el giro espera.
          if (dt > 0 && !vueloRef.current && !recorridoRef.current && !tuboRef.current) {
            const cam = h.renderer.getActiveCamera();
            cam.azimuth((gradosPorSegundo * dt) / 1000);
            cam.orthogonalizeViewUp();
            rematarComun(h);
          }
          este.raf = requestAnimationFrame(paso);
        };
        giroRef.current = este;
        este.raf = requestAnimationFrame(paso);
      },
      salirRecorrido: (volverA: CameraState | null) => {
        pararRecorrido();
        camaraAntesRecorrido.current = null;
        const h = handles.current;
        capasRecorrido.current?.();
        capasRecorrido.current = null;
        if (!h) return;
        if (volverA) mover((cam) => escribir(cam, volverA), rematarComun, { volar: true, ms: ZAMBULLIDA_MS });
        else rematarComun(h);
      },
      porElTubo: (v: CamaraTubo | null, alSalir?: () => void) => {
        // El controlador de una escena ya rehecha no entra ni sale: la nueva
        // aún no ha encuadrado, y su cámara de fábrica se guardaría como «la de
        // antes». Quien lo usa recibe el controlador nuevo cuando está lista.
        const h = handles.current;
        if (!h || h !== propios) return;
        if (!v) {
          const t = tuboRef.current;
          if (!t) return;
          tuboRef.current = null;
          mover((cam) => { escribir(cam, t.antes); cam.setUseHorizontalViewAngle(false); }, rematarComun, { volar: true }, true);
          return;
        }
        if (recorridoRef.current) return;   // dentro del vaso manda el recorrido
        const t = tuboRef.current;
        // Si la cámara aún vuela, la de antes es a donde iba.
        tuboRef.current = { antes: t?.antes ?? vueloRef.current?.hasta ?? leer(h.renderer.getActiveCamera()), vista: v, alSalir };
        mover((cam) => {
          cam.setPosition(...v.position);
          cam.setFocalPoint(...v.focalPoint);
          cam.setViewUp(...v.viewUp);
          cam.setViewAngle(v.viewAngleDeg);
          // El lado del ángulo, por la proporción de la celda; si cambia estando
          // dentro, lo corrige el observador de tamaño (`followContainer`, arriba).
          cam.setUseHorizontalViewAngle(anguloEnHorizontal(container.getBoundingClientRect()));
        }, rematarTubo, t ? undefined : { volar: true }, true);
      },
    };

    (async () => {
      let anyGeometry = false;
      let focusBounds: number[] | null = null;
      layerMappers.current = [];
      loadedUrlById.current.clear();
      for (const layer of layers) {
        if (esDeEntorno(layer)) continue;   // entran después, por su efecto: fuera del encuadre inicial
        try {
          let reader = vtkXMLPolyDataReader.newInstance();
          // El árbol con el mapa de calibre (`#calibre`) se lee de su copia con
          // el campo; si el servidor no la da, el árbol de siempre.
          const calibre = esCapaCalibre(layer.url) ? await pedirCalibre(layer.url) : null;
          const verUrl = calibre?.url ?? (layer.suavizar ? await urlSuave(layer.url) : layer.url);
          if (cancelled) return;
          try {
            await reader.setUrl(verUrl, { binary: true });
          } catch (e) {
            if (verUrl === layer.url) throw e;
            // La copia suave no se dejó leer: se ve la original.
            reader = vtkXMLPolyDataReader.newInstance();
            await reader.setUrl(layer.url, { binary: true });
          }
          if (cancelled) return;
          const poly = reader.getOutputData();
          if (!poly || poly.getNumberOfPoints() === 0) continue;

          const mapper = vtkMapper.newInstance();
          mapper.setInputData(poly);
          configurarEscalares(mapper, poly as ReturnType<typeof vtkPolyData.newInstance>, layer.scalars);

          const actor = vtkActor.newInstance();
          actor.setMapper(mapper);
          layerMappers.current.push(mapper);
          // La malla que llega de segmentar nace oculta tras un plano por debajo
          // de sus pies: el barrido la va descubriendo hacia la cabeza.
          if (barridoPendiente(layer.url)) {
            const eje = superiorEnMalla(orientationRef.current);
            const tramo = tramoBarrido(poly.getBounds(), eje);
            const d = tramo.desde - tramo.franja;
            const plano = vtkPlane.newInstance({ normal: [-eje[0], -eje[1], -eje[2]], origin: [eje[0] * d, eje[1] * d, eje[2] * d] });
            mapper.addClippingPlane(plano);
            barridoPlano.current = { url: layer.url, mapper, plano, poly: poly as ReturnType<typeof vtkPolyData.newInstance>, eje, tramo };
          }
          if (layer.id) {
            namedActors.current.set(layer.id, actor);
            loadedUrlById.current.set(layer.id, layer.url);
            // Nace ya en su sitio: sin esto el clip aparecería un fotograma en
            // la pose del fichero antes de que el efecto de la matriz lo mueva.
            actor.setUserMatrix(toColumnMajor(layer.userMatrix ?? IDENTITY) as never);   // por columnas, como lee vtk.js; el .d.ts pide mat4 y copia cualquier array de 16
          }
          const prop = actor.getProperty();
          prop.setColor(...layer.color);
          // Un candidato que espera su entrada nace invisible: si no, asomaría
          // un fotograma entero antes de que la entrada empiece.
          prop.setOpacity(entradaPendiente(layer.id) ? 0 : layer.opacity ?? 1);
          prop.setInterpolationToPhong();
          // Material sobrio: poca luz propia para que el relieve lo den las dos
          // luces, y un brillo contenido que no quema la cúpula.
          prop.setAmbient(layer.brillo ?? 0.15); prop.setDiffuse(0.85); prop.setSpecular(0.25); prop.setSpecularPower(24);

          // Highlight the focused layer (selected candidate): lift it off the
          // dimmed tree with a self-lit glow and a crisp specular sheen.
          if (focusUrl && layer.url === focusUrl) {
            focusBounds = poly.getBounds();
            prop.setAmbient(0.5);
            prop.setDiffuse(0.7);
            prop.setSpecular(0.4);
            prop.setSpecularPower(30);
            if (!entradaPendiente(layer.id)) prop.setOpacity(1);
          } else if (layer.frame && !focusBounds) {
            focusBounds = poly.getBounds();
          }

          renderer.addActor(actor);
          handles.current?.actors.push(actor);
          handles.current?.actorByUrl.set(layer.url, actor);

          if (layer.silhouette) {
            // Contorno como CASCO INVERTIDO, no como alambre. Un alambre dibuja
            // todas las aristas de todos los triángulos: en un saco de miles de
            // puntos las líneas se apilan varias por píxel y el saco entero se
            // volvía una red verde casi opaca, sin relieve y tapando el vaso de
            // detrás. El casco es la misma malla un 4 % mayor alrededor de su
            // centro y con las caras delanteras descartadas: solo se ven sus
            // caras traseras, y de esas solo asoma el anillo que sobresale del
            // perfil del saco; el resto queda detrás de la superficie.
            // Mismo mapper: hereda los planos de recorte de la previa y el
            // cambio de geometría en sitio (el saco deformándose en el ensayo).
            // Sin luz, para que sea un borde de color y no otra superficie
            // sombreada; y no se deja pinchar, o taparía el sitio del cuello.
            // Va en `actors`, así que se retira con la escena.
            const b = poly.getBounds();
            const outline = vtkActor.newInstance();
            outline.setMapper(mapper);
            outline.setOrigin((b[0] + b[1]) / 2, (b[2] + b[3]) / 2, (b[4] + b[5]) / 2);
            outline.setScale(1.04, 1.04, 1.04);
            const op = outline.getProperty();
            op.setFrontfaceCulling(true);
            op.setColor(...layer.color);
            op.setOpacity(entradaPendiente(layer.id) ? 0 : outlineOpacity(layer.opacity ?? 1));
            op.setLighting(false);
            outline.setPickable(false);
            renderer.addActor(outline);
            handles.current?.actors.push(outline);
            outlineActors.current.set(layer.id ?? layer.url, outline);
          }
          anyGeometry = true;
        } catch (err) {
          // A single failed layer must not blank the whole scene.
          console.warn("MeshView: failed to load", layer.url, err);
        }
      }
      if (cancelled) return;
      if (anyGeometry) {
        // Scene scale for the markers: the union of everything on screen.
        const b = renderer.computeVisiblePropBounds();
        if (b && isFinite(b[0]) && b[1] >= b[0]) {
          const diag = Math.hypot(b[1] - b[0], b[3] - b[2], b[5] - b[4]);
          if (diag > 0) setSceneDiagonal(diag);
        }
        const cam = renderer.getActiveCamera();
        if ((preserveCameraRef.current || heredaCamara.current) && savedCamera.current) {
          // Live preview refresh: keep the user's current viewpoint.
          const s = savedCamera.current;
          cam.setPosition(s.position[0], s.position[1], s.position[2]);
          cam.setFocalPoint(s.focalPoint[0], s.focalPoint[1], s.focalPoint[2]);
          cam.setViewUp(s.viewUp[0], s.viewUp[1], s.viewUp[2]);
          cam.setParallelScale(s.parallelScale);
          renderer.resetCameraClippingRange();
        } else if (focusBounds && isFinite(focusBounds[0]) && focusBounds[1] >= focusBounds[0]) {
          // Frame the candidate with local context: expand its bounds to a cube
          // around its centre so the surrounding vessel stays visible (needed to
          // place the neck plane), then fit the camera to that.
          const cx = (focusBounds[0] + focusBounds[1]) / 2;
          const cy = (focusBounds[2] + focusBounds[3]) / 2;
          const cz = (focusBounds[4] + focusBounds[5]) / 2;
          const half = Math.max(
            focusBounds[1] - focusBounds[0],
            focusBounds[3] - focusBounds[2],
            focusBounds[5] - focusBounds[4],
          ) * 1.4;
          const r = Math.max(half, 16);
          renderer.resetCamera([cx - r, cx + r, cy - r, cy + r, cz - r, cz + r]);
          cam.elevation(-20);
        } else {
          renderer.resetCamera();
          cam.elevation(-20);
        }
        renderer.updateLightsGeometryToFollowCamera();
        encuadrada = true;
        camaraEncuadrada.current = true;
      }
      heredaCamara.current = false;
      renderWindow.render();
      for (const [id, url] of loadedUrlById.current) onLayerLoadedRef.current?.(id, url);
      // Captura y cámara se publican cuando la escena ya está en pantalla, no
      // al montar: capturar antes daba un lienzo negro, y un foco aplicado
      // antes lo pisaba el encuadre inicial de arriba.
      registerCaptureRef.current?.(capture);
      registerCameraRef.current?.(controller);
      // La escena ya tiene actores: si mientras cargaba cambió el fichero de
      // alguna capa con nombre, el efecto de abajo puede aplicarlo ahora. Y ya
      // encuadró: las capas de entorno pueden entrar (sin nada cargado no hay
      // cámara encuadrada ni escena que rodear).
      escenaLista.current = anyGeometry;
      setSceneEpoch((n) => n + 1);
    })();

    const puntosOriginales = (a: vtkActor): Float32Array | null => {
      const guardados = puntosDeFichero.current.get(a);
      if (guardados) return guardados;
      const poly = (a.getMapper() as vtkMapper).getInputData() as ReturnType<typeof vtkPolyData.newInstance> | undefined;
      const datos = poly?.getPoints()?.getData() as ArrayLike<number> | undefined;
      if (!datos) return null;
      const copia = Float32Array.from(datos);
      puntosDeFichero.current.set(a, copia);
      return copia;
    };
    registerPartsRef.current?.({
      has: (id) => namedActors.current.has(id),
      getPoints: (id) => {
        const a = namedActors.current.get(id);
        const f = a && puntosOriginales(a);
        return f ? f.slice() : null;
      },
      getPointArray: (id, nombre) => {
        const a = namedActors.current.get(id);
        const poly = a && (a.getMapper() as vtkMapper).getInputData() as ReturnType<typeof vtkPolyData.newInstance> | undefined;
        const arr = poly?.getPointData().getArrayByName(nombre);
        return arr ? Float32Array.from(arr.getData() as ArrayLike<number>) : null;
      },
      setPoints: (id, pts) => {
        const a = namedActors.current.get(id);
        const poly = a && (a.getMapper() as vtkMapper).getInputData() as ReturnType<typeof vtkPolyData.newInstance> | undefined;
        const f = a && puntosOriginales(a);
        const puntos = poly?.getPoints();
        if (!poly || !puntos || !f) return;
        const dato = pts ?? f;
        if (dato.length !== f.length) return;
        (puntos.getData() as Float32Array).set(dato);
        puntos.modified();
        poly.modified();
      },
      setMatrix: (id, matrix) => {
        const a = namedActors.current.get(id);
        if (!a) return;
        // null puts the part back where the file has it.
        a.setUserMatrix(matrix as never);
      },
      render: (abarcar) => {
        const h = handles.current;
        if (!h) return;
        if (abarcar) abarcarEntorno(h);
        h.renderWindow.render();
      },
    });

    return () => {
      cancelled = true;
      pararVuelo();
      entradaViva.current?.cortar();
      // La película se corta con la escena: si la nueva conserva la cámara, que sea la de antes de empezar.
      const pelicula = peliculaViva.current;
      if (pelicula) {
        if (pelicula.antes && handles.current) {
          try { escribir(handles.current.renderer.getActiveCamera(), pelicula.antes); } catch { /* escena a medio borrar */ }
        }
        pelicula.cortar();
      }
      // Los actores se van con la escena: no hay capas que devolver. La cámara
      // sí: vuelve a la de antes de entrar, para que la escena nueva (que la
      // conserva en Dispositivos o tras medir a mano) no se quede dentro del vaso.
      if (recorridoRef.current && camaraAntesRecorrido.current && handles.current) {
        try { escribir(handles.current.renderer.getActiveCamera(), camaraAntesRecorrido.current); } catch { /* escena a medio borrar */ }
      }
      camaraAntesRecorrido.current = null;
      pararRecorrido("corte");
      capasRecorrido.current = null;
      // Lo mismo desde la vista por el tubo, y aquí sin depender de
      // `preserveCamera`: la escena nueva hereda la cámara de antes de entrar.
      // No se avisa de la salida: quien pidió la vista vuelve a entrar con el
      // controlador nuevo, o sale él si ya no toca (otro paso).
      const antesDelTubo = tuboRef.current?.antes ?? null;
      tuboRef.current = null;
      pararGiro(false);
      barridoVivo.current?.cortar();
      container.removeEventListener("pointerdown", pararPorToque, { capture: true });
      container.removeEventListener("wheel", pararPorToque, { capture: true });
      container.removeEventListener("pointerdown", bajarEnRecorrido, { capture: true });
      container.removeEventListener("wheel", ruedaEnRecorrido, { capture: true });
      container.removeEventListener("pointerdown", quietoEnTubo, { capture: true });
      container.removeEventListener("wheel", quietoEnTubo, { capture: true });
      container.removeEventListener("dblclick", dobleClicEnRecorrido, { capture: true });
      soltarMirada();
      stopFollowing();
      redimensionar.current = null;
      lienzo?.removeEventListener("webglcontextrestored", alRecuperarContexto);
      pickSub.unsubscribe();
      camSub.unsubscribe();
      overlaySub.unsubscribe();
      labelSub.unsubscribe();
      inset.dispose();
      insetRef.current = null;
      registerCaptureRef.current?.(null);
      // La cámara NO se anula al rehacer la escena (otro candidato, un
      // dispositivo, la vista previa del umbral): el grupo ENCUADRAR·AX·…·LESIÓN
      // desaparecía y los conmutadores de debajo saltaban. Sus métodos ya
      // miran handles.current; se anula solo al desmontar (efecto de abajo).
      registerPartsRef.current?.(null);
      nombrados.clear();
      contornos.clear();
      // Las de entorno se van con los demás actores; su efecto las vuelve a
      // poner cuando la escena nueva haya cargado.
      deEntorno.clear();
      escenaLista.current = false;
      camaraEncuadrada.current = false;
      markerActors.current = [];
      markerEncimaActors.current = [];
      markerEncimaBounds.current = null;
      planeActors.current = [];
      const sl = sliceActors.current;
      if (sl) {
        for (const it of sl.items) { renderer.removeActor(it.actor); it.actor.delete(); it.mapper.delete(); }
        sliceActors.current = null;
      }
      // Las asas se van con la capa superior que se borra aquí; el efecto de las
      // asas las vuelve a poner en la capa nueva.
      handleActors.current = [];
      idPorActor.clear();
      tipoPorActor.clear();
      const h = handles.current;
      if (h) {
        // Remember the camera so a preview refresh can restore the viewpoint.
        // Una escena que se rehace antes de terminar de cargar (dos cambios
        // seguidos con el servidor lento) deja la vista guardada de antes: la
        // suya aún era la de por defecto, y conservarla dejaba la cámara pegada
        // al punto compartido, como dentro del vaso.
        if (antesDelTubo) {
          savedCamera.current = { position: antesDelTubo.position, focalPoint: antesDelTubo.focalPoint, viewUp: antesDelTubo.viewUp, parallelScale: antesDelTubo.parallelScale };
          heredaCamara.current = true;
        } else if (heredaCamara.current) {
          // Rehecha otra vez antes de terminar de cargar: la cámara heredada sigue esperando.
        } else if (!preserveCameraRef.current) {
          savedCamera.current = null;
        } else if (encuadrada) {
          try {
            const cam = h.renderer.getActiveCamera();
            savedCamera.current = {
              position: [...cam.getPosition()],
              focalPoint: [...cam.getFocalPoint()],
              viewUp: [...cam.getViewUp()],
              parallelScale: cam.getParallelScale(),
            };
          } catch { /* ignore */ }
        }
        h.actors.forEach((a) => h.renderer.removeActor(a));
        h.renderWindow.removeRenderer(h.overlay);
        h.overlay.delete();
        // Unbind the interactor's DOM listeners BEFORE delete(). vtk.js does not
        // release them on delete(), so a rebuilt scene (new step / mesh) would
        // leave a "zombie" interactor firing pointer events on a torn-down
        // container → `getBoundingClientRect` of undefined, spamming the console
        // and leaking listeners over a long session.
        try { interactor.unbindEvents(); } catch { /* older vtk.js */ }
        // Y borrar el interactor ANTES que la ventana. `fsrw.delete()` borra la
        // vista pero no el interactor, y el bucle de animación de vtk.js se
        // reprograma solo mientras quede algún solicitante: si la escena se
        // destruye en mitad de un gesto —la rueda del zoom deja la animación
        // «extendida» unos cientos de ms— el bucle seguía vivo llamando a una
        // vista ya borrada, y la consola se llenaba de
        // «Cannot read properties of undefined (reading
        // 'getChildRenderWindowsByReference')» un fotograma tras otro, para
        // siempre. `interactor.delete()` cancela todos los solicitantes.
        try { interactor.delete(); } catch { /* older vtk.js */ }
        h.fsrw.delete();
      }
      handles.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Desmontaje real de MeshView: ahora sí deja de haber cámara que mover.
  useEffect(() => () => registerCameraRef.current?.(null), []);

  // El ancho mínimo cambia (entra o sale el vídeo del caso): el lienzo se
  // rehace sin rehacer la escena. Al quitarlo vuelve al de la pantalla.
  useEffect(() => {
    try { redimensionar.current?.(); } catch { /* la ventana ya se borró */ }
  }, [anchoMinimoPx]);

  // ── Orientación fijada a mano: el recuadro cambia sin rehacer la escena ── #
  useEffect(() => {
    insetRef.current?.setOrientation(orientation);
  }, [orientation.direction, orientation.manual]);   // eslint-disable-line react-hooks/exhaustive-deps

  // Con `key` también: una escena rehecha estrena recuadro en su sitio de siempre.
  useEffect(() => {
    insetRef.current?.setRaised(insetRaised);
  }, [key, insetRaised]);
  useEffect(() => {
    insetRef.current?.setVisible(showInset);
  }, [key, showInset]);

  // ── Appearance (opacity/color): update actors in place, never rebuild the ──
  //    scene — so dimming a heavy mesh (e.g. entering a pick mode) is instant. ─ #
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    const changed = aplicarAspecto(h);
    peliculaViva.current?.repintar();
    if (changed) h.renderWindow.render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appearanceKey]);

  // ── Capas de entorno (la piel y el hueso de la TC): entran y salen en sitio ─ #
  //
  // Llegan segundos después de pedirlas, con la escena ya en uso: rehacerla
  // recargaría el árbol (pantalla en negro), devolvería la cámara al encuadre
  // inicial y cortaría el ensayo del clip, el recorrido o la vista por el tubo.
  // Por eso no cuentan en `key` y sus actores se crean aquí, sobre la escena
  // que hay y solo cuando ya encuadró.
  //
  // No se pinchan: tapan los vasos, y el clic del cuello, de un candidato, de
  // una anotación o de la trayectoria tiene que caer en ellos. Sí cuentan para
  // el recorte de la cámara (si no, la piel saldría cortada por delante y por
  // detrás); ENCUADRAR las aparta mientras encuadra. Un cambio de fichero de
  // una que ya está lo lleva el efecto de abajo, como el de cualquier capa
  // con nombre.
  useEffect(() => {
    const h = handles.current;
    if (!h || !escenaLista.current) return;     // aún cargando: vuelve con la época
    const pedidas = new Map(layers.filter(esDeEntorno).map((l) => [l.id as string, l]));
    let quitada = false;
    for (const [id, actor] of entornoActors.current) {
      if (pedidas.has(id)) continue;
      h.renderer.removeActor(actor);
      const i = h.actors.indexOf(actor);
      if (i >= 0) h.actors.splice(i, 1);
      entornoActors.current.delete(id);
      namedActors.current.delete(id);
      loadedUrlById.current.delete(id);
      quitada = true;
    }
    if (quitada) h.renderWindow.render();
    let cancelled = false;
    (async () => {
      for (const [id, l] of pedidas) {
        if (entornoActors.current.has(id)) continue;
        try {
          const reader = vtkXMLPolyDataReader.newInstance();
          await reader.setUrl(l.url, { binary: true });
          // Otra escena u otro fichero mientras se leía: lo pone el efecto que venga.
          if (cancelled || handles.current !== h) return;
          const poly = reader.getOutputData();
          if (!poly || poly.getNumberOfPoints() === 0) continue;
          const mapper = vtkMapper.newInstance();
          mapper.setInputData(poly);
          mapper.setScalarVisibility(false);
          const actor = vtkActor.newInstance();
          actor.setMapper(mapper);
          actor.setPickable(false);
          // El color y la opacidad de AHORA: el deslizador pudo moverse mientras se leía.
          const cur = latestLayers.current.find((x) => x.id === id) ?? l;
          const prop = actor.getProperty();
          prop.setColor(...cur.color);
          prop.setOpacity(cur.opacity ?? 1);
          prop.setInterpolationToPhong();
          // Mate: un brillo sobre la piel translúcida se leería como otra superficie.
          prop.setAmbient(cur.brillo ?? 0.15); prop.setDiffuse(0.85); prop.setSpecular(0.1); prop.setSpecularPower(12);
          const seVe = (cur.opacity ?? 1) > 0;
          actor.setVisibility(seVe);
          // Nace ya en su sitio, como las demás capas con nombre: el efecto de
          // la matriz corrió antes de que este actor existiera y no vuelve a
          // correr hasta que la matriz cambie (el modelo del puerto se quedaría
          // en el origen de su fichero).
          if (cur.userMatrix) actor.setUserMatrix(toColumnMajor(cur.userMatrix) as never);
          h.renderer.addActor(actor);
          h.actors.push(actor);
          entornoActors.current.set(id, actor);
          namedActors.current.set(id, actor);
          loadedUrlById.current.set(id, l.url);
          if (seVe) abarcarEntorno(h);
          h.renderWindow.render();
          onLayerLoadedRef.current?.(id, l.url);
        } catch (err) {
          // Sin piel o sin hueso la escena sigue siendo la de siempre.
          console.warn("MeshView: no se pudo cargar la capa de entorno", id, err);
        }
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entornoKey, sceneEpoch]);

  // ── Geometría de una capa CON NOMBRE: se sustituye en el actor que ya está ─
  //    en escena. Es lo que permite que el saco se deforme durante el ensayo
  //    sin tirar la ventana de render (y con ella el clip que la está
  //    recorriendo). Solo se recarga ESA malla, no el árbol vascular. ──────── #
  useEffect(() => {
    if (!handles.current) return;
    let cancelled = false;
    (async () => {
      for (const l of layers) {
        if (!l.id || loadedUrlById.current.get(l.id) === l.url) continue;
        const actor = namedActors.current.get(l.id);
        if (!actor) continue;                    // aún cargando: vuelve con la época
        try {
          const reader = vtkXMLPolyDataReader.newInstance();
          await reader.setUrl(l.url, { binary: true });
          if (cancelled) return;
          const poly = reader.getOutputData();
          if (!poly || poly.getNumberOfPoints() === 0) continue;
          // Un campo del clip recalculado llega como fichero nuevo de la misma
          // capa: su color se decide de nuevo con la malla nueva (una malla sin
          // el campo dejó el mapper en color liso, y la siguiente sí puede traerlo).
          (actor.getMapper() as vtkMapper).setInputData(poly);
          configurarEscalares(actor.getMapper() as vtkMapper, poly as ReturnType<typeof vtkPolyData.newInstance>, l.scalars);
          puntosDeFichero.current.delete(actor);   // los del fichero nuevo, no los del anterior
          // La matriz va con la geometría: el efecto de la matriz dejó de
          // tocar este actor mientras se descargaba el fichero (conservaba el
          // delta que casa con la malla vieja), así que es aquí, justo con la
          // malla nueva puesta, donde le toca la matriz ACTUAL de la capa. Si
          // se aplicara antes, el clip volvería a su pose previa al arrastre
          // hasta que llegara el fichero.
          const cur = latestLayers.current.find((x) => x.id === l.id);
          const m = matrixAfterSwap(cur?.userMatrix, matrixIds.current.has(l.id));
          if (m) actor.setUserMatrix(toColumnMajor(m) as never);   // por columnas, como lee vtk.js; el .d.ts pide mat4
          if (cur?.userMatrix) matrixIds.current.add(l.id);
          else matrixIds.current.delete(l.id);
          // El casco comparte el mapper, así que ya tiene la geometría nueva,
          // pero su centro de escala se fijó con los límites de la primera
          // carga: si el saco se desplaza o cambia de tamaño en el ensayo, el
          // 4 % extra crecería alrededor de un punto viejo y el anillo se
          // descentraría. Se recalcula con la geometría que acaba de llegar.
          const outline = outlineActors.current.get(l.id);
          if (outline) {
            const b = poly.getBounds();
            outline.setOrigin((b[0] + b[1]) / 2, (b[2] + b[3]) / 2, (b[4] + b[5]) / 2);
          }
          loadedUrlById.current.set(l.id, l.url);
          // Se pinta y se avisa por capa, no al final del bucle: si no, el
          // mapa de calor nuevo esperaría a que bajara también la malla del
          // clip (segundos con mala red) para decir que ya está en pantalla.
          handles.current?.renderWindow.render();
          onLayerLoadedRef.current?.(l.id, l.url);
        } catch (err) {
          // Un fotograma que no llega no puede dejar la escena a medias.
          console.warn("MeshView: no se pudo cambiar la geometría de", l.id, err);
        }
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geoKey, sceneEpoch]);

  // ── Overlays (markers + ruler lines): incremental so a pick never rebuilds ─ #
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    markerActors.current.forEach((a) => h.renderer.removeActor(a));
    markerActors.current = [];
    markerEncimaActors.current.forEach((a) => h.overlay.removeActor(a));
    markerEncimaActors.current = [];

    const rMarker = markerRadiusMm(referenceDiameterMm, sceneDiagonal);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];

    for (const m of markers) {
      const r = rMarker * (m.scale ?? 1);
      const sphere = vtkSphereSource.newInstance({ radius: r, thetaResolution: 16, phiResolution: 16 });
      sphere.setCenter(m.pos[0], m.pos[1], m.pos[2]);
      const mapper = vtkMapper.newInstance();
      mapper.setInputConnection(sphere.getOutputPort());
      const actor = vtkActor.newInstance();
      actor.setMapper(mapper);
      actor.getProperty().setColor(...m.color);
      if (m.encima) {
        // Fuera del encuadre y no seleccionable, como las asas; el recorte de
        // la capa lo cuenta aparte (markerEncimaBounds).
        actor.setUseBounds(false);
        actor.setPickable(false);
        for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], m.pos[i] - r); hi[i] = Math.max(hi[i], m.pos[i] + r); }
        h.overlay.addActor(actor);
        markerEncimaActors.current.push(actor);
      } else {
        h.renderer.addActor(actor);
        markerActors.current.push(actor);
      }
    }
    markerEncimaBounds.current = markerEncimaActors.current.length ? [lo[0], hi[0], lo[1], hi[1], lo[2], hi[2]] : null;
    h.syncOverlay();

    for (const l of lines) {
      // Una regla de 0 mm (la altura de cúpula de un cuello inválido) no es
      // una línea: vtk.js avisa «Zero-length line definition» y el tubo no
      // tendría dirección. Sin tubo ni cuentas: no hay nada que medir.
      if (Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1], l.b[2] - l.a[2]) < 1e-6) continue;
      const lineSrc = vtkLineSource.newInstance({ point1: l.a, point2: l.b, resolution: 1 });
      const tube = vtkTubeFilter.newInstance({
        radius: l.radiusMm ?? rMarker * RULER_TUBE_RATIO * (l.scale ?? 1),
        numberOfSides: l.radiusMm ? 24 : 10, capping: l.tapas !== false,
      });
      tube.setInputConnection(lineSrc.getOutputPort());
      const mapper = vtkMapper.newInstance();
      mapper.setInputConnection(tube.getOutputPort());
      const actor = vtkActor.newInstance();
      actor.setMapper(mapper);
      actor.getProperty().setColor(...l.color);
      if (l.opacity !== undefined) actor.getProperty().setOpacity(l.opacity);
      h.renderer.addActor(actor);
      markerActors.current.push(actor);
      // Endpoint beads for the ruler (salvo `beads: false`).
      for (const p of l.beads === false ? [] : [l.a, l.b]) {
        const bead = vtkSphereSource.newInstance({
          radius: rMarker * RULER_BEAD_RATIO, thetaResolution: 12, phiResolution: 12,
        });
        bead.setCenter(p[0], p[1], p[2]);
        const bm = vtkMapper.newInstance();
        bm.setInputConnection(bead.getOutputPort());
        const ba = vtkActor.newInstance();
        ba.setMapper(bm);
        ba.getProperty().setColor(...l.color);
        h.renderer.addActor(ba);
        markerActors.current.push(ba);
      }
    }
    h.renderWindow.render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, markerKey, lineKey, sceneDiagonal, referenceDiameterMm]);

  // ── Trazo de la línea central: un único tubo de radio fijo ─────────── #
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    if (trazoActor.current) { h.renderer.removeActor(trazoActor.current); trazoActor.current = null; }
    if (trazo && trazo.points.length >= 2) {
      const pd = vtkPolyData.newInstance();
      pd.getPoints().setData(Float32Array.from(trazo.points.flat()), 3);
      const n = trazo.points.length;
      const cell = new Uint32Array(n + 1);
      cell[0] = n;
      for (let i = 0; i < n; i++) cell[i + 1] = i;
      pd.getLines().setData(cell);
      const tube = vtkTubeFilter.newInstance({ radius: trazo.radiusMm, numberOfSides: 12, capping: true });
      tube.setInputData(pd);
      const mapper = vtkMapper.newInstance();
      mapper.setInputConnection(tube.getOutputPort());
      const actor = vtkActor.newInstance();
      actor.setMapper(mapper);
      actor.getProperty().setColor(...trazo.color);
      // Pinchar el cuello o una medida tiene que caer en la pared, no en el eje.
      actor.setPickable(false);
      h.renderer.addActor(actor);
      trazoActor.current = actor;
    }
    h.renderWindow.render();
     
  }, [key, trazo]);

  // ── Rótulos: al cambiar la lista (antes de pintar, para que un rótulo nuevo
  //    no asome un fotograma en la esquina) y al cambiar el tamaño de la celda.
  useLayoutEffect(() => { placeLabels(); }, [key, labelKey, placeLabels]);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => placeLabels());
    ro.observe(el);
    return () => ro.disconnect();
  }, [placeLabels]);

  // ── Entrada de los candidatos ── #
  // Antes de pintar: los rótulos de una entrada nueva se ocultan ya, para que
  // no asomen mientras cargan sus zonas.
  const entradaToken = entrada?.token;
  useLayoutEffect(() => {
    const e = entradaRef.current;
    if (!e || e.token === entradaHecha.current) return;
    if (e.pasos.length === 0 || movimientoReducido()) { entradaHecha.current = e.token; return; }
    entradaViva.current?.cortar();
    rotulosOcultos.current = new Set(e.pasos.map((p) => p.rotulo));
    placeLabels();
  }, [entradaToken, placeLabels]);
  // Se reproduce cuando hay token nuevo y la escena ya tiene sus capas.
  const entradaRetenida = !!entrada?.retenida;
  useEffect(() => { reproducirEntradaRef.current(); }, [entradaToken, entradaRetenida, sceneEpoch]);
  useEffect(() => () => entradaViva.current?.cortar(), []);
  // Lo que se monta sobre la escena: se vuelve a montar cuando la escena se rehace.
  useEffect(() => {
    const h = handles.current;
    if (!montaje || !h || !escenaLista.current) return;
    const misma = () => handles.current === h && escenaLista.current;
    const quitar = montaje.montar({
      renderer: h.renderer,
      capa: (id) => namedActors.current.get(id),
      // Un vuelo o el giro lento ya pintan.
      pintar: () => { if (misma() && !vueloRef.current && !giroRef.current) h.renderWindow.render(); },
    });
    return () => {
      quitar();
      if (!misma()) return;
      aplicarAspecto(h, true);
      h.renderWindow.render();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `aplicarAspecto` lee de refs
  }, [montaje, sceneEpoch]);
  const barridoToken = barrido?.token;
  useEffect(() => { reproducirBarridoRef.current(); }, [barridoToken, sceneEpoch]);
  useEffect(() => () => barridoVivo.current?.cortar(), []);

  // ── Punto compartido: solo se mueve su actor en la capa de encima ──────── #
  //
  // Va aparte de los marcadores: cada paso de rueda en un corte mueve el
  // punto, y si estuviera en `markers` se rehacían todas las esferas y tubos
  // de regla en cada paso. Aquí solo cambian la posición y, si hace falta,
  // el radio o el color de un único actor.
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    if (focus) {
      h.focusSphere.setRadius(focus.radiusMm);
      h.focusActor.setPosition(focus.pos[0], focus.pos[1], focus.pos[2]);
      h.focusActor.getProperty().setColor(...focus.color);
      h.focusActor.setVisibility(true);
    } else {
      h.focusActor.setVisibility(false);
    }
    h.syncOverlay();
    h.renderWindow.render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, focusKey]);

  // ── Cortes 3D: los tres cortes de índice en gris en su posición real ──── #
  //
  // El patrón de la cara del corte de VOLUMEN (MipView): un mapper de reslice
  // por plano sobre el MISMO vtkImageData de los cortes, así que la textura 3D
  // del volumen se sube una vez y la comparten los tres. Van en el renderer
  // principal, con prueba de profundidad: la malla translúcida se ve encima y
  // detrás de ellos en su sitio, y los contornos y asas siguen en su capa.
  // Mover el punto compartido solo mueve el origen de cada plano: nada se crea.
  const sliceSpecKey = slicePlanes
    ? slicePlanes.specs.map((p) => `${p.plane}|${p.normal.join(",")}|${p.originMm.join(",")}`).join(";")
    : "";
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    const drop = () => {
      const sl = sliceActors.current;
      if (!sl) return;
      for (const it of sl.items) { h.renderer.removeActor(it.actor); it.actor.delete(); it.mapper.delete(); }
      sliceActors.current = null;
    };
    if (!slicePlanes) {
      if (sliceActors.current) { drop(); h.renderWindow.render(); }
      return;
    }
    // Otro volumen (otra serie, otro nivel de detalle): se rehacen sobre él.
    if (sliceActors.current && sliceActors.current.image !== slicePlanes.image) drop();
    if (!sliceActors.current) {
      const items = slicePlanes.specs.map((): SliceActor => {
        const plane = vtkPlane.newInstance();
        const mapper = vtkImageResliceMapper.newInstance();
        mapper.setInputData(slicePlanes.image);
        mapper.setSlabThickness(0);
        mapper.setSlicePlane(plane);
        const actor = vtkImageSlice.newInstance();
        actor.setMapper(mapper);
        actor.getProperty().setInterpolationTypeToLinear();
        // Fuera del picking (el clic en la malla y las asas no deben chocar
        // con un corte) y del encuadre: ENCUADRAR sigue encuadrando la malla.
        actor.setPickable(false);
        actor.setUseBounds(false);
        h.renderer.addActor(actor);
        return { plane, mapper, actor };
      });
      sliceActors.current = { image: slicePlanes.image, items };
    }
    const ww = Math.max(1, slicePlanes.ww);
    sliceActors.current.items.forEach((it, i) => {
      const spec = slicePlanes.specs[i];
      if (!spec) return;
      it.plane.setNormal(...spec.normal);
      it.plane.setOrigin(...spec.originMm);
      it.actor.getProperty().setColorWindow(ww);
      it.actor.getProperty().setColorLevel(slicePlanes.wc);
    });
    // WHY: los cortes no cuentan para los límites, así que el recorte
    // cercano/lejano de la cámara lo fijaría solo la malla, y un corte que
    // sobresale de ella en profundidad se vería truncado al girar. Cada vez
    // que la cámara cambia (también tras el reajuste del interactor) el
    // recorte se ensancha a la caja del volumen. Converge: el segundo ajuste
    // da el mismo rango y ya no modifica la cámara.
    const box = slicePlanes.image.getBounds();
    const widen = () => {
      if (!sliceActors.current) return;
      // Por el tubo el plano cercano es el de la profundidad pedida: ensanchar
      // el recorte aquí lo devolvería al de la escena en cada cambio de cámara.
      if (tuboRef.current) return;
      const v = h.renderer.computeVisiblePropBounds();
      const b = isFinite(v[0]) && v[1] >= v[0]
        ? [Math.min(v[0], box[0]), Math.max(v[1], box[1]), Math.min(v[2], box[2]), Math.max(v[3], box[3]), Math.min(v[4], box[4]), Math.max(v[5], box[5])]
        : [...box];
      h.renderer.resetCameraClippingRange(b as Bounds);
    };
    const sub = h.renderer.getActiveCamera().onModified(widen);
    widen();
    h.renderWindow.render();
    return () => sub.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, slicePlanes?.image, sliceSpecKey, slicePlanes?.wc, slicePlanes?.ww]);

  // ── Matriz de usuario por capa: mover un actor sin recargar su malla ───── #
  //
  // Con la época también: si la matriz cambió mientras la escena cargaba, los
  // actores aún no existían y hay que aplicarla al terminar. Solo capas con
  // `id` (las únicas con actor por nombre). No compite con `registerParts`
  // del ensayo: mientras hay ensayo el visor no manda `userMatrix`, así que
  // esta clave no cambia y el efecto no pisa la animación.
  //
  // Solo vuelve a la identidad la capa que TUVO matriz y ya no la tiene. Las
  // demás capas con nombre no se tocan: una pieza del ensayo en pausa lleva la
  // pose que le puso `registerParts`, y devolverla a la identidad al cambiar
  // la matriz de otra capa la sacaría de su sitio.
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    let changed = false;
    const now = new Set<string>();
    for (const l of layers) {
      if (!l.id) continue;
      // Cambio de geometría pendiente (llegó un plan nuevo y su malla aún se
      // descarga): la matriz nueva es para la malla nueva. Se deja la que el
      // actor tiene, que casa con la malla que se ve; el cambio de geometría
      // aplica la actual en cuanto pone el fichero. Se conserva si la capa
      // tuvo matriz, para que allí se sepa si hay que volver a la identidad.
      if (!shouldApplyMatrix(loadedUrlById.current.get(l.id), l.url)) {
        if (l.userMatrix || matrixIds.current.has(l.id)) now.add(l.id);
        continue;
      }
      if (l.userMatrix) now.add(l.id);
      const actor = namedActors.current.get(l.id);
      if (!actor) continue;
      // Las capas traen la matriz por filas (clipPose); vtk.js la lee por
      // columnas. El .d.ts pide mat4 y declara void; vtk.js copia cualquier
      // array de 16 y devuelve si cambió algo.
      const set = (m: number[]) => Boolean(actor.setUserMatrix(toColumnMajor(m) as never) as unknown);
      if (l.userMatrix) {
        if (set(l.userMatrix)) changed = true;
      } else if (matrixIds.current.has(l.id)) {
        if (set(IDENTITY)) changed = true;
      }
    }
    matrixIds.current = now;
    if (changed) h.renderWindow.render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userMatrixKey, sceneEpoch]);

  // ── Asas: actores agarrables en la capa superior ─────────────────────── #
  //
  // En la capa de encima por lo mismo que el punto compartido: el asa suele
  // quedar dentro del vaso o detrás del saco. Son lo ÚNICO seleccionable de
  // esa capa (el punto no), así que un pick allí devuelve un asa o nada.
  // Sin luz: un asa es un mando de color plano, no otra superficie.
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    handleActors.current.forEach((a) => h.overlay.removeActor(a));
    handleActors.current = [];
    handleIdByActor.current.clear();
    handleKindByActor.current.clear();
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const grow = (p: Vec3, r: number) => {
      for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i] - r); hi[i] = Math.max(hi[i], p[i] + r); }
    };
    const add = (mapper: vtkMapper, color: Vector3, id: string | null, lineWidth?: number, kind = "") => {
      const actor = vtkActor.newInstance();
      actor.setMapper(mapper);
      const prop = actor.getProperty();
      prop.setColor(...color);
      prop.setLighting(false);
      if (lineWidth) prop.setLineWidth(lineWidth);
      // Fuera del encuadre y de la escala de los marcadores, como los planos;
      // el recorte de la capa las tiene en cuenta aparte (`handleBounds`).
      actor.setUseBounds(false);
      actor.setPickable(id !== null);
      if (id !== null) { handleIdByActor.current.set(actor, id); handleKindByActor.current.set(actor, kind); }
      h.overlay.addActor(actor);
      handleActors.current.push(actor);
    };
    const polyline = (pts: number[], closed: boolean) => {
      const n = pts.length / 3;
      const ids = Array.from({ length: n }, (_, i) => i);
      const pd = vtkPolyData.newInstance();
      pd.getPoints().setData(new Float32Array(pts), 3);
      pd.getLines().setData(new Uint32Array(closed ? [n + 1, ...ids, 0] : [n, ...ids]));
      const mapper = vtkMapper.newInstance();
      mapper.setInputData(pd);
      return mapper;
    };
    for (const g of handleList) {
      const color = g.color as Vector3;
      // La guía primero y NO seleccionable: es un hilo largo y, con la
      // tolerancia del picker, robaría a la cámara las pulsaciones de toda una
      // franja de pantalla. Se agarra el asa, no su hilo.
      if (g.lineTo) {
        add(polyline([...g.pos, ...g.lineTo], false), color, null, 1);
        grow(g.lineTo, 0);
      }
      if (g.kind === "sphere") {
        const src = vtkSphereSource.newInstance({ radius: g.radiusMm, thetaResolution: 16, phiResolution: 16 });
        src.setCenter(g.pos[0], g.pos[1], g.pos[2]);
        const mapper = vtkMapper.newInstance();
        mapper.setInputConnection(src.getOutputPort());
        add(mapper, color, g.id, undefined, "sphere");
      } else if (g.kind === "square") {
        const src = vtkCubeSource.newInstance({ center: g.pos, xLength: g.radiusMm, yLength: g.radiusMm, zLength: g.radiusMm });
        const mapper = vtkMapper.newInstance();
        mapper.setInputConnection(src.getOutputPort());
        add(mapper, color, g.id, undefined, "square");
      } else {
        // Anillo: circunferencia de 48 puntos en el plano ⟂ a la normal por
        // `pos`. La base (u, v) sale de cualquier eje que no sea paralelo a n.
        const n0 = g.normal ?? [0, 0, 1];
        const nl = Math.hypot(n0[0], n0[1], n0[2]) || 1;
        const n: Vec3 = [n0[0] / nl, n0[1] / nl, n0[2] / nl];
        const a: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        const ad = a[0] * n[0] + a[1] * n[1] + a[2] * n[2];
        const u0: Vec3 = [a[0] - ad * n[0], a[1] - ad * n[1], a[2] - ad * n[2]];
        const ul = Math.hypot(u0[0], u0[1], u0[2]);
        const u: Vec3 = [u0[0] / ul, u0[1] / ul, u0[2] / ul];
        const v: Vec3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
        const pts: number[] = [];
        for (let i = 0; i < 48; i++) {
          const t = (2 * Math.PI * i) / 48, c = Math.cos(t) * g.radiusMm, s = Math.sin(t) * g.radiusMm;
          pts.push(g.pos[0] + c * u[0] + s * v[0], g.pos[1] + c * u[1] + s * v[1], g.pos[2] + c * u[2] + s * v[2]);
        }
        add(polyline(pts, true), color, g.id, 2, "ring");
      }
      grow(g.pos, g.radiusMm);
    }
    handleBounds.current = handleList.length ? [lo[0], hi[0], lo[1], hi[1], lo[2], hi[2]] : null;
    h.syncOverlay();
    h.renderWindow.render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, handleKey]);

  // ── Ciclo de arrastre de un asa ──────────────────────────────────────── #
  //
  // Oyentes en fase de captura sobre NUESTRO contenedor, que envuelve el de
  // vtk.js: llegan antes que su interactor y, si el puntero cae en un asa,
  // stopImmediatePropagation impide que la cámara empiece a girar (el mismo
  // truco que MipView usa con el botón derecho). Fuera de las asas no se toca
  // nada y la cámara funciona como siempre. Se montan una vez: el contenedor
  // sobrevive a las reconstrucciones de la escena y todo se lee de refs.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const picker = vtkCellPicker.newInstance();
    // ~0,5 % de la diagonal del lienzo: lo justo para coger un anillo de 2 px
    // sin que un asa robe la pulsación a una zona amplia alrededor.
    picker.setTolerance(0.005);
    let drag: DragState = { id: null };
    let pointerId: number | null = null;
    let last = { px: 0, py: 0, vp: { width: 1, height: 1 } as Viewport };

    // Píxel CSS respecto al lienzo y tamaño del lienzo, como los espera el
    // controlador de arrastre (y desde arriba, como el puntero).
    const where = (e: MouseEvent) => {
      const h = handles.current;
      if (!h) return null;
      const canvas = (h.renderWindow.getViews()[0] as unknown as { getCanvas(): HTMLCanvasElement }).getCanvas();
      const r = canvas.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return null;
      return { h, canvas, r, px: e.clientX - r.left, py: e.clientY - r.top, vp: { width: r.width, height: r.height } };
    };
    // Qué asa hay bajo el puntero. vtk.js cuenta la pantalla en píxeles del
    // lienzo (escalados por devicePixelRatio) y con la y desde ABAJO.
    const pickAt = (w: NonNullable<ReturnType<typeof where>>): string | null => {
      if (handleIdByActor.current.size === 0) return null;
      w.h.syncOverlay();
      const sx = w.canvas.width / w.r.width, sy = w.canvas.height / w.r.height;
      picker.pick([w.px * sx, (w.r.height - w.py) * sy, 0], w.h.overlay);
      // Todas las que toca, de la más cercana a la más lejana; chooseHandle
      // da prioridad a las esferas sobre el anillo que las cruza.
      const hits = (picker.getActors() as vtkActor[]).flatMap((a) => {
        const id = handleIdByActor.current.get(a);
        return id ? [{ id, kind: handleKindByActor.current.get(a) ?? "" }] : [];
      });
      return chooseHandle(hits);
    };
    const emit = (phase: HandleDragEvent["phase"], id: string, shift: boolean) => {
      const h = handles.current;
      if (!h) return;
      onHandleDragRef.current?.({
        id, phase, px: last.px, py: last.py, shift,
        camera: cameraLike(h.renderer.getActiveCamera(), last.vp), viewport: last.vp,
      });
    };
    const finish = () => {
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("pointerup", onWindowUp, { capture: true });
      window.removeEventListener("pointercancel", onWindowUp, { capture: true });
      if (pointerId !== null) {
        try { el.releasePointerCapture(pointerId); } catch { /* ya liberada */ }
      }
      pointerId = null;
    };
    const step = (ev: DragEvent, shift: boolean) => {
      const id = drag.id;
      const s = nextDrag(drag, ev);
      drag = s.state;
      if (s.emit && id) emit(s.emit, id, shift);
      if (drag.id === null) finish();
    };
    const onDown = (e: PointerEvent) => {
      // Un segundo dedo o botón durante un arrastre no empieza otro ni llega a la cámara.
      if (drag.id !== null) { e.preventDefault(); e.stopImmediatePropagation(); return; }
      if (handleIdByActor.current.size === 0) return;
      const w = where(e);
      if (!w) return;
      const s = nextDrag(drag, { type: "down", id: pickAt(w), button: e.button });
      if (s.emit !== "start" || !s.state.id) return;
      e.preventDefault(); e.stopImmediatePropagation();
      drag = s.state;
      pointerId = e.pointerId;
      last = { px: w.px, py: w.py, vp: w.vp };
      // La captura sigue el arrastre aunque el puntero salga del lienzo. Si
      // no se puede capturar (el puntero ya no existe, un navegador que no
      // la admite), soltar FUERA del contenedor no llegaría a nadie y el
      // arrastre quedaría enganchado con la cámara apagada: la ventana entera
      // escucha entonces el final.
      try { el.setPointerCapture(e.pointerId); } catch {
        window.addEventListener("pointerup", onWindowUp, { capture: true });
        window.addEventListener("pointercancel", onWindowUp, { capture: true });
      }
      window.addEventListener("keydown", onKey, { capture: true });
      emit("start", s.state.id, e.shiftKey);
    };
    const onPointer = (e: PointerEvent) => {
      if (drag.id === null || e.pointerId !== pointerId) return;
      // Mientras dura el arrastre la cámara no ve nada de este puntero.
      e.stopImmediatePropagation();
      const w = where(e);
      if (w) last = { px: w.px, py: w.py, vp: w.vp };
      const type = e.type === "pointermove" ? "move" : e.type === "pointerup" ? "up"
        : e.type === "pointercancel" ? "cancel" : "lost";
      step({ type }, e.shiftKey);
    };
    function onWindowUp(e: PointerEvent) {
      if (drag.id === null || e.pointerId !== pointerId) return;
      step({ type: e.type === "pointerup" ? "up" : "cancel" }, e.shiftKey);
    }
    // Escape deshace el arrastre en curso y no le llega a nadie más (que, por
    // ejemplo, no cierre además el panel de la herramienta).
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || drag.id === null) return;
      e.preventDefault(); e.stopPropagation();
      step({ type: "escape" }, e.shiftKey);
    }
    // Doble clic en un asa: es del asa, no de la celda. Parado aquí no llega
    // al onDoubleClick de la rejilla, que promovería la vista a principal.
    const onDbl = (e: MouseEvent) => {
      if (handleIdByActor.current.size === 0) return;
      const w = where(e);
      const id = w ? pickAt(w) : null;
      if (!id) return;
      e.preventDefault(); e.stopPropagation();
      onHandleDoubleClickRef.current?.(id);
    };
    const opts = { capture: true } as const;
    el.addEventListener("pointerdown", onDown, opts);
    el.addEventListener("pointermove", onPointer, opts);
    el.addEventListener("pointerup", onPointer, opts);
    el.addEventListener("pointercancel", onPointer, opts);
    el.addEventListener("lostpointercapture", onPointer, opts);
    el.addEventListener("dblclick", onDbl, opts);
    return () => {
      el.removeEventListener("pointerdown", onDown, opts);
      el.removeEventListener("pointermove", onPointer, opts);
      el.removeEventListener("pointerup", onPointer, opts);
      el.removeEventListener("pointercancel", onPointer, opts);
      el.removeEventListener("lostpointercapture", onPointer, opts);
      el.removeEventListener("dblclick", onDbl, opts);
      window.removeEventListener("keydown", onKey, opts);
      window.removeEventListener("pointerup", onWindowUp, opts);
      window.removeEventListener("pointercancel", onWindowUp, opts);
      picker.delete();
    };
  }, []);

  // ── Planos de corte: rectángulos sin iluminación, fuera del encuadre ────── #
  //
  // Se añaden después de encuadrar la cámara (igual que los marcadores) y no
  // entran en sceneDiagonal, así que dibujarlos o quitarlos no mueve la vista.
  // No se pueden seleccionar: el clic debe llegar a la malla que hay detrás.
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    planeActors.current.forEach((a) => h.renderer.removeActor(a));
    planeActors.current = [];
    for (const p of planes) {
      const pts = new Float32Array(p.corners.flat());
      const mk = (cells: "lines" | "polys", data: number[], opacity: number) => {
        const pd = vtkPolyData.newInstance();
        pd.getPoints().setData(pts, 3);
        if (cells === "lines") pd.getLines().setData(new Uint32Array(data));
        else pd.getPolys().setData(new Uint32Array(data));
        const mapper = vtkMapper.newInstance();
        mapper.setInputData(pd);
        const actor = vtkActor.newInstance();
        actor.setMapper(mapper);
        const prop = actor.getProperty();
        prop.setColor(...p.color);
        prop.setOpacity(opacity);
        prop.setLighting(false);
        if (cells === "lines") prop.setLineWidth(1);
        actor.setPickable(false);
        // Los rectángulos abarcan todo el volumen: no deben dictar el encuadre
        // ni la escala de los marcadores (computeVisiblePropBounds los ignora).
        actor.setUseBounds(false);
        h.renderer.addActor(actor);
        planeActors.current.push(actor);
      };
      // N vértices: 4 en los planos de índice, de 3 a 6 en el plano libre
      // (su corte con la caja). El polígono es convexo, así que una sola celda basta.
      const n = p.corners.length;
      const ids = Array.from({ length: n }, (_, i) => i);
      mk("polys", [n, ...ids], 0.06);
      mk("lines", [n + 1, ...ids, 0], 0.85);
    }
    h.renderWindow.render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, planeKey]);

  // ── Previa del corte por plano: se recorta el render, no se dibuja nada ─── #
  //
  // Recortar dice QUÉ se va: arrastrando la caja la parte condenada
  // desaparece, y «Recortar» solo confirma lo que ya se está viendo. Es
  // barato: los mappers de vtk.js llevan planos de recorte y no hay que
  // volver a leer la malla.
  const boxKey = boxPreview
    ? `${boxPreview.min.join(",")}|${boxPreview.max.join(",")}`
    : "";
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    for (const m of layerMappers.current) {
      try { m.removeAllClippingPlanes(); } catch { /* mapper ya destruido */ }
    }
    if (boxPreview) {
      // Seis planos, uno por cara. Cada eje se recorta por los dos lados, así
      // que las tres dimensiones se ven a la vez en vez de una cada vez.
      const { min, max } = boxPreview;
      const caras: [[number, number, number], [number, number, number]][] = [
        [[min[0], 0, 0], [1, 0, 0]], [[max[0], 0, 0], [-1, 0, 0]],
        [[0, min[1], 0], [0, 1, 0]], [[0, max[1], 0], [0, -1, 0]],
        [[0, 0, min[2]], [0, 0, 1]], [[0, 0, max[2]], [0, 0, -1]],
      ];
      for (const m of layerMappers.current) {
        for (const [origen, normal] of caras) {
          const pl = vtkPlane.newInstance();
          pl.setOrigin(...origen);
          pl.setNormal(...normal);
          try { m.addClippingPlane(pl); } catch { /* idem */ }
        }
      }
    }
    h.renderWindow.render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, boxKey]);

  // ── Crop ROI preview: a translucent sphere/box so the crop is not blind ──── #
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    if (cropActor.current) { h.renderer.removeActor(cropActor.current); cropActor.current = null; }

    if (cropPreview && cropPreview.radius > 0) {
      const { center, radius, shape, invert } = cropPreview;
      const src = shape === "sphere"
        ? vtkSphereSource.newInstance({ center, radius, thetaResolution: 32, phiResolution: 32 })
        : vtkCubeSource.newInstance({ center, xLength: radius * 2, yLength: radius * 2, zLength: radius * 2 });
      const mapper = vtkMapper.newInstance();
      mapper.setInputConnection(src.getOutputPort());
      const actor = vtkActor.newInstance();
      actor.setMapper(mapper);
      const prop = actor.getProperty();
      // Red = the ROI is removed; cyan = the ROI is kept.
      prop.setColor(invert ? 0.95 : 0.25, invert ? 0.30 : 0.85, invert ? 0.30 : 0.95);
      prop.setOpacity(0.22);
      prop.setEdgeVisibility(true);
      prop.setEdgeColor(invert ? 0.98 : 0.4, invert ? 0.5 : 0.95, invert ? 0.5 : 1.0);
      prop.setLineWidth(1);
      actor.setPickable(false);   // never intercept surface picks
      h.renderer.addActor(actor);
      cropActor.current = actor;
    }
    h.renderWindow.render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, cropKey]);

  // ── La caja de recorte, dibujada ──────────────────────────────────────── #
  //
  // El corte por plano recortaba la malla y no dibujaba NADA: había que deducir
  // dónde estaba el plano por lo que desaparecía. Aquí la caja se ve, así que
  // sabes por dónde vas a cortar antes de cortar, y en los tres ejes a la vez.
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    if (boxActor.current) { h.renderer.removeActor(boxActor.current); boxActor.current = null; }

    if (boxPreview) {
      const { min, max } = boxPreview;
      const src = vtkCubeSource.newInstance({
        center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
        xLength: Math.max(max[0] - min[0], 0.01),
        yLength: Math.max(max[1] - min[1], 0.01),
        zLength: Math.max(max[2] - min[2], 0.01),
      });
      const mapper = vtkMapper.newInstance();
      mapper.setInputConnection(src.getOutputPort());
      const actor = vtkActor.newInstance();
      actor.setMapper(mapper);
      const prop = actor.getProperty();
      // Solo aristas: una caja rellena taparía justo la malla que hay que ver.
      prop.setRepresentation(1);
      prop.setColor(0.95, 0.75, 0.2);
      prop.setLineWidth(2);
      prop.setOpacity(0.9);
      actor.setPickable(false);
      h.renderer.addActor(actor);
      boxActor.current = actor;
    }
    h.renderWindow.render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, boxKey]);

  // El svg va al lado del contenedor y no dentro: vtk.js mete su lienzo en el
  // contenedor y quedaría encima de los rótulos.
  return (
    <>
      <div ref={containerRef} style={{ position: "absolute", inset: 0 }} />
      {labels.length > 0 && (
        <svg ref={labelSvg} className="hud-anot" aria-hidden="true">
          {labels.map((l, i) => <text key={i} fill={l.color} display="none">{l.text}</text>)}
        </svg>
      )}
    </>
  );
}


/** Azul → gris → rojo, con una franja gris de ±`deadband` alrededor de 0. */
/** Escala secuencial (mapaCalibre) de `desde` a `hasta`; fuera, el color del extremo. */
/** Cómo colorea el mapper una malla según los escalares de su capa. Se llama al
 *  construir la capa y al sustituir su geometría: el color depende de que la
 *  malla traiga el campo, y la nueva puede traerlo aunque la anterior no. */
function configurarEscalares(mapper: vtkMapper, poly: ReturnType<typeof vtkPolyData.newInstance>, scalars: MeshLayer["scalars"]): void {
  if (scalars && "array" in scalars) {
    // Color directo por vértice: el servidor ya decidió el color de cada punto
    // (categoría y presión), así la leyenda y la malla no pueden discrepar.
    poly.getPointData().setActiveScalars(scalars.array);
    mapper.setScalarVisibility(true);
    mapper.setColorModeToDirectScalars();
  } else if (scalars && poly.getPointData().getArrayByName(scalars.name)) {
    mapper.setLookupTable("secuencial" in scalars
      ? sequentialLut(scalars.secuencial)
      : divergingLut(scalars.range, scalars.deadband ?? 0, scalars.invert));
    mapper.setUseLookupTableScalarRange(true);
    mapper.setScalarModeToUsePointFieldData();
    mapper.setColorByArrayName(scalars.name);
    mapper.setColorModeToMapScalars();
    mapper.setScalarVisibility(true);
  } else {
    mapper.setScalarVisibility(false); // color liso, sin mapa
  }
}

export function sequentialLut([desde, hasta]: readonly [number, number]) {
  const lut = vtkColorTransferFunction.newInstance();
  const n = MAPA_SECUENCIAL.length;
  MAPA_SECUENCIAL.forEach((c, i) => lut.addRGBPoint(desde + (hasta - desde) * (i / (n - 1)), ...c));
  lut.setMappingRange(desde, hasta);
  lut.updateRange();
  return lut;
}

export function divergingLut(range: number, deadband: number, invert = false) {
  const r = Math.max(range, 1e-3);
  const d = Math.min(Math.max(deadband, 0), r * 0.9);
  const lut = vtkColorTransferFunction.newInstance();
  const { gris: grey, azul: blue, rojo: red } = MAPA_DIVERGENTE;
  lut.addRGBPoint(-r, ...(invert ? red : blue));
  lut.addRGBPoint(-d, ...grey);
  lut.addRGBPoint(d, ...grey);
  lut.addRGBPoint(r, ...(invert ? blue : red));
  lut.setMappingRange(-r, r);
  lut.updateRange();
  return lut;
}
