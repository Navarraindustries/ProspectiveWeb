/* La IA de la detección en la sesión: se pide al entrar en el paso, se sondea
   mientras calcula y se vuelve a pedir cuando cambia la lista geométrica. El
   resultado vive en el store (`iaDeteccion`), que es de donde lo leen el panel y
   la escena 3D. */
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { IaDeteccion } from "../../api/types";
import { usePlanning } from "../../store/planning";
import { isHuModality } from "../../vtk/modality";
import { sinCoincidencias } from "./iaSitios";

/** Cada cuánto se pregunta por dónde va el cálculo (unos 40 min). */
const SONDEO_MS = 5000;

export function useIaDeteccion() {
  const { sessionId, series, iaDeteccion, setIaDeteccion, epocaActual } = usePlanning();
  // El modelo solo lee angio-TC: en XA ni se pregunta.
  const esTc = isHuModality(series?.modality);
  const [cargando, setCargando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Solo escribe la respuesta de la última petición, y solo en su sesión (FE-4).
  const turno = useRef(0);
  const enVuelo = useRef(false);
  const pedirTurno = useCallback(() => {
    const mio = ++turno.current, epoca = epocaActual();
    enVuelo.current = true;
    return () => turno.current === mio && epocaActual() === epoca;
  }, [epocaActual]);

  const cargar = useCallback(async () => {
    if (!sessionId || !esTc) return;
    const vigente = pedirTurno();
    setCargando(true);
    try {
      const r = await api.iaDeteccion(sessionId);
      if (vigente()) setIaDeteccion(r);
    } catch {
      // Un sondeo fallido no para el cálculo. Sin más noticia de la IA, el paso
      // se queda como si no la hubiera: no es lo que se vino a hacer aquí.
      if (vigente()) setIaDeteccion((antes) => (antes?.estado === "en_curso" ? antes : null));
    } finally {
      if (vigente()) { enVuelo.current = false; setCargando(false); }
    }
  }, [sessionId, esTc, pedirTurno, setIaDeteccion]);

  // Al entrar. Al salir del paso, lo que venga ya no es para nadie.
  useEffect(() => {
    void cargar();
    return () => { turno.current += 1; enVuelo.current = false; };
  }, [cargar]);

  const enCurso = iaDeteccion?.estado === "en_curso";
  useEffect(() => {
    if (!enCurso) return;
    // Con otra petición en vuelo (una orden, o un sondeo lento) se salta el turno.
    const reloj = setInterval(() => { if (!enVuelo.current) void cargar(); }, SONDEO_MS);
    return () => clearInterval(reloj);
  }, [enCurso, cargar]);

  const ordenar = async (orden: (sid: string) => Promise<IaDeteccion>) => {
    if (!sessionId) return;
    const vigente = pedirTurno();
    setEnviando(true);
    setError(null);
    try {
      const r = await orden(sessionId);
      if (vigente()) setIaDeteccion(r);
    } catch (e) {
      if (vigente()) setError(e instanceof Error ? e.message : "No se pudo. Vuelve a intentarlo.");
    } finally {
      if (vigente()) { enVuelo.current = false; setCargando(false); }
      setEnviando(false);
    }
  };

  // Por ref: la detección automática guarda la función del primer render, y la
  // serie puede llegar después.
  const cargarRef = useRef(cargar);
  useEffect(() => { cargarRef.current = cargar; }, [cargar]);
  /** La lista geométrica es otra: las coincidencias que había no valen. Acaba
   *  cuando el servidor responde con las de ahora (o no responde). */
  const refrescar = useCallback((): Promise<void> => {
    setIaDeteccion(sinCoincidencias);
    return cargarRef.current();
  }, [setIaDeteccion]);

  return {
    /** Hay una respuesta en camino: lo que se enseña puede no ser lo de ahora. */
    cargando,
    /** «Buscar con IA», «Reintentar» o «Cancelar» en marcha. */
    enviando,
    error,
    buscar: () => void ordenar((sid) => api.iniciarIaDeteccion(sid)),
    cancelar: () => void ordenar((sid) => api.cancelarIaDeteccion(sid)),
    refrescar,
  };
}
