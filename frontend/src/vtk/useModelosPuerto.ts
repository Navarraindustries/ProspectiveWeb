/* El catálogo de modelos del puerto tubular para quien lo necesita sin tener el
   panel abierto: al reanudar una sesión el plan ya trae su modelo, y el visor
   tiene que saber qué malla pintar aunque el panel siga plegado.

   El catálogo vive en el almacén (`modelosPuerto`): el panel lo pide cada vez
   que se abre, y aquí solo se pide si hace falta y todavía no lo hay. Aparte de
   puertoModelo.ts para que lo puro no arrastre el cliente de la API. */

import { useEffect } from "react";
import { api } from "../api/client";
import type { PortModelOut } from "../api/types";
import { usePlanning } from "../store/planning";

/** El catálogo, pidiéndolo una vez si `haceFalta` y aún no hay. Null mientras
 *  no llega o si no se pudo pedir: entonces el puerto se pinta genérico. */
export function useModelosPuerto(haceFalta: boolean): PortModelOut[] | null {
  const { modelosPuerto, setModelosPuerto } = usePlanning();
  const falta = haceFalta && modelosPuerto === null;
  useEffect(() => {
    if (!falta) return;
    let vigente = true;
    api.portModels().then(
      (modelos) => { if (vigente) setModelosPuerto(modelos); },
      () => { /* sin catálogo: el cilindro genérico, como en un servidor sin modelos */ },
    );
    return () => { vigente = false; };
  }, [falta, setModelosPuerto]);
  return modelosPuerto;
}
