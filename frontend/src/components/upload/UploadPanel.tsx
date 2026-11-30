/* Paso 1 — Carga DICOM. POST /api/upload.
   Soporta archivos sueltos y carpetas completas (selector + drag & drop),
   igual que la carga por directorio de la app de escritorio. */

import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { SeriesInfo, StudySummary, UploadResult } from "../../api/types";
import { Badge } from "../Badge";
import { Button } from "../Button";
import { CalidadEstudio, etiquetaCalidad } from "./CalidadEstudio";
import { ConfirmDialog } from "../ConfirmDialog";
import { Icon } from "../Icon";
import { Metric } from "../Metric";
import { PanelHead, SectionLabel, ErrorNote, Card } from "../PanelHead";
import { ProgressBar } from "../ProgressBar";
import { PanelFooter } from "../PanelFooter";
import { usePlanning } from "../../store/planning";
import { cifra } from "../../lib/numero";

/* Recorre recursivamente las entradas de un drop (FileSystemEntry API) para
   que arrastrar una CARPETA suba todos los .dcm de dentro — el navegador no
   expande directorios por sí solo. */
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

/* F1-127: lo que distingue dos adquisiciones del mismo protocolo es cuándo se
   hicieron; el backend manda ISO (YYYY-MM-DD, HH:MM) y aquí se lee en español. */
function stampOf(s: SeriesInfo): string {
  const [y, m, d] = (s.acquisition_date ?? "").split("-");
  const fecha = y && m && d ? `${d}/${m}/${y}` : "";
  return [fecha, s.acquisition_time ?? ""].filter(Boolean).join(" ");
}

function seriesLabel(s: SeriesInfo): string {
  const stamp = stampOf(s);
  return stamp ? `${s.description} · ${stamp}` : s.description;
}

/* F1-128: 24 → «24», 1.5 → «1,5»; el plazo es el del barrido del servidor. */
function hoursEs(h: number): string {
  const r = Math.round(h * 10) / 10;
  return cifra(r, Number.isInteger(r) ? 0 : 1);
}

/** «Subiendo 45 / 113 MB (40 %)» mientras suben los bytes; luego el servidor
 *  detecta las series y de eso no hay porcentaje. */
export function textoSubida(nFiles: number, subida: { enviados: number; total: number } | null): string {
  const archivos = `${nFiles} archivo${nFiles === 1 ? "" : "s"}`;
  if (!subida || subida.total <= 0) return `Subiendo ${archivos} y detectando series…`;
  if (subida.enviados >= subida.total) return `${archivos} subido${nFiles === 1 ? "" : "s"} · detectando series…`;
  const mb = (b: number) => (b / (1024 * 1024)).toLocaleString("es", { maximumFractionDigits: b < 10 * 1024 * 1024 ? 1 : 0 });
  const pct = Math.floor((subida.enviados / subida.total) * 100);
  return `Subiendo ${archivos}: ${mb(subida.enviados)} / ${mb(subida.total)} MB (${pct} %)`;
}

export function UploadPanel({ onNext }: { onNext: () => void }) {
  const planning = usePlanning();
  const fileInput = useRef<HTMLInputElement>(null);
  const dirInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [nFiles, setNFiles] = useState(0);
  // Bytes enviados de la subida en curso (null hasta el primer aviso del navegador).
  const [subida, setSubida] = useState<{ enviados: number; total: number } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<UploadResult | null>(null);
  const [switching, setSwitching] = useState(false);
  // Durable archive: which case (Study) this upload belongs to.
  const [studies, setStudies] = useState<StudySummary[]>([]);
  const [studyId, setStudyId] = useState<number | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [archived, setArchived] = useState(false);
  // F1-9: soltar otra carpeta con trabajo hecho vaciaba la segmentación, la
  // detección, la medida y las anotaciones sin preguntar. Los archivos
  // esperan aquí a que se confirme.
  const [pendingFiles, setPendingFiles] = useState<File[] | null>(null);
  // Cambiar de serie hace lo mismo sobre la sesión que ya hay: misma pregunta.
  const [pendingSeries, setPendingSeries] = useState<string | null>(null);
  const hasWork = planning.segmentation !== null || planning.candidates.length > 0
    || planning.morphometry !== null || planning.annotations.length > 0;
  // Already in the permanent archive — either opened from the gallery or just
  // saved. Offering "Guardar estudio" again would duplicate a ~1 GB study.
  const alreadyArchived = planning.imagingStudyId != null || archived;

  // React strips the non-standard `webkitdirectory` attribute, so set the DOM
  // properties imperatively. All three variants for cross-browser folder pick.
  useEffect(() => {
    const el = dirInput.current;
    if (!el) return;
    el.setAttribute("webkitdirectory", "");
    el.setAttribute("directory", "");
    el.setAttribute("mozdirectory", "");
  }, []);

  const requestUpload = (files: File[]) => {
    if (files.length > 0 && hasWork) { setPendingFiles(files); return; }
    void doUpload(files);
  };

  const doUpload = async (files: File[]) => {
    if (files.length === 0) {
      setError("No se recibió ningún archivo. Si arrastraste una carpeta, prueba con el botón «Seleccionar carpeta».");
      return;
    }
    setBusy(true);
    setSubida(null);
    setNFiles(files.length);
    setError(null);
    // A new upload invalidates any previous segmentation/detection/morphometry.
    planning.resetDownstream();
    planning.setSegmentation(null);
    // FE-7: y el estudio archivado de antes ya no es este. Sin esto el panel
    // decía «ya está en el archivo permanente», y «Guardar progreso» y las
    // capturas del volumen nuevo iban al estudio anterior.
    planning.setImagingStudyId(null);
    setArchived(false);
    // FE-4: la subida tarda minutos. Si mientras tanto se abre otra sesión, su
    // respuesta no se escribe en ella.
    const epoca = planning.epocaActual();
    try {
      const res = await api.upload(files, (enviados, total) => setSubida({ enviados, total }));
      if (planning.epocaActual() !== epoca) return;
      setResult(res);
      planning.setSession(res.session_id);
      // Volumen nuevo, sesión nueva y sin archivo: su lista es la vacía. Va
      // DESPUÉS de setSession, en el mismo render: vaciada antes, el guardado
      // automático mandaba [] a la sesión anterior mientras se subía la nueva.
      planning.clearAnnotations();
      planning.setAnnotationsLoadState("cargado");
      // The backend ranks the series (real 3-D volume first, most slices) and
      // activates series[0]; mirror that choice here.
      const primary = res.series[0] ?? null;
      planning.setSeries(primary);
      planning.setSeriesList(res.series);
      if (!primary) {
        setError("No se detectó ninguna serie DICOM en los archivos subidos.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al subir los archivos");
    } finally {
      setBusy(false);
    }
  };

  // Cases (Study rows) of the active patient — an upload is archived under one
  // of them so it survives the session TTL and shows up in the gallery.
  useEffect(() => {
    const pid = planning.patient?.id;
    if (!pid) { setStudies([]); setStudyId(null); return; }
    let alive = true;
    api.patientStudies(pid)
      .then((st) => {
        if (!alive) return;
        setStudies(st);
        // Entering from a case fixes the target; otherwise fall back to the first.
        setStudyId((cur) => planning.caseId ?? cur ?? (st.length > 0 ? st[0].id : null));
      })
      .catch(() => { if (alive) setStudies([]); });
    return () => { alive = false; };
  }, [planning.patient?.id, planning.caseId]);

  // Copy this upload's DICOM into durable storage under the chosen case.
  const archiveStudy = async () => {
    const sid = planning.sessionId;
    if (!sid || studyId == null) return;
    setArchiving(true);
    setError(null);
    try {
      const card = await api.archiveStudy(studyId, sid);
      // Remember which acquisition this session is analysing, so saving progress
      // links the session to it (and the gallery shows the real progress).
      planning.setImagingStudyId(card.id);
      if (planning.caseId == null) planning.setCase(card.case_id, card.dx_principal || card.description);
      setArchived(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar el estudio. Vuelve a intentarlo.");
    } finally {
      setArchiving(false);
    }
  };

  // Switch which series of the study we work on. Everything derived from the
  // previous series (mesh, candidates, morphometry) becomes stale, so reset it.
  const switchSeries = async (seriesId: string) => {
    const sid = planning.sessionId;
    if (!sid || seriesId === planning.series?.series_id) return;
    setSwitching(true);
    setError(null);
    try {
      const s = await api.setActiveSeries(sid, seriesId);
      // Misma sesión, otro volumen: sin esto el visor seguía pintando la serie
      // anterior (la meta solo se pedía al cambiar de sesión).
      planning.bumpVolumeVersion();
      planning.resetDownstream();
      // Otra serie, otro volumen: los cortes y mm de las anotaciones ya no caen ahí.
      planning.clearAnnotations();
      planning.setSegmentation(null);
      planning.setSeries(s);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cambiar de serie. Vuelve a intentarlo.");
    } finally {
      setSwitching(false);
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    // webkitGetAsEntry debe llamarse síncronamente dentro del handler
    const entries = Array.from(e.dataTransfer.items ?? [])
      .map((i) => i.webkitGetAsEntry?.())
      .filter((x): x is FileSystemEntry => x != null);
    if (entries.length > 0) {
      void (async () => {
        const files: File[] = [];
        for (const entry of entries) await walkEntry(entry, files);
        requestUpload(files);
      })();
    } else {
      requestUpload(Array.from(e.dataTransfer.files));
    }
  };

  // El selector no vuelve a disparar `change` con los mismos archivos: se
  // vacía para que elegir otra vez la misma carpeta tras «Cancelar» funcione.
  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    requestUpload(files);
  };

  const series = planning.series;

  return (
    <div className="fade-rise">
      <ConfirmDialog
        open={pendingFiles !== null}
        title="¿Cargar otro estudio?"
        confirmLabel="Cargar otro estudio"
        destructive
        onCancel={() => setPendingFiles(null)}
        onConfirm={() => { const f = pendingFiles; setPendingFiles(null); if (f) void doUpload(f); }}
      >
        Esto descarta la segmentación, la detección y la medida. ¿Cargar otro estudio?
      </ConfirmDialog>
      <ConfirmDialog
        open={pendingSeries !== null}
        title="¿Cambiar de serie?"
        confirmLabel="Cambiar de serie"
        destructive
        onCancel={() => setPendingSeries(null)}
        onConfirm={() => { const s = pendingSeries; setPendingSeries(null); if (s) void switchSeries(s); }}
      >
        Lo hecho sobre la serie actual no vale para otra: se pierden la segmentación, la detección,
        las medidas, los dispositivos y las anotaciones.
      </ConfirmDialog>
      <PanelHead
        title="Carga DICOM"
        desc="Sube la serie del estudio (carpeta o arrastrando los archivos)."
        // F1-126: «Cargado» salía con la serie, antes de que el visor tuviera el
        // volumen; reutiliza la misma señal que enciende «Continuar» (F1-130).
        right={series && (planning.volumeReady
          ? <Badge variant="success">Cargado</Badge>
          : <Badge>Subido</Badge>)}
      />

      <div
        // El texto dice «carpeta»: el clic abre el selector de carpetas, no el
        // de archivos (que sigue en «Seleccionar archivos»). Auditoría F3.
        onClick={() => dirInput.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        style={{
          border: `1.5px dashed ${dragOver ? "var(--primary)" : "var(--border)"}`,
          borderRadius: "var(--radius-lg)",
          padding: "24px 20px",
          textAlign: "center",
          background: dragOver ? "var(--brand-subtle)" : "var(--muted)",
          cursor: "pointer",
          transition: "background var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out)",
        }}
      >
        <input
          ref={fileInput}
          type="file"
          multiple
          style={{ display: "none" }}
          onChange={onPick}
        />
        <input
          ref={dirInput}
          type="file"
          multiple
          style={{ display: "none" }}
          onChange={onPick}
        />
        <div style={{ display: "flex", justifyContent: "center", marginBottom: 10, color: "var(--muted-foreground)" }}>
          <Icon name="FOLDER" size={30} />
        </div>
        <div style={{ fontSize: 14, fontWeight: 600, color: "var(--foreground)" }}>
          Arrastra la carpeta DICOM aquí
        </div>
        <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 4 }}>
          o el conjunto de archivos .dcm — CTA · MRA · DSA / Enhanced XA
        </div>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 10 }}>
        <Button variant="outline" size="sm" style={{ flex: 1, whiteSpace: "nowrap" }} onClick={() => fileInput.current?.click()} disabled={busy}>
          Seleccionar archivos
        </Button>
        <Button variant="outline" size="sm" style={{ flex: 1, whiteSpace: "nowrap" }} onClick={() => dirInput.current?.click()} disabled={busy}>
          Seleccionar carpeta
        </Button>
      </div>

      {busy && (
        <div style={{ marginTop: 14 }}>
          <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginBottom: 6 }} aria-live="polite">
            {textoSubida(nFiles, subida)}
          </div>
          <ProgressBar marca value={subida && subida.enviados < subida.total ? (subida.enviados / subida.total) * 100 : undefined} />
        </div>
      )}
      <ErrorNote>{error}</ErrorNote>

      {series && (
        <Card style={{ marginTop: 16 }}>
          <SectionLabel>
            Serie del estudio{planning.seriesList.length > 1 ? ` (${planning.seriesList.length} disponibles)` : ""}
          </SectionLabel>
          {/* A study usually carries several series (localisers, 2-D cines and
              more than one 3-D acquisition). We activate the best 3-D volume,
              but the clinician must be able to pick a different acquisition. */}
          {planning.seriesList.length > 1 && (
            <div style={{ marginBottom: 12 }}>
              <select
                value={series.series_id}
                disabled={switching}
                onChange={(e) => (hasWork ? setPendingSeries(e.target.value) : void switchSeries(e.target.value))}
                style={{
                  width: "100%", padding: "8px 10px", fontSize: 12,
                  fontFamily: "var(--font-sans)", color: "var(--foreground)",
                  background: "var(--glass)", border: "var(--glass-rim) solid var(--glass-border)",
                  borderRadius: "var(--radius-md)", cursor: switching ? "wait" : "pointer",
                }}
              >
                {/* A study often repeats the same protocol (e.g. four 3D-RA
                    acquisitions): label each one so they can be told apart. */}
                {planning.seriesList.map((s, i) => (
                  <option key={s.series_id} value={s.series_id}>
                    {i + 1}. {seriesLabel(s)} · {s.slices} cortes · {cifra(s.spacing.z, 2)} mm
                    {s.is_projection ? " · ⚠ proyección 2D"
                      : s.calidad ? ` · calidad ${etiquetaCalidad(s.calidad.nivel).toLowerCase()}` : ""}
                  </option>
                ))}
              </select>
              <div style={{ fontSize: 11, color: "var(--muted-foreground)", marginTop: 6 }}>
                {switching
                  ? "Cambiando de serie…"
                  : "Se activa el volumen 3D con más cortes. Cambiar de serie reinicia segmentación y pasos posteriores."}
              </div>
            </div>
          )}
          <Metric label="Modalidad" value={series.modality} />
          <Metric label="Cortes" value={series.slices} />
          <Metric
            label="Espaciado"
            value={`${cifra(series.spacing.x, 2)} × ${cifra(series.spacing.y, 2)} × ${cifra(series.spacing.z, 2)}`}
            unit=" mm"
          />
          <Metric label="Descripción" value={seriesLabel(series)} />
          {result && <Metric label="Archivos subidos" value={result.total_files} />}
          {series.calidad && <CalidadEstudio calidad={series.calidad} />}
          {/* La calidad ya trae el aviso de proyección; las sesiones de antes no. */}
          {series.is_projection && !series.calidad && (
            <div style={{ marginTop: 10, fontSize: 12, color: "var(--warning)", display: "flex", gap: 8, alignItems: "flex-start" }}>
              <Icon name="STATUS_WARN" size={14} />
              {series.projection_warning}
            </div>
          )}
          {series.geometry_warning && (
            <div style={{ marginTop: 10, fontSize: 12, color: "var(--warning)", display: "flex", gap: 8, alignItems: "flex-start" }}>
              <Icon name="STATUS_WARN" size={14} />
              {series.geometry_warning}
            </div>
          )}
        </Card>
      )}

      {/* Durable archive — without this the DICOM is deleted by the session TTL
          and the study never appears in the gallery. */}
      {series && (
        <Card style={{ marginTop: 12 }}>
          <SectionLabel>Guardar en el archivo de estudios</SectionLabel>
          <div style={{ fontSize: 11, color: "var(--muted-foreground)", margin: "6px 0 10px", lineHeight: 1.5 }}>
            {alreadyArchived
              ? "Este DICOM ya está en el archivo permanente; puedes seguir con el análisis sin volver a guardarlo."
              : `Guarda este DICOM de forma permanente como un estudio del caso clínico elegido (un caso puede tener varios: TC, angiografía, control) y genera su vista previa. Si no lo guardas, la sesión se borra a las ${hoursEs(series.session_ttl_hours ?? 24)} horas de crearla.`}
          </div>
          {alreadyArchived ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--success)" }}>
              <Icon name="STATUS_OK" size={14} color="var(--success)" />
              <span className="truncate">
                Archivado en «{planning.caseLabel || `Caso ${planning.caseId}`}»
              </span>
            </div>
          ) : planning.patient == null ? (
            <div style={{ fontSize: 12, color: "var(--muted-foreground)", display: "flex", gap: 6, alignItems: "flex-start", lineHeight: 1.5 }}>
              <Icon name="STATUS_WARN" size={14} />
              <span>Sesión sin paciente. Cuando quieras guardarla, usa <b style={{ color: "var(--foreground)" }}>«Adjuntar
              a un caso»</b> en la barra superior: elige o crea el paciente y el caso y archiva este DICOM.</span>
            </div>
          ) : studies.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--warning)", display: "flex", gap: 6, alignItems: "flex-start" }}>
              <Icon name="STATUS_WARN" size={14} />
              {/* F1-129: mandaba a «Pacientes», fuera del flujo; el caso se crea
                  desde «Adjuntar a un caso» sin perder la carga. */}
              Este paciente no tiene casos. Usa «Adjuntar a un caso» arriba para crear uno y archivar este DICOM
            </div>
          ) : (
            <>
              {/* Entered from a case → the target is fixed, just show which. */}
              {planning.caseId != null ? (
                <div style={{
                  display: "flex", alignItems: "center", gap: 8, marginBottom: 10,
                  padding: "8px 10px", borderRadius: "var(--radius-md)",
                  border: "1px solid var(--border)", background: "var(--brand-subtle)",
                }}>
                  <Icon name="STEP_PLAN" size={13} color="var(--brand-subtle-foreground)" />
                  <span className="truncate" style={{ fontSize: 12, fontWeight: 600, color: "var(--brand-subtle-foreground)" }}>
                    {planning.caseLabel || `Caso ${planning.caseId}`}
                  </span>
                </div>
              ) : studies.length > 1 && (
                <select
                  value={studyId ?? ""}
                  onChange={(e) => setStudyId(Number(e.target.value))}
                  style={{
                    width: "100%", padding: "8px 10px", fontSize: 12, marginBottom: 10,
                    fontFamily: "var(--font-sans)", color: "var(--foreground)",
                    background: "var(--glass)", border: "var(--glass-rim) solid var(--glass-border)",
                    borderRadius: "var(--radius-md)", cursor: "pointer",
                  }}
                >
                  {studies.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.dx_principal || st.description || `Caso ${st.id}`}
                      {st.acquired_at ? ` · ${st.acquired_at}` : ""}
                    </option>
                  ))}
                </select>
              )}
              <Button
                variant="outline"
                style={{ width: "100%" }}
                onClick={() => void archiveStudy()}
                disabled={archiving || studyId == null}
                leadingIcon={<Icon name={archived ? "STATUS_OK" : "SAVE"} size={14} />}
              >
                {archiving ? "Guardando…" : archived ? "Estudio guardado ✓" : "Guardar estudio"}
              </Button>
            </>
          )}
        </Card>
      )}

      {/* F1-130: se encendía con la serie, antes de que el volumen estuviera
          en el visor, y apagado no decía por qué. */}
      <PanelFooter
        note={(!series || !planning.volumeReady)
          ? (!series ? "Carga una serie para continuar" : "Cargando el volumen…")
          : undefined}
      >
        <Button
          style={{ width: "100%" }}
          onClick={onNext}
          disabled={!series || !planning.volumeReady}
          trailingIcon={<Icon name="STEP_SEGMENT" />}
        >
          Continuar a segmentación
        </Button>
      </PanelFooter>
    </div>
  );
}
