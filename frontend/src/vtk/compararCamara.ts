import type { CameraController, CameraState } from "./MeshView";

type Lado = 0 | 1;

export interface DepsSincronia {
  raf: (fn: () => void) => number;
  cancelRaf: (id: number) => void;
}

export interface Sincronia {
  registrar(lado: Lado, c: CameraController | null): void;
  /** Se conecta al `onCameraChange` de cada MeshView. */
  alCambiar(lado: Lado): void;
  encuadrar(estado: CameraState): void;
  destruir(): void;
}

/** Dos escenas con la misma cámara: la que el usuario mueve lidera y la otra
 *  la copia, como mucho una vez por fotograma. Mientras se escribe en la
 *  seguidora su propio `onCameraChange` se ignora (marca de líder), así no hay bucle. */
export function crearSincronia(deps: DepsSincronia): Sincronia {
  const camaras: [CameraController | null, CameraController | null] = [null, null];
  let lider: Lado | null = null;
  let rafId: number | null = null;
  // Escena que se está escribiendo ahora mismo; sus avisos son eco.
  let escribiendo: Lado | null = null;

  function aplicar(): void {
    rafId = null;
    if (lider === null) return;
    const origen = lider;
    const destino: Lado = origen === 0 ? 1 : 0;
    lider = null;
    const estado = camaras[origen]?.getState();
    const cam = camaras[destino];
    if (!estado || !cam) return;
    escribiendo = destino;
    try {
      cam.setState(estado);
    } finally {
      escribiendo = null;
    }
  }

  return {
    registrar(lado, c) {
      camaras[lado] = c;
    },
    alCambiar(lado) {
      if (escribiendo === lado) return;
      lider = lado;
      if (rafId === null) rafId = deps.raf(aplicar);
    },
    encuadrar(estado) {
      for (const lado of [0, 1] as const) {
        const cam = camaras[lado];
        if (!cam) continue;
        escribiendo = lado;
        try {
          cam.setState(estado);
        } finally {
          escribiendo = null;
        }
      }
    },
    destruir() {
      if (rafId !== null) deps.cancelRaf(rafId);
      rafId = null;
      lider = null;
    },
  };
}
