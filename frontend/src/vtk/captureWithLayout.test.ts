import { describe, expect, it } from "vitest";
import { captureWithLayout, fotoSinContexto, type CaptureLayoutDeps, type FotoSinContextoDeps } from "./captureWithLayout";

function fakeDeps(over: Partial<CaptureLayoutDeps>, log: string[]): CaptureLayoutDeps {
  return {
    sceneIsMain: () => false,
    current: () => null,
    promote: () => { log.push("promote"); },
    restore: () => { log.push("restore"); },
    nextFrame: async () => { log.push("frame"); },
    ...over,
  };
}

describe("captureWithLayout", () => {
  it("con la escena en principal captura directamente", async () => {
    const log: string[] = [];
    const deps = fakeDeps({ sceneIsMain: () => true, current: () => async () => { log.push("capture"); return "data:main"; } }, log);
    await expect(captureWithLayout(deps)).resolves.toBe("data:main");
    expect(log).toEqual(["capture"]);
  });
  it("sin captura registrada devuelve null sin tocar la distribución", async () => {
    const log: string[] = [];
    await expect(captureWithLayout(fakeDeps({}, log))).resolves.toBeNull();
    expect(log).toEqual([]);
  });
  it("si la escena no es principal: sube, espera un fotograma, captura con el lienzo grande y restaura", async () => {
    const log: string[] = [];
    const deps = fakeDeps({ current: () => async () => { log.push("capture"); return "data:big"; } }, log);
    await expect(captureWithLayout(deps)).resolves.toBe("data:big");
    expect(log).toEqual(["promote", "frame", "capture", "restore"]);
  });
  it("restaura aunque la captura falle", async () => {
    const log: string[] = [];
    const deps = fakeDeps({ current: () => async () => { throw new Error("gl"); } }, log);
    await expect(captureWithLayout(deps)).rejects.toThrow("gl");
    expect(log).toEqual(["promote", "frame", "restore"]);
  });
});

/* La foto del informe no lleva la piel ni el cráneo, no enseña la pieza del
   modelo del puerto (ahí el puerto es su cilindro translúcido) ni se toma desde
   dentro del tubo. Lo que se decide y en qué orden; el visor pone las piezas. */
describe("fotoSinContexto", () => {
  function piezas(e: { cabezaPedida: boolean; enTubo: boolean; piezaDelPuerto?: boolean }, log: string[], over: Partial<FotoSinContextoDeps> = {}): FotoSinContextoDeps {
    let dentro = e.enTubo;
    return {
      cabezaPedida: () => e.cabezaPedida,
      piezaDelPuerto: () => !!e.piezaDelPuerto,
      modoFoto: () => { log.push("modo foto"); return () => { log.push("fin del modo foto"); }; },
      enTubo: () => dentro,
      salirDelTubo: () => { log.push("salir del tubo"); dentro = false; },
      nextFrame: async () => { log.push("frame"); },
      ...over,
    };
  }
  const foto = (log: string[]) => async () => { log.push("capture"); return "data:foto"; };

  it("con el deslizador en «solo vasos», el puerto genérico y fuera del tubo es la captura de siempre, sin esperas", async () => {
    const log: string[] = [];
    await expect(fotoSinContexto(piezas({ cabezaPedida: false, enTubo: false }, log), foto(log))).resolves.toBe("data:foto");
    expect(log).toEqual(["capture"]);
  });

  it("con el deslizador por debajo de 1 pone el modo foto (sin cabeza), deja pintar, captura y lo quita", async () => {
    const log: string[] = [];
    await expect(fotoSinContexto(piezas({ cabezaPedida: true, enTubo: false }, log), foto(log))).resolves.toBe("data:foto");
    expect(log).toEqual(["modo foto", "frame", "capture", "fin del modo foto"]);
  });

  it("con la pieza de un modelo en la escena, aunque la cabeza esté en «solo vasos»: modo foto (el cilindro en su lugar), deja pintar, captura y la pieza vuelve", async () => {
    const log: string[] = [];
    await expect(fotoSinContexto(piezas({ cabezaPedida: false, enTubo: false, piezaDelPuerto: true }, log), foto(log))).resolves.toBe("data:foto");
    expect(log).toEqual(["modo foto", "frame", "capture", "fin del modo foto"]);
  });

  it("con cabeza y pieza a la vez es un solo modo foto: se pone una vez y se quita una vez", async () => {
    const log: string[] = [];
    await fotoSinContexto(piezas({ cabezaPedida: true, enTubo: false, piezaDelPuerto: true }, log), foto(log));
    expect(log).toEqual(["modo foto", "frame", "capture", "fin del modo foto"]);
  });

  it("dentro del tubo la piel no se ve, pero está pedida: el modo foto se pone ANTES de salir, o volvería justo para la foto", async () => {
    const log: string[] = [];
    await fotoSinContexto(piezas({ cabezaPedida: true, enTubo: true }, log), foto(log));
    expect(log).toEqual(["modo foto", "salir del tubo", "frame", "capture", "fin del modo foto"]);
  });

  it("lo mismo con la pieza: dentro del tubo no se pinta, y al salir volvería a taparlo todo justo para la foto", async () => {
    const log: string[] = [];
    await fotoSinContexto(piezas({ cabezaPedida: false, enTubo: true, piezaDelPuerto: true }, log), foto(log));
    expect(log).toEqual(["modo foto", "salir del tubo", "frame", "capture", "fin del modo foto"]);
  });

  it("dentro del tubo con «solo vasos» y el puerto genérico: sale, espera a que la escena se pinte desde fuera y captura; no vuelve a entrar", async () => {
    const log: string[] = [];
    const p = piezas({ cabezaPedida: false, enTubo: true }, log);
    await fotoSinContexto(p, foto(log));
    expect(log).toEqual(["salir del tubo", "frame", "capture"]);
    expect(p.enTubo()).toBe(false);
  });

  it("quita el modo foto aunque la captura falle, o falle la salida del tubo: la cabeza y la pieza vuelven", async () => {
    for (const e of [{ cabezaPedida: true }, { cabezaPedida: false, piezaDelPuerto: true }]) {
      const log: string[] = [];
      await expect(fotoSinContexto(piezas({ ...e, enTubo: false }, log), async () => { throw new Error("gl"); })).rejects.toThrow("gl");
      expect(log).toEqual(["modo foto", "frame", "fin del modo foto"]);
      log.length = 0;
      const rota = piezas({ ...e, enTubo: true }, log, { salirDelTubo: () => { throw new Error("cámara"); } });
      await expect(fotoSinContexto(rota, foto(log))).rejects.toThrow("cámara");
      expect(log).toEqual(["modo foto", "fin del modo foto"]);
    }
  });
});
