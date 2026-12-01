/* Regla de estilo de la vía rápida (spec 2026-12-01 §2): la pantalla de
   urgencia usa los tokens y las piezas de la app, nada de colores ni fuentes
   propios. Un color literal no cambia con el tema claro/oscuro. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Los componentes y también los .ts de estilo y lógica (estiloUrgencia.ts lleva
// los estilos compartidos), sin las pruebas.
const fuentes = readdirSync(__dirname)
  .filter((f) => /\.tsx?$/.test(f) && !f.includes(".test."))
  .map((f) => ({ f, texto: readFileSync(join(__dirname, f), "utf-8") }));

describe("estilo de la pantalla de urgencia", () => {
  it("hay ficheros que revisar, también los .ts", () => {
    expect(fuentes.length).toBeGreaterThan(3);
    expect(fuentes.map((x) => x.f)).toContain("estiloUrgencia.ts");
  });
  it("el texto de apoyo y la caja del visor se definen una sola vez (estiloUrgencia.ts)", () => {
    const definen = (re: RegExp) => fuentes.filter((x) => re.test(x.texto)).map((x) => x.f);
    expect(definen(/\bconst TEXTO\s*=/)).toEqual(["estiloUrgencia.ts"]);
    expect(definen(/\bconst AVISO_BASE\b/)).toEqual(["estiloUrgencia.ts"]);
    expect(definen(/aria-label="(Visor|Estudio)" style=\{\{/)).toEqual([]);
  });
  it.each(fuentes.map((x) => [x.f, x.texto]))("%s no lleva colores literales", (_f, texto) => {
    expect(texto).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/);
  });
  it.each(fuentes.map((x) => [x.f, x.texto]))("%s no fija fuentes propias", (_f, texto) => {
    for (const m of texto.matchAll(/fontFamily:\s*([^,}\n]+)/g)) expect(m[1]).toMatch(/var\(--font-/);
  });
});
