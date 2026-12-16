/* El modelo del puerto en la escena: dónde se coloca la malla (origen en la
   boca B, +Z hacia la entrada A, giro alrededor del eje), por dónde viaja en el
   ensayo de colocación y lo que el panel dice de su largo. */
import { describe, expect, it } from "vitest";
import type { PortModelOut } from "../api/types";
import { applyPoint } from "./clipPose";
import type { Vec3 } from "./geometry";
import { hexToRgb01 } from "./planeColors";
import { PUERTO_HEX, PUERTO_VACIO, type PuertoLocal } from "./puerto";
import { cilindroEnEscena, cilindroPorElTubo, escenaDelPuerto, OPACIDAD_PUERTO } from "./puertoEscena";
import {
  alcanceDelTubo, ANTES_DE_LA_ENTRADA_MM, capaDelModelo, ID_MODELO_PUERTO, matrizDelModelo, matrizEnElEnsayo,
  modeloElegido, OPACIDAD_MODELO, piezaALaVista, puntaEnElEnsayo, recorridoDeColocacionMm, segundosDeColocacion, piezaAMedida,
} from "./puertoModelo";

const cerca = (p: readonly number[], q: readonly number[], digitos = 6) => {
  expect(p).toHaveLength(q.length);
  p.forEach((v, i) => expect(v).toBeCloseTo(q[i], digitos));
};
const resta = (p: Vec3, q: Vec3): Vec3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const largo = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
const unitario = (v: Vec3): Vec3 => { const l = largo(v); return [v[0] / l, v[1] / l, v[2] / l]; };
const punto = (m: number[], p: Vec3) => applyPoint(m, p);

// Un eje cualquiera, sin nada alineado con los de coordenadas.
const A: Vec3 = [12, -30, 55];
const B: Vec3 = [40, 5, 20];
const HACIA_A = unitario(resta(A, B));

const modelo = (extra: Partial<PortModelOut> = {}): PortModelOut => ({
  id: "tubo-70", name: "Tubo 70 mm", lumen_mm: [13, 8], tube_length_mm: 70, tip_outer_mm: [15.6, 10.6],
  total_length_mm: 96, measured_tube_length_mm: 69.8, triangles: 70000, valid: true, reason: "",
  mesh_url: "/api/port/models/tubo-70/mesh?v=abc", ...extra,
});
const conAB: PuertoLocal = { ...PUERTO_VACIO, a: A, b: B, modeloId: "tubo-70", giroGrados: 30 };

describe("matrizDelModelo", () => {
  it("el origen de la malla (el centro de la punta) va a la boca B", () => {
    cerca(punto(matrizDelModelo(A, B, 0), [0, 0, 0]), B);
    cerca(punto(matrizDelModelo(A, B, 137), [0, 0, 0]), B);
  });

  it("el +Z de la malla (de la punta al cabezal) apunta a la entrada A", () => {
    const m = matrizDelModelo(A, B, 0);
    cerca(resta(punto(m, [0, 0, 1]), B), HACIA_A);
    // A cae sobre el eje de la pieza, a la profundidad A→B de la punta.
    cerca(punto(m, [0, 0, largo(resta(A, B))]), A);
  });

  it("el giro rota alrededor del eje: no mueve los puntos del eje y gira los demás ese ángulo", () => {
    const sin = matrizDelModelo(A, B, 0), con = matrizDelModelo(A, B, 90);
    cerca(punto(con, [0, 0, 25]), punto(sin, [0, 0, 25]));
    // El eje mayor del óvalo (+X de la malla) acaba donde estaba el +Y.
    cerca(punto(con, [1, 0, 0]), punto(sin, [0, 1, 0]));
    // Y sigue perpendicular al eje.
    const x = resta(punto(con, [1, 0, 0]), B);
    expect(x[0] * HACIA_A[0] + x[1] * HACIA_A[1] + x[2] * HACIA_A[2]).toBeCloseTo(0, 9);
    cerca(punto(matrizDelModelo(A, B, 360), [3, 2, 1]), punto(sin, [3, 2, 1]));
  });

  it("es una transformación rígida: conserva las distancias (la pieza no se deforma)", () => {
    const m = matrizDelModelo(A, B, 73);
    expect(largo(resta(punto(m, [7, -2, 30]), punto(m, [-1, 4, 2])))).toBeCloseTo(largo([8, -6, 28]), 9);
    expect(m.slice(12)).toEqual([0, 0, 0, 1]);
  });

  it("con la entrada justo debajo de la boca (eje −z) tampoco se degenera", () => {
    const m = matrizDelModelo([5, 5, 0], [5, 5, 40], 0);
    cerca(punto(m, [0, 0, 40]), [5, 5, 0]);
    for (const v of m) expect(Number.isFinite(v)).toBe(true);
  });

  it("con A = B no da NaN: la pieza queda en B, sin inclinar", () => {
    const m = matrizDelModelo(B, B, 45);
    for (const v of m) expect(Number.isFinite(v)).toBe(true);
    cerca(punto(m, [0, 0, 0]), B);
    cerca(resta(punto(m, [0, 0, 1]), B), [0, 0, 1]);
  });

  it("un giro que no es un número cuenta como 0", () => {
    cerca(matrizDelModelo(A, B, Number.NaN), matrizDelModelo(A, B, 0));
  });
});

describe("puntaEnElEnsayo", () => {
  it("empieza sobre el eje, 80 mm antes de la entrada A (fuera de la cabeza)", () => {
    const inicio = puntaEnElEnsayo(A, B, 0);
    expect(ANTES_DE_LA_ENTRADA_MM).toBe(80);
    expect(largo(resta(inicio, A))).toBeCloseTo(80, 9);
    // Del lado de fuera: de la punta a A se va en el sentido A→B.
    cerca(unitario(resta(A, inicio)), unitario(resta(B, A)));
  });

  it("acaba con la punta en la boca B", () => {
    cerca(puntaEnElEnsayo(A, B, 1), B);
  });

  it("avanza sin retroceder y repartido por longitud", () => {
    let antes = Infinity;
    for (let k = 0; k <= 20; k++) {
      const resto = largo(resta(B, puntaEnElEnsayo(A, B, k / 20)));
      expect(resto).toBeLessThan(antes + 1e-9);
      antes = resto;
    }
    const total = recorridoDeColocacionMm(A, B);
    expect(total).toBeCloseTo(80 + largo(resta(B, A)), 9);
    expect(largo(resta(B, puntaEnElEnsayo(A, B, 0.25)))).toBeCloseTo(0.75 * total, 9);
  });

  it("fuera de [0, 1] se queda en los extremos, y un NaN en el inicio", () => {
    cerca(puntaEnElEnsayo(A, B, -3), puntaEnElEnsayo(A, B, 0));
    cerca(puntaEnElEnsayo(A, B, 7), B);
    cerca(puntaEnElEnsayo(A, B, Number.NaN), puntaEnElEnsayo(A, B, 0));
  });

  it("con A = B no da NaN", () => {
    for (const u of [0, 0.5, 1]) for (const v of puntaEnElEnsayo(B, B, u)) expect(Number.isFinite(v)).toBe(true);
    cerca(puntaEnElEnsayo(B, B, 1), B);
  });
});

describe("matrizEnElEnsayo", () => {
  it("lleva la punta al punto del recorrido con la orientación final todo el camino", () => {
    const final = matrizDelModelo(A, B, 30);
    for (const u of [0, 0.3, 0.8]) {
      const m = matrizEnElEnsayo(A, B, 30, u);
      cerca(punto(m, [0, 0, 0]), puntaEnElEnsayo(A, B, u));
      // Misma rotación: solo viaja la posición.
      cerca(resta(punto(m, [4, -2, 9]), punto(m, [0, 0, 0])), resta(punto(final, [4, -2, 9]), B));
    }
  });

  it("al final es exactamente la matriz de la pieza colocada", () => {
    cerca(matrizEnElEnsayo(A, B, 30, 1), matrizDelModelo(A, B, 30), 9);
  });
});

describe("segundosDeColocacion", () => {
  it("dura según lo que mide el recorrido, con suelo y techo", () => {
    // 80 mm de fuera más un tubo de 30, 50 o 70 mm: cada uno tarda distinto.
    expect(segundosDeColocacion(110)).toBeCloseTo(5.5, 9);
    expect(segundosDeColocacion(130)).toBeCloseTo(6.5, 9);
    expect(segundosDeColocacion(150)).toBeCloseTo(7.5, 9);
    expect(segundosDeColocacion(40)).toBe(4);
    expect(segundosDeColocacion(900)).toBe(8);
    expect(segundosDeColocacion(Number.NaN)).toBe(4);
  });
});

describe("modeloElegido", () => {
  const catalogo = [modelo(), modelo({ id: "roto", name: "Roto", valid: false, reason: "El tubo no va a lo largo de Y", mesh_url: null })];

  it("devuelve el modelo del catálogo con ese id", () => {
    expect(modeloElegido(catalogo, "tubo-70")?.name).toBe("Tubo 70 mm");
  });

  it("sin modelo elegido, sin catálogo, con uno que no está o con uno no válido: ninguno (el genérico)", () => {
    expect(modeloElegido(catalogo, null)).toBeNull();
    expect(modeloElegido(null, "tubo-70")).toBeNull();
    expect(modeloElegido([], "tubo-70")).toBeNull();
    expect(modeloElegido(catalogo, "tubo-50")).toBeNull();
    expect(modeloElegido(catalogo, "roto")).toBeNull();
    // Válido pero sin malla que pedir: tampoco hay pieza que pintar.
    expect(modeloElegido([modelo({ mesh_url: null })], "tubo-70")).toBeNull();
  });
});

describe("capaDelModelo", () => {
  it("una capa de entorno con nombre, la malla del modelo y su matriz de colocación", () => {
    const [capa, ...resto] = capaDelModelo(conAB, modelo(), false);
    expect(resto).toEqual([]);
    expect(capa.id).toBe(ID_MODELO_PUERTO);
    // La URL del servidor, tal cual: lleva la marca de versión del fichero.
    expect(capa.url).toBe("/api/port/models/tubo-70/mesh?v=abc");
    // De entorno: no se pincha, no encuadra y entra sin rehacer la escena.
    expect(capa.entorno).toBe(true);
    cerca(capa.userMatrix!, matrizDelModelo(A, B, 30), 9);
  });

  it("va en el lima del puerto, casi opaca: un objeto sólido que deja intuir los vasos de dentro", () => {
    const [capa] = capaDelModelo(conAB, modelo(), false);
    expect(capa.color).toEqual(hexToRgb01(PUERTO_HEX));
    expect(capa.opacity).toBe(OPACIDAD_MODELO);
    expect(OPACIDAD_MODELO).toBeGreaterThanOrEqual(0.85);
    expect(OPACIDAD_MODELO).toBeLessThan(1);
  });

  it("oculta (dentro de la vista por el tubo) sigue en la escena a opacidad 0: no se pinta ni se vuelve a descargar", () => {
    const [capa] = capaDelModelo(conAB, modelo(), true);
    expect(capa.opacity).toBe(0);
    expect(capa.url).toBe("/api/port/models/tubo-70/mesh?v=abc");
  });

  it("mover A, B o el giro solo cambia la matriz: misma capa y mismo fichero", () => {
    const [antes] = capaDelModelo(conAB, modelo(), false);
    const [despues] = capaDelModelo({ ...conAB, b: [41, 6, 21], giroGrados: 200 }, modelo(), false);
    expect(despues.id).toBe(antes.id);
    expect(despues.url).toBe(antes.url);
    expect(despues.userMatrix).not.toEqual(antes.userMatrix);
  });

  it("sin modelo, sin A o sin B, o con A y B a menos de 1 mm: no hay capa", () => {
    expect(capaDelModelo(conAB, null, false)).toEqual([]);
    expect(capaDelModelo({ ...conAB, a: null }, modelo(), false)).toEqual([]);
    expect(capaDelModelo({ ...conAB, b: null }, modelo(), false)).toEqual([]);
    expect(capaDelModelo({ ...conAB, b: [A[0], A[1], A[2] + 0.5] }, modelo(), false)).toEqual([]);
  });
});

/* Qué se pinta del puerto con un modelo elegido, según desde dónde se mira:
   la pieza o el cilindro, nunca los dos. Viewer monta la capa y las líneas con
   estas mismas tres funciones. */
describe("piezaALaVista", () => {
  const cilindro = escenaDelPuerto(conAB, null).lines;
  const pintado = (porElTubo: boolean, fotoInforme: boolean) => {
    const ver = piezaALaVista(porElTubo, fotoInforme);
    const [capa] = capaDelModelo(conAB, modelo(), !ver);
    return { capa, lineas: cilindroEnEscena(cilindro, porElTubo, ver) };
  };

  it("en la escena, la pieza casi opaca en lugar del cilindro", () => {
    const { capa, lineas } = pintado(false, false);
    expect(capa.opacity).toBe(OPACIDAD_MODELO);
    expect(lineas).toEqual([]);
  });

  it("en la foto del informe el puerto es el cilindro translúcido de siempre, no la pieza: al 90 % taparía la lesión que queda junto a la boca", () => {
    const { capa, lineas } = pintado(false, true);
    // El de siempre, tal cual: al 30 %, con sus tapas y en su sitio.
    expect(lineas).toBe(cilindro);
    expect(lineas).toHaveLength(1);
    expect(lineas[0].opacity).toBe(OPACIDAD_PUERTO);
    expect(lineas[0].tapas).toBeUndefined();
    // La pieza no se pinta, pero sigue en la escena: al acabar la foto vuelve
    // sin descargarse otra vez y sin tirar el ensayo que hubiera.
    expect(capa.opacity).toBe(0);
    expect(capa.id).toBe(ID_MODELO_PUERTO);
    expect(capa.url).toBe("/api/port/models/tubo-70/mesh?v=abc");
  });

  it("a medio ensayo tampoco sale: la foto no mueve la pieza (misma matriz en la capa), solo deja de pintarla", () => {
    // El ensayo escribe la matriz en el actor, no en la capa: si la capa no
    // cambia de matriz, MeshView no la pisa y la pieza sigue donde iba al volver.
    expect(pintado(false, true).capa.userMatrix).toEqual(pintado(false, false).capa.userMatrix);
  });

  it("dentro de la vista por el tubo, ni pieza ni cilindro de fuera: el túnel; y pedir la foto desde ahí no la trae de vuelta", () => {
    for (const foto of [false, true]) {
      const { capa, lineas } = pintado(true, foto);
      expect(capa.opacity).toBe(0);
      expect(lineas).toEqual(cilindroPorElTubo(cilindro));
    }
  });
});

describe("alcanceDelTubo", () => {
  it("si la profundidad pasa del largo del tubo, dice cuánto se queda corto", () => {
    expect(alcanceDelTubo(73.3, 70)).toBe("Profundidad 73,3 mm: este tubo mide 70 mm, se queda 3,3 mm corto");
  });

  it("si alcanza, dice cuánto sobra", () => {
    expect(alcanceDelTubo(63.3, 70)).toBe("Profundidad 63,3 mm: este tubo mide 70 mm, alcanza, sobran 6,7 mm");
  });

  it("a la décima no se lee «sobran 0,0 mm» ni «0,0 mm corto»", () => {
    expect(alcanceDelTubo(70.02, 70)).toBe("Profundidad 70,0 mm: este tubo mide 70 mm, alcanza justo");
    expect(alcanceDelTubo(69.98, 70)).toBe("Profundidad 70,0 mm: este tubo mide 70 mm, alcanza justo");
  });

  it("sin largo conocido o sin profundidad no dice nada", () => {
    expect(alcanceDelTubo(40, null)).toBeNull();
    expect(alcanceDelTubo(Number.NaN, 70)).toBeNull();
  });
});

describe("piezaAMedida", () => {
  it("recorta, alarga o deja el tubo del modelo hasta la boca", () => {
    expect(piezaAMedida(42, 50)).toBe("Pieza a medida: tubo de 42,0 mm (el del modelo de 50 mm, recortado 8,0 mm)");
    expect(piezaAMedida(73.3, 70)).toBe("Pieza a medida: tubo de 73,3 mm (el del modelo de 70 mm, alargado 3,3 mm)");
    expect(piezaAMedida(50, 50)).toBe("Pieza a medida: tubo de 50,0 mm (el del modelo, tal cual)");
    expect(piezaAMedida(42, null)).toBeNull();
  });
});
