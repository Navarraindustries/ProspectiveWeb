/* Paso 2 — Segmentación vascular. POST /api/segment.

   Umbral ADAPTATIVO por percentil: la banda de arranque y el rango de los
   sliders se derivan de la distribución de intensidad DEL PROPIO volumen (una
   sola regla universal, no presets por modalidad), así arrancan en el sitio
   correcto para cualquier escala (TC HU, 3DRA crudo, RM). El clínico la afina
   viendo la malla 3D formándose casi en tiempo real (vista previa gruesa) y el
   tinte verde en los cortes MPR. */

import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { Badge } from "../Badge";
import { Button } from "../Button";
import { ConfirmDialog } from "../ConfirmDialog";
import { Icon } from "../Icon";
import { Metric } from "../Metric";
import { PanelHead, SectionLabel, ErrorNote, Card, Collapsible } from "../PanelHead";
import { PanelActions, PanelFooter } from "../PanelFooter";
import { ProgressBar } from "../ProgressBar";
import { Slider } from "../Slider";
import { MeshEditTools } from "./MeshEditTools";
import { PreprocessSection } from "./PreprocessSection";
import { SegmentProgress } from "./SegmentProgress";
import { CeilingControls, TubularControls, type SegmentMethod } from "./TubularControls";
import { CONNECTION_LOST, useProgress } from "../../api/progress";
import { usePlanning } from "../../store/planning";
import { isHuModality } from "../../vtk/modality";
import type { CeilingCompareResult } from "../../api/types";
import { cifra } from "../../lib/numero";

import { SEG_LOWER_DEFAULT, SEG_UPPER_DEFAULT, segmentRequestPorDefecto } from "./segDefaults";

/* Los valores por defecto viven en segDefaults; se re-exportan para no romper
   las importaciones existentes. */
export { SEG_LOWER_DEFAULT, SEG_UPPER_DEFAULT };

/* Vista previa en dos etapas. Los submuestreos y las esperas salen de medir el
   coste real sobre un volumen 384³ — ver el efecto que las usa. */
export const PREVIA_BORRADOR_DS = 5;
export const PREVIA_BORRADOR_MS = 90;
export const PREVIA_AFINADO_DS = 2;
export const PREVIA_AFINADO_MS = 550;

export function SegmentPanel({ onNext }: { onNext: () => void }) {
  const planning = usePlanning();
  const { sessionId, series, segmentation, setPreviewBand, setPreviewMeshUrl } = planning;

  // La unidad solo existe en TC; en el resto el umbral es intensidad cruda.
  const isHu = isHuModality(series?.modality);
  // Estado inicial de la misma función que usa la vía rápida (sin banda: reserva).
  const inicial = segmentRequestPorDefecto("", "", null);
  const [lower, setLower] = useState(inicial.lower);
  const [upper, setUpper] = useState(inicial.upper);
  // Sin techo: el backend lo desactiva cuando upper <= lower.
  const [sinTecho, setSinTecho] = useState(false);
  // Techo que aplicará el método tubular (0 = ninguno), decidido por el
  // backend según la modalidad: 700 HU en TC, ninguno en 3DRA.
  const [tubularUpper, setTubularUpper] = useState(0);
  // Comparar el techo: la casilla no puede tener un valor por defecto —los dos
  // casos anotados piden lo contrario— y tampoco se puede decidir sola: se
  // midió la regla evidente (quitarlo cuando corta el árbol) y no separa, el
  // techo se lleva puentes en ambos casi por igual, 88 % y 89 %. Así que la
  // app lo prueba de las dos formas y enseña las dos listas.
  const [comparando, setComparando] = useState(false);
  const [comparacion, setComparacion] = useState<CeilingCompareResult | null>(null);
  const [smoothing, setSmoothing] = useState(inicial.smoothing);
  const [cleanup, setCleanup] = useState(inicial.cleanup);   // level 7 → top-N isolation, mesh limpia
  // Tubular por defecto: el umbral clásico deja láminas de hueso y cáscaras
  // huecas que la detección luego toma por sacos.
  const [method, setMethod] = useState<SegmentMethod>(inicial.method);
  const [reclaimMm, setReclaimMm] = useState(inicial.reclaim_mm);
  // Desmarcada por defecto: media resolución rompe los vasos finos. Antes el
  // panel mandaba `full_resolution: false` y el backend, que lo traduce a
  // `half_resolution = true`, segmentaba el tubular a media resolución sin que
  // nadie lo pidiera.
  const [halfRes, setHalfRes] = useState(inicial.half_resolution ?? false);
  // Marcada por defecto: en angiografía el componente mayor ES el árbol y el
  // resto es hueso, medido en los dos estudios XA del proyecto. En angio-TC el
  // backend se niega y lo explica, así que dejarla puesta no rompe nada.
  const [mainTree, setMainTree] = useState(inicial.main_tree_only ?? true);
  const [busy, setBusy] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  // F1-11, F1-141: re-segmentar y «Descartar malla» se llevaban al primer clic
  // lo hecho sobre la malla. Qué confirmación hay abierta, si alguna.
  const [asking, setAsking] = useState<"resegmentar" | "descartar" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Slider range + suggested band, adapted to this volume's intensity scale.
  const [range, setRange] = useState<{ min: number; max: number }>({ min: -500, max: 3000 });
  const suggested = useRef<{ lower: number; upper: number } | null>(null);
  // Si la banda de ESTE volumen ya llegó. Mientras no llega, el umbral es el de
  // reserva (150, pensado para TC) y segmentar con él en una 3DRA mete el
  // tejido blando y el cráneo: salía un bloque en vez del árbol (visto el 12-11
  // con un clic a los 3,5 s, mientras el servidor tardaba en calcularla).
  const [banda, setBanda] = useState<"esperando" | "lista" | "fallo">("esperando");
  const [previewing, setPreviewing] = useState(false);
  // Solo vigila mientras corre la petición: al llegar el resultado `busy` pasa
  // a false y el hook cierra el WebSocket o el sondeo.
  const progress = useProgress(sessionId, busy);
  // El vigilante se rinde con este centinela si pierde el servidor. No es un
  // fallo de la segmentación: el trabajo sigue y el resultado llega por el POST.
  // Se compara por identidad: un `ok: false` que mande el backend es un fallo
  // real del trabajo, no una conexión perdida, y no debe decir «sigue en el
  // servidor».
  const progressLost = progress === CONNECTION_LOST;

  // La banda adaptada describe el VOLUMEN, no la malla, así que se pide
  // siempre que cambia la sesión.
  //
  // Antes esto llevaba `if (!sessionId || segmentation) return;`, y volver al
  // paso con una malla ya hecha dejaba el panel en los valores de reserva, que
  // son de TC: inferior 150 y un rango −500…3000. Sobre una 3DRA cuyo p99 es
  // 1499, segmentar con 150 mete el tejido blando y el cráneo entero. El
  // usuario no tenía forma de verlo: los sliders enseñaban números plausibles
  // que no tenían nada que ver con su volumen.
  useEffect(() => {
    if (!sessionId) return;
    let alive = true;
    setBanda("esperando");
    api.suggestedBand(sessionId).then((b) => {
      if (!alive) return;
      setBanda("lista");
      suggested.current = { lower: b.lower, upper: b.upper };
      setTubularUpper(b.tubular_upper ?? 0);
      // Los límites del slider salen del volumen siempre. El valor elegido
      // sólo se pisa si el usuario no lo ha tocado —sigue en la reserva—,
      // para no deshacer un ajuste deliberado al volver al paso.
      setLower((cur) => (cur === SEG_LOWER_DEFAULT ? Math.round(b.lower) : cur));
      setUpper((cur) => (cur === SEG_UPPER_DEFAULT ? Math.round(b.upper) : cur));
      const pad = Math.max(1, (b.vmax - b.vmin) * 0.05);
      setRange({ min: Math.floor(b.vmin - pad), max: Math.ceil(b.vmax + pad) });
    }).catch(() => {
      // Se queda la reserva, pero se dice: sin esto los números parecían del volumen.
      if (alive) setBanda("fallo");
    });
    return () => { alive = false; };
  }, [sessionId]);

  /** Lo que se manda al backend: 0 desactiva el techo. */
  const upperEfectivo = sinTecho ? 0 : upper;
  /** El techo del método tubular no sale del slider: lo decide el backend por
   *  modalidad (`suggested-band.tubular_upper`), 700 HU en TC para dejar el
   *  hueso fuera y ninguno en 3DRA, y la vista previa enseña esa misma banda
   *  para que previa y malla describan lo mismo. Sin techo (3DRA) la previa
   *  tampoco puede usar el del slider: con él enseñaba la banda intermedia
   *  —hueso y bordes— y dejaba fuera los vasos, que son lo más brillante y
   *  justo lo que la segmentación va a sacar. Visto en una 3D-RA: la previa
   *  eran cuatro trozos sueltos. */
  const techoTubular = method === "tubular" ? tubularUpper : 0;
  const previaSinTecho = method === "tubular" ? techoTubular <= 0 : sinTecho;
  const previaUpper = method === "tubular" ? techoTubular : upper;

  // Live 2D tint on the MPR slices (fast, debounced). Only while tuning the
  // initial threshold — after segmenting, the grow panel drives the tint.
  useEffect(() => {
    if (segmentation) return;
    const t = setTimeout(() => setPreviewBand([lower, previaSinTecho ? Number.MAX_SAFE_INTEGER : previaUpper]), 140);
    return () => clearTimeout(t);
  }, [lower, previaUpper, previaSinTecho, segmentation, setPreviewBand]);

  // Vista previa 3D en dos etapas.
  //
  // Antes era una sola, a submuestreo 3, con 420 ms de espera: en un volumen
  // 384³ eso son 107 ms de cálculo y una malla de 21.924 vértices que hay que
  // escribir y transportar. Se siente lento mientras se arrastra el deslizador.
  //
  // Medido sobre ese mismo volumen (en caliente):
  //     ds=1  3.506 ms  596.701 vért
  //     ds=2    394 ms   85.187 vért
  //     ds=3    107 ms   21.924 vért
  //     ds=5     23 ms    4.461 vért
  //
  // De ahí las dos etapas: BORRADOR a ds=5 con 90 ms de espera, que a 23 ms sí
  // se siente inmediato mientras arrastras, y AFINADO a ds=2 cuando sueltas,
  // que es el nivel al que se ven las ramas finas. El afinado se cancela solo
  // si vuelves a mover, así que arrastrar seguido no encola trabajo.
  //
  // La previa NO coincide con la malla final (que va a ds=2 o a resolución
  // completa): sirve para ver dónde cae la banda, no para juzgar el detalle.
  const previaPedida = useRef(0);
  useEffect(() => {
    if (!sessionId || segmentation) return;
    let cancelled = false;
    const mio = ++previaPedida.current;

    const pedir = async (downsample: number) => {
      if (cancelled || mio !== previaPedida.current) return;
      setPreviewing(true);
      try {
        const res = await api.segmentPreview(sessionId, {
          lower, upper: previaSinTecho ? 0 : previaUpper, cleanup, downsample,
        });
        if (!cancelled && mio === previaPedida.current) setPreviewMeshUrl(res.mesh_url);
      } catch {
        if (!cancelled && mio === previaPedida.current) setPreviewMeshUrl(null);  // banda vacía
      } finally {
        if (!cancelled && mio === previaPedida.current) setPreviewing(false);
      }
    };

    const borrador = setTimeout(() => void pedir(PREVIA_BORRADOR_DS), PREVIA_BORRADOR_MS);
    const afinado = setTimeout(() => void pedir(PREVIA_AFINADO_DS), PREVIA_AFINADO_MS);
    return () => { cancelled = true; clearTimeout(borrador); clearTimeout(afinado); };
  }, [lower, previaUpper, previaSinTecho, cleanup, sessionId, segmentation, setPreviewMeshUrl]);

  // Clear the previews when leaving the segmentation step.
  useEffect(() => () => { setPreviewBand(null); setPreviewMeshUrl(null); }, [setPreviewBand, setPreviewMeshUrl]);

  const resetBand = () => {
    const s = suggested.current;
    setLower(Math.round(s ? s.lower : SEG_LOWER_DEFAULT));
    setUpper(Math.round(s ? s.upper : SEG_UPPER_DEFAULT));
  };

  // Going back to threshold tuning after a bad segmentation. Without this the
  // only way out was to re-segment blind: the finished mesh hid the live 3D
  // preview and the MPR tint, which are exactly the feedback you need to pick a
  // better band. Detection state goes too — it describes the discarded mesh.
  const discard = async () => {
    setDiscarding(true);
    setError(null);
    try {
      if (sessionId) await api.clearDetection(sessionId);
    } catch {
      /* Best effort: the next detection run overwrites this state anyway. */
    } finally {
      planning.setSegmentation(null);
      // Las anotaciones se quedan: lo dibujado sobre los cortes sigue valiendo
      // para la próxima malla del mismo volumen.
      planning.resetDownstream();
      setDiscarding(false);
    }
  };

  const compararTecho = async () => {
    if (!sessionId) return;
    setComparando(true);
    setError(null);
    try {
      setComparacion(await api.compareCeiling(sessionId, {
        lower, upper, smoothing, cleanup, main_tree_only: mainTree,
        // Siempre el valor de siempre: la comparación es una prueba rápida del
        // umbral clásico (el único método que usa el techo), y su aviso de
        // «unos dos minutos» se midió así. A resolución nativa serían dos
        // segmentaciones nativas más dos detecciones.
        full_resolution: false,
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error comparando el umbral");
    } finally {
      setComparando(false);
    }
  };

  const run = async () => {
    if (!sessionId || !series) return;
    setBusy(true);
    planning.setSegmentando(true);
    setError(null);
    // Solo resegmentar (ya había malla) cambia aquello a lo que apuntan las
    // anotaciones 3D; la primera segmentación conserva lo medido en los cortes.
    const hadMesh = planning.segmentation !== null;
    // FE-4: segmentar tarda minutos. Si mientras tanto se abre otra sesión, la
    // malla que llega es de esta: no borra lo de aquella ni se pinta en su visor.
    const epoca = planning.epocaActual();
    try {
      const res = await api.segment({
        session_id: sessionId,
        series_id: series.series_id,
        lower,
        upper: upperEfectivo,
        smoothing,
        cleanup,
        method,
        reclaim_mm: reclaimMm,
        // El umbral clásico con la casilla desmarcada NO manda la bandera: el
        // backend solo aplica su regla de 256 (la de siempre, que diezma los
        // volúmenes grandes) cuando la clave falta. Mandar `false` lo pasaba a
        // resolución nativa —más lento, y un 422 por encima de 120 M vóxeles—
        // sin que nadie lo pidiera. El tubular la manda siempre: su defecto es
        // la resolución nativa.
        ...(method === "tubular" || halfRes ? { half_resolution: halfRes } : {}),
        main_tree_only: mainTree,
      });
      if (planning.epocaActual() !== epoca) return;
      // La malla es OTRA, así que los candidatos, la morfometría y la
      // recomendación medidos sobre la anterior ya no describen nada. Sin
      // esto, resegmentar dejaba en pantalla los candidatos de antes y parecía
      // que la detección no encontraba el aneurisma cuando lo que pasaba es
      // que nadie la había vuelto a lanzar.
      //
      // El ORDEN importa: `resetDownstream` limpia TODO lo que cuelga del
      // DICOM, la propia segmentación incluida. Llamarlo después de guardar la
      // malla nueva la borraba en el mismo render, y el visor —sin malla que
      // pintar— volvía a la vista del DICOM. Lo vio el usuario: «al darle
      // Segmentar no se muestra la malla».
      planning.resetDownstream();
      if (hadMesh) planning.clearAnnotations();
      planning.setSegmentation(res);
      setPreviewBand(null);       // final mesh now shows
      setPreviewMeshUrl(null);
    } catch (err) {
      if (planning.epocaActual() !== epoca) return;
      setError(err instanceof Error ? err.message : "Error en la segmentación");
    } finally {
      setBusy(false);
      if (planning.epocaActual() === epoca) planning.setSegmentando(false);
    }
  };

  const chooseMethod = (m: SegmentMethod) => {
    setMethod(m);
    // La comparación describe dos mallas del umbral clásico; con otro método
    // ya no dice nada de lo que se va a obtener.
    setComparacion(null);
  };

  const tubular = segmentation?.method === "tubular";
  // Una malla restaurada trae el método y la resolución, pero no las cifras de
  // calidad de aquella ejecución: sin ellas no se afirma «Estanca» ni «0 piezas».
  const hasQuality = segmentation?.boundary_edges != null;
  const boundaryEdges = segmentation?.boundary_edges ?? 0;
  const phases = phaseSummary(segmentation?.phase_seconds);
  const elapsed = elapsedSeconds(segmentation?.phase_seconds);
  // Redondeado igual que el valor que se le pone al deslizador al llegar.
  const suggestedLower = suggested.current ? Math.round(suggested.current.lower) : null;

  return (
    <div className="fade-rise">
      <PanelHead
        title="Segmentación vascular"
        desc="Aísla la vasculatura por su forma tubular (o por umbral) y reconstruye su superficie 3D."
        // F1-138: con `fallback_note` la malla existe pero no es la pedida; la
        // insignia verde decía lo contrario.
        right={segmentation && (segmentation.fallback_note
          ? <Badge variant="warning">Malla lista con cambios</Badge>
          : <Badge variant="success">Malla lista</Badge>)}
      />

      {/* El método va primero: decide qué controles de abajo cuentan (el
          techo y su comparación solo existen para el umbral clásico). */}
      <SectionLabel style={{ marginBottom: 0 }}>Método</SectionLabel>
      <TubularControls method={method} reclaimMm={reclaimMm} onMethod={chooseMethod} onReclaim={setReclaimMm}
        ct={(series?.modality ?? "").toUpperCase() === "CT"} />
      {/* Antes de los umbrales: actúa antes que ellos (auditoría F3). */}
      <PreprocessSection />

      <SectionLabel style={{ marginTop: 18, marginBottom: 10 }}>
        Umbral de intensidad
        {previewing && !segmentation && (
          <span style={{ marginLeft: 8, fontSize: 12, fontWeight: 500, color: "var(--muted-foreground)" }}>
            · actualizando vista previa…
          </span>
        )}
      </SectionLabel>
      <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginBottom: 12 }}>
        {method === "tubular"
          ? "Mueve el umbral y observa la vista previa; el método tubular decide luego qué es vaso por su forma, no solo por su brillo."
          : "Mueve los umbrales y observa la vista previa: la malla será lo que quede dentro de la banda."}
        {/* El tinte de los cortes no tenía leyenda (auditoría F3). */}
        {" En los cortes, en verde lo que entra en la banda."}
      </div>
      {/* F1-134: la previa gruesa («3D · MALLA GRUESA») es solo el umbral y
          enseña el hueso; sin decirlo parecía que la segmentación lo iba a
          dejar. El visor no sabe del método, así que se dice aquí. */}
      {method === "tubular" && !segmentation && (
        <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: -6, marginBottom: 12, lineHeight: 1.45 }}>
          La vista previa solo aplica el umbral; la forma tubular quitará el hueso
        </div>
      )}
      <div>
        <Slider label="Umbral inferior" min={range.min} max={range.max} value={lower} onChange={setLower} unit={isHu ? " HU" : ""} />
        {/* F1-131: el número no decía de dónde salía; el arranque es el
            percentil del propio volumen y conviene saber si se ha movido. */}
        {suggestedLower !== null && (
          <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: -4, lineHeight: 1.45 }}>
            {lower === suggestedLower
              ? `${lower} · sugerido por el histograma de este estudio`
              : `${lower} · sugerido: ${suggestedLower}`}
            {/* Junto a lo que restablece, no al fondo en un enlace gris (auditoría F3). */}
            {lower !== suggestedLower && (
              <Button variant="link" size="sm" onClick={resetBand} style={{ marginLeft: 8, height: "auto", padding: 0, fontSize: 12 }}>
                Restablecer banda sugerida
              </Button>
            )}
          </div>
        )}
        {banda === "fallo" && (
          <div role="status" style={{ fontSize: 12, color: "var(--warning)", marginTop: -4, lineHeight: 1.45 }}>
            No se pudo calcular el umbral sugerido para este estudio: el valor es uno genérico de TC. Revísalo en la vista previa antes de segmentar.
          </div>
        )}
        <div style={{ height: 14 }} />
        <CeilingControls method={method} nota={techoTubular > 0
          ? `En TC el método tubular aplica su propio techo, ${Math.round(techoTubular)} HU, para dejar fuera el hueso`
          : undefined}>
        <Slider
          label="Umbral superior"
          min={range.min}
          max={range.max}
          value={upper}
          onChange={setUpper}
          unit={isHu ? " HU" : ""}
          disabled={sinTecho}
        />
        </CeilingControls>
        {/* Sin HU el número no es una magnitud física: se dice para que no se compare entre estudios. */}
        {!isHu && (
          <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 6 }}>
            Intensidad del volumen, sin unidad física
          </div>
        )}
        {/* El tope del slider sale de `vmax`, que es el percentil 99.9 del
            volumen, así que subirlo «al máximo» NO quita el techo: lo deja
            justo donde estaba. En una 3DRA lo más brillante ES el contraste,
            y el techo corta el vaso donde más denso está. El backend ya sabe
            desactivarlo (`upper <= lower` → sin límite); faltaba poder pedirlo. */}
        {method !== "tubular" && (
        <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6, fontSize: 12, color: "var(--muted-foreground)", cursor: "pointer" }}>
          <input type="checkbox" checked={sinTecho}
                 onChange={(e) => setSinTecho(e.target.checked)} />
          Sin límite superior — conserva todo lo más brillante que el umbral inferior
        </label>
        )}
        {sinTecho && method !== "tubular" && (
          <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 4, lineHeight: 1.45 }}>
            En angiografía con contraste suele ser lo correcto: el techo recorta
            justo los vasos más llenos y puede partir la vasculatura en trozos que
            luego la limpieza descarta. Quítalo si ves ramas cortadas.
          </div>
        )}

        {/* No hay forma de acertar de antemano, así que se prueban las dos.
            Se ofrece también con la malla ya hecha: la duda aparece justo
            entonces, al ver que en la lista de candidatos no está la lesión. */}
        {method === "threshold" && !sinTecho && upper > lower && (
          <Button
            variant="outline"
            onClick={() => void compararTecho()}
            disabled={comparando}
            style={{ width: "100%", marginTop: 8 }}
          >
            {comparando ? "Probando las dos…" : "¿Cuál uso? Probar con y sin techo"}
          </Button>
        )}

        {/* Decirlo ANTES: segmenta y detecta dos veces, y sobre el examen real
            fueron casi dos minutos. Un botón que parece instantáneo y tarda eso
            se acaba pulsando dos veces. */}
        {method === "threshold" && !sinTecho && upper > lower && (
          <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 5, lineHeight: 1.45 }}>
            {comparando
              ? "Segmentando y detectando de las dos formas; en un examen de 384³ fueron unos dos minutos."
              : "Tarda el doble que segmentar: lo hace de las dos formas y enseña las dos listas. No cambia la malla."}
          </div>
        )}

        {method === "threshold" && comparacion && (
          <Card style={{ marginTop: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: "var(--foreground)", marginBottom: 4 }}>
              Con techo vs sin techo
            </div>
            <div style={{ fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.5, marginBottom: 8 }}>
              {comparacion.note}
            </div>
            {comparacion.candidates.map((c, i) => (
              <div key={i} style={{ display: "flex", alignItems: "baseline", gap: 8, fontSize: 12, padding: "3px 0" }}>
                <span style={{ fontFamily: "var(--font-mono)", color: "var(--foreground)", minWidth: 52 }}>
                  Ø {cifra(c.diameter_mm, 1)}
                </span>
                <span style={{ color: c.rank_con_techo ? "var(--foreground)" : "var(--muted-foreground)" }}>
                  con techo {c.rank_con_techo ? `#${c.rank_con_techo}` : "—"}
                </span>
                <span style={{ color: c.rank_sin_techo ? "var(--foreground)" : "var(--muted-foreground)" }}>
                  sin techo {c.rank_sin_techo ? `#${c.rank_sin_techo}` : "—"}
                </span>
                {!c.en_ambas && (
                  <span style={{ color: "var(--warning)", fontWeight: 600 }}>solo en una</span>
                )}
              </div>
            ))}
            <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 8, lineHeight: 1.45 }}>
              Malla: {comparacion.vertices_con_techo.toLocaleString("es")} vért con techo ·{" "}
              {comparacion.vertices_sin_techo.toLocaleString("es")} sin él. Esto no
              ha cambiado nada todavía: elige y segmenta.
            </div>
            <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
              <Button variant="outline" onClick={() => { setSinTecho(false); setComparacion(null); }} style={{ flex: 1 }}>
                Usar con techo
              </Button>
              <Button variant="outline" onClick={() => { setSinTecho(true); setComparacion(null); }} style={{ flex: 1 }}>
                Usar sin techo
              </Button>
            </div>
          </Card>
        )}
        <div style={{ height: 14 }} />
        <Slider label="Suavizado" min={0} max={10} value={smoothing} onChange={setSmoothing} />
        {/* F1-133: «Suavizado 3» no decía qué suaviza ni qué se arriesga. */}
        <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: -4, lineHeight: 1.45 }}>
          Iteraciones de suavizado de la superficie; valores altos redondean el cuello
        </div>
        {/* La máscara tubular ya es un componente: el filtro de fragmentos no
            tiene nada que quitar, así que solo se ofrece con el umbral. */}
        {method === "threshold" ? (
          <>
            <div style={{ height: 14 }} />
            <Slider label="Limpieza" min={0} max={10} value={cleanup} onChange={setCleanup} />
            <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: -4, marginBottom: 8, lineHeight: 1.45 }}>
              {cleanup === 0
                ? "Sin filtrar: se conserva todo, incluido el ruido."
                : cleanup <= 4
                  ? "Filtra por tamaño: descarta motas y conserva cualquier fragmento que pueda ser un vaso."
                  : "Aísla las estructuras mayores: malla más limpia, pero puede dejar fuera una rama suelta."}
            </div>
          </>
        ) : (
          <div style={{ height: 14 }} />
        )}

        {/* Los huecos en los vasos finos vienen sobre todo de segmentar el
            volumen a la mitad de su resolución. */}
        {/* El hueso no se quita con el umbral: medido en case 3, el 99 % del
            hueso cae DENTRO del rango de intensidad del propio árbol, y el
            mejor umbral posible conservaría el 61 % del árbol dejando aún el
            4,9 % del hueso. Lo que sí los separa es que no se tocan. */}
        <label
          className="tarjeta-lente"
          style={{
            display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer",
            padding: "10px 12px", marginBottom: 10, borderRadius: "var(--radius-md)",
            border: "var(--glass-rim) solid var(--glass-border)", background: "var(--glass)",
          }}
        >
          <input
            type="checkbox"
            checked={mainTree}
            onChange={(e) => setMainTree(e.target.checked)}
            style={{ marginTop: 2 }}
          />
          <span style={{ minWidth: 0 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--foreground)" }}>
              Solo la vasculatura principal
            </span>
            <span style={{ display: "block", fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.45, marginTop: 2 }}>
              Conserva la estructura conectada mayor y descarta el resto. En
              angiografía esa estructura es la vasculatura y lo que sobra es hueso, que
              el umbral no puede quitar porque comparte brillo con el contraste.
              En angio-TC no se aplica —allí todo está conectado— y lo avisa.
            </span>
          </span>
        </label>

        <label
          className="tarjeta-lente"
          style={{
            display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer",
            padding: "10px 12px", marginBottom: 10, borderRadius: "var(--radius-md)",
            border: "var(--glass-rim) solid var(--glass-border)", background: "var(--glass)",
          }}
        >
          <input
            type="checkbox"
            checked={halfRes}
            onChange={(e) => setHalfRes(e.target.checked)}
            style={{ marginTop: 2 }}
          />
          <span style={{ minWidth: 0 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--foreground)" }}>
              Segmentar a media resolución (más rápido)
            </span>
            <span style={{ display: "block", fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.45, marginTop: 2 }}>
              Rompe los vasos finos; úsalo solo si el servidor tarda demasiado.
            </span>
          </span>
        </label>
      </div>
      {/* Habla de «Limpieza», que solo existe con el umbral clásico. */}
      {method === "threshold" && (
        <div style={{ marginTop: 8, fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.5 }}>
          En estudios con hueso/cráneo, el umbral por sí solo no separa el vaso: sube «Limpieza»
          para aislar la vasculatura principal. Si el hueso queda <b style={{ color: "var(--foreground)" }}>pegado
          a la vasculatura</b>, el borrador de región (abajo) lo quita sin tocar los vasos de al lado.
        </div>
      )}


      {busy && (
        <>
          {/* Sin conexión no se sabe la fase ni el porcentaje: volver a
              «preparando 0 %» parecería que el trabajo retrocede. */}
          {progressLost
            ? <div style={{ marginTop: 18 }}><ProgressBar marca /></div>
            : <SegmentProgress state={progress} />}
          {progressLost && (
            <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 6, lineHeight: 1.45 }}>
              {progress.message}. La segmentación sigue en el servidor; el resultado llegará igualmente.
            </div>
          )}
        </>
      )}
      <ErrorNote>{error}</ErrorNote>

      {segmentation && (
        <Card style={{ marginTop: 16 }}>
          {/* El servidor cambió algo de lo pedido (sin semillas → umbral;
              media resolución forzada por memoria). No es un error: la malla
              existe, pero no es la que se pidió. F1-138: iba al final, bajo
              las cifras, y se leía como una nota más; va en cabeza. */}
          {segmentation.fallback_note && (
            <div style={{
              fontSize: 12, lineHeight: 1.5, marginBottom: 10, padding: "8px 10px",
              borderRadius: "var(--radius-md)", background: "var(--warning-bg)",
              borderLeft: "3px solid var(--warning)", color: "var(--foreground)",
            }}>
              {segmentation.fallback_note}
            </div>
          )}
          {/* La resolución va primero: la detección empeora a media resolución.
              Vértices y caras no le dicen nada al cirujano: van a «Detalles». */}
          <Metric
            label="Resolución de la malla"
            value={segmentation.downsample_factor > 1
              ? `1/${segmentation.downsample_factor}`
              : "completa"}
            badge={segmentation.downsample_factor > 1
              ? ["Submuestreada", "warning"]
              : ["Nativa", "success"]}
          />
          {/* Decisión 18: «Salida vessel_tree.vtp» era el nombre del archivo
              interno; no le dice nada al cirujano. */}
          {segmentation.voxel_fraction !== null && (
            <Metric
              label="Volumen captado (del estudio)"
              value={cifra(segmentation.voxel_fraction * 100, 1)}
              unit=" %"
              badge={segmentation.voxel_fraction > 0.15 ? ["Permisivo", "warning"] : ["OK", "success"]}
            />
          )}
          {/* What the cleanup threw away. Without this the loss is invisible:
              a whole branch can vanish and the mesh still looks plausible.
              En tubular es la malla final sobre la máscara del umbral. */}
          {/* En tubular la cifra es malla final / máscara del umbral y el filtro
              de fragmentos no corre (`largest_removed_mm3` = 0): el badge
              «Limpio» no diría nada. F1-137: «(del umbral)» no explicaba por
              qué un 35 % es normal; la línea de debajo lo dice. */}
          {(!tubular || hasQuality) && (
          <Metric
            label="Volumen conservado"
            value={cifra(segmentation.kept_fraction * 100, 1)}
            unit=" %"
            badge={
              tubular
                ? undefined
                : segmentation.largest_removed_mm3 >= 20
                  ? ["Revisar", "warning"]
                  : ["Limpio", "success"]
            }
          />
          )}
          {tubular && hasQuality && (
            <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: -2, lineHeight: 1.45 }}>
              frente a la máscara del umbral, que incluía el hueso
            </div>
          )}
          {/* Decisión 19: piezas, semillas, mm³ y los segundos por fase son
              cifras de depuración; a la vista queda solo cuánto tardó. */}
          {elapsed !== null && <div style={hudLine}>Segmentada en {elapsed} s</div>}
          {(
            <details style={{ marginTop: 4, fontSize: 12, color: "var(--muted-foreground)" }}>
              <summary style={{ cursor: "pointer" }}>Detalles</summary>
              <Metric label="Vértices" value={segmentation.vertices.toLocaleString("es")} />
              <Metric label="Caras" value={segmentation.faces.toLocaleString("es")} />
              {/* «Estanca» importa para imprimir el modelo, no para planificar. */}
              {tubular && hasQuality && (
                <Metric
                  label="Estanqueidad (para imprimir)"
                  value={`${boundaryEdges} aristas abiertas`}
                  badge={boundaryEdges === 0 ? ["Cerrada", "success"] : ["Con bordes", "warning"]}
                />
              )}
              {tubular && hasQuality && segmentation.recipe === "vessels" && (
                // Angio-TC (services.cta_vessels): no hay semillas, recuperación ni veto que contar.
                <div style={hudLine}>
                  {pieces(segmentation.components ?? 0, "pieza", "piezas")}
                  {segmentation.weak_hu != null && <> · umbral bajo {Math.round(segmentation.weak_hu)} HU</>}
                </div>
              )}
              {tubular && hasQuality && segmentation.recipe !== "vessels" && (
                <div style={hudLine}>
                  {pieces(segmentation.components ?? 0, "pieza", "piezas")} ·{" "}
                  {pieces(segmentation.seeds ?? 0, "semilla", "semillas")} · recuperados{" "}
                  {mm3(segmentation.reclaimed_mm3)} mm³ · hueso vetado {mm3(segmentation.vetoed_mm3)} mm³
                </div>
              )}
              {tubular && phases && <div style={hudLine}>{phases}</div>}
            </details>
          )}
          {segmentation.fragments_removed > 0 && (
            <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 6, lineHeight: 1.5 }}>
              Se descartaron {segmentation.fragments_removed.toLocaleString("es")} fragmentos
              sueltos; el mayor medía {cifra(segmentation.largest_removed_mm3, 1)} mm³.
              {segmentation.largest_removed_mm3 >= 20 && (
                <> Un fragmento de ese tamaño puede ser un segmento de vaso desconectado:
                baja la limpieza si echas en falta alguna rama.</>
              )}
            </div>
          )}

          {/* Lo que hizo —o no— «Solo el árbol principal». Cuando se niega,
              decir por qué: un botón que no hace nada en silencio deja al
              usuario pensando que la aplicación está rota. */}
          {segmentation.main_tree_applied && segmentation.main_tree_removed > 0 && (
            <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 6, lineHeight: 1.5 }}>
              Vasculatura principal aislada: fuera {segmentation.main_tree_removed}{" "}
              {segmentation.main_tree_removed === 1 ? "estructura suelta" : "estructuras sueltas"}.
            </div>
          )}
          {segmentation.main_tree_warning && (
            <div style={{
              fontSize: 12, lineHeight: 1.5, marginTop: 8, padding: "8px 10px",
              borderRadius: "var(--radius-md)", background: "var(--glass-hover)",
              borderLeft: "3px solid var(--warning)", color: "var(--foreground)",
            }}>
              <b>No se aisló la vasculatura principal.</b> {segmentation.main_tree_warning}
            </div>
          )}
        </Card>
      )}

      {/* Plegadas cuando la malla sale de una pieza: eran cinco tarjetas entre
          el resultado y el avance (auditoría F3). Con piezas sueltas, abiertas. */}
      {segmentation && (
        <div style={{ marginTop: 20 }}>
          <Collapsible title="Herramientas de malla" subtitle="Borrador, recorte, tijera e historial"
            storageKey="ws.seg.meshtools"
            defaultOpen={(segmentation.components ?? 2) > 1}
            forceOpen={(segmentation.components ?? 0) > 1}>
            <MeshEditTools sinCabecera />
          </Collapsible>
        </div>
      )}

      {segmentation && (
        <Button
          variant="ghost"
          style={{ marginTop: 18, width: "100%" }}
          disabled={busy || discarding}
          // Sin detección hecha solo se pierde la malla, que se rehace igual.
          onClick={() => (planning.candidates.length > 0 || planning.morphometry ? setAsking("descartar") : void discard())}
          leadingIcon={<Icon name="CLEAR" size={14} />}
        >
          {discarding ? "Descartando…" : "Descartar malla y volver a los umbrales"}
        </Button>
      )}
      <PanelFooter>
        <PanelActions>
          <Button
            variant={segmentation ? "outline" : "default"}
            // La primera segmentación no pierde nada; re-segmentar sí.
            onClick={() => (segmentation ? setAsking("resegmentar") : void run())}
            disabled={busy || discarding || !sessionId || banda === "esperando"}
            leadingIcon={<Icon name="GROWTH" />}
          >
            {busy ? "Segmentando…" : banda === "esperando" ? "Calculando umbral…" : segmentation ? "Re-segmentar" : "Segmentar"}
          </Button>
          {segmentation && (
            // F1-140: glosario, todo botón de avance dice «Continuar a …».
            <Button onClick={onNext} trailingIcon={<Icon name="STEP_DETECT" />}>
              Continuar a detección
            </Button>
          )}
        </PanelActions>
      </PanelFooter>
      <ConfirmDialog
        open={asking === "resegmentar"}
        title="¿Re-segmentar?"
        confirmLabel="Re-segmentar y borrar"
        destructive
        onCancel={() => setAsking(null)}
        onConfirm={() => { setAsking(null); void run(); }}
      >
        La malla nueva sustituye a la actual: se pierden los candidatos, la medida y las anotaciones.
      </ConfirmDialog>
      <ConfirmDialog
        open={asking === "descartar"}
        title="¿Descartar la malla?"
        confirmLabel="Descartar malla"
        destructive
        onCancel={() => setAsking(null)}
        onConfirm={() => { setAsking(null); void discard(); }}
      >
        Se borran la malla, los candidatos detectados y la medida hecha sobre ellos. Las anotaciones de los cortes se conservan.
      </ConfirmDialog>
    </div>
  );
}

/* Cifras del resultado tubular, en la línea mono del HUD. */
const hudLine = {
  fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--muted-foreground)",
  marginTop: 6, lineHeight: 1.5, letterSpacing: ".02em",
} as const;

function pieces(n: number, one: string, many: string): string {
  return `${n.toLocaleString("es")} ${n === 1 ? one : many}`;
}

function mm3(v: number | undefined): string {
  return Math.round(v ?? 0).toLocaleString("es");
}

/** Segundos de la segmentación: el «total» del servidor o, si no lo manda,
 *  la suma de las fases. Null sin tiempos (p. ej. una sesión reanudada). */
function elapsedSeconds(phases: Record<string, number> | undefined): number | null {
  if (!phases) return null;
  const vals = Object.values(phases);
  if (vals.length === 0) return null;
  const total = phases.total ?? vals.reduce((a, b) => a + b, 0);
  return Math.round(total);
}

/** «total 40 s · tubularidad 13 s · laminaridad 14 s»: dónde se fue el
 *  tiempo. Las fases de menos de un segundo no se listan una a una (en Case 3
 *  eran ocho de quince y llenaban seis líneas); el total va delante. */
function phaseSummary(phases: Record<string, number> | undefined): string {
  if (!phases) return "";
  const secs = (v: number) => `${Math.round(v)}\u00a0s`;
  const { total, ...rest } = phases;
  const entries = Object.entries(rest);
  const slow = entries.filter(([, v]) => v >= 1).map(([name, v]) => `${name} ${secs(v)}`);
  const fast = entries.length - slow.length;
  const parts = [
    ...(total !== undefined ? [`total ${secs(total)}`] : []),
    ...slow,
    ...(fast > 0 ? [`${fast} ${fast === 1 ? "fase" : "fases"} <1\u00a0s`] : []),
  ];
  return parts.join(" · ");
}
