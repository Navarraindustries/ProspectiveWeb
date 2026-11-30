/* Calidad del estudio — el semáforo del paso de carga.

   No cambia la imagen: dice qué tanto se puede confiar en lo que se mida
   sobre ella (grosor de corte, píxel, cobertura, tipo de imagen) y qué pedir
   al centro si no alcanza. Es mejor ver un estudio borroso como borroso que
   inventarle detalle. */

import type { CalidadEstudio as Calidad, NivelCalidad } from "../../api/types";
import { Badge } from "../Badge";
import { Icon } from "../Icon";

const NIVEL: Record<NivelCalidad, { etiqueta: string; variante: "success" | "warning" | "destructive"; color: string }> = {
  bueno: { etiqueta: "Buena", variante: "success", color: "var(--success)" },
  aceptable: { etiqueta: "Aceptable", variante: "warning", color: "var(--warning)" },
  limitado: { etiqueta: "Limitada", variante: "destructive", color: "var(--destructive)" },
  no_apto: { etiqueta: "No apta para 3D", variante: "destructive", color: "var(--destructive)" },
};

/** Lo que va en el desplegable de series, junto a cortes y espaciado. */
export function etiquetaCalidad(nivel: NivelCalidad): string {
  return NIVEL[nivel].etiqueta;
}

export function CalidadEstudio({ calidad }: { calidad: Calidad }) {
  const n = NIVEL[calidad.nivel];
  // Los motivos de nivel «bueno» son notas (p. ej. «a 3 T se ve mejor»); el
  // resto baja el nivel y va con su aviso.
  const avisos = calidad.motivos.filter((m) => m.nivel !== "bueno");
  const notas = calidad.motivos.filter((m) => m.nivel === "bueno");
  return (
    <section
      aria-label="Calidad del estudio"
      style={{
        marginTop: 12, padding: "10px 12px", borderRadius: "var(--radius-md)",
        border: `1px solid color-mix(in srgb, ${n.color} 45%, transparent)`,
        background: `color-mix(in srgb, ${n.color} 7%, transparent)`,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--foreground)" }}>Calidad del estudio</span>
        <Badge variant={n.variante}>{n.etiqueta}</Badge>
      </div>
      {calidad.resumen && (
        <div style={{ fontSize: 12, color: "var(--foreground)", marginTop: 6 }}>{calidad.resumen}</div>
      )}
      {calidad.equipo && (
        <div style={{ fontSize: 11, color: "var(--muted-foreground)", marginTop: 2 }}>Equipo: {calidad.equipo}</div>
      )}
      {avisos.length > 0 && (
        <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "grid", gap: 6 }}>
          {avisos.map((m) => (
            <li key={m.codigo} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12, lineHeight: 1.45 }}>
              <span style={{ color: NIVEL[m.nivel].color, flex: "none", marginTop: 1 }}>
                <Icon name="STATUS_WARN" size={13} />
              </span>
              <span style={{ color: "var(--foreground)" }}>{m.texto}</span>
            </li>
          ))}
        </ul>
      )}
      {notas.map((m) => (
        <div key={m.codigo} style={{ fontSize: 11, color: "var(--muted-foreground)", marginTop: 6, lineHeight: 1.45 }}>
          {m.texto}
        </div>
      ))}
      {calidad.recomendacion && (
        <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 8, lineHeight: 1.45 }}>
          <b style={{ color: "var(--foreground)" }}>Para un estudio mejor:</b> {calidad.recomendacion}
        </div>
      )}
      {calidad.nivel === "limitado" && (
        <div style={{ fontSize: 11, color: "var(--muted-foreground)", marginTop: 8, lineHeight: 1.45 }}>
          Puedes seguir con este estudio: las medidas tendrán este margen y el informe lo dirá.
        </div>
      )}
      {calidad.nivel === "no_apto" && (
        <div style={{ fontSize: 11, color: "var(--muted-foreground)", marginTop: 8, lineHeight: 1.45 }}>
          Si el estudio trae otra serie, elígela en el desplegable de arriba.
        </div>
      )}
    </section>
  );
}
