/* Etapa de subida de la vía rápida: zona de subida, progreso por pasos, la
   calidad del estudio en cuanto se conoce y los datos clínicos al lado.

   Con el estudio ya subido (urgencia reabierta sin candidatos, o la cadena se
   cortó) no vuelve la zona de subida: subir otra vez abriría otra urgencia.
   Se ofrece seguir con ese estudio o resolverlo en la planificación completa. */
import { useEffect, useRef, useState, type DragEvent } from "react";
import { Button } from "../components/Button";
import { CalidadEstudio } from "../components/upload/CalidadEstudio";
import { entradasDelArrastre, ficherosDeEntradas } from "../components/upload/leerCarpeta";
import { usePlanning } from "../store/planning";
import { FormularioClinico, type DatosClinicos } from "./FormularioClinico";
import type { PasoTrabajo } from "./useUrgencia";

const PASOS: { paso: PasoTrabajo; texto: string }[] = [
  { paso: "subiendo", texto: "Subiendo el estudio" },
  { paso: "guardando", texto: "Guardando la urgencia" },
  { paso: "segmentando", texto: "Segmentando los vasos" },
  { paso: "detectando", texto: "Buscando el aneurisma" },
];
const ORDEN: PasoTrabajo[] = ["subiendo", "guardando", "en_cola", "segmentando", "detectando", "listo"];

/** Pasos del flujo completo en que se abre para resolverlo a mano (pipeline/steps.ts). */
const PASO_SEGMENTACION = 1;
const PASO_DETECCION = 2;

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
  const input = useRef<HTMLInputElement>(null);
  const inputCarpeta = useRef<HTMLInputElement>(null);
  // Un fallo leyendo lo soltado ocurre antes de llegar al servidor: no es
  // «el servidor no responde», y el `error` del hook no lo cubre.
  const [errorLectura, setErrorLectura] = useState<string | null>(null);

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
  const trabajando = paso !== null && paso !== "error" && paso !== "sin_candidatos";
  const zonaSubida = !conEstudio && (paso === null || paso === "error");
  const pendiente = conEstudio && paso === null;
  const fallo = conEstudio && paso === "error";
  const idx = paso ? ORDEN.indexOf(paso) : -1;
  const empiezaCon = (files: File[]) => {
    setErrorLectura(null);
    if (files.length > 0) onEmpezar(files);
  };
  const recibe = (lista: FileList | null) => empiezaCon(lista ? Array.from(lista) : []);
  const alSoltar = (e: DragEvent) => {
    e.preventDefault();
    // webkitGetAsEntry debe llamarse síncronamente dentro del handler.
    const entradas = entradasDelArrastre(e.dataTransfer);
    if (!entradas) { recibe(e.dataTransfer.files); return; }
    ficherosDeEntradas(entradas).then(empiezaCon, (err: unknown) =>
      setErrorLectura(`No se pudieron leer los ficheros: ${err instanceof Error ? err.message : "error desconocido"}`));
  };
  const abrirCompleta = (
    <Button variant="outline" onClick={() => onAbrirCompleta(pasoCompleto)}>Abrir en planificación completa</Button>
  );

  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 24, padding: 16 }}>
      <section aria-label="Estudio">
        {zonaSubida && (
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={alSoltar}
            style={{ border: "2px dashed var(--border)", borderRadius: "var(--radius-md)", padding: 24, textAlign: "center" }}
          >
            <p>Arrastra aquí el estudio DICOM del paciente.</p>
            <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
              <Button variant="outline" onClick={() => input.current?.click()}>Elegir archivos</Button>
              <Button variant="outline" onClick={() => inputCarpeta.current?.click()}>Elegir carpeta</Button>
            </div>
            <input ref={input} type="file" multiple hidden onChange={(e) => recibe(e.target.files)} />
            <input ref={inputCarpeta} type="file" multiple hidden
              onChange={(e) => { recibe(e.target.files); e.target.value = ""; }} />
          </div>
        )}
        {pendiente && (
          <div role="status" style={{ display: "grid", gap: 8 }}>
            <p>
              El estudio de esta urgencia ya está subido; falta {segmentation ? "buscar el aneurisma" : "segmentar y buscar el aneurisma"}.
            </p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Button onClick={onContinuarEstudio}>Continuar con este estudio</Button>
              {abrirCompleta}
            </div>
          </div>
        )}
        {trabajando && (
          <ol aria-label="Progreso" style={{ listStyle: "none", padding: 0, display: "grid", gap: 6 }}>
            {PASOS.map((p) => {
              const i = ORDEN.indexOf(p.paso);
              const enCurso = idx === i || (paso === "en_cola" && p.paso === "segmentando");
              const hecho = !enCurso && (idx > i || paso === "listo");
              return (
                <li key={p.paso} aria-current={enCurso ? "step" : undefined}>
                  {hecho ? "✓ " : enCurso ? "… " : "· "}{p.texto}
                  {p.paso === "subiendo" && enCurso && subida && ` (${subida.enviados} de ${subida.total})`}
                </li>
              );
            })}
          </ol>
        )}
        {paso === "en_cola" && (
          <p role="status">En cola: otra segmentación en curso. Se lanzará sola en cuanto termine.</p>
        )}
        {urgencia && series?.calidad && <CalidadEstudio calidad={series.calidad} />}
        {(errorLectura ?? error) && <p role="alert">{errorLectura ?? error}</p>}
        {fallo && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button onClick={onContinuarEstudio}>Reintentar</Button>
            {abrirCompleta}
          </div>
        )}
        {paso === "sin_candidatos" && (
          <div role="status">
            <p>No se encontró ningún candidato a aneurisma en la malla.</p>
            {abrirCompleta}
          </div>
        )}
      </section>
      <section aria-label="Datos clínicos">
        <FormularioClinico valor={datos} onCambio={onDatos} />
      </section>
    </div>
  );
}
