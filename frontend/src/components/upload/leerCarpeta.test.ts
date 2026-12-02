import { describe, expect, it } from "vitest";
import { entradasDelArrastre, ficherosDeEntradas } from "./leerCarpeta";

const fichero = (nombre: string): FileSystemFileEntry =>
  ({ isFile: true, isDirectory: false, file: (ok: (f: File) => void) => ok(new File(["x"], nombre)) }) as unknown as FileSystemFileEntry;

// readEntries entrega lotes y luego un lote vacío, como el navegador.
const carpeta = (...lotes: FileSystemEntry[][]): FileSystemDirectoryEntry => {
  const cola = [...lotes, []];
  return {
    isFile: false, isDirectory: true,
    createReader: () => ({ readEntries: (ok: (b: FileSystemEntry[]) => void) => ok(cola.shift()!) }),
  } as unknown as FileSystemDirectoryEntry;
};

const arrastre = (entradas: (FileSystemEntry | null)[], files: File[] = []) =>
  ({ items: entradas.map((e) => ({ webkitGetAsEntry: () => e })), files }) as unknown as DataTransfer;

describe("entradasDelArrastre", () => {
  it("devuelve las entradas del arrastre", () => {
    const f = fichero("a.dcm");
    expect(entradasDelArrastre(arrastre([f]))).toEqual([f]);
  });
  it("devuelve null si el navegador no da entradas", () => {
    expect(entradasDelArrastre(arrastre([null]))).toBeNull();
    expect(entradasDelArrastre({ files: [] } as unknown as DataTransfer)).toBeNull();
  });
});

describe("ficherosDeEntradas", () => {
  it("recorre carpetas anidadas y lotes", async () => {
    const dir = carpeta([fichero("a.dcm"), carpeta([fichero("b.dcm")])], [fichero("c.dcm")]);
    const files = await ficherosDeEntradas([dir, fichero("d.dcm")]);
    expect(files.map((f) => f.name).sort()).toEqual(["a.dcm", "b.dcm", "c.dcm", "d.dcm"]);
  });
});
