/* Lectura de lo que se arrastra a una zona de subida (FileSystemEntry API).
   El navegador no expande las carpetas por sí solo: hay que recorrerlas para
   que soltar una CARPETA suba todos los .dcm de dentro. Lo comparten la carga
   normal (UploadPanel) y la de la vía rápida (EtapaSubida). */

function walkEntry(entry: FileSystemEntry, out: File[]): Promise<void> {
  return new Promise((resolve) => {
    if (entry.isFile) {
      (entry as FileSystemFileEntry).file(
        (f) => { out.push(f); resolve(); },
        () => resolve()
      );
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      const readBatch = () => {
        reader.readEntries(
          async (batch) => {
            if (batch.length === 0) { resolve(); return; }
            for (const e of batch) await walkEntry(e, out);
            readBatch(); // readEntries devuelve lotes de ≤100
          },
          () => resolve()
        );
      };
      readBatch();
    } else {
      resolve();
    }
  });
}

/** Las entradas del arrastre, o null si el navegador no las da (entonces vale
 *  `dt.files`). `webkitGetAsEntry` debe llamarse síncronamente dentro del
 *  handler del drop: por eso esto no es asíncrono. */
export function entradasDelArrastre(dt: DataTransfer): FileSystemEntry[] | null {
  const entries = Array.from(dt.items ?? [])
    .map((i) => i.webkitGetAsEntry?.())
    .filter((x): x is FileSystemEntry => x != null);
  return entries.length > 0 ? entries : null;
}

/** Todos los ficheros de esas entradas, con las carpetas recorridas por dentro. */
export async function ficherosDeEntradas(entries: FileSystemEntry[]): Promise<File[]> {
  const files: File[] = [];
  for (const entry of entries) await walkEntry(entry, files);
  return files;
}
