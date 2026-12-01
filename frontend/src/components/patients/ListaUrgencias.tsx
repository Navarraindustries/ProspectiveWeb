/* Urgencias sin asignar: las sesiones de la vía rápida que aún no tienen
   paciente. Cada fila deja abrirla o descartarla. «Asignar» no está aquí: se
   hace dentro de la urgencia, que necesita la sesión viva para archivar el DICOM. */

import { useEffect, useState } from "react";
import { api } from "../../api/client";
import type { UrgenciaItem } from "../../api/types";
import { diaYHora } from "../../lib/fecha";
import { mm } from "../../lib/numero";
import { glass } from "../../styles/glass";
import { Button } from "../Button";
import { ConfirmDialog } from "../ConfirmDialog";
import { Icon } from "../Icon";
import "./patients.css";

const ESTADOS: Record<UrgenciaItem["estado"], string> = {
  sin_segmentar: "Sin segmentar",
  sin_confirmar: "Sin confirmar",
  lista: "Lista",
};

/** «30/11 09:05», en la hora de quien mira. */
const hora = (iso: string): string => diaYHora(iso) ?? "—";

export function ListaUrgencias({ onAbrir, onDescartada }: {
  onAbrir: (sessionId: string) => void;
  /** Se descartó la urgencia (ya borrada en el servidor, con su sesión abierta si era propia). */
  onDescartada?: (sessionId: string, vivasCerradas: string[]) => void;
}) {
  const [items, setItems] = useState<UrgenciaItem[]>([]);
  const [descartar, setDescartar] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let viva = true;
    // Si no carga, no se pinta nada: la lista es un atajo, no la página.
    api.urgencias().then((r) => { if (viva) setItems(r); }, () => {});
    return () => { viva = false; };
  }, []);

  if (items.length === 0 && !error) return null;

  const confirmar = async () => {
    if (!descartar) return;
    setOcupado(true);
    try {
      const r = await api.deleteSavedSession(descartar);
      setItems((v) => v.filter((i) => i.session_id !== descartar));
      setError(null);
      onDescartada?.(descartar, r?.vivas_cerradas ?? []);
    } catch (e) {
      // El 409 dice qué hacer: va literal, no en un aviso genérico.
      setError(e instanceof Error ? e.message : "No se pudo descartar la urgencia. Vuelve a intentarlo.");
    } finally {
      setOcupado(false);
      setDescartar(null);
    }
  };

  return (
    <section aria-label="Urgencias sin asignar" data-glass className="pt-urgencias" style={{
      ...glass("normal"), display: "flex", flexDirection: "column", gap: 6, padding: "10px 12px",
      marginBottom: 16, borderRadius: "var(--radius-xl)", fontSize: 13, color: "var(--foreground)",
    }}>
      <h2 style={{ fontSize: 13, fontWeight: 600, margin: 0 }}>Urgencias sin asignar</h2>
      {error && <div role="alert" style={{ color: "var(--destructive)" }}>{error}</div>}
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 4 }}>
        {items.map((u) => {
          const datos = [
            u.calidad,
            u.max_diameter_mm != null ? `Ø ${mm(u.max_diameter_mm)}` : null,
            u.recomendacion,
          ].filter(Boolean).join(" · ");
          return (
            <li key={u.session_id} style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <Icon name="STATUS_WARN" size={13} />
              <span className="fc-fila-mono">{hora(u.abierta_en ?? u.created_at)}</span>
              <b>{ESTADOS[u.estado]}</b>
              {/* La referencia del informe corto: la misma en el papel y en la cabecera. */}
              {u.ref && (
                <span style={{ fontFamily: "var(--font-mono)", fontSize: "var(--text-micro)", color: "var(--muted-foreground)" }}>
                  {`ref ${u.ref}`}
                </span>
              )}
              <span style={{ flex: 1, minWidth: 0, color: "var(--muted-foreground)" }}>{datos}</span>
              <Button size="sm" onClick={() => onAbrir(u.session_id)}>Abrir</Button>
              <Button size="sm" variant="outline" onClick={() => setDescartar(u.session_id)}>Descartar</Button>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={descartar !== null}
        title="Descartar urgencia"
        destructive
        busy={ocupado}
        confirmLabel={ocupado ? "Descartando…" : "Descartar"}
        onCancel={() => setDescartar(null)}
        onConfirm={() => void confirmar()}
      >
        Se borrará esta urgencia sin asignar. No se puede deshacer.
      </ConfirmDialog>
    </section>
  );
}
