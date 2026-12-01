/* Etapa de subida de la vía rápida: zona de subida, progreso por pasos, la
   calidad del estudio en cuanto se conoce y los datos clínicos al lado. */
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { CalidadEstudio } from "../components/upload/CalidadEstudio";
import { usePlanning } from "../store/planning";
import type { AneurysmLocation, TreatmentDecisionRequest } from "../api/types";
import { FormularioClinico, type DatosClinicos } from "./FormularioClinico";
import type { PasoTrabajo } from "./useUrgencia";

const PASOS: { paso: PasoTrabajo; texto: string }[] = [
  { paso: "subiendo", texto: "Subiendo el estudio" },
  { paso: "guardando", texto: "Guardando la urgencia" },
  { paso: "segmentando", texto: "Segmentando los vasos" },
  { paso: "detectando", texto: "Buscando el aneurisma" },
];
const ORDEN: PasoTrabajo[] = ["subiendo", "guardando", "en_cola", "segmentando", "detectando", "listo"];
const SIN_LOCALIZAR: AneurysmLocation = "Desconocida / No especificada";

/** Edad en años desde la fecha de nacimiento de la cabecera (AAAAMMDD o AAAA-MM-DD). */
export function edadDesdeNacimiento(dob: string, hoy = new Date()): number | null {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec((dob ?? "").trim());
  if (!m) return null;
  const [a, mes, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  let edad = hoy.getFullYear() - a;
  if (hoy.getMonth() + 1 < mes || (hoy.getMonth() + 1 === mes && hoy.getDate() < d)) edad--;
  return edad >= 0 && edad <= 120 ? edad : null;
}

export function EtapaSubida({ paso, error, subida, onEmpezar, onAbrirCompleta }: {
  paso: PasoTrabajo | null;
  error: string | null;
  subida: { enviados: number; total: number } | null;
  onEmpezar: (files: File[]) => void;
  onAbrirCompleta: () => void;
}) {
  const { sessionId, series, treatmentInputs, setTreatmentInputs } = usePlanning();
  const [datos, setDatos] = useState<DatosClinicos>({ roto: null, wfns: null, fisher: null, edad: null });
  const edadTocada = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  // La edad se propone solo si la cabecera DICOM la trae; si no, queda vacía.
  useEffect(() => {
    if (!sessionId) return;
    let viva = true;
    api.sessionIdentity(sessionId)
      .then((id) => {
        const edad = edadDesdeNacimiento(id.suggestion?.dob ?? "");
        if (viva && edad != null && !edadTocada.current) setDatos((d) => ({ ...d, edad }));
      })
      .catch(() => { /* sin identidad: la edad se queda vacía */ });
    return () => { viva = false; };
  }, [sessionId]);

  // Los datos viven en el store (los lee la decisión). Se reescriben al cambiar
  // el paso porque resetDownstream los vacía al guardar la malla.
  useEffect(() => {
    if (!sessionId || datos.roto === null) return;
    const pedido: TreatmentDecisionRequest = {
      session_id: sessionId,
      location: treatmentInputs?.location ?? SIN_LOCALIZAR,
      is_ruptured: datos.roto,
      patient_age: datos.edad,
      has_comorbidities: treatmentInputs?.has_comorbidities ?? false,
      wfns_grade: datos.roto ? datos.wfns : null,
      fisher_grade: datos.roto ? datos.fisher : null,
      prior_stroke: treatmentInputs?.prior_stroke ?? null,
    };
    setTreatmentInputs(pedido);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datos, sessionId, paso]);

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
        <FormularioClinico
          valor={datos}
          onCambio={(v) => { if (v.edad !== datos.edad) edadTocada.current = true; setDatos(v); }}
        />
      </section>
    </div>
  );
}
