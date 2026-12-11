/* Dimensionado del WEB (Woven EndoBridge): anchura y altura del saco respecto
   al plano del cuello, y las medidas SL/SLS del catálogo que cumplen +1/−1.
   No decide: dice si el aneurisma cae en la indicación aprobada y avisa
   cuando el saco aislado no es un domo lleno. Ver backend/services/web_sizing.py. */

import { useState, type CSSProperties } from "react";
import { api } from "../../api/client";
import type { WebChoice, WebSizingResult } from "../../api/types";
import { Button } from "../Button";
import { Card, ErrorNote, SectionLabel } from "../PanelHead";
import { cifra, mm } from "../../lib/numero";
import { elegirWebEnPlan } from "./accionesPlan";

/** F1-209: el rango aprobado con el que se decide la línea de indicación. Es
 *  el de backend/services/web_sizing.py (DOME_RANGE_MM, la regla de cuello
 *  ancho y la localización de bifurcación), que lo cita de la PMA de la FDA. */
const INDICACION_WEB =
  "Indicación aprobada usada: aneurisma de bifurcación, domo de 3 a 10 mm " +
  "(anchura máxima en el plano del cuello) y cuello ancho: cuello ≥ 4 mm o " +
  "cociente domo/cuello entre 1 y 2.";

const FILA: CSSProperties = {
  display: "flex", alignItems: "baseline", gap: 10, padding: "8px 10px", flexWrap: "wrap",
  border: "1px solid var(--border)", borderRadius: "var(--radius-md)",
};

/** Misma talla del catálogo (las medidas viajan como decimales: con tolerancia). */
const esLaMisma = (c: WebChoice, o: WebSizingResult["options"][number]) =>
  c.shape === o.shape && Math.abs(c.width_mm - o.width_mm) < 0.01 && Math.abs(c.height_mm - o.height_mm) < 0.01;

export function WebSizing({ sessionId, alCambiarPlan }: {
  sessionId: string;
  /** Se llama al elegir o quitar la talla del plan (`contarCambioWeb` del store). */
  alCambiarPlan?: () => void;
}) {
  const [r, setR] = useState<WebSizingResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** La talla elegida «para el plan» (la del servidor, y la que se elija aquí). */
  const [chosen, setChosen] = useState<WebChoice | null>(null);
  const [elegiendo, setElegiendo] = useState(false);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.webSizing(sessionId);
      setR(res);
      setChosen(res.chosen);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo dimensionar. Vuelve a intentarlo.");
    } finally {
      setBusy(false);
    }
  };

  const elegir = async (o: WebSizingResult["options"][number]) => {
    setElegiendo(true);
    setError(null);
    // La misma acción que «Usar en el plan» de comparar (accionesPlan.ts).
    const r = await elegirWebEnPlan({ api, alElegir: setChosen, contarCambioWeb: alCambiarPlan }, sessionId, o);
    if (!r.ok) setError(r.motivo);
    setElegiendo(false);
  };

  const quitar = async () => {
    setElegiendo(true);
    setError(null);
    try {
      await api.quitarWeb(sessionId);
      setChosen(null);
      alCambiarPlan?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo quitar la talla del plan. Vuelve a intentarlo.");
    } finally {
      setElegiendo(false);
    }
  };

  const ocupado = busy || elegiendo;
  const enPlan = (
    <>
      <span style={{ fontSize: 12, fontWeight: 600, color: "var(--success)" }}>En el plan</span>
      <Button variant="outline" size="sm" onClick={() => void quitar()} disabled={ocupado}>
        Quitar del plan
      </Button>
    </>
  );
  const avisoSinPlano = chosen?.mesh_url === null && (
    <div style={{ width: "100%", fontSize: 12, color: "var(--warning)" }}>
      Sin plano del cuello: no se verá en el vídeo
    </div>
  );

  return (
    <div style={{ marginTop: 12 }}>
      <SectionLabel>Dimensionado de WEB</SectionLabel>
      <div style={{ fontSize: 12, color: "var(--muted-foreground)", margin: "6px 0 10px", lineHeight: 1.5 }}>
        Mide la anchura y la altura del saco respecto al plano del cuello y propone
        las medidas del catálogo con la regla +1/−1: un poco más ancho que el
        aneurisma y, en lo mismo, más bajo. Necesita la morfometría; con el cuello
        marcado a mano la medida es del saco aislado.
      </div>
      <Button variant="outline" style={{ width: "100%" }} onClick={() => void run()} disabled={ocupado}>
        {busy ? "Midiendo el saco…" : r ? "Volver a medir" : "Dimensionar"}
      </Button>
      <ErrorNote>{error}</ErrorNote>

      {r && (
        <Card style={{ marginTop: 12 }}>
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 6 }}>
            <div>
              <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>ANCHURA MEDIA</div>
              <div style={{ fontFamily: "var(--font-mono)", fontSize: 16, fontWeight: 600 }}>{mm(r.dims.width_mm)}</div>
              <div style={{ fontSize: 12.5, color: "var(--muted-foreground)" }}>
                {cifra(r.dims.width_min_mm, 1)}–{cifra(r.dims.width_max_mm, 1)}
              </div>
              {/* El «Domo de 11.7 mm» de los avisos es esta anchura máxima, y
                  no coincide con el Ø máximo de Morfometría: se dice aquí. */}
              <div style={{ fontSize: 12.5, color: "var(--muted-foreground)", maxWidth: 180, lineHeight: 1.4 }}>
                Domo {mm(r.dims.width_max_mm)}: anchura máxima en el plano del cuello, no el Ø máximo del saco
              </div>
            </div>
            <div>
              <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>ALTURA</div>
              <div style={{ fontFamily: "var(--font-mono)", fontSize: 16, fontWeight: 600 }}>{mm(r.dims.height_mm)}</div>
            </div>
            <div>
              <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>CUELLO</div>
              <div style={{ fontFamily: "var(--font-mono)", fontSize: 16, fontWeight: 600 }}>{mm(r.neck_mm)}</div>
              <div style={{ fontSize: 12.5, color: "var(--muted-foreground)" }}>domo/cuello {cifra(r.dnr, 2)}</div>
            </div>
          </div>
          <div title={INDICACION_WEB} style={{ fontSize: 12, fontWeight: 600, color: r.within_indication ? "var(--success)" : "var(--warning)" }}>
            {r.within_indication ? "Dentro de la indicación aprobada" : "Fuera de la indicación aprobada"}
          </div>

          {r.warnings.map((w) => (
            <div key={w} role="alert" style={{ fontSize: 12, color: "var(--warning)", marginTop: 8, lineHeight: 1.5 }}>{w}</div>
          ))}

          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 12 }}>
            {chosen != null && !r.options.some((o) => esLaMisma(chosen, o)) && (
              <div style={FILA}>
                <b style={{ fontFamily: "var(--font-mono)", fontSize: 13 }}>{chosen.label}</b>
                <span style={{ fontSize: 12.5, color: "var(--muted-foreground)", flex: 1 }}>
                  Elegida antes; ya no está entre las opciones de esta medida
                </span>
                {enPlan}
                {avisoSinPlano}
              </div>
            )}
            {r.options.map((o) => {
              const esLaElegida = chosen != null && esLaMisma(chosen, o);
              return (
                <div key={o.label} style={FILA}>
                  <b style={{ fontFamily: "var(--font-mono)", fontSize: 13 }}>{o.label}</b>
                  <span style={{ fontSize: 12.5, color: "var(--muted-foreground)", flex: 1 }}>
                    {cifra(o.width_mm, 1)} × {cifra(o.height_mm, 1)} mm · +{cifra(o.added_mm, 1)} de anchura,
                    altura buscada {cifra(o.target_height_mm, 1)}
                  </span>
                  {o.dav != null && (
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 12.5 }}>DAV {cifra(o.dav, 2)}</span>
                  )}
                  {esLaElegida ? enPlan : (
                    <Button variant="outline" size="sm" onClick={() => void elegir(o)} disabled={ocupado}>
                      Usar en el plan
                    </Button>
                  )}
                  {esLaElegida && avisoSinPlano}
                  {o.note && (
                    <div style={{ width: "100%", fontSize: 12, color: "var(--warning)" }}>{o.note}</div>
                  )}
                </div>
              );
            })}
          </div>

          {r.notes.map((n) => (
            <div key={n} style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 8, lineHeight: 1.5 }}>{n}</div>
          ))}
          <details style={{ marginTop: 8, fontSize: 12, color: "var(--muted-foreground)" }}>
            <summary style={{ cursor: "pointer" }}>Fuentes</summary>
            <ul style={{ margin: "6px 0 0", paddingLeft: 16, lineHeight: 1.5 }}>
              {r.sources.map((s) => <li key={s}>{s}</li>)}
            </ul>
          </details>
        </Card>
      )}
    </div>
  );
}
