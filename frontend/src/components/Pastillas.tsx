/* Pastillas — filtro de estados con recuento. */
import { useTableta } from "../hooks/useEstrecho";
import { glass } from "../styles/glass";

export interface OpcionPastilla {
  id: string;
  label: string;
  cuenta?: number;
  /** Tono de la pastilla pulsada: por defecto el primario; «destructive» para
   *  la opción que es una alarma clínica (el aneurisma roto de la urgencia). */
  tono?: "destructive";
  /** Texto de ayuda del botón: la etiqueta entera cuando `label` es un rótulo acortado. */
  title?: string;
}

export function Pastillas({
  opciones,
  valor,
  onCambiar,
  rotulo,
}: {
  opciones: readonly OpcionPastilla[];
  valor: string;
  onCambiar: (id: string) => void;
  /** aria-label del grupo. */
  rotulo: string;
}) {
  const tableta = useTableta();
  return (
    <div role="group" aria-label={rotulo} className="pastillas" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
      {opciones.map((o) => {
        const activa = o.id === valor;
        // Nombres de token enteros (no compuestos): tokens.test los busca así.
        const [fondo, texto] = o.tono === "destructive"
          ? ["var(--destructive)", "var(--destructive-foreground)"]
          : ["var(--primary)", "var(--primary-foreground)"];
        return (
          <button
            key={o.id}
            type="button"
            aria-pressed={activa}
            title={o.title}
            data-glass={activa ? undefined : ""}
            onClick={() => onCambiar(o.id)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              minHeight: tableta ? 44 : 32,
              padding: "0 14px",
              borderRadius: "var(--radius-full)",
              cursor: "pointer",
              whiteSpace: "nowrap",
              fontFamily: "var(--font-sans)",
              fontSize: 13,
              fontWeight: activa ? 600 : 500,
              ...(activa
                ? { background: fondo, border: `1px solid ${fondo}`, color: texto }
                : { ...glass("flat"), color: "var(--foreground)" }),
            }}
          >
            {o.label}
            {o.cuenta !== undefined && (
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 13 }}>{o.cuenta}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
