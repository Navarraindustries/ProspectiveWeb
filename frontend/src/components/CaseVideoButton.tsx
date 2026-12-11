/* «Vídeo del caso» y «Vídeo Navarro» del topbar (misma pieza, prop `version`): prepara el modo vídeo del visor, lo graba con
   el grabador de siempre y entrega el fichero como «Grabar»: se DESCARGA y,
   con estudio archivado, se GUARDA en la galería del caso.

   Esc cancela (también preparando) y no entrega nada; lo mismo si el visor
   corta el vídeo por su cuenta (otro paso, visor desmontado, pestaña oculta).
   Si el guardado falla, la descarga ya está hecha y un aviso lo dice.

   Si el vídeo preparado trae avisos (un clip que atraviesa un vaso, un caso
   sin Entrada ni Diana), antes de grabar se preguntan en la capa del modo
   vídeo: «Grabar igualmente» o «Volver y arreglarlo» (y Esc), que cancela. */

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { usePlanning } from "../store/planning";
import { pickMimeType, browserRecorderDeps, recordingFileName, startRecording, type Recording } from "../vtk/viewerRecorder";
import { ANCHO_VIDEO_PX } from "../vtk/videoCaso";
import { VERSION_CASO, type VersionVideo } from "../vtk/versionVideo";
import { duracionTotalMs } from "../vtk/videoDirector";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { downloadBlob } from "./RecordButton";
import { estiloAccion, rotuloAccion } from "./stepper/QuirofanoBar";
import { sinCasoAviso } from "../lib/textos";

type Estado = "idle" | "preparando" | "confirmando" | "grabando" | "guardando";
type Mensaje = { tone: "ok" | "err" | "info"; text: string };

const SIN_GRABACION = "Este navegador no puede grabar video. Usa Chrome o Edge actualizados.";

/** m:ss */
export function formatoMinSeg(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const navegadorGraba = () => pickMimeType(browserRecorderDeps.isTypeSupported) !== null;

export function CaseVideoButton({ onMessage, soloIcono = false, size = "sm", soportaGrabar = navegadorGraba, version = VERSION_CASO }: {
  onMessage: (m: Mensaje | null) => void;
  soloIcono?: boolean;
  size?: "sm" | "md";
  /** Si el navegador sabe grabar vídeo; se inyecta en las pruebas. */
  soportaGrabar?: () => boolean;
  /** Qué vídeo genera: el del caso (por defecto) o el Navarro, solo con clips. */
  version?: VersionVideo;
}) {
  const { caseVideo, imagingStudyId, sessionId, segmentation, placedClips, videoEnCurso, setVideoEnCurso } = usePlanning();
  const nombre = version.nombre;
  const [estado, setEstado] = useState<Estado>("idle");
  const [ms, setMs] = useState(0);
  const [total, setTotal] = useState(0);
  const rec = useRef<Recording | null>(null);
  // Cada pulsación es una «vuelta»; una cancelación la invalida.
  const vuelta = useRef(0);
  // La entrega ya se hizo (descargada): desde ahí Esc y el desmontaje no la cancelan.
  const comprometida = useRef(false);
  const temporizador = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ctx = useRef({ imagingStudyId, sessionId, caseVideo });
  ctx.current = { imagingStudyId, sessionId, caseVideo };

  // La marca de «vídeo en curso» solo la suelta quien la puso, así este botón
  // nunca borra la del otro.
  const marcaPuesta = useRef(false);
  const soltarMarca = useCallback(() => {
    if (!marcaPuesta.current) return;
    marcaPuesta.current = false;
    setVideoEnCurso?.(null);
  }, [setVideoEnCurso]);

  const limpiar = useCallback(() => {
    if (temporizador.current) clearTimeout(temporizador.current);
    temporizador.current = null;
    rec.current = null;
  }, []);

  /** Descarta todo: no se descarga ni se guarda nada. */
  const cancelar = useCallback((cv: { cancelar: () => void } | null, aviso?: Mensaje) => {
    if (comprometida.current) return;
    vuelta.current += 1;
    const r = rec.current;
    limpiar();
    // Parar el grabador libera sus recursos; el resultado se tira.
    if (r) void r.stop().catch(() => {});
    cv?.cancelar();
    setEstado("idle");
    soltarMarca();
    if (aviso) onMessage(aviso);
  }, [limpiar, onMessage, soltarMarca]);

  const entregar = useCallback(async (mia: number, r: Recording, cv: NonNullable<typeof caseVideo>) => {
    setEstado("guardando");
    limpiar();
    let res;
    try {
      res = await r.stop();
    } catch (e) {
      cv.cancelar();
      setEstado("idle");
      soltarMarca();
      onMessage({ tone: "err", text: `No se pudo cerrar la grabación: ${e instanceof Error ? e.message : e}` });
      return;
    }
    cv.cancelar(); // sale del modo vídeo: el visor vuelve a como estaba
    if (vuelta.current !== mia) { setEstado("idle"); soltarMarca(); return; }
    comprometida.current = true;
    try {
      if (res.blob.size === 0) {
        onMessage({ tone: "err", text: "La grabación salió vacía: el navegador no entregó ningún fotograma." });
        return;
      }
      const archivo = recordingFileName(res.mimeType, new Date(), version.prefijoFichero);
      // Si la descarga falla se intenta guardar en el caso igualmente: es la
      // única copia que quedaría.
      let descargado = true;
      let falloDescarga = "";
      try {
        downloadBlob(res.blob, archivo);
      } catch (e) {
        descargado = false;
        falloDescarga = e instanceof Error ? e.message : String(e);
      }
      const { imagingStudyId: estudio, sessionId: sesion } = ctx.current;
      if (!estudio) {
        onMessage(descargado
          ? { tone: "info", text: sinCasoAviso("Video descargado", archivo) }
          : { tone: "err", text: `No se pudo descargar el vídeo (${falloDescarga}) y la sesión no tiene caso donde guardarlo.` });
        return;
      }
      try {
        const ahora = new Date();
        await api.saveRecording(res.blob, {
          imaging_study_id: estudio,
          session_id: sesion ?? "",
          step: "video",
          label: `${nombre} · ${ahora.toLocaleString("es", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}`,
          width: res.width,
          height: res.height,
          duration_s: res.durationS,
          state: {},
        });
        onMessage(descargado
          ? { tone: "ok", text: `${nombre} de ${formatoMinSeg(res.durationS * 1000)} guardado en el caso y descargado.` }
          : { tone: "err", text: `El vídeo quedó guardado en el caso, pero no se pudo descargar (${falloDescarga}).` });
      } catch (e) {
        const motivo = e instanceof Error ? e.message : e;
        onMessage({ tone: "err", text: descargado
          ? `No se pudo guardar en el caso (${motivo}). El vídeo sí se descargó.`
          : `No se pudo descargar ni guardar en el caso el vídeo (${falloDescarga}; ${motivo}).` });
      }
    } finally {
      setEstado("idle");
      soltarMarca();
    }
  }, [limpiar, onMessage, soltarMarca, version.prefijoFichero, nombre]);

  const empezar = async () => {
    const cv = ctx.current.caseVideo;
    if (!cv || estado !== "idle") return;
    onMessage(null);
    const mia = ++vuelta.current;
    comprometida.current = false;
    setMs(0);
    marcaPuesta.current = true;
    setVideoEnCurso?.(version.id);
    setEstado("preparando");
    let listo;
    try {
      listo = await cv.preparar(() => {
        // El visor cortó el vídeo por su cuenta: nada que entregar.
        if (vuelta.current === mia) cancelar(null, { tone: "info", text: `${nombre} cancelado.` });
      }, version);
    } catch (e) {
      if (vuelta.current !== mia) return; // ya cancelado: nada que decir
      vuelta.current += 1;
      setEstado("idle");
      soltarMarca();
      onMessage({ tone: "err", text: e instanceof Error ? e.message : `No se pudo preparar el v${nombre.slice(1)}.` });
      return;
    }
    if (vuelta.current !== mia) { cv.cancelar(); return; }
    if (listo.avisos.length > 0) {
      setEstado("confirmando");
      const grabar = await cv.confirmar(listo.avisos);
      // Esc, el desmontaje o el visor ya cancelaron: nada más que hacer.
      if (vuelta.current !== mia) return;
      if (!grabar) { cancelar(cv, { tone: "info", text: `${nombre} cancelado.` }); return; }
    }
    const totalMs = listo.totalMs ?? duracionTotalMs(listo.guion);
    try {
      const t0 = performance.now();
      const r = startRecording(cv.fuente(listo, t0), {
        width: ANCHO_VIDEO_PX,
        bitsPerSecond: 6_000_000,
        maxMs: totalMs + 2000,
      });
      rec.current = r;
      setTotal(totalMs);
      setEstado("grabando");
      temporizador.current = setTimeout(() => void entregar(mia, r, cv), totalMs);
    } catch (e) {
      vuelta.current += 1;
      cv.cancelar();
      setEstado("idle");
      soltarMarca();
      onMessage({ tone: "err", text: e instanceof Error ? e.message : "No se pudo empezar a grabar." });
    }
  };

  // El contador, dos veces por segundo mientras graba.
  useEffect(() => {
    if (estado !== "grabando") return;
    const id = setInterval(() => setMs(rec.current?.elapsedMs() ?? 0), 500);
    return () => clearInterval(id);
  }, [estado]);

  // Esc cancela, también preparando o con la parada ya pedida.
  useEffect(() => {
    if (estado === "idle") return;
    const alTeclear = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      cancelar(ctx.current.caseVideo, { tone: "info", text: `${nombre} cancelado.` });
    };
    window.addEventListener("keydown", alTeclear);
    return () => window.removeEventListener("keydown", alTeclear);
  }, [estado, cancelar, nombre]);

  // Al desmontar a medias no se entrega nada.
  const cancelarRef = useRef(cancelar);
  cancelarRef.current = cancelar;
  const estadoRef = useRef(estado);
  estadoRef.current = estado;
  useEffect(() => () => {
    if (estadoRef.current !== "idle") cancelarRef.current(ctx.current.caseVideo);
  }, []);

  const graba = soportaGrabar();
  // Activo con la malla de vasos cargada: sin ella no hay árbol que enseñar.
  const esNavarro = version.id === "navarro";
  const otroEnCurso = !!videoEnCurso && videoEnCurso !== version.id;
  const motivo = !segmentation?.mesh_url
    ? `Segmenta o carga la malla de vasos para generar ${esNavarro ? "el vídeo Navarro" : "el vídeo del caso"}`
    : !caseVideo
      ? `Abre un paso con el visor 3D para generar ${esNavarro ? "el vídeo Navarro" : "el vídeo del caso"}`
      : !graba ? SIN_GRABACION
        : esNavarro && !(placedClips?.length)
          ? "Coloca un clip para grabar el vídeo Navarro"
          : otroEnCurso ? "Espera a que termine el otro vídeo" : null;

  if (estado !== "idle") {
    const texto = estado === "preparando" ? "Preparando…"
      : estado === "confirmando" ? "Avisos antes de grabar…"
      : estado === "guardando" ? "Guardando…"
      : `Grabando ${formatoMinSeg(ms)} / ${formatoMinSeg(total)}`;
    return (
      <Button variant="outline" size={size} disabled={estado === "guardando"}
              onClick={() => cancelar(ctx.current.caseVideo, { tone: "info", text: `${nombre} cancelado.` })}
              title="Esc cancela sin guardar nada"
              leadingIcon={<Icon name="STOP" color="var(--destructive)" />}
              aria-label={texto}
              style={{ marginRight: 8, color: "var(--destructive)", borderColor: "var(--destructive)" }}>
        <span aria-hidden="true">{texto}</span>
      </Button>
    );
  }
  return (
    <Button variant="outline" size={size} onClick={() => void empezar()}
            disabled={!!motivo}
            {...rotuloAccion(soloIcono, nombre,
              motivo ?? (esNavarro
                ? "Genera el vídeo del caso solo con los clips y con los logos de SkullApp y Navarro, sin datos del paciente"
                : "Genera un vídeo de presentación del caso (árbol, lesión, abordaje, resumen), sin datos del paciente"))}
            leadingIcon={<Icon name={version.icono} />}
            style={{ marginRight: 8, ...estiloAccion(size, soloIcono) }} />
  );
}
