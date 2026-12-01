/* La cadena de la vía rápida: subir, guardar como urgencia, segmentar con los
   valores de siempre y detectar, sin que el médico pulse nada entre medias.
   Reutiliza lo del flujo completo (misma subida al store, misma segmentación
   por defecto, misma detección); aquí solo se encadena. */
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { serverErrorText } from "../api/errorText";
import { segmentRequestPorDefecto } from "../components/segmentation/segDefaults";
import { usePlanning } from "../store/planning";

export type PasoTrabajo =
  | "subiendo" | "guardando" | "en_cola" | "segmentando" | "detectando"
  | "listo" | "sin_candidatos" | "error";

/** Cada cuánto se reintenta la segmentación mientras el hueco tubular está ocupado. */
export const REINTENTO_COLA_MS = 5000;

export function useUrgencia(): {
  paso: PasoTrabajo;
  error: string | null;
  subida: { enviados: number; total: number } | null;
  empezar: (files: File[]) => Promise<void>;
  guardar: (paso: number) => Promise<void>;
} {
  const planning = usePlanning();
  const [paso, setPaso] = useState<PasoTrabajo>("subiendo");
  const [error, setError] = useState<string | null>(null);
  const [subida, setSubida] = useState<{ enviados: number; total: number } | null>(null);
  const sidRef = useRef<string | null>(null);
  const montado = useRef(true);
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
    };
  }, []);

  const guardar = useCallback(async (n: number) => {
    const sid = sidRef.current ?? planning.sessionId;
    if (!sid) return;
    await api.saveSession({ session_id: sid, urgencia: true, current_step: n });
  }, [planning]);

  const empezar = useCallback(async (files: File[]) => {
    setError(null);
    setSubida(null);
    setPaso("subiendo");
    // Como en el panel de subida: un estudio nuevo invalida todo lo anterior.
    planning.resetDownstream();
    planning.setSegmentation(null);
    planning.setImagingStudyId(null);
    const epoca = planning.epocaActual();
    const viva = () => montado.current && planning.epocaActual() === epoca;
    let segmentando = false;
    try {
      const res = await api.upload(files, (enviados, total) => {
        if (montado.current) setSubida({ enviados, total });
      });
      if (!viva()) return;
      planning.setSession(res.session_id);
      planning.clearAnnotations();
      planning.setAnnotationsLoadState("cargado");
      const primaria = res.series[0] ?? null;
      planning.setSeries(primaria);
      planning.setSeriesList(res.series);
      if (!primaria) throw new Error("No se detectó ninguna serie DICOM en los archivos subidos.");
      sidRef.current = res.session_id;

      setPaso("guardando");
      await guardar(0);
      if (!viva()) return;

      const banda = await api.suggestedBand(res.session_id);
      if (!viva()) return;
      const pedido = segmentRequestPorDefecto(res.session_id, primaria.series_id, banda);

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

      setPaso("detectando");
      const det = await api.detect(res.session_id);
      if (!viva()) return;
      const rechazados = det.rejected ?? [];
      planning.setCandidates(det.candidates);
      planning.setRejectedCandidates(rechazados);
      planning.setSelectedCandidate(0);
      setPaso(!det.found && rechazados.length === 0 ? "sin_candidatos" : "listo");
    } catch (err) {
      if (!viva()) return;
      setError(serverErrorText(err));
      setPaso("error");
    } finally {
      if (segmentando && planning.epocaActual() === epoca) planning.setSegmentando(false);
    }
  }, [planning, guardar]);

  return { paso, error, subida, empezar, guardar };
}
