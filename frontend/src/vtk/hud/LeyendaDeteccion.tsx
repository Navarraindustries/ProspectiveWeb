/* La leyenda de los dos detectores: de quién es cada color de la escena. Solo
   cuando hay sitios de la IA; sin ella todo es de la geometría. Va en la columna
   de leyendas (LeyendasEscena). */
import { CANDIDATE_HEX, COINCIDE_HEX, IA_HEX } from "../candidateOverlay";

const COLORES: [string, string][] = [["IA", IA_HEX], ["Geometría", CANDIDATE_HEX], ["Coinciden", COINCIDE_HEX]];

export function LeyendaDeteccion() {
  return (
    <div className="hud-readout" data-testid="leyenda-deteccion"
         style={{ position: "static", display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 3 }}>
      {COLORES.map(([nombre, color]) => (
        <span key={nombre} style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {nombre}
          <span aria-hidden="true" style={{ display: "inline-block", width: 8, height: 8, background: color }} />
        </span>
      ))}
    </div>
  );
}
