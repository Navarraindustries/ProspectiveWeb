/* La recomendación de la pantalla única: el titular y los factores que la
   empujan, nada más. Sin puntuaciones, porcentajes ni escalas: el motor suma
   pesos elegidos a mano y enseñarlos aparentaría una precisión que no tienen. */
import type { TreatmentDecisionResult } from "../api/types";

const VIA: Record<string, string> = { clip: "Clipaje", endo: "Endovascular" };

export function RecomendacionUrgencia({ t }: { t: TreatmentDecisionResult }) {
  const factores = t.factors.filter((f) => f.votes);
  return (
    <section aria-label="Recomendación"
             style={{ background: "var(--brand-subtle)", borderRadius: "var(--radius-lg)", padding: "14px 16px" }}>
      <div style={{ fontSize: 15, fontWeight: 600, lineHeight: 1.3, color: "var(--brand-subtle-foreground)" }}>
        Recomendación: {t.recommendation}
      </div>
      {factores.length > 0 && (
        <ul style={{ margin: "10px 0 0", padding: 0, listStyle: "none", display: "grid", gap: 4 }}>
          {factores.map((f) => (
            <li key={f.name} style={{ fontSize: 13, color: "var(--foreground)" }}>
              {f.name}
              {VIA[f.direction] && (
                <span style={{ color: "var(--muted-foreground)" }}> · {VIA[f.direction]}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
