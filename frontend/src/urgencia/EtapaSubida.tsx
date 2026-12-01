/* Etapa de subida de la vía rápida, con la disposición de la consola: a la
   izquierda y en grande, la zona de subida y, en cuanto hay serie, el visor
   (lo que `ViewerWorkspace` ya pinta sin malla, y la malla cuando llega); a la
   derecha, una columna con el estado del estudio (calidad, cola, fallos) y
   los datos clínicos, que se rellenan mientras se procesa. El progreso por
   etapas lo lleva la barra de la página (`BarraEtapas`).

   Con el estudio ya subido (urgencia reabierta sin candidatos, o la cadena se
   cortó) no vuelve la zona de subida: subir otra vez abriría otra urgencia.
   Se ofrece seguir con ese estudio o resolverlo en la planificación completa. */
import { useEffect, useRef, useState, type DragEvent } from "react";
import { Button } from "../components/Button";
import { EstadoVacio } from "../components/EstadoVacio";
import { Icon } from "../components/Icon";
import { Card, ErrorNote, SectionLabel } from "../components/PanelHead";
import { ProgressBar } from "../components/ProgressBar";
import { CalidadEstudio } from "../components/upload/CalidadEstudio";
import { entradasDelArrastre, ficherosDeEntradas } from "../components/upload/leerCarpeta";
import { useTableta } from "../hooks/useEstrecho";
import { usePlanning } from "../store/planning";
import { ViewerWorkspace } from "../vtk/Viewer";
import { FormularioClinico, type DatosClinicos } from "./FormularioClinico";
import type { PasoTrabajo } from "./useUrgencia";

/** Pasos del flujo completo en que se abre para resolverlo a mano (pipeline/steps.ts). */
const PASO_SEGMENTACION = 1;
const PASO_DETECCION = 2;

/** Una carpeta vacía, o una que el navegador no deja leer, no trae ficheros. */
export const SIN_FICHEROS = "No se encontraron ficheros en lo que soltaste.";

const TEXTO = { fontSize: "var(--text-desc)", color: "var(--muted-foreground)", lineHeight: 1.5, margin: 0 } as const;

export function EtapaSubida({ paso, error, subida, datos, onDatos, onEmpezar, onContinuarEstudio, onAbrirCompleta }: {
  paso: PasoTrabajo | null;
  error: string | null;
  subida: { enviados: number; total: number } | null;
  datos: DatosClinicos;
  onDatos: (v: DatosClinicos) => void;
  onEmpezar: (files: File[]) => void;
  /** Segmentar (si falta) y detectar sobre el estudio ya subido. */
  onContinuarEstudio: () => void;
  /** Abre la planificación completa en ese paso. */
  onAbrirCompleta: (paso: number) => void;
}) {
  const { urgencia, sessionId, series, segmentation } = usePlanning();
  const tableta = useTableta();
  const input = useRef<HTMLInputElement>(null);
  const inputCarpeta = useRef<HTMLInputElement>(null);
  // Un fallo leyendo lo soltado ocurre antes de llegar al servidor: no es
  // «el servidor no responde», y el `error` del hook no lo cubre.
  const [errorLectura, setErrorLectura] = useState<string | null>(null);
  const [encima, setEncima] = useState(false);

  // React quita el atributo no estándar `webkitdirectory`: se pone en el DOM
  // (igual que UploadPanel, con las tres variantes entre navegadores).
  useEffect(() => {
    const el = inputCarpeta.current;
    if (!el) return;
    el.setAttribute("webkitdirectory", "");
    el.setAttribute("directory", "");
    el.setAttribute("mozdirectory", "");
  });

  // Solo cuenta la sesión del store si es esta urgencia.
  const conEstudio = urgencia && !!sessionId && !!series;
  // Sin malla se resuelve en Segmentación; con ella, en Detección.
  const pasoCompleto = segmentation ? PASO_DETECCION : PASO_SEGMENTACION;
  const zonaSubida = !conEstudio && (paso === null || paso === "error");
  const pendiente = conEstudio && paso === null;
  const fallo = conEstudio && paso === "error";
  const aviso = errorLectura ?? error;
  const empiezaCon = (files: File[]) => {
    setErrorLectura(null);
    if (files.length > 0) onEmpezar(files);
  };
  const recibe = (lista: FileList | null) => empiezaCon(lista ? Array.from(lista) : []);
  // Soltar algo sin ficheros (carpeta vacía o ilegible) lo dice: antes no pasaba nada.
  const soltados = (files: File[]) => {
    if (files.length > 0) empiezaCon(files);
    else setErrorLectura(SIN_FICHEROS);
  };
  const alSoltar = (e: DragEvent) => {
    e.preventDefault();
    setEncima(false);
    // webkitGetAsEntry debe llamarse síncronamente dentro del handler.
    const entradas = entradasDelArrastre(e.dataTransfer);
    if (!entradas) { soltados(Array.from(e.dataTransfer.files ?? [])); return; }
    ficherosDeEntradas(entradas).then(soltados, (err: unknown) =>
      setErrorLectura(`No se pudieron leer los ficheros: ${err instanceof Error ? err.message : "error desconocido"}`));
  };
  const abrirCompleta = (
    <Button variant="outline" onClick={() => onAbrirCompleta(pasoCompleto)}>Abrir en planificación completa</Button>
  );
  const alerta = aviso && <div role="alert"><ErrorNote>{aviso}</ErrorNote></div>;

  return (
    <div style={{
      display: "grid", gap: 16, alignItems: "stretch",
      gridTemplateColumns: tableta ? "minmax(0, 1fr)" : "minmax(0, 1.65fr) minmax(320px, 1fr)",
    }}>
      <section aria-label="Estudio" style={{
        position: "relative", minHeight: tableta ? 380 : 520, borderRadius: "var(--radius-lg)", overflow: "hidden",
      }}>
        {conEstudio && (
          // El visor mide su altura con height: 100 %: va en una caja de tamaño
          // fijo (absoluta, a todo el hueco), como en confirmar y el resumen.
          <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column" }}>
            <ViewerWorkspace step="segment" />
          </div>
        )}
        {zonaSubida && (
          <div
            onDragOver={(e) => { e.preventDefault(); setEncima(true); }}
            onDragLeave={() => setEncima(false)}
            onDrop={alSoltar}
            style={{
              position: "absolute", inset: 0, padding: 24, textAlign: "center",
              display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10,
              // La zona de subida de la carga normal (UploadPanel).
              border: `1.5px dashed ${encima ? "var(--primary)" : "var(--border)"}`,
              borderRadius: "var(--radius-lg)",
              background: encima ? "var(--brand-subtle)" : "var(--muted)",
              transition: "background var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out)",
            }}
          >
            <span style={{ display: "flex", color: "var(--muted-foreground)" }}><Icon name="FOLDER" size={30} /></span>
            <p style={{ margin: 0, fontSize: "var(--text-section)", fontWeight: 600, color: "var(--foreground)" }}>
              Arrastra aquí el estudio DICOM del paciente.
            </p>
            <p style={TEXTO}>Una carpeta o los ficheros .dcm. Mientras se procesa, rellena los datos clínicos.</p>
            <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap", marginTop: 4 }}>
              <Button variant="outline" onClick={() => input.current?.click()}>Elegir archivos</Button>
              <Button variant="outline" onClick={() => inputCarpeta.current?.click()}>Elegir carpeta</Button>
            </div>
            <input ref={input} type="file" multiple hidden onChange={(e) => recibe(e.target.files)} />
            <input ref={inputCarpeta} type="file" multiple hidden
              onChange={(e) => { recibe(e.target.files); e.target.value = ""; }} />
            {alerta}
          </div>
        )}
        {!conEstudio && !zonaSubida && (
          // Subiendo, aún sin serie: la espera, con la barra de la carga normal.
          <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", justifyContent: "center" }}>
            <EstadoVacio icono="UPLOAD" titulo={paso === "guardando" ? "Guardando la urgencia" : "Subiendo el estudio"}>
              <div style={{ width: 260, maxWidth: "100%", display: "grid", gap: 8 }}>
                {subida && paso === "subiendo" && (
                  <span style={{ fontFamily: "var(--font-mono)" }}>{subida.enviados} de {subida.total} ficheros</span>
                )}
                <ProgressBar marca value={paso === "subiendo" && subida && subida.total > 0
                  ? (subida.enviados / subida.total) * 100 : undefined} />
              </div>
            </EstadoVacio>
          </div>
        )}
      </section>
      <aside aria-label="Estudio y datos clínicos" style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
        <Card>
          <SectionLabel>Estudio</SectionLabel>
          {!conEstudio && zonaSubida && !aviso && (
            <p style={TEXTO}>Aún sin estudio. En cuanto llegue se segmenta y se busca el aneurisma sin pulsar nada más.</p>
          )}
          {conEstudio && series && (
            <p style={{ ...TEXTO, color: "var(--foreground)" }}>
              Estudio subido
              {series.slices ? <> · <span style={{ fontFamily: "var(--font-mono)" }}>{series.slices}</span> cortes</> : null}
              {series.modality ? ` · ${series.modality}` : null}
            </p>
          )}
          {pendiente && (
            <div role="status" style={{ display: "grid", gap: 8, marginTop: 8 }}>
              <p style={TEXTO}>
                El estudio de esta urgencia ya está subido; falta {segmentation ? "buscar el aneurisma" : "segmentar y buscar el aneurisma"}.
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Button onClick={onContinuarEstudio}>Continuar con este estudio</Button>
                {abrirCompleta}
              </div>
            </div>
          )}
          {paso === "en_cola" && (
            <p role="status" style={{ ...TEXTO, marginTop: 8 }}>
              En cola: otra segmentación en curso. Se lanzará sola en cuanto termine.
            </p>
          )}
          {urgencia && series?.calidad && <CalidadEstudio calidad={series.calidad} />}
          {!zonaSubida && alerta}
          {fallo && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
              <Button onClick={onContinuarEstudio}>Reintentar</Button>
              {abrirCompleta}
            </div>
          )}
          {paso === "sin_candidatos" && (
            <div role="status" style={{ display: "grid", gap: 8, marginTop: 12 }}>
              <p style={TEXTO}>No se encontró ningún candidato a aneurisma en la malla.</p>
              <div>{abrirCompleta}</div>
            </div>
          )}
        </Card>
        <Card>
          <SectionLabel>Datos clínicos</SectionLabel>
          <FormularioClinico valor={datos} onCambio={onDatos} />
        </Card>
      </aside>
    </div>
  );
}
