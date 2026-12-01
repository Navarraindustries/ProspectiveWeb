import { describe, expect, it } from "vitest";
import { desdeServidor, diaYHora, fecha, fechaDia, fechaEpoch, fechaHora, hora, hoyLocal, selloArchivo } from "./fecha";

const BOGOTA = { timeZone: "America/Bogota" }; // UTC−5 todo el año

describe("horas del servidor en hora local", () => {
  it("un ISO sin zona se lee como UTC: 05:05 UTC son las 00:05 en UTC−5", () => {
    expect(fechaHora("2026-10-11T05:05:09", BOGOTA)).toBe("11/10/2026, 0:05");
    expect(desdeServidor("2026-10-11T05:05:09").toISOString()).toBe("2026-10-11T05:05:09.000Z");
  });

  it("03:28 UTC es 22:28 del día anterior en UTC−5", () => {
    expect(fechaHora("2026-10-11T03:28:00", BOGOTA)).toBe("10/10/2026, 22:28");
  });

  it("03:01Z de la cadena de auditoría es 22:01 en UTC−5", () => {
    expect(fechaHora("2026-10-11T03:01:00Z", BOGOTA)).toBe("10/10/2026, 22:01");
  });

  it("un ISO con zona explícita se respeta, sin volver a desplazarlo", () => {
    expect(fechaHora("2026-10-11T05:05:09+00:00", BOGOTA)).toBe("11/10/2026, 0:05");
    expect(fechaHora("2026-10-11T00:05:09-05:00", BOGOTA)).toBe("11/10/2026, 0:05");
  });

  it("fecha() solo da el día local", () => {
    expect(fecha("2026-10-11T03:28:00", BOGOTA)).toBe("10/10/2026");
  });

  it("vacío o inválido da «—», nunca «Invalid Date»", () => {
    expect(fechaHora("", BOGOTA)).toBe("—");
    expect(fechaHora(null, BOGOTA)).toBe("—");
    expect(fechaHora("no es una fecha", BOGOTA)).toBe("—");
    expect(fecha(undefined, BOGOTA)).toBe("—");
  });

  it("hoyLocal a las 22:15 en UTC−5 sigue siendo el mismo día, no el de UTC", () => {
    const ahora = new Date("2026-10-12T03:15:00Z"); // 22:15 del 11 en Bogotá
    expect(hoyLocal(ahora, BOGOTA)).toBe("2026-10-11");
    expect(ahora.toISOString().slice(0, 10)).toBe("2026-10-12"); // lo que proponía antes
  });
});

describe("hora", () => {
  it("da HH:mm en la zona pedida (F1-109: «Guardado hh:mm»)", () => {
    const d = new Date("2026-10-11T14:05:09Z");
    expect(hora(d, { timeZone: "UTC" })).toBe("14:05");
    expect(hora(d, { timeZone: "America/Bogota" })).toBe("09:05");
  });
});

describe("fechas de solo día y epoch", () => {
  it("fechaDia no desplaza un día sin hora en UTC−5", () => {
    expect(fechaDia("2026-10-30", BOGOTA)).toBe("30/10/2026");
    expect(fechaDia("20261030", BOGOTA)).toBe("30/10/2026");
    expect(fechaDia("2026-10-11T03:28:00", BOGOTA)).toBe("10/10/2026");
    expect(fechaDia("", BOGOTA)).toBe("—");
    expect(fechaDia(null)).toBe("—");
    expect(fechaDia("antes del viernes")).toBe("antes del viernes");
  });
  it("fechaEpoch en la zona pedida", () => {
    expect(fechaEpoch(1730000000, BOGOTA)).toBe("26/10/2024");
    expect(fechaEpoch(1730000000, { ...BOGOTA, conHora: true })).toBe("26/10/2024, 22:33");
    expect(fechaEpoch(0)).toBe("—");
  });
});

describe("selloArchivo", () => {
  it("es AAAAMMDD-HHMM en la zona de quien mira", () => {
    expect(selloArchivo("2026-10-30T14:05:00", { timeZone: "UTC" })).toBe("20261030-1405");
    expect(selloArchivo("2026-10-30T14:05:00", { timeZone: "America/Bogota" })).toBe("20261030-0905");
  });
  it("una fecha ilegible da «sin-fecha»", () => {
    expect(selloArchivo("fecha mala")).toBe("sin-fecha");
  });
});

describe("diaYHora", () => {
  it("«dd/mm hh:mm» en la hora de quien mira, leyendo sin zona como UTC", () => {
    expect(diaYHora("2026-11-30T19:05:00", { timeZone: "America/Bogota" })).toBe("30/11 14:05");
  });
  it("vacío o ilegible da null", () => {
    expect(diaYHora(null)).toBeNull();
    expect(diaYHora("no es fecha")).toBeNull();
  });
});
