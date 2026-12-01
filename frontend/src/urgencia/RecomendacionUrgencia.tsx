/* La recomendación de la pantalla única: la etiqueta de la vía y los motivos,
   tal como los da el servidor (una sola regla, la misma del informe corto).
   Aquí no se filtra ni se calcula nada: sin puntuaciones ni porcentajes. */
import type { TreatmentDecisionResult } from "../api/types";

export function RecomendacionUrgencia({ t }: { t: Pick<TreatmentDecisionResult, "etiqueta" | "motivos"> }) {
  return (
    <section aria-label="Recomendación"
             style={{ background: "var(--brand-subtle)", borderRadius: "var(--radius-lg)", padding: "14px 16px" }}>
      <div style={{ fontSize: 15, fontWeight: 600, lineHeight: 1.3, color: "var(--brand-subtle-foreground)" }}>
        Recomendación: {t.etiqueta}
      </div>
      {t.motivos.length > 0 && (
        <ul style={{ margin: "10px 0 0", padding: "0 0 0 18px", display: "grid", gap: 4 }}>
          {t.motivos.map((m, i) => (
            <li key={i} style={{ fontSize: 13, color: "var(--foreground)" }}>{m}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
