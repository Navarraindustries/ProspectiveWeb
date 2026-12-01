/* Etapa de subida de la vía rápida: zona de subida, progreso por pasos, la
   calidad del estudio en cuanto se conoce y los datos clínicos al lado. */
import { useRef } from "react";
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

export function EtapaSubida({ paso, error, subida, datos, onDatos, onEmpezar, onAbrirCompleta }: {
  paso: PasoTrabajo | null;
  error: string | null;
  subida: { enviados: number; total: number } | null;
  datos: DatosClinicos;
  onDatos: (v: DatosClinicos) => void;
  onEmpezar: (files: File[]) => void;
  onAbrirCompleta: () => void;
}) {
  const { series } = usePlanning();
  const input = useRef<HTMLInputElement>(null);

  const trabajando = paso !== null && paso !== "error" && paso !== "sin_candidatos";
  const idx = paso ? ORDEN.indexOf(paso) : -1;
  const recibe = (lista: FileList | null) => {
    const files = lista ? Array.from(lista) : [];
    if (files.length > 0) onEmpezar(files);
  };

  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 24, padding: 16 }}>
      <section aria-label="Estudio">
        {(paso === null || paso === "error") && (
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); recibe(e.dataTransfer.files); }}
            style={{ border: "2px dashed var(--border)", borderRadius: "var(--radius-md)", padding: 24, textAlign: "center" }}
          >
            <p>Arrastra aquí el estudio DICOM del paciente.</p>
            <button type="button" onClick={() => input.current?.click()}>Elegir archivos</button>
            <input ref={input} type="file" multiple hidden onChange={(e) => recibe(e.target.files)} />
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
        {series?.calidad && <CalidadEstudio calidad={series.calidad} />}
        {error && <p role="alert">{error}</p>}
        {paso === "sin_candidatos" && (
          <div role="status">
            <p>No se encontró ningún candidato a aneurisma en la malla.</p>
            <button type="button" onClick={onAbrirCompleta}>Abrir en planificación completa</button>
          </div>
        )}
      </section>
      <section aria-label="Datos clínicos">
        <FormularioClinico valor={datos} onCambio={onDatos} />
      </section>
    </div>
  );
}
