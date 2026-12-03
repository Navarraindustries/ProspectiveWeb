/* Captura del 3D para el informe, sea cual sea la distribución del visor.

   Si la escena ocupa un hueco lateral pequeño, capturarla allí mete en el PDF
   una miniatura. Así que, si la escena no es la principal, se sube al hueco
   principal, se espera a que el lienzo tome el tamaño nuevo (el visor dice
   cuántos fotogramas), se captura y se vuelve a la distribución de antes. La
   rejilla ya no remonta las vistas al repartirlas, así que la captura
   registrada sigue siendo válida: no hay que esperar a que se registre otra.

   Sin vtk.js ni React: el visor pone las piezas y esto solo las ordena, para
   poder probar la secuencia con funciones falsas. */

export type CaptureFn = () => Promise<string | null>;

export interface CaptureLayoutDeps {
  /** ¿Está la escena en el hueco principal? */
  sceneIsMain: () => boolean;
  /** La captura de la escena; siempre registrada porque ya no se remonta
   *  (null solo si la escena aún no tiene nada en pantalla). */
  current: () => CaptureFn | null;
  /** Sube la escena al principal. */
  promote: () => void;
  /** Deja la distribución como estaba antes de promover. */
  restore: () => void;
  /** Resuelve cuando el lienzo ya tiene el tamaño del principal. */
  nextFrame: () => Promise<void>;
}

export async function captureWithLayout(d: CaptureLayoutDeps): Promise<string | null> {
  const cap = d.current();
  if (!cap) return null;
  if (d.sceneIsMain()) return cap();
  // La escena ya no se remonta al subir: basta con que el lienzo tome el
  // tamaño del hueco principal antes de leerlo.
  d.promote();
  try {
    await d.nextFrame();
    return await cap();
  } finally {
    // Pase lo que pase (captura fallida), el usuario recupera la distribución
    // que tenía.
    d.restore();
  }
}

/* Lo que el visor enseña y la foto del informe no lleva: la piel y el cráneo
   (son contexto, y la piel es la cara del paciente), la pieza del modelo del
   puerto (casi opaca, tapa la lesión que queda junto a la boca: en la foto el
   puerto es su cilindro translúcido) y la vista por el tubo (la foto es de la
   escena, no de dentro del puerto). Las dos primeras son un solo «modo foto»
   del visor, que se pone y se quita de una vez. */
export interface FotoSinContextoDeps {
  /** ¿Está el deslizador «Cabeza» por debajo de 1? Lo pedido, no lo que se ve
   *  en este instante: dentro de la vista por el tubo la piel está oculta y
   *  vuelve en cuanto se sale, que es justo lo que hace esta foto. */
  cabezaPedida: () => boolean;
  /** ¿Hay una pieza del modelo del puerto en la escena? Como la cabeza, la que
   *  hay y no la que se ve: dentro de la vista por el tubo no se pinta. */
  piezaDelPuerto: () => boolean;
  /** Pone el visor en modo foto del informe (sin piel ni cráneo, y el cilindro
   *  en lugar de la pieza); devuelve cómo dejarlo como estaba. */
  modoFoto: () => () => void;
  enTubo: () => boolean;
  /** Sale de la vista por el tubo con la cámara ya de vuelta en la de antes
   *  de entrar (de golpe, sin el vuelo de la salida normal). No se vuelve a entrar. */
  salirDelTubo: () => void;
  /** Resuelve cuando la escena ya se ha pintado sin lo que se quitó. */
  nextFrame: () => Promise<void>;
}

/** `capturar` en modo foto y fuera del tubo. El modo se pone primero: al salir
 *  del tubo la cabeza y la pieza volverían a pintarse. Sin nada que quitar no
 *  se pone, y la foto no espera. Pase lo que pase, la escena vuelve. */
export async function fotoSinContexto<T>(d: FotoSinContextoDeps, capturar: () => Promise<T>): Promise<T> {
  const quitarModoFoto = d.cabezaPedida() || d.piezaDelPuerto() ? d.modoFoto() : null;
  try {
    const dentro = d.enTubo();
    if (dentro) d.salirDelTubo();
    if (quitarModoFoto || dentro) await d.nextFrame();
    return await capturar();
  } finally {
    quitarModoFoto?.();
  }
}
