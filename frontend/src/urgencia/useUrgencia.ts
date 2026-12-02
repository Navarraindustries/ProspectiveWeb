/* La cadena de la vía rápida: subir, guardar como urgencia, segmentar con los
   valores de siempre y detectar, sin que el médico pulse nada entre medias.
   Reutiliza lo del flujo completo (misma subida al store, misma segmentación
   por defecto, misma detección); aquí solo se encadena.

   Los guardados de la urgencia pasan todos por aquí y van en fila: nunca dos a
   la vez sobre la misma sesión (cada uno copia la carpeta entera). */
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { serverErrorText } from "../api/errorText";
import type { SeriesInfo, SessionSaveRequest } from "../api/types";
import { segmentRequestPorDefecto } from "../components/segmentation/segDefaults";
import { diaYHora } from "../lib/fecha";
import { usePlanning } from "../store/planning";

export type PasoTrabajo =
  | "subiendo" | "guardando" | "en_cola" | "segmentando" | "detectando"
  | "listo" | "sin_candidatos" | "error";

/** Cada cuánto se reintenta la segmentación mientras el hueco tubular está ocupado. */
export const REINTENTO_COLA_MS = 5000;
/** Espera tras el último cambio de la pantalla única antes de guardarlo: una
 *  ráfaga de cambios (teclear la edad, cambiar de idea) es un solo guardado. */
export const ESPERA_GUARDADO_MS = 1500;

/** Lo que el guardado de la urgencia lleva además del paso (al asignar paciente). */
export type ExtraGuardado = Pick<SessionSaveRequest, "patient_id" | "study_id" | "imaging_study_id">;

/** «Urgencia 30/11 14:05», con la hora en que se abrió; sin hora, sin etiqueta
 *  (el servidor conserva la que tuviera). Una puesta a mano la respeta el servidor. */
export function etiquetaUrgencia(abiertaEn: string | null | undefined): string | undefined {
  const cuando = diaYHora(abiertaEn);
  return cuando ? `Urgencia ${cuando}` : undefined;
}

export function useUrgencia(): {
  paso: PasoTrabajo;
  error: string | null;
  subida: { enviados: number; total: number } | null;
  /** El último guardado falló (el siguiente lo reintenta con todo lo hecho). */
  guardadoFallido: boolean;
  /** Sube el estudio y encadena guardar, segmentar y detectar. */
  empezar: (files: File[]) => Promise<void>;
  /** Encadena segmentar (si falta la malla) y detectar sobre la sesión del
   *  store, sin volver a subir: urgencia reabierta sin candidatos o reintento. */
  continuar: () => Promise<void>;
  guardar: (paso: number, extra?: ExtraGuardado) => Promise<void>;
  /** Guarda el paso tras una espera corta; un cambio nuevo reinicia la espera. */
  programarGuardado: (paso: number) => void;
} {
  const planning = usePlanning();
  const [paso, setPaso] = useState<PasoTrabajo>("subiendo");
  const [error, setError] = useState<string | null>(null);
  const [subida, setSubida] = useState<{ enviados: number; total: number } | null>(null);
  const [guardadoFallido, setGuardadoFallido] = useState(false);
  const sidRef = useRef<string | null>(null);
  // Subida hecha y la urgencia aún sin guardar: el reintento empieza guardándola.
  const inicialPendiente = useRef(false);
  const montado = useRef(true);
  // La fila de guardados: cada uno espera al anterior, salga bien o mal.
  const cola = useRef<Promise<unknown>>(Promise.resolve());
  // El guardado programado; al desmontar se hace ya, no se pierde.
  const programado = useRef<{ timer: ReturnType<typeof setTimeout>; hacer: () => void } | null>(null);
  // La espera de la cola se cancela al desmontar: despierta al bucle, que ve
  // que ya no está vivo y sale sin pedir otra segmentación.
  const espera = useRef<{ timer: ReturnType<typeof setTimeout>; fin: () => void } | null>(null);
  const esperar = (ms: number) => new Promise<void>((fin) => {
    const timer = setTimeout(() => { espera.current = null; fin(); }, ms);
    espera.current = { timer, fin };
  });
  useEffect(() => {
    montado.current = true;
    return () => {
      montado.current = false;
      if (espera.current) {
        clearTimeout(espera.current.timer);
        espera.current.fin();
        espera.current = null;
      }
      if (programado.current) {
        clearTimeout(programado.current.timer);
        programado.current.hacer();
      }
    };
  }, []);

  // La hora de apertura viaja en cada guardado; el servidor se queda con la del
  // primero. Con una ref, para que los guardados programados lleven la vigente,
  // y porque `empezar` la fija y la usa en la misma llamada, antes de que el
  // store la devuelva en otro render.
  const abiertaEn = useRef(planning.urgenciaAbiertaEn);
  abiertaEn.current = planning.urgenciaAbiertaEn;

  const guardarSesion = useCallback((sid: string, n: number, label: string | undefined, extra?: ExtraGuardado) => {
    const hecho = cola.current.then(() => api.saveSession({
      session_id: sid, urgencia: true, current_step: n, ...(label ? { label } : {}), ...extra,
      ...(abiertaEn.current ? { urgencia_abierta_en: abiertaEn.current } : {}),
    }));
    cola.current = hecho.catch(() => undefined);
    return hecho.then(
      () => { if (montado.current) setGuardadoFallido(false); },
      (err: unknown) => { if (montado.current) setGuardadoFallido(true); throw err; },
    );
  }, []);

  const guardar = useCallback(async (n: number, extra?: ExtraGuardado) => {
    const sid = planning.sessionId ?? sidRef.current;
    if (!sid) return;
    await guardarSesion(sid, n, etiquetaUrgencia(abiertaEn.current), extra);
  }, [planning, guardarSesion]);

  const programarGuardado = useCallback((n: number) => {
    const sid = planning.sessionId ?? sidRef.current;
    if (!sid) return;
    const label = etiquetaUrgencia(abiertaEn.current);
    if (programado.current) clearTimeout(programado.current.timer);
    const hacer = () => {
      programado.current = null;
      // El fallo queda en `guardadoFallido`; el siguiente cambio lo reintenta.
      void guardarSesion(sid, n, label).catch(() => undefined);
    };
    programado.current = { timer: setTimeout(hacer, ESPERA_GUARDADO_MS), hacer };
  }, [planning, guardarSesion]);

  const encadenar = useCallback(async (sid: string, serie: SeriesInfo, epoca: number, conMalla: boolean) => {
    const viva = () => montado.current && planning.epocaActual() === epoca;
    const label = etiquetaUrgencia(abiertaEn.current);
    setError(null);
    let segmentando = false;
    try {
      if (inicialPendiente.current) {
        setPaso("guardando");
        await guardarSesion(sid, 0, label);
        inicialPendiente.current = false;
        if (!viva()) return;
      }

      if (!conMalla) {
        const banda = await api.suggestedBand(sid);
        if (!viva()) return;
        const pedido = segmentRequestPorDefecto(sid, serie.series_id, banda);

        setPaso("segmentando");
        planning.setSegmentando(true);
        segmentando = true;
        let malla;
        for (;;) {
          try {
            malla = await api.segment(pedido);
            break;
          } catch (err) {
            if (!viva()) return;
            // El hueco tubular está ocupado por otra segmentación: se espera y se reintenta.
            if ((err as { status?: unknown }).status !== 409) throw err;
            setPaso("en_cola");
            await esperar(REINTENTO_COLA_MS);
            if (!viva()) return;
            setPaso("segmentando");
          }
        }
        if (!viva()) return;
        // El ORDEN importa (ver SegmentPanel): resetDownstream borra también la
        // segmentación, así que va antes de guardar la malla nueva.
        planning.resetDownstream();
        planning.setSegmentation(malla);
        // Guardada con la malla: reabrirla no vuelve a segmentar. Un fallo aquí
        // no para la urgencia (ya quedó guardada al subir): lo dice
        // `guardadoFallido` y el siguiente guardado lleva todo.
        await guardarSesion(sid, 1, label).catch(() => undefined);
        if (!viva()) return;
      }

      setPaso("detectando");
      const det = await api.detect(sid);
      if (!viva()) return;
      const rechazados = det.rejected ?? [];
      planning.setCandidates(det.candidates);
      planning.setRejectedCandidates(rechazados);
      planning.setSelectedCandidate(0);
      const hay = det.found || rechazados.length > 0;
      if (hay) {
        // Guardada con los candidatos: reabrirla lleva a confirmar, no a la subida.
        await guardarSesion(sid, 2, label).catch(() => undefined);
        if (!viva()) return;
      }
      setPaso(hay ? "listo" : "sin_candidatos");
    } catch (err) {
      if (!viva()) return;
      setError(serverErrorText(err));
      setPaso("error");
    } finally {
      if (segmentando && planning.epocaActual() === epoca) planning.setSegmentando(false);
    }
  }, [planning, guardarSesion]);

  const empezar = useCallback(async (files: File[]) => {
    setError(null);
    setSubida(null);
    setPaso("subiendo");
    // La urgencia se abre al soltar el estudio, no al entrar en la pantalla
    // (recargarla, o tenerla abierta un rato antes, adelantaba la hora). Una
    // que ya la tiene (reabierta, o un segundo intento) la conserva.
    if (!abiertaEn.current) {
      abiertaEn.current = new Date().toISOString();
      planning.marcarUrgencia(abiertaEn.current, planning.urgenciaRef);
    }
    // Como en el panel de subida: un estudio nuevo invalida todo lo anterior.
    planning.resetDownstream();
    planning.setSegmentation(null);
    planning.setImagingStudyId(null);
    const epoca = planning.epocaActual();
    const viva = () => montado.current && planning.epocaActual() === epoca;
    let sid: string;
    let primaria: SeriesInfo | null;
    try {
      const res = await api.upload(files, (enviados, total) => {
        if (montado.current) setSubida({ enviados, total });
      });
      if (!viva()) return;
      planning.setSession(res.session_id);
      planning.clearAnnotations();
      planning.setAnnotationsLoadState("cargado");
      primaria = res.series[0] ?? null;
      planning.setSeries(primaria);
      planning.setSeriesList(res.series);
      if (!primaria) throw new Error("No se detectó ninguna serie DICOM en los archivos subidos.");
      sid = res.session_id;
      sidRef.current = sid;
      inicialPendiente.current = true;
    } catch (err) {
      if (!viva()) return;
      setError(serverErrorText(err));
      setPaso("error");
      return;
    }
    await encadenar(sid, primaria, epoca, false);
  }, [planning, encadenar]);

  const continuar = useCallback(async () => {
    const sid = planning.sessionId ?? sidRef.current;
    const serie = planning.series;
    if (!sid || !serie) return;
    setSubida(null);
    // Con la malla ya hecha (reabierta tras segmentar, o falló la detección)
    // solo falta detectar.
    await encadenar(sid, serie, planning.epocaActual(), !!planning.segmentation);
  }, [planning, encadenar]);

  return { paso, error, subida, guardadoFallido, empezar, continuar, guardar, programarGuardado };
}
