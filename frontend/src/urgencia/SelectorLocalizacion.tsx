/* La localización del aneurisma en la vía rápida: las mismas opciones y el
   mismo guardado que en Morfometría (api.setClinicalSite + store). Sin
   localización marcada no hay resultado, así que arranca vacío. */
import { useState } from "react";
import { api } from "../api/client";
import { ANEURYSM_LOCATIONS } from "../api/types";
import type { AneurysmLocation } from "../api/types";
import { ErrorNote } from "../components/PanelHead";
import { Select } from "../components/Select";
import { siteOptions } from "../components/morphometry/MorphometryPanel";
import { usePlanning } from "../store/planning";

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
  const opciones = siteOptions(actual);
  return (
    <div>
      <Select
        label="Localización"
        options={actual ? opciones : [{ value: "", label: "Elige la localización", disabled: true }, ...opciones]}
        value={actual ?? ""}
        disabled={pendiente !== null}
        onChange={(e) => {
          const v = e.target.value;
          if ((ANEURYSM_LOCATIONS as readonly string[]).includes(v)) void cambiar(v as AneurysmLocation);
        }}
      />
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}
