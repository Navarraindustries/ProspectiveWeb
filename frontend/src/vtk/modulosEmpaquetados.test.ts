/* La lista `optimizeDeps.include` de vite.config.ts se mantenía a mano y se
   quedó atrás: seis módulos de vtk.js que el código importa no estaban. Un
   módulo que falta se empaqueta, como mucho, cuando alguien abre el visor que
   lo usa, y eso recarga la página a mitad de sesión. Este test exige que la
   lista sea exactamente lo que el código importa. */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "..");
const CONFIG = resolve(SRC, "..", "vite.config.ts");

// Un import estático (también el de solo efecto, como los Profiles) o uno
// diferido. `[^"']*?` no puede saltar de una sentencia a la siguiente porque
// no cruza cadenas.
const ESTATICO = /^import\s+(type\s+)?(?:[^"']*?\sfrom\s+)?"(@kitware\/vtk\.js\/[^"]+)"/gm;
const DIFERIDO = /import\(\s*"(@kitware\/vtk\.js\/[^"]+)"\s*\)/g;

function importadosPorElCodigo(): string[] {
  const modulos = new Set<string>();
  for (const rel of readdirSync(SRC, { recursive: true, encoding: "utf-8" })) {
    if (!/\.tsx?$/.test(rel) || /\.test\.tsx?$/.test(rel) || rel.endsWith(".d.ts")) continue;
    const texto = readFileSync(resolve(SRC, rel), "utf-8");
    // Los `import type` no dejan código que empaquetar.
    for (const m of texto.matchAll(ESTATICO)) if (!m[1]) modulos.add(m[2]);
    for (const m of texto.matchAll(DIFERIDO)) modulos.add(m[1]);
  }
  return [...modulos].sort();
}

function declaradosEnLaConfiguracion(): string[] {
  const config = readFileSync(CONFIG, "utf-8");
  const lista = config.slice(config.indexOf("include: ["), config.indexOf("]", config.indexOf("include: [")));
  return [...lista.matchAll(/"(@kitware\/vtk\.js\/[^"]+)"/g)].map((m) => m[1]).sort();
}

describe("módulos de vtk.js que se empaquetan al arrancar", () => {
  it("la lista de vite.config.ts es la de los módulos que el código importa", () => {
    const importados = importadosPorElCodigo();
    // Si el patrón dejara de encontrar imports, la igualdad de abajo pasaría
    // con dos listas vacías.
    expect(importados.length).toBeGreaterThan(20);
    expect(declaradosEnLaConfiguracion()).toEqual(importados);
  });
});
