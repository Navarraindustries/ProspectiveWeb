/* Cabecera de la pantalla de urgencia: «Urgencia», quién es el paciente (o
   que aún no se sabe), cuándo se abrió y cuánto lleva abierta, con un reloj
   que avanza cada segundo. La hora es la de apertura del store
   (`urgenciaAbiertaEn`), la misma que la lista, la etiqueta y el informe corto.
   Al final, la referencia de la urgencia («ref 1a2b3c4d»), la que imprime el
   informe corto y enseña la lista: lo que une el papel con la pantalla. */
import { useEffect, useState } from "react";
import { desdeServidor, diaYHora } from "../lib/fecha";

const HORA_MS = 3_600_000;
const DIA_MS = 24 * HORA_MS;
const dos = (n: number) => String(n).padStart(2, "0");
/** «mm:ss» de un lapso por debajo de la hora. */
const minSeg = (ms: number) => `${dos(Math.floor(ms / 60_000))}:${dos(Math.floor((ms % 60_000) / 1000))}`;

/** «02:41»; pasada la hora «1:02:05»; pasado el día (una urgencia reabierta) «2 d 3 h». */
export function transcurrido(ms: number): string {
  const t = Math.max(0, ms);
  if (t < HORA_MS) return minSeg(t);
  if (t < DIA_MS) return `${Math.floor(t / HORA_MS)}:${minSeg(t % HORA_MS)}`;
  return `${Math.floor(t / DIA_MS)} d ${Math.floor((t % DIA_MS) / HORA_MS)} h`;
}

/** La hora de ahora, renovada cada segundo mientras `activo`. */
function useAhora(activo: boolean): number {
  const [ahora, setAhora] = useState(() => Date.now());
  useEffect(() => {
    if (!activo) return;
    const id = setInterval(() => setAhora(Date.now()), 1000);
    return () => clearInterval(id);
  }, [activo]);
  return ahora;
}

/** Las lecturas de la cabecera (el reloj, la referencia): mono, cifras tabulares. */
const LECTURA = { fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" } as const;

export function CabeceraUrgencia({ nombre, abiertaEn, referencia }: {
  /** El nombre del paciente asignado, o null si aún no lo tiene. */
  nombre: string | null | undefined;
  abiertaEn: string | null | undefined;
  /** La referencia del informe corto; sin ella no se pinta. */
  referencia?: string | null;
}) {
  const cuando = diaYHora(abiertaEn);
  const desde = abiertaEn ? desdeServidor(abiertaEn).getTime() : NaN;
  const ahora = useAhora(cuando !== null);
  return (
    <header
      data-testid="cabecera-urgencia"
      style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "4px 16px", minWidth: 0 }}
    >
      <h1 style={{
        margin: 0, fontSize: "var(--text-window)", fontWeight: 600, letterSpacing: "var(--tracking-title)",
        lineHeight: 1.2, color: "var(--foreground)",
      }}>
        Urgencia
      </h1>
      <span style={{ fontSize: "var(--text-desc)", color: "var(--muted-foreground)", minWidth: 0 }}>
        {nombre || "Paciente sin identificar"}
        {cuando && !Number.isNaN(desde) && (
          <>
            {` · abierta ${cuando} · `}
            <span style={{ ...LECTURA, color: "var(--foreground)" }}>
              {transcurrido(ahora - desde)}
            </span>
            {" transcurridos"}
          </>
        )}
        {referencia && <>{" · "}<span style={LECTURA}>{`ref ${referencia}`}</span></>}
      </span>
    </header>
  );
}
