/* Abre un PDF que se genera al pulsar. La pestaña se abre en el clic, antes de
   esperar al servidor: tras un await el bloqueador de ventanas emergentes la
   impediría. Si no se pudo abrir, devuelve el enlace para ofrecerlo; si falla,
   cierra la pestaña y deja pasar el error para que quien llama lo enseñe. */
export async function abrirPdfEnPestana(pedirUrl: () => Promise<string | null | undefined>): Promise<string | null> {
  const pestana = window.open("", "_blank");
  try {
    const url = await pedirUrl();
    if (!url) throw new Error("El informe no devolvió ningún PDF.");
    if (pestana) { pestana.location.href = url; return null; }
    return url;
  } catch (e) {
    pestana?.close();
    throw e;
  }
}
