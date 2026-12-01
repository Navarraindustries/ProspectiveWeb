/* Etapa de subida de la vía rápida: zona de subida, progreso por pasos, la
   calidad del estudio en cuanto se conoce y los datos clínicos al lado.

   Con el estudio ya subido (urgencia reabierta sin candidatos, o la cadena se
   cortó) no vuelve la zona de subida: subir otra vez abriría otra urgencia.
   Se ofrece seguir con ese estudio o resolverlo en la planificación completa. */
import { useRef } from "react";
import { Button } from "../components/Button";
import { CalidadEstudio } from "../components/upload/CalidadEstudio";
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

  // Solo cuenta la sesión del store si es esta urgencia.
  const conEstudio = urgencia && !!sessionId && !!series;
  // Sin malla se resuelve en Segmentación; con ella, en Detección.
  const pasoCompleto = segmentation ? PASO_DETECCION : PASO_SEGMENTACION;
  const trabajando = paso !== null && paso !== "error" && paso !== "sin_candidatos";
  const zonaSubida = !conEstudio && (paso === null || paso === "error");
  const pendiente = conEstudio && paso === null;
  const fallo = conEstudio && paso === "error";
  const idx = paso ? ORDEN.indexOf(paso) : -1;
  const recibe = (lista: FileList | null) => {
    const files = lista ? Array.from(lista) : [];
    if (files.length > 0) onEmpezar(files);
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
            onDrop={(e) => { e.preventDefault(); recibe(e.dataTransfer.files); }}
            style={{ border: "2px dashed var(--border)", borderRadius: "var(--radius-md)", padding: 24, textAlign: "center" }}
          >
            <p>Arrastra aquí el estudio DICOM del paciente.</p>
            <Button variant="outline" onClick={() => input.current?.click()}>Elegir archivos</Button>
            <input ref={input} type="file" multiple hidden onChange={(e) => recibe(e.target.files)} />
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
        {error && <p role="alert">{error}</p>}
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
