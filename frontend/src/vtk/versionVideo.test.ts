import { describe, expect, it } from "vitest";
import {
  VERSION_CASO,
  VERSION_NAVARRO,
  duracionConMarcaMs,
  duracionMarcaMs,
  momentoDelVideo,
} from "./versionVideo";

describe("versiones del vídeo", () => {
  it("el vídeo Navarro lleva entrada y salida de logos con la duración de la brief", () => {
    expect(VERSION_NAVARRO.familias).toEqual(["clips"]);
    expect(VERSION_NAVARRO.neutro).toBe(true);
    expect(VERSION_NAVARRO.entrada).toEqual([
      { logo: "skullapp", duracionMs: 3200 },
      { logo: "navarro", duracionMs: 2800 },
    ]);
    expect(VERSION_NAVARRO.salida).toEqual([
      { logo: "navarro", duracionMs: 2200, rapido: true },
      { logo: "skullapp", duracionMs: 3000 },
    ]);
    expect(VERSION_NAVARRO.prefijoFichero).toBe("prospective-navarro");
    expect(VERSION_NAVARRO.nombre).toBe("Vídeo Navarro");
    expect(VERSION_NAVARRO.icono).toBe("SPARKLE");
  });

  it("el vídeo del caso no tiene familias, ni neutralidad, ni logos", () => {
    expect(VERSION_CASO.id).toBe("caso");
    expect(VERSION_CASO.familias).toBeNull();
    expect(VERSION_CASO.neutro).toBe(false);
    expect(VERSION_CASO.entrada).toEqual([]);
    expect(VERSION_CASO.salida).toEqual([]);
    expect(VERSION_CASO.prefijoFichero).toBe("prospective");
    expect(VERSION_CASO.nombre).toBe("Vídeo del caso");
    expect(VERSION_CASO.icono).toBe("VIDEO");
  });
});

describe("duracionMarcaMs y duracionConMarcaMs", () => {
  it("suma los tramos de la marca", () => {
    expect(duracionMarcaMs([])).toBe(0);
    expect(duracionMarcaMs(VERSION_NAVARRO.entrada)).toBe(6000);
    expect(duracionMarcaMs(VERSION_NAVARRO.salida)).toBe(5200);
  });

  it("entrada + caso + salida", () => {
    expect(duracionConMarcaMs(VERSION_NAVARRO, 40000)).toBe(51200);
  });

  it("sin marca, la duración es la del caso", () => {
    expect(duracionConMarcaMs(VERSION_CASO, 1234)).toBe(1234);
    expect(duracionConMarcaMs(VERSION_CASO, 0)).toBe(0);
  });
});

describe("momentoDelVideo con el vídeo Navarro (caso de 40000 ms)", () => {
  const casoMs = 40000;

  it("el primer instante es el primer logo", () => {
    expect(momentoDelVideo(VERSION_NAVARRO, casoMs, 0)).toEqual({
      fase: "marca",
      tramo: { logo: "skullapp", duracionMs: 3200 },
      tLocalMs: 0,
    });
  });

  it("dentro de la entrada, el segundo logo empieza en su instante exacto", () => {
    expect(momentoDelVideo(VERSION_NAVARRO, casoMs, 3300)).toEqual({
      fase: "marca",
      tramo: { logo: "navarro", duracionMs: 2800 },
      tLocalMs: 100,
    });
  });

  it("el instante de frontera pertenece al tramo siguiente", () => {
    expect(momentoDelVideo(VERSION_NAVARRO, casoMs, 3200)).toEqual({
      fase: "marca",
      tramo: { logo: "navarro", duracionMs: 2800 },
      tLocalMs: 0,
    });
  });

  it("con la entrada ya pasada, es el caso", () => {
    expect(momentoDelVideo(VERSION_NAVARRO, casoMs, 6000)).toEqual({ fase: "caso", tCasoMs: 0 });
  });

  it("el último instante del caso sigue siendo caso", () => {
    expect(momentoDelVideo(VERSION_NAVARRO, casoMs, 45999)).toEqual({ fase: "caso", tCasoMs: 39999 });
  });

  it("al empezar la salida, el logo rápido arranca en 0", () => {
    expect(momentoDelVideo(VERSION_NAVARRO, casoMs, 46000)).toEqual({
      fase: "marca",
      tramo: { logo: "navarro", duracionMs: 2200, rapido: true },
      tLocalMs: 0,
    });
  });

  it("pasado el final, se queda en el último instante del último tramo", () => {
    expect(momentoDelVideo(VERSION_NAVARRO, casoMs, 60000)).toEqual({
      fase: "marca",
      tramo: { logo: "skullapp", duracionMs: 3000 },
      tLocalMs: 2999,
    });
  });

  it("un instante negativo se trata como el inicio", () => {
    expect(momentoDelVideo(VERSION_NAVARRO, casoMs, -5)).toEqual({
      fase: "marca",
      tramo: { logo: "skullapp", duracionMs: 3200 },
      tLocalMs: 0,
    });
  });
});

describe("momentoDelVideo con el vídeo del caso", () => {
  it("el tiempo pasa tal cual al caso", () => {
    expect(momentoDelVideo(VERSION_CASO, 60000, 1234)).toEqual({ fase: "caso", tCasoMs: 1234 });
  });

  it("sin clamp: pasado el final sigue dando el tiempo bruto", () => {
    expect(momentoDelVideo(VERSION_CASO, 1000, 1500)).toEqual({ fase: "caso", tCasoMs: 1500 });
  });
});
