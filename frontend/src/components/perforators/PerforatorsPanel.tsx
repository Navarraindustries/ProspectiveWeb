/* Ramas cerca del cuello — GET /api/perforators/{session}.

   Se llamaba «Perforantes», y eso prometía algo que la imagen no da: una
   perforante mide 0,1–0,5 mm y una angio-TC no la resuelve, así que no llega a
   la malla y no puede detectarse. Lo que el barrido encuentra son ORÍGENES DE
   RAMA VISIBLES, y decirlo importa por las dos direcciones: ninguna fila es
   necesariamente una perforante, y una lista vacía no significa que no las haya.

   Cada fila se puede encender en la escena 3D. Ninguna se muestra de entrada:
   doce marcadores apareciendo sin pedirlos alrededor del cuello tapan justo la
   geometría sobre la que se apoyan. */

import { useEffect, useState } from "react";
import { api } from "../../api/client";
import type { PerforatorsResult } from "../../api/types";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { LoadState, loadErrorText } from "../LoadState";
import { SectionLabel, Card } from "../PanelHead";
import { usePlanning } from "../../store/planning";
import { cifra } from "../../lib/numero";

/** La zona por distancia al cuello (risk_level 1 = la más cercana). */
const ZONA: Record<number, string> = { 1: "alta", 2: "media", 3: "baja" };

export function PerforatorsPanel() {
  const {
    sessionId, setPerforators, visiblePerforators, togglePerforator, setVisiblePerforators,
    segmentation, setSegmentation, olvidarMedidaPuerto,
  } = usePlanning();
  const [result, setResult] = useState<PerforatorsResult | null>(null);
  // Dos fallos distintos: «sin-malla» (el 422 del servidor: aún no hay nada que
  // analizar) y cualquier otro (red, 500, sesión caducada), que antes salía
  // igual, como si faltara ejecutar la detección, y sin forma de repetirlo.
  const [error, setError] = useState<"sin-malla" | string | null>(null);
  const [intento, setIntento] = useState(0);
  // Zona del cuello con todo el detalle (P6): rehace la malla, así que va con
  // su propio estado de trabajo y su propio aviso.
  const [afinando, setAfinando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const [fallo, setFallo] = useState<string | null>(null);

  async function afinarCuello() {
    if (!sessionId || afinando) return;
    setAfinando(true);
    setAviso(null);
    setFallo(null);
    try {
      const r = await api.meshNeckDetail(sessionId, 10);
      if (segmentation) {
        setSegmentation({ ...segmentation, mesh_url: r.mesh_url, vertices: r.vertices, faces: r.faces });
      }
      // La morfometría se queda, pero la malla gana ramas finas: la separación del
      // puerto tubular a los vasos se midió sin ellas (el servidor ya la descartó).
      olvidarMedidaPuerto();
      // «de Morfometría» y no «medido»: ese cuello puede ser la estimación
      // automática del saco, sin que nadie lo haya marcado.
      const donde = r.neck_source === "morfometria" ? "del cuello de Morfometría" : "del candidato elegido";
      const signo = r.added_vertices >= 0 ? "+" : "−";
      setAviso(
        `Rehecha con todo el detalle la esfera de ${cifra(r.radius_mm, 0)} mm alrededor ${donde} ` +
        `(${signo}${Math.abs(r.added_vertices).toLocaleString("es")} vértices). Orígenes de rama ` +
        `en esa esfera: ${r.branches_in_zone_before} → ${r.branches_in_zone}. ` +
        `Se deshace desde la edición de malla.`,
      );
      setIntento((n) => n + 1);
    } catch (e) {
      setFallo(loadErrorText(e));
    } finally {
      setAfinando(false);
    }
  }

  useEffect(() => {
    if (!sessionId) return;
    let alive = true;
    setError(null);
    api.perforators(sessionId)
      .then((r) => {
        if (!alive) return;
        setResult(r);
        // Publish to the store so the 3D viewer can mark them.
        const z = r.zone_radii_mm;
        setPerforators(
          r.candidates,
          z && z.length === 3 ? [z[0], z[1], z[2]] : null,
        );
      })
      .catch((e) => {
        if (!alive) return;
        setError((e as { status?: number } | null)?.status === 422 ? "sin-malla" : loadErrorText(e));
      });
    return () => { alive = false; };
  }, [sessionId, setPerforators, intento]);

  // Leaving the panel must not leave stale markers in a scene the user is now
  // using for something else.
  useEffect(() => () => setVisiblePerforators([]), [setVisiblePerforators]);

  const zones = result?.zone_radii_mm;
  const all = result?.candidates ?? [];
  const allShown = all.length > 0 && visiblePerforators.length === all.length;

  return (
    <Card>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <Icon name="MARK_PERF" size={15} color="var(--muted-foreground)" />
        <SectionLabel style={{ marginBottom: 0 }}>
          Ramas cerca del cuello {result ? `(radio ${result.search_radius_mm.toFixed(0)} mm)` : ""}
        </SectionLabel>
        {/* Encender doce marcadores de uno en uno para comparar, y apagarlos
            luego, es el gesto que más se repite en cuanto hay más de dos. */}
        {all.length > 1 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setVisiblePerforators(allShown ? [] : all.map((c) => c.id))}
            style={{ marginLeft: "auto", whiteSpace: "nowrap" }}
          >
            {allShown ? "Ocultar todas" : "Mostrar todas"}
          </Button>
        )}
      </div>
      {result && result.candidates.length > 0 && (
        <div style={{ fontSize: 11, color: "var(--muted-foreground)", marginTop: 4, lineHeight: 1.5 }}>
          Orígenes de rama visibles, con su calibre medido sobre la malla y su
          distancia al cuello.
          {zones && zones.length === 3 && (
            <> Zonas por distancia al cuello: alta &lt;{zones[0]} mm · media {zones[0]}–{zones[1]} mm · baja {zones[1]}–{zones[2]} mm. Son cortes de distancia, no una probabilidad de lesionar la rama.</>
          )}
          <br />
          Haz clic en una fila para mostrarla u ocultarla en el visor 3D.
          {result.calibre_floor_mm > 0 && (
            <>
              <br />
              No son perforantes: por debajo de {cifra(result.calibre_floor_mm, 1)} mm de
              diámetro la imagen no resuelve un vaso, y una perforante mide 0,1–0,5 mm.
            </>
          )}
        </div>
      )}
      {result?.neck_detail_available && (
        <div style={{ marginTop: 10, fontSize: 11, color: "var(--muted-foreground)", lineHeight: 1.5 }}>
          {result.neck_detail_radius_mm
            ? <>La malla ya tiene todo el detalle a {cifra(result.neck_detail_radius_mm, 0)} mm del cuello.</>
            : <>La malla se suaviza igual en todas partes, y eso corta en trozos las ramas
                más finas junto al cuello. Puedes rehacer el cuello con todo el detalle que tiene
                la segmentación (no inventa vasos que la imagen no resuelve).</>}
          <div style={{ marginTop: 6 }}>
            <Button variant="secondary" size="sm" onClick={afinarCuello} disabled={afinando}>
              {afinando
                ? "Rehaciendo el cuello…"
                : result.neck_detail_radius_mm ? "Rehacer el cuello otra vez" : "Ver el cuello con todo el detalle"}
            </Button>
          </div>
          {aviso && <div role="status" style={{ marginTop: 6, color: "var(--foreground)" }}>{aviso}</div>}
          {fallo && (
            <div role="alert" style={{ marginTop: 6, color: "var(--destructive)" }}>
              No se pudo rehacer el cuello: {fallo}
            </div>
          )}
        </div>
      )}
      <div style={{ marginTop: 10 }}>
        {error === "sin-malla" && (
          <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
            No disponible — ejecuta primero la detección y morfometría.
          </div>
        )}
        {error && error !== "sin-malla" && (
          <LoadState state="error" mensaje={`No se pudieron leer las ramas: ${error}`}
                     onRetry={() => setIntento((n) => n + 1)} />
        )}
        {result && result.candidates.length === 0 && (
          <div style={{ fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.5 }}>
            Ninguna rama visible cerca del cuello.
            {result.calibre_floor_mm > 0 && (
              <> Esto no dice que no las haya: por debajo de {cifra(result.calibre_floor_mm, 1)} mm
              de diámetro esta imagen no resuelve un vaso.</>
            )}
          </div>
        )}
        {result?.candidates.map((p) => {
          const active = visiblePerforators.includes(p.id);
          return (
            <button
              key={p.id}
              type="button"
              aria-pressed={active}
              // F1-167: «Mostrar/Ocultar» no decía que la fila encendía el
              // marcador de esa rama en el 3D; es un resalte, y se llama así.
              title={
                active
                  ? `Quitar el resalte de ${p.id} en el visor 3D`
                  : `Resaltar ${p.id} en el visor 3D (${cifra(p.distance_to_neck_mm, 1)} mm del cuello)`
              }
              onClick={() => togglePerforator(p.id)}
              style={{
                display: "flex", alignItems: "center", gap: 10, width: "100%",
                padding: "7px 8px", margin: 0, textAlign: "left", cursor: "pointer",
                borderRadius: "var(--radius-sm)",
                border: "1px solid transparent",
                borderBottom: "1px solid var(--border)",
                borderColor: active ? p.risk_color : undefined,
                background: active ? "color-mix(in srgb, var(--foreground) 7%, transparent)" : "transparent",
                fontFamily: "var(--font-sans)",
              }}
            >
              <span
                style={{
                  width: active ? 13 : 9, height: active ? 13 : 9, borderRadius: "50%",
                  background: p.risk_color, flexShrink: 0,
                  boxShadow: active ? `0 0 0 3px color-mix(in srgb, ${p.risk_color} 30%, transparent)` : undefined,
                }}
              />
              <span style={{ fontSize: 12, color: "var(--foreground)", flex: 1, fontWeight: active ? 700 : 400 }}>
                {p.id}
              </span>
              {/* El calibre, ahora que se mide. Antes todas las filas llevaban
                  0.4 mm: una constante que el API declaraba como «estimated
                  vessel radius» porque el detector de valencia no lo calculaba. */}
              {/* Por debajo del límite de la imagen la cifra no es una medida:
                  la rama se ve, pero su calibre solo se sabe menor que ese
                  límite. Enseñar «⌀0,5» contradecía el texto de arriba. */}
              {(() => {
                const suelo = result?.calibre_floor_mm ?? 0;
                const bajo = suelo > 0 && p.radius_mm * 2 < suelo;
                return (
                  <span
                    style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--muted-foreground)" }}
                    title={bajo
                      ? `Más fina de lo que la imagen resuelve (${cifra(suelo, 1)} mm): calibre no medible`
                      : "Calibre del vaso, medido sobre la malla"}
                  >
                    ⌀{bajo ? `<${cifra(suelo, 1)}` : cifra(p.radius_mm * 2, 1)}
                  </span>
                );
              })()}
              <span
                style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--muted-foreground)" }}
                title="Distancia al cuello del aneurisma"
              >
                {cifra(p.distance_to_neck_mm, 1)} mm
              </span>
              {/* F1-167: «Medio» solo no decía de qué. P16: tampoco es un
                  riesgo medido: es la zona por distancia al cuello. */}
              <span style={{ fontSize: 11, fontWeight: 600, color: p.risk_color }}
                title="Zona por distancia al cuello: cuanto más cerca, más fácil que el clip la alcance. No es una probabilidad de lesionarla.">
                {`cerca del clip: zona ${ZONA[p.risk_level] ?? p.risk_label.toLowerCase()}`}
              </span>
            </button>
          );
        })}
      </div>
    </Card>
  );
}
