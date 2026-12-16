/* El estado de «Cabeza» (cabeza.ts) y el pedido de sus mallas al servidor.

   Aparte de cabeza.ts para que el control de la cabecera, que solo necesita
   los textos, no arrastre el cliente de la API. */

import { useCallback, useRef, useState } from "react";
import { api } from "../api/client";
import type { HeadSurfacesOut } from "../api/types";
import { conCabeza, MOTIVO_NO_TC, MOTIVO_VOLUMEN_CAMBIO, type EstadoCabeza } from "./cabeza";

export interface Cabeza extends EstadoCabeza {
  setT: (t: number) => void;
  /** Lo que respondió el servidor para este volumen; null hasta que se pide. */
  superficies: HeadSurfacesOut | null;
}

interface Estado {
  /** A qué sesión y volumen pertenece (la cuenta de `epoca`). */
  epoca: number;
  t: number;
  calculando: boolean;
  superficies: HeadSurfacesOut | null;
  error: string;
}

const nuevo = (epoca: number): Estado => ({ epoca, t: 1, calculando: false, superficies: null, error: "" });

/** El estado de «Cabeza» para la sesión y el volumen que se están viendo.
 *
 *  `volumeVersion` es la cuenta del almacén que sube cuando el volumen cambia
 *  dentro de la sesión (otra serie, preproceso, reversión). Con otra sesión u
 *  otro volumen todo vuelve al principio EN ESE MISMO RENDER: el estado lleva
 *  la época a la que pertenece y el de otra no se usa. Con un efecto que lo
 *  limpiara habría un render con las mallas del estudio anterior sobre los
 *  vasos del nuevo. */
export function useCabeza(sessionId: string | null, volumeVersion: number, modalidad: string | null | undefined): Cabeza {
  const clave = sessionId ? `${sessionId}|${volumeVersion}` : "";
  const claveVista = useRef(clave);
  const epoca = useRef(0);
  /** Ya se pidieron las mallas de esta época (y no falló). */
  const pedido = useRef(false);
  if (claveVista.current !== clave) {
    claveVista.current = clave;
    epoca.current += 1;
    pedido.current = false;
  }
  const [estado, setEstado] = useState<Estado>(() => nuevo(0));
  const vigente = estado.epoca === epoca.current ? estado : nuevo(epoca.current);

  // Sin modalidad no se sabe: lo dice el servidor al pedirlas.
  const noTc = (modalidad ?? "").trim() !== "" && !conCabeza(modalidad);
  const negado = !!vigente.superficies && !vigente.superficies.available;
  const disponible = !!sessionId && !noTc && !negado;

  const setT = useCallback((valor: number) => {
    if (!sessionId || !disponible) return;
    const mia = epoca.current;
    const t = Number.isFinite(valor) ? Math.min(1, Math.max(0, valor)) : 1;
    const deEstaEpoca = (e: Estado) => (e.epoca === mia ? e : nuevo(mia));
    setEstado((e) => ({ ...deEstaEpoca(e), t }));
    if (t >= 1 || pedido.current) return;
    pedido.current = true;
    setEstado((e) => ({ ...deEstaEpoca(e), calculando: true, error: "" }));
    const pedir = (intento: number) => {
      api.getHead(sessionId).then((r) => {
        if (epoca.current !== mia) return;          // otra serie u otra sesión: estas mallas ya no son las suyas
        if (!r.available && r.reason === MOTIVO_VOLUMEN_CAMBIO && intento === 0) { pedir(1); return; }
        // Sin mallas el deslizador se apaga, y apagado solo puede estar en «solo vasos».
        setEstado((e) => (e.epoca !== mia ? e : { ...e, calculando: false, superficies: r, error: "", t: r.available ? e.t : 1 }));
      }).catch((err: unknown) => {
        if (epoca.current !== mia) return;
        // No hay nada que enseñar: vuelve a «solo vasos», y bajarlo otra vez lo reintenta.
        pedido.current = false;
        const detalle = err instanceof Error && err.message ? err.message : "el servidor no respondió";
        setEstado((e) => (e.epoca !== mia ? e : { ...e, calculando: false, t: 1, error: `No se pudieron pedir la piel y el cráneo: ${detalle}` }));
      });
    };
    pedir(0);
  }, [sessionId, disponible]);

  const motivo = !sessionId ? "No hay estudio cargado"
    : noTc ? MOTIVO_NO_TC
    : negado ? (vigente.superficies?.reason || "No hay piel ni cráneo que enseñar en esta imagen")
    : "";
  return {
    t: disponible ? vigente.t : 1,
    setT,
    superficies: vigente.superficies,
    disponible,
    motivo,
    calculando: vigente.calculando,
    aviso: vigente.error || (vigente.superficies?.available ? vigente.superficies.reason : ""),
  };
}
