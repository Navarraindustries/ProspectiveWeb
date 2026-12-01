/* La petición de la decisión terapéutica de la vía rápida, construida en un
   solo sitio: la página la escribe en el store y la pantalla única la envía.
   WFNS y Fisher solo existen si el aneurisma está roto. */
import type { AneurysmLocation, TreatmentDecisionRequest } from "../api/types";
import type { DatosClinicos } from "./FormularioClinico";

/** Lo que la petición conserva de una evaluación anterior (lo escrito a mano en el paso de Decisión). */
type Previo = Pick<TreatmentDecisionRequest, "has_comorbidities" | "prior_stroke"> | null | undefined;

export function peticionTratamiento(
  sessionId: string,
  datos: DatosClinicos & { roto: boolean },
  location: AneurysmLocation,
  previo?: Previo,
): TreatmentDecisionRequest {
  return {
    session_id: sessionId,
    location,
    is_ruptured: datos.roto,
    patient_age: datos.edad,
    has_comorbidities: previo?.has_comorbidities ?? false,
    wfns_grade: datos.roto ? datos.wfns : null,
    fisher_grade: datos.roto ? datos.fisher : null,
    prior_stroke: previo?.prior_stroke ?? null,
  };
}
