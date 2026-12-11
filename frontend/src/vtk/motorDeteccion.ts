/* «Ver la detección», el reloj: lleva la película fotograma a fotograma sobre la
   escena que le prestan, mueve los cortes con la franja y la cámara en la visita,
   y avisa al HUD solo cuando cambia lo que dice. Sin React: ningún fotograma
   repinta el visor. */
import type { PeliculaEnEscena } from "./escenaDeteccion";
import type { Vec3 } from "./geometry";
import type { CameraController } from "./MeshView";
import {
  BARRIDO_MS, VISITA_QUIETA_MS, VUELO_MS, cronologia, fotograma, fotogramaVisita,
  type EstadoHudDeteccion, type Fotograma, type Guion,
} from "./secuenciaDeteccion";

/** Giro lento alrededor del árbol mientras se recorre, y del sitio que se visita. */
const GIRO_ARBOL_GRADOS_S = 5;
const GIRO_VISITA_GRADOS_S = 8;
/** El vuelo de entrada, al árbol entero, mientras la franja aún no ha llegado. */
const VUELO_INICIAL_MS = 900;
/** Los cortes, como mucho doce veces por segundo: cada uno repinta los tres. */
const CORTE_MS = 1000 / 12;
/** Un tirón no se come la película: lo que pase de aquí en un fotograma no cuenta. */
const TOPE_MS = 50;

export interface MotorDeteccion {
  /** De las partes 1 y 2 a la visita; en la visita, nada. */
  saltar(): void;
  /** Al sitio `paso` más allá (−1, el de antes), dando la vuelta. */
  mover(paso: number): void;
  parar(): void;
}

export function crearMotorDeteccion(o: {
  guion: Guion;
  escena: Pick<PeliculaEnEscena, "tramo" | "eje" | "centro" | "pintar">;
  camara: Pick<CameraController, "setView" | "frame" | "girar">;
  enfocar: (p: Vec3) => void;
  publicar: (e: EstadoHudDeteccion) => void;
  /** Con movimiento reducido: directo a la visita, sin vuelos. */
  reducido: boolean;
}): MotorDeteccion {
  const { guion, escena, camara } = o;
  const { eje, centro } = escena;
  const sobre = (p: Vec3) => p[0] * eje[0] + p[1] * eje[1] + p[2] * eje[2];
  const c = cronologia(guion, escena.tramo, guion.sitios.map((s) => sobre(s.p)));
  let raf = 0, t = 0, previo: number | null = null, ultimoCorte = -Infinity;
  let visita: { i: number; desde: Fotograma; t0: number } | null = null;
  let pintado: Fotograma = fotograma(guion, c, 0)!.f;
  let dicho = "";

  const decir = (e: EstadoHudDeteccion) => {
    const clave = JSON.stringify(e);
    if (clave === dicho) return;
    dicho = clave;
    o.publicar(e);
  };
  const pintar = (f: Fotograma, giro = 0) => { pintado = f; escena.pintar(f, giro); };
  const seguir = () => { previo = null; cancelAnimationFrame(raf); raf = requestAnimationFrame(paso); };

  function visitar(i: number) {
    const s = guion.sitios[i];
    visita = { i, desde: pintado, t0: t };
    camara.frame(s.p, s.radioMm, { volar: !o.reducido, ms: VUELO_MS });
    camara.girar(GIRO_VISITA_GRADOS_S);
    o.enfocar(s.p);
    decir({ fase: "visita", titulo: null, cuenta: null, sitio: i });
    if (o.reducido) pintar(fotogramaVisita(guion, pintado, i, VISITA_QUIETA_MS));
    else seguir();
  }

  function paso(ahora: number) {
    const dt = previo === null ? 0 : Math.min(TOPE_MS, ahora - previo);
    previo = ahora;
    t += dt;
    if (visita) {
      pintar(fotogramaVisita(guion, visita.desde, visita.i, t - visita.t0));
      // Encendido y sin onda: desde aquí solo gira la cámara, que va por su cuenta.
      if (t - visita.t0 >= VISITA_QUIETA_MS) return;
    } else {
      const x = fotograma(guion, c, t);
      if (!x) { visitar(0); return; }
      pintar(x.f, (GIRO_ARBOL_GRADOS_S * dt) / 1000);
      decir(x.hud);
      if (t <= BARRIDO_MS && t - ultimoCorte >= CORTE_MS) {
        ultimoCorte = t;
        const { desde, hasta } = escena.tramo;
        const d = Math.min(hasta, Math.max(desde, x.f.frente ?? hasta)) - sobre(centro);
        o.enfocar([centro[0] + eje[0] * d, centro[1] + eje[1] * d, centro[2] + eje[2] * d]);
      }
    }
    raf = requestAnimationFrame(paso);
  }

  if (o.reducido) visitar(0);
  else {
    // Sin esperar al primer fotograma: las zonas no asoman ni un instante.
    pintar(pintado);
    decir(fotograma(guion, c, 0)!.hud);
    camara.setView("fit", { volar: true, ms: VUELO_INICIAL_MS });
    seguir();
  }

  return {
    saltar: () => { if (!visita) visitar(0); },
    mover: (n) => {
      const total = guion.sitios.length;
      if (visita) visitar((visita.i + n + total) % total);
    },
    parar: () => { cancelAnimationFrame(raf); camara.girar(null); },
  };
}
