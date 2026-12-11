import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { crearMotorDeteccion } from "./motorDeteccion";
import { BARRIDO_MS, guionDeteccion, type EstadoHudDeteccion, type Fotograma } from "./secuenciaDeteccion";
import type { AneurysmCandidate, IaCandidato } from "../api/types";

const geo = (id: string, z: number): AneurysmCandidate => ({
  id, center_mm: { x: 1, y: 2, z }, max_diameter_mm: 5, confidence: 0.6, dome_mesh_url: `/m/${id}.vtp`,
  selected: false, channels: ["calibre"], patch_kind: "locator", rank: 1, veto: null,
});
const IA: IaCandidato = { id: "ia-001", center_mm: { x: 5, y: 5, z: 30 }, volumen_mm3: 1, confianza: 1, mesh_url: "", en_vaso: true, coincide_con: null, distancia_mm: null };

let cola: ((t: number) => void)[] = [], ahora = 0;
beforeEach(() => {
  cola = []; ahora = 0;
  vi.stubGlobal("requestAnimationFrame", (f: (t: number) => void) => { cola.push(f); return cola.length; });
  vi.stubGlobal("cancelAnimationFrame", () => { cola = []; });
});
afterEach(() => vi.unstubAllGlobals());
/** Pasan `ms`, a 50 fotogramas por segundo. */
const correr = (ms: number) => { for (let k = 0; k < ms; k += 20) { ahora += 20; const f = cola.shift(); f?.(ahora); } };

function montar(reducido = false, ia: IaCandidato[] = [IA]) {
  const cuadros: Fotograma[] = [], hud: EstadoHudDeteccion[] = [], cortes: number[][] = [];
  const camara = { setView: vi.fn(), frame: vi.fn(), girar: vi.fn() };
  const motor = crearMotorDeteccion({
    guion: guionDeteccion([geo("a", 80), geo("b", 10)], ia),
    escena: { tramo: { desde: -100, hasta: 0, franja: 4 }, eje: [0, 0, -1], centro: [7, 8, 50], pintar: (f) => cuadros.push(f) },
    camara, reducido, enfocar: (p) => cortes.push(p), publicar: (e) => hud.push(e),
  });
  return { motor, cuadros, hud, cortes, camara };
}

describe("el motor de «Ver la detección»", () => {
  it("empieza pintando todo apagado y con el árbol entero en cuadro", () => {
    const m = montar();
    expect(m.cuadros).toHaveLength(1);
    expect(m.cuadros[0].zonas.every((z) => z.opacidad === 0)).toBe(true);
    expect(m.camara.setView).toHaveBeenCalledWith("fit", expect.objectContaining({ volar: true }));
  });

  it("los cortes bajan con la franja, sin pasar de doce por segundo ni salirse del árbol", () => {
    const m = montar();
    correr(BARRIDO_MS + 100);
    expect(m.cortes.length).toBeGreaterThan(30);
    expect(m.cortes.length).toBeLessThanOrEqual(Math.ceil((BARRIDO_MS / 1000) * 12) + 1);
    const z = m.cortes.map((p) => p[2]);
    expect(z.every((v, i) => i === 0 || v <= z[i - 1])).toBe(true);
    expect([Math.max(...z), Math.min(...z)]).toEqual([100, expect.closeTo(0, 0)]);
    expect(m.cortes[0].slice(0, 2)).toEqual([7, 8]);
  });

  it("seguido: barrido, dos miradas y visita; al HUD solo se le avisa cuando cambia", () => {
    const m = montar();
    correr(20000);
    expect(m.hud.map((h) => h.fase)).toEqual(["barrido", "dos", "dos", "dos", "visita"]);
    expect(m.camara.frame).toHaveBeenLastCalledWith([5, 5, 30], expect.any(Number), expect.objectContaining({ volar: true, ms: 1500 }));
    expect(m.cortes.at(-1)).toEqual([5, 5, 30]);
    // La visita ya no pide fotogramas: gira la cámara.
    expect(cola).toHaveLength(0);
    expect(m.camara.girar).toHaveBeenLastCalledWith(expect.any(Number));
  });

  it("sin IA se salta la parte 2", () => {
    const m = montar(false, []);
    correr(20000);
    expect(m.hud.map((h) => h.fase)).toEqual(["barrido", "visita"]);
  });

  it("saltar va a la visita; ahí no hace nada más; se pasa de sitio dando la vuelta", () => {
    const m = montar();
    correr(1000);
    m.motor.saltar();
    m.motor.saltar();
    expect(m.hud.at(-1)).toMatchObject({ fase: "visita", sitio: 0 });
    expect(m.camara.frame).toHaveBeenCalledTimes(1);
    m.motor.mover(-1);
    expect(m.hud.at(-1)!.sitio).toBe(2);
    m.motor.mover(1);
    expect(m.hud.at(-1)!.sitio).toBe(0);
  });

  it("con movimiento reducido, directo a la visita y sin vuelos", () => {
    const m = montar(true);
    expect(m.hud.map((h) => h.fase)).toEqual(["visita"]);
    expect(m.camara.setView).not.toHaveBeenCalled();
    expect(m.camara.frame).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ volar: false }));
    expect(m.cuadros.at(-1)!.zonas[0].opacidad).toBe(1);
    expect(cola).toHaveLength(0);
  });

  it("parar no deja nada corriendo", () => {
    const m = montar();
    correr(500);
    const n = m.cuadros.length;
    m.motor.parar();
    correr(500);
    expect(m.cuadros).toHaveLength(n);
    expect(m.camara.girar).toHaveBeenLastCalledWith(null);
  });
});
