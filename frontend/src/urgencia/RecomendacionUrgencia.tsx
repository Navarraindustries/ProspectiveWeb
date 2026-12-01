/* La recomendación de la pantalla única: la etiqueta de la vía y los motivos,
   tal como los da el servidor (una sola regla, la misma del informe corto).
   Aquí no se filtra ni se calcula nada: sin puntuaciones ni porcentajes.

   Destacada en una tarjeta de cristal (el `glass` normal): encima, de qué aneurisma
   habla (sitio y estado); la etiqueta en grande; los motivos en lista; y, si
   el motor calculó sin algún dato, el aviso con lo que le faltó. */
import type { CSSProperties } from "react";
import type { TreatmentDecisionResult } from "../api/types";
import { glass } from "../styles/glass";

/** «Con datos incompletos: falta localización y cuello.», o null si no falta
 *  nada. Las piezas son las de `missing_inputs` del motor, sin traducir. */
export function textoDatosIncompletos(faltan: readonly string[]): string | null {
  if (faltan.length === 0) return null;
  const lista = faltan.length === 1
    ? faltan[0]
    : `${faltan.slice(0, -1).join(", ")} y ${faltan[faltan.length - 1]}`;
  return `Con datos incompletos: falta ${lista}.`;
}

/** El aviso de la app (el de Morfometría y el acceso): fondo y texto de aviso. */
const AVISO: CSSProperties = {
  marginTop: 12, padding: "8px 12px", borderRadius: "var(--radius-md)", lineHeight: 1.5,
  fontSize: "var(--text-desc)", color: "var(--warning)", background: "var(--warning-bg)",
  border: "1px solid color-mix(in srgb, var(--warning) 40%, transparent)",
};

export function RecomendacionUrgencia({ t, sitio, roto }: {
  t: Pick<TreatmentDecisionResult, "etiqueta" | "motivos" | "missing_inputs">;
  /** La localización, ya corta («AComA»). */
  sitio: string | null | undefined;
  roto: boolean | null | undefined;
}) {
  const deQue = [sitio, roto == null ? null : roto ? "roto" : "no roto"].filter(Boolean).join(" · ");
  const incompleto = textoDatosIncompletos(t.missing_inputs ?? []);
  return (
    <section aria-label="Recomendación" data-glass
             style={{ ...glass(), borderRadius: "var(--radius-lg)", padding: 16 }}>
      <div style={{ fontSize: "var(--text-label)", fontWeight: "var(--weight-label)", color: "var(--muted-foreground)" }}>
        Recomendación{deQue && ` · ${deQue}`}
      </div>
      <div style={{
        marginTop: 2, fontSize: "var(--text-title)", fontWeight: 600, lineHeight: 1.25,
        letterSpacing: "var(--tracking-title)", color: "var(--data)",
      }}>
        {t.etiqueta}
      </div>
      {t.motivos.length > 0 && (
        <ul style={{ margin: "10px 0 0", padding: "0 0 0 18px", display: "grid", gap: 4 }}>
          {t.motivos.map((m, i) => (
            <li key={i} style={{ fontSize: "var(--text-body)", lineHeight: 1.45, color: "var(--foreground)" }}>{m}</li>
          ))}
        </ul>
      )}
      {incompleto && <div role="status" style={AVISO}>{incompleto}</div>}
    </section>
  );
}
