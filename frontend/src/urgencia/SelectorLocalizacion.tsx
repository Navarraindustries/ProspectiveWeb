/* La localización del aneurisma en la vía rápida: las mismas opciones y el
   mismo guardado que en Morfometría (api.setClinicalSite + store). Sin
   localización marcada no hay resultado, así que arranca vacío.

   Táctil, como el formulario clínico: una pastilla de la app (`Pastillas`)
   por opción de `siteOptions`, con la sigla («ACA / ACoA») o el nombre sin el
   paréntesis («ACI proximal») en vez del nombre entero, que va en el `title`
   (en móvil, a 360 px, las de la ACI desbordaban). El valor guardado es
   siempre el completo. «Desconocida / No especificada» es una respuesta más:
   pulsada, no es lo mismo que sin elegir (ninguna pulsada). */
import { useState, type CSSProperties } from "react";
import { api } from "../api/client";
import { ANEURYSM_LOCATIONS, LEGACY_BASILAR } from "../api/types";
import type { AneurysmLocation } from "../api/types";
import { ErrorNote } from "../components/PanelHead";
import { Pastillas } from "../components/Pastillas";
import { siteOptions } from "../components/morphometry/MorphometryPanel";
import { usePlanning } from "../store/planning";

/** El rótulo corto de una localización: lo que va antes de la raya
 *  («ACM — Arteria Cerebral Media» → «ACM») o del paréntesis («ACI proximal
 *  (segm. cavernoso / clinoideo)» → «ACI proximal»); sin ninguno, entera. */
export function sitioCorto(sitio: string): string {
  return sitio.split(" — ")[0]!.split(" (")[0]!.trim();
}

/** La basilar antigua (F1-174) no se queda en «Basilar»: tiene que verse que falta precisarla. */
const BASILAR_SIN_PRECISAR = "Basilar sin precisar";

/** El rótulo de cada pregunta, como el de los campos de la app (`Input`). */
const ROTULO: CSSProperties = {
  fontSize: "var(--text-label)", fontWeight: "var(--weight-label)", color: "var(--muted-foreground)", marginBottom: 6,
};

export function SelectorLocalizacion({ onCambiada }: { onCambiada?: (l: AneurysmLocation) => void }) {
  const planning = usePlanning();
  const { sessionId, aneurysmSite } = planning;
  const [pendiente, setPendiente] = useState<AneurysmLocation | null>(null);
  const [error, setError] = useState<string | null>(null);

  const cambiar = async (next: AneurysmLocation) => {
    if (!sessionId) return;
    setError(null);
    setPendiente(next);
    try {
      const r = await api.setClinicalSite(sessionId, next);
      // Como en Morfometría: cambiar el sitio borra la decisión tomada con otro.
      if (r.cleared.includes("Decisión")) planning.setTreatment(null);
      planning.setAneurysmSite(next);
      onCambiada?.(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar la localización. Vuelve a intentarlo.");
    } finally {
      setPendiente(null);
    }
  };

  const actual = pendiente ?? aneurysmSite;
  const opciones = siteOptions(actual).map((o) => {
    const label = o.value === LEGACY_BASILAR ? BASILAR_SIN_PRECISAR : sitioCorto(o.label);
    return { id: o.value, label, ...(label !== o.label ? { title: o.label } : {}) };
  });
  return (
    <div>
      <div style={ROTULO}>Localización</div>
      {/* Mientras se guarda no se pulsa otra: el fieldset deshabilita las pastillas. */}
      <fieldset disabled={pendiente !== null} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <Pastillas
          rotulo="Localización"
          opciones={opciones}
          valor={actual ?? ""}
          onCambiar={(v) => {
            if (v !== actual && (ANEURYSM_LOCATIONS as readonly string[]).includes(v)) void cambiar(v as AneurysmLocation);
          }}
        />
      </fieldset>
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}
