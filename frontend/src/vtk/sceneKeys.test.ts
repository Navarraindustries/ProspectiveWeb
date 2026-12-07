/* La regla que se rompió: el saco constreñido tiraba la escena entera.

   Probando con el paciente real, el ensayo de colocación se ponía negro justo
   al llegar el clip al aneurisma y el clip no terminaba de sentarse. La causa
   no estaba en el ensayo sino aquí: la clave de reconstrucción llevaba la URL
   de todas las capas, y el saco cambia de fichero en cada fotograma del cierre.
   Cada cambio tiraba la ventana de render, recargaba el árbol vascular y
   dejaba al ensayo sin las asas de sus piezas. */
import { describe, expect, it } from "vitest";

import { esDeEntorno, geometryKey, sceneKey, type KeyedLayer } from "./sceneKeys";

const arbol: KeyedLayer = { url: "/data/vessel_tree.vtp" };
const saco = (n: number): KeyedLayer => ({ url: `/data/anim_sac_${n}.vtp`, id: "sac" });
const cuerpo: KeyedLayer = { url: "/data/anim_body.vtp", id: "clip-body" };

describe("cuándo se reconstruye la escena", () => {
  it("un fotograma del saco NO la reconstruye", () => {
    // El fallo exacto: cuatro fotogramas, cuatro reconstrucciones.
    const antes = sceneKey([arbol, saco(1), cuerpo]);
    for (const n of [2, 3, 4]) {
      expect(sceneKey([arbol, saco(n), cuerpo])).toBe(antes);
    }
  });

  it("pero sí se entera de que hay otra geometría que cargar", () => {
    const a = geometryKey([arbol, saco(1), cuerpo]);
    const b = geometryKey([arbol, saco(2), cuerpo]);
    expect(b).not.toBe(a);
    // El árbol no tiene nombre: no entra en el cambio en sitio.
    expect(a).not.toContain("vessel_tree");
  });

  it("una capa que entra o sale sí la reconstruye", () => {
    const con = sceneKey([arbol, saco(1), cuerpo]);
    expect(sceneKey([arbol, saco(1)])).not.toBe(con);
    expect(sceneKey([arbol, cuerpo, saco(1)])).not.toBe(con);
  });

  it("una capa SIN nombre que cambia de fichero sí la reconstruye", () => {
    // Una malla distinta del árbol es otra escena: ahí recargar es lo correcto.
    const a = sceneKey([{ url: "/data/preview_mesh.vtp" }]);
    const b = sceneKey([{ url: "/data/vessel_tree.vtp" }]);
    expect(a).not.toBe(b);
  });

  it("cambiar de capa enfocada la reconstruye", () => {
    // El resalte se aplica al construir el actor, no después.
    const a = sceneKey([arbol, saco(1)], "/data/anim_sac_1.vtp");
    const b = sceneKey([arbol, saco(1)], null);
    expect(a).not.toBe(b);
  });

  it("una capa de entorno (la piel, el hueso) entra, sale y cambia de fichero sin reconstruirla", () => {
    // Llegan segundos después de pedirlas, con la escena en uso: reconstruir
    // devolvería la cámara al encuadre inicial y cortaría el ensayo del clip.
    const piel = (v: number): KeyedLayer => ({ url: `/data/head_skin.vtp?v=${v}`, id: "cabeza-piel", entorno: true });
    const hueso: KeyedLayer = { url: "/data/head_bone.vtp?v=1", id: "cabeza-hueso", entorno: true };
    const sin = sceneKey([arbol, saco(1)]);
    expect(sceneKey([arbol, saco(1), hueso, piel(1)])).toBe(sin);
    expect(sceneKey([arbol, saco(1), piel(2)])).toBe(sin);
    // Pero su geometría sí se sigue: es la clave que las carga y las cambia en sitio.
    expect(geometryKey([arbol, piel(1)])).not.toBe(geometryKey([arbol]));
    expect(geometryKey([arbol, piel(1)])).not.toBe(geometryKey([arbol, piel(2)]));
  });

  it("sin nombre no hay actor que seguir: una capa de entorno sin `id` es una capa más", () => {
    const suelta: KeyedLayer = { url: "/data/head_skin.vtp", entorno: true };
    expect(esDeEntorno(suelta)).toBe(false);
    expect(sceneKey([arbol, suelta])).not.toBe(sceneKey([arbol]));
  });

  it("una capa con nombre y mapa de color (el stent) rehace la escena al cambiar de campo, no de fichero", () => {
    // Su escala de color solo se monta al construir la escena.
    const stent = (url: string, campo: string): KeyedLayer => ({ url, id: "device-stent", scalars: { name: campo } });
    expect(sceneKey([arbol, stent("/s.vtp", "aposicion_mm")])).not.toBe(sceneKey([arbol, stent("/s.vtp#cobertura", "cobertura_delta_pct")]));
    expect(sceneKey([arbol, stent("/s.vtp?v=1", "aposicion_mm")])).toBe(sceneKey([arbol, stent("/s.vtp?v=2", "aposicion_mm")]));
  });
});
