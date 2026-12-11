/* Comparar dispositivos lado a lado: dos escenas 3D con la misma cámara, un
   selector de candidato encima de cada una y la tabla de lo que mide la
   herramienta debajo. Sustituye a la rejilla del visor mientras dura el modo
   (`VisorOComparacion`): la escena de trabajo se desmonta, porque tres lienzos
   WebGL a la vez es lo que más arriesga perder el contexto.

   Nada de aquí cambia el plan salvo «Usar en el plan», confirmado con el
   diálogo de la app, que hace lo mismo que el panel de su familia
   (accionesPlan.ts). Lo que se pide al servidor está en compararDatos.ts. */

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../../api/client";
import type { ClipVerdict } from "../../api/types";
import { usePlanning } from "../../store/planning";
import { crearSincronia } from "../../vtk/compararCamara";
import { nombreDe, type Candidato, type Familia } from "../../vtk/compararCandidatos";
import { filasDe, type FilaComparacion } from "../../vtk/compararTabla";
import type { Orientation, Vec3 } from "../../vtk/geometry";
import { MeshView, type CameraController, type CameraState, type MeshLayer } from "../../vtk/MeshView";
import { Button } from "../Button";
import { ConfirmDialog, isConfirmDialogOpen } from "../ConfirmDialog";
import { ErrorNote, SectionLabel } from "../PanelHead";
import { Select } from "../Select";
import { TablaTarjetas, type ColumnaTabla } from "../TablaTarjetas";
import { colocarClip, desplegarFd, elegirWebEnPlan, type ResultadoAccion } from "../planning/accionesPlan";
import { VERDICT_COLOR, VERDICT_MARK } from "../planning/ClipSelection";
import {
  cargarCandidatos, crearColaHueco, escenaDe, huellaDelPlan, PLAN_CAMBIADO, poseDelCandidato,
  type CargaCandidatos, type ContextoComparar, type EscenaDispositivo, type Lado, type PiezaComparar,
} from "./compararDatos";

export const SIN_MEMORIA_GRAFICA = "La escena se ha quedado sin memoria gráfica: sal y vuelve a entrar";
export const PIE_COMPARACION = "Distancias estimadas sobre imagen previa a la cirugía. La comparación no se guarda.";

const TITULO_FAMILIA: Record<Familia, string> = {
  clips: "Clips", fd: "Flow diverter", web: "WEB", colocados: "Colocados",
};

/** Lo que el visor pone en cada escena: los vasos y el saco, iguales en las
 *  dos, y cómo pinta una pieza del dispositivo (sus colores y el mapa del stent). */
export interface EscenaBaseComparar {
  vasos: MeshLayer;
  saco: MeshLayer | null;
  dispositivo: (p: PiezaComparar) => MeshLayer;
}

type EstadoCarga =
  | { fase: "cargando" }
  | { fase: "error"; motivo: string }
  | { fase: "listo"; carga: CargaCandidatos };

/** La escena de un lado: null mientras se pide (se ven los vasos y el saco). */
type EstadoEscena = { cargando: boolean; escena: EscenaDispositivo | null };
const ESCENA_VACIA: EstadoEscena = { cargando: false, escena: null };

const LADOS: readonly Lado[] = [0, 1];

export function CompareView({ familia, onSalir, base, orientation, encuadre }: {
  familia: Familia;
  /** Sale del modo. `aviso`: lo que el visor dice al volver (el plan cambió,
   *  o el clip quedó colocado sin mapa de calor). */
  onSalir: (aviso?: string) => void;
  base: EscenaBaseComparar;
  orientation: Orientation;
  /** El encuadre de la lesión del visor («centrar en la lesión»). */
  encuadre: { centro: Vec3; radioMm: number } | null;
}) {
  const store = usePlanning();
  const {
    sessionId, caseId, morphometry, placedClips, clipPlan, trajEntry, trajTarget, clipSelection, setClipSelection,
    deviceMeshes, cambiosEstrategia, cambiosWeb, subirRefrescoDispositivos,
  } = store;
  const onSalirRef = useRef(onSalir);
  onSalirRef.current = onSalir;

  // Lo que leen las peticiones, siempre el del último render.
  const ctx: ContextoComparar | null = sessionId ? {
    sid: sessionId, caseId, morphometry, placedClips, clipPlan, trajEntry, trajTarget, clipSelection,
    alCargarSeleccion: setClipSelection,
  } : null;
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  /* ── Candidatos ─────────────────────────────────────────────────────── */
  const [estado, setEstado] = useState<EstadoCarga>({ fase: "cargando" });
  const [indices, setIndices] = useState<[number, number]>([0, 0]);
  useEffect(() => {
    const c = ctxRef.current;
    if (!c) { setEstado({ fase: "error", motivo: "No hay sesión abierta." }); return; }
    let vivo = true;
    setEstado({ fase: "cargando" });
    cargarCandidatos(api, familia, c).then(
      (carga) => {
        if (!vivo) return;
        setIndices(carga.porDefecto);
        setEstado({ fase: "listo", carga });
      },
      (err) => {
        if (vivo) setEstado({ fase: "error", motivo: err instanceof Error && err.message ? err.message : "No se pudieron leer los candidatos." });
      },
    );
    return () => { vivo = false; };
  }, [familia, sessionId]);

  const carga = estado.fase === "listo" ? estado.carga : null;
  const candidatoDe = (lado: Lado): Candidato | null => carga?.candidatos[indices[lado]] ?? null;
  const candidatoA = candidatoDe(0);
  const candidatoB = candidatoDe(1);

  /* ── La escena de cada candidato, en su hueco ───────────────────────── */
  const colas = useMemo(() => [crearColaHueco(), crearColaHueco()] as const, []);
  useEffect(() => () => { colas[0].soltar(); colas[1].soltar(); }, [colas]);
  const [escenas, setEscenas] = useState<[EstadoEscena, EstadoEscena]>([ESCENA_VACIA, ESCENA_VACIA]);
  const ponerEscena = useCallback((lado: Lado, e: EstadoEscena) => {
    setEscenas((prev) => (lado === 0 ? [e, prev[1]] : [prev[0], e]));
  }, []);
  const pedirEscena = useCallback((lado: Lado, c: Candidato | null, cg: CargaCandidatos | null) => {
    const contexto = ctxRef.current;
    if (!c || !cg || !contexto) return;
    ponerEscena(lado, { cargando: true, escena: null });
    void colas[lado].pedir(() => escenaDe(api, c, lado, contexto, cg)).then((e) => {
      if (e) ponerEscena(lado, { cargando: false, escena: e });
    });
  }, [colas, ponerEscena]);
  useEffect(() => { pedirEscena(0, candidatoA, carga); }, [candidatoA, carga, pedirEscena]);
  useEffect(() => { pedirEscena(1, candidatoB, carga); }, [candidatoB, carga, pedirEscena]);

  const capasDe = (lado: Lado): MeshLayer[] => {
    const e = escenas[lado].escena;
    const out: MeshLayer[] = [base.vasos];
    // El clip se pinta cerrado: con él, el saco es el último fotograma del cierre.
    if (base.saco) out.push(e?.sacoUrl ? { ...base.saco, url: e.sacoUrl } : base.saco);
    for (const p of e?.piezas ?? []) out.push(base.dispositivo(p));
    return out;
  };
  const capas0 = capasDe(0);
  const capas1 = capasDe(1);
  // Memorizadas por contenido: una lista nueva en cada render rehace la escena.
  const capas = [useCapasEstables(capas0), useCapasEstables(capas1)] as const;

  /* ── Cámara sincronizada ────────────────────────────────────────────── */
  const sincronia = useMemo(() => crearSincronia({
    raf: (fn) => requestAnimationFrame(fn), cancelRaf: (id) => cancelAnimationFrame(id),
  }), []);
  useEffect(() => () => sincronia.destruir(), [sincronia]);
  const camaras = useRef<[CameraController | null, CameraController | null]>([null, null]);
  const encuadreInicial = useRef<CameraState | null>(null);
  const encuadreRef = useRef(encuadre);
  encuadreRef.current = encuadre;
  // Se registran las dos cuando las dos escenas están listas: el aviso de
  // cámara con que arranca cada MeshView copiaría el encuadre por defecto de
  // una sobre la otra. La primera vez, las dos van al encuadre de la lesión.
  // Un controlador cuya escena se está rehaciendo (llegó su dispositivo) no da
  // cámara (`getState` → null) y guarda la que le pongan para cuando termine
  // (MeshView): así ni se copia su cámara de fábrica a la otra escena ni se
  // pierde el encuadre. Si `a` aún carga, el encuadre espera a su registro.
  const conectar = useCallback(() => {
    const [a, b] = camaras.current;
    if (!a || !b) { sincronia.registrar(0, null); sincronia.registrar(1, null); return; }
    sincronia.registrar(0, a);
    sincronia.registrar(1, b);
    if (encuadreInicial.current) return;
    const e = encuadreRef.current;
    if (e) a.frame(e.centro, e.radioMm);
    else a.setView("fit");
    const s = a.getState();
    if (s) { encuadreInicial.current = s; sincronia.encuadrar(s); }
  }, [sincronia]);
  const registrar0 = useCallback((c: CameraController | null) => { camaras.current[0] = c; conectar(); }, [conectar]);
  const registrar1 = useCallback((c: CameraController | null) => { camaras.current[1] = c; conectar(); }, [conectar]);
  // Sin volar: la sincronía copia el destino de un vuelo, no el vuelo.
  const encuadrar = () => { if (encuadreInicial.current) sincronia.encuadrar(encuadreInicial.current); };

  /* ── Contexto WebGL perdido, escena a escena ────────────────────────── */
  const [sinContexto, setSinContexto] = useState<[boolean, boolean]>([false, false]);
  const caja0 = useRef<HTMLDivElement>(null);
  const caja1 = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // El evento no burbujea: se escucha en captura, en la caja de cada escena.
    const quitar = LADOS.map((lado) => {
      const el = (lado === 0 ? caja0 : caja1).current;
      if (!el) return () => undefined;
      const perdido = () => setSinContexto((p) => (lado === 0 ? [true, p[1]] : [p[0], true]));
      el.addEventListener("webglcontextlost", perdido, true);
      return () => el.removeEventListener("webglcontextlost", perdido, true);
    });
    return () => { for (const q of quitar) q(); };
  }, []);

  /* ── Salir ──────────────────────────────────────────────────────────── */
  // Al salir solo se sueltan las referencias: no hay ruta de limpieza. Los
  // ficheros de comparación se sobrescriben al volver a comparar y el
  // servidor los borra con las invalidaciones que borran sus equivalentes.
  const salir = useCallback((aviso?: string) => {
    colas[0].soltar();
    colas[1].soltar();
    if (aviso === undefined) onSalirRef.current();
    else onSalirRef.current(aviso);
  }, [colas]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isConfirmDialogOpen()) return;
      salir();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [salir]);

  // Si el plan cambia por fuera mientras se compara (otra malla colocada, otra
  // estrategia, otra talla de WEB), lo comparado ya no es el plan: se sale y se
  // dice. El cambio que provoca «Usar en el plan» no cuenta.
  const aplicando = useRef(false);
  const huella = huellaDelPlan(deviceMeshes, cambiosEstrategia, cambiosWeb);
  const huellaInicial = useRef(huella);
  useEffect(() => {
    if (huella !== huellaInicial.current && !aplicando.current) salir(PLAN_CAMBIADO);
  }, [huella, salir]);

  /* ── Usar en el plan ────────────────────────────────────────────────── */
  const [pregunta, setPregunta] = useState<{ lado: Lado; titulo: string; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [errorPlan, setErrorPlan] = useState<string | null>(null);

  const preguntar = (lado: Lado) => {
    const c = candidatoDe(lado);
    if (!c || !carga) return;
    setErrorPlan(null);
    setPregunta({ lado, titulo: `¿Pasar «${nombreDe(c)}» al plan?`, texto: textoDeLaConfirmacion(c, candidatoA, carga, placedClips.length) });
  };

  const usarEnElPlan = (c: Candidato): Promise<ResultadoAccion> => {
    const sid = sessionId as string;
    if (c.tipo === "clip") {
      const clipId = c.clip?.clip_id ?? c.colocado?.clip_id;
      if (!clipId) return Promise.resolve({ ok: false, motivo: "Sin clip que pasar al plan." });
      // Sustituye al clip colocado elegido en A; si A no lo es, se añade.
      const sustituido = candidatoA?.tipo === "clip" ? candidatoA.colocado : null;
      return colocarClip({
        api, morphometry, placedClips, epocaActual: store.epocaActual,
        setPlacedClips: store.setPlacedClips, setClipField: store.setClipField, setSelectedClipKey: store.setSelectedClipKey,
        setClipPlan: store.setClipPlan, setPlannedClips: store.setPlannedClips, setDeviceMesh: store.setDeviceMesh,
      }, sid, {
        clip_id: clipId, name: nombreDe(c), pose: poseDelCandidato(c, morphometry),
        bladeDropMm: c.clip?.blade_drop_mm ?? c.colocado?.bladeDropMm,
      }, sustituido ? "sustituir" : "anadir", sustituido?.key);
    }
    if (c.tipo === "fd") return desplegarFd({ api, setDeviceMesh: store.setDeviceMesh }, sid, c.opcion);
    if (c.tipo === "web") {
      return elegirWebEnPlan({ api, contarCambioWeb: store.contarCambioWeb }, sid, {
        shape: c.opcion.shape, width_mm: c.opcion.width_mm, height_mm: c.opcion.height_mm,
      });
    }
    return Promise.resolve({ ok: false, motivo: "Ya está en el plan." });
  };

  const confirmar = async () => {
    const p = pregunta;
    const c = p ? candidatoDe(p.lado) : null;
    if (!p || !c || ocupado) return;
    aplicando.current = true;
    setOcupado(true);
    const r = await usarEnElPlan(c);
    setOcupado(false);
    setPregunta(null);
    if (r.ok) {
      // La pestaña del panel se remonta y lee el plan nuevo.
      subirRefrescoDispositivos();
      salir(r.avisoCampo);
      return;
    }
    aplicando.current = false;
    setErrorPlan(r.motivo);
  };

  /* ── Tabla ──────────────────────────────────────────────────────────── */
  const filas: FilaComparacion[] = carga && candidatoA && candidatoB
    ? filasDe(candidatoA, candidatoB, {
      ...carga.extras, previaA: escenas[0].escena?.previa, previaB: escenas[1].escena?.previa,
    })
    : [];
  const columnas: ColumnaTabla<FilaComparacion>[] = [
    { id: "cifra", titulo: "Cifra", celda: (f) => f.etiqueta, enTarjeta: "titulo" },
    {
      id: "a", titulo: `A · ${candidatoA ? nombreDe(candidatoA) : "—"}`,
      celda: (f) => <CeldaComparada valor={f.a} veredicto={f.veredictoA} difiere={f.difiere} />,
    },
    {
      id: "b", titulo: `B · ${candidatoB ? nombreDe(candidatoB) : "—"}`,
      celda: (f) => <CeldaComparada valor={f.b} veredicto={f.veredictoB} difiere={f.difiere} />,
    },
  ];

  const cajas = [caja0, caja1] as const;
  const registros = [registrar0, registrar1] as const;

  return (
    <div data-testid="comparar" style={{ flex: "1 1 0", minHeight: 0, display: "flex", flexDirection: "column", gap: 6, padding: "6px 8px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <SectionLabel>Comparar · {TITULO_FAMILIA[familia]}</SectionLabel>
        {estado.fase === "cargando" && (
          <span style={{ fontSize: 12, color: "var(--muted-foreground)" }}>Calculando candidatos…</span>
        )}
        <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
          <Button size="sm" variant="outline" onClick={encuadrar}>Encuadrar</Button>
          <Button size="sm" variant="outline" onClick={() => salir()}>Salir de la comparación</Button>
        </div>
      </div>
      {estado.fase === "error" && <ErrorNote>{estado.motivo}</ErrorNote>}
      {errorPlan && <ErrorNote>{errorPlan}</ErrorNote>}
      {carga && carga.candidatos.length === 0 && (
        <ErrorNote>No hay candidatos que comparar en esta familia.</ErrorNote>
      )}

      {/* Las escenas se quedan con la mayor parte del alto (nunca menos del 55 %)
          y la tabla, debajo, con lo que sobre y su propio scroll. Con 160 px
          fijos por escena y la tabla hasta el 38 %, en una ventana baja (1366 ×
          595) las escenas quedaban en ~140 px y desbordaban bajo la tabla. */}
      <div data-testid="comparar-escenas"
           style={{ flex: "1 1 0", minHeight: "55%", display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gridTemplateRows: "minmax(0, 1fr)", gap: 8 }}>
        {LADOS.map((lado) => {
          const c = candidatoDe(lado);
          const e = escenas[lado];
          const rotulo = e.escena?.rotulo;
          return (
            <div key={lado} data-testid={`comparar-columna-${lado}`} style={{ display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, gap: 6 }}>
              <div style={{ display: "flex", alignItems: "flex-end", gap: 8 }}>
                <div style={{ flex: "1 1 auto", minWidth: 0 }}>
                  <Select
                    label={lado === 0 ? "A" : "B"}
                    options={(carga?.candidatos ?? []).map((k, i) => ({ value: String(i), label: etiquetaDeOpcion(k) }))}
                    value={String(indices[lado])}
                    disabled={!carga || carga.candidatos.length === 0 || ocupado}
                    onChange={(ev) => {
                      const i = Number(ev.target.value);
                      setIndices((prev) => (lado === 0 ? [i, prev[1]] : [prev[0], i]));
                    }}
                  />
                  <div style={{ fontSize: 18, fontWeight: 600, color: "var(--foreground)", marginTop: 4, overflowWrap: "anywhere" }}>
                    {c ? nombreDe(c) : "—"}
                  </div>
                </div>
                {familia !== "colocados" && c && !yaEnElPlan(c) && (
                  <Button size="sm" onClick={() => preguntar(lado)} disabled={ocupado}>Usar en el plan</Button>
                )}
              </div>
              <div ref={cajas[lado]} data-testid={`comparar-escena-${lado}`}
                   style={{ position: "relative", flex: "1 1 0", minHeight: 0, borderRadius: "var(--radius-md)", overflow: "hidden", background: "var(--viewer-bg)" }}>
                <MeshView
                  layers={capas[lado]}
                  orientation={orientation}
                  registerCamera={registros[lado]}
                  onCameraChange={() => sincronia.alCambiar(lado)}
                  preserveCamera
                  showInset={false}
                />
                <div className="hud">
                  {rotulo && (
                    <div className={`hud-readout tl${rotulo.tono === "err" ? " hud-err" : ""}`}
                         style={rotulo.tono === "dim" ? { color: "var(--hud-text-dim)" } : undefined}>
                      {rotulo.texto}
                    </div>
                  )}
                  {e.cargando && <div className="hud-readout tr" style={{ color: "var(--hud-text-dim)" }}>Calculando…</div>}
                  {e.escena?.motivo && (
                    <div className="hud-readout bl hud-warn" style={{ whiteSpace: "normal", maxWidth: "80%" }}>{e.escena.motivo}</div>
                  )}
                  {sinContexto[lado] && (
                    <div className="hud-readout hud-err" style={{ top: "50%", left: "50%", transform: "translate(-50%, -50%)", whiteSpace: "normal", textAlign: "center", maxWidth: "80%" }}>
                      {SIN_MEMORIA_GRAFICA}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div data-testid="comparar-tabla" style={{ flex: "0 1 auto", maxHeight: "40%", overflow: "auto", minHeight: 0 }}>
        {carga && filas.length > 0 && (
          <TablaTarjetas
            filas={filas}
            columnas={columnas}
            clave={(f) => f.clave}
            rotulo="Diferencias medidas entre A y B"
          />
        )}
        <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 6 }}>{PIE_COMPARACION}</div>
      </div>

      <ConfirmDialog
        open={pregunta !== null}
        title={pregunta?.titulo ?? ""}
        confirmLabel="Usar en el plan"
        busy={ocupado}
        onCancel={() => setPregunta(null)}
        onConfirm={() => { void confirmar(); }}
      >
        {pregunta?.texto}
      </ConfirmDialog>
    </div>
  );
}

/** La lista de capas de una escena, la misma referencia mientras no cambie su
 *  contenido: MeshView compara por referencia y rehacer la escena en cada
 *  render la recargaría entera. */
function useCapasEstables(capas: MeshLayer[]): MeshLayer[] {
  const ref = useRef<{ clave: string; capas: MeshLayer[] } | null>(null);
  const clave = JSON.stringify(capas);
  if (!ref.current || ref.current.clave !== clave) ref.current = { clave, capas };
  return ref.current.capas;
}

/** Un clip ya colocado no se vuelve a pasar al plan: sustituir el colocado de
 *  A por él (o por sí mismo) dejaría dos clips iguales. */
function yaEnElPlan(c: Candidato): boolean {
  return c.tipo === "clip" && c.colocado !== null;
}

/** En el selector, el clip colocado lo dice: puede haber varios del mismo modelo. */
function etiquetaDeOpcion(c: Candidato): string {
  return c.tipo === "clip" && c.colocado ? `${nombreDe(c)} (colocado)` : nombreDe(c);
}

/** Lo que sustituye «Usar en el plan», para la confirmación. */
function textoDeLaConfirmacion(c: Candidato, a: Candidato | null, carga: CargaCandidatos, clipsColocados: number): string {
  switch (c.tipo) {
    case "clip": {
      const sustituido = a?.tipo === "clip" ? a.colocado : null;
      if (sustituido) return `Sustituye a «${sustituido.name}», el clip colocado elegido en A.`;
      return clipsColocados > 0 ? "Se añade como un clip más; los colocados se quedan." : "Es el primer clip del plan.";
    }
    case "fd":
      return carga.enPlan.fd ? `Sustituye a «${carga.enPlan.fd}».` : "No hay ningún stent en el plan que sustituir.";
    case "web":
      return carga.enPlan.web ? `Sustituye a «${carga.enPlan.web}».` : "No hay ninguna talla de WEB en el plan que sustituir.";
    case "colocado":
      return "";
  }
}

/** Una celda de la tabla: el veredicto del criterio (los mismos colores que
 *  las tarjetas de clip) y, si A y B difieren, en negrita. Nunca un color de «mejor». */
function CeldaComparada({ valor, veredicto, difiere }: { valor: string; veredicto?: ClipVerdict; difiere: boolean }) {
  return (
    <span data-difiere={difiere ? "true" : undefined} style={{ fontWeight: difiere ? 600 : undefined, color: "var(--foreground)" }}>
      {veredicto && (
        <span aria-hidden style={{ color: VERDICT_COLOR[veredicto], fontWeight: 700, marginRight: 6 }}>{VERDICT_MARK[veredicto]}</span>
      )}
      {valor}
    </span>
  );
}

/* ── El visor: su rejilla o la comparación ─────────────────────────────── */

/** Lo que el visor pinta en su área: la rejilla de siempre o, con
 *  `comparacion`, la vista de comparación (sin montar la rejilla). Al entrar
 *  guarda la cámara 3D de trabajo, antes de que su escena se desmonte; al
 *  volver la entrega a `reponerCamara`, que la pone en cuanto la escena nueva
 *  está lista, solo si se salió por la comparación (la función `salir` que
 *  recibe `comparar`: el botón, Esc, «Usar en el plan» o el plan cambiado). Si
 *  la cierra otro (el reset de la sesión, otro paso u otra serie), la cámara
 *  guardada es de otro contexto y se descarta. La distribución y las capas no
 *  se tocan: viven fuera.
 *
 *  Otra familia con la comparación abierta es otra vista: se monta de nuevo
 *  (`key`), sin escenas ni selección de la anterior.
 *
 *  Lo que NO vuelve exactamente al salir, a propósito (no se intenta reponer):
 *  la vista por el tubo y el recorrido por dentro del vaso, que viven en la
 *  escena desmontada (su cámara de dentro no es una vista a la que volver), y
 *  el zoom y el desplazamiento propios de cada corte 2D, que se remontan con su
 *  encuadre inicial. El cursor de los cortes, la distribución, las ventanas y
 *  las capas sí siguen, porque viven en el store o en el visor.
 *
 *  Sin malla que comparar (`puedeComparar` falso) no hay comparación que
 *  enseñar: se pinta la rejilla y se llama a `cerrar` para que el store no se
 *  quede en una comparación invisible. */
export function VisorOComparacion({ comparacion, puedeComparar, cerrar, salir, rejilla, comparar, leerCamara, reponerCamara }: {
  comparacion: { familia: Familia } | null;
  puedeComparar: boolean;
  cerrar: () => void;
  /** La salida explícita (con el aviso que diga el visor al volver). */
  salir: (aviso?: string) => void;
  rejilla: () => ReactNode;
  /** La vista de comparación; `salir` es la que repone la cámara de trabajo. */
  comparar: (c: { familia: Familia }, salir: (aviso?: string) => void) => ReactNode;
  leerCamara: () => CameraState | null;
  reponerCamara: (s: CameraState) => void;
}) {
  const comparando = comparacion !== null && puedeComparar;
  const abiertaSinMalla = comparacion !== null && !puedeComparar;
  const cerrarRef = useRef(cerrar);
  cerrarRef.current = cerrar;
  useEffect(() => { if (abiertaSinMalla) cerrarRef.current(); }, [abiertaSinMalla]);
  const antes = useRef(comparando);
  const guardada = useRef<CameraState | null>(null);
  // Se salió por la comparación: solo entonces vuelve la cámara guardada.
  const explicita = useRef(false);
  const salirRef = useRef(salir);
  salirRef.current = salir;
  const salirExplicito = useCallback((aviso?: string) => {
    explicita.current = true;
    if (aviso === undefined) salirRef.current();
    else salirRef.current(aviso);
  }, []);
  const leerRef = useRef(leerCamara);
  leerRef.current = leerCamara;
  const reponerRef = useRef(reponerCamara);
  reponerRef.current = reponerCamara;
  // De diseño, no de pintura: corre antes de la limpieza (pasiva) con la que
  // la escena desmontada suelta su cámara, así que todavía se puede leer.
  useLayoutEffect(() => {
    if (comparando === antes.current) return;
    antes.current = comparando;
    if (comparando) {
      guardada.current = leerRef.current();
      explicita.current = false;
      return;
    }
    const s = guardada.current;
    const reponer = explicita.current;
    guardada.current = null;
    explicita.current = false;
    if (s && reponer) reponerRef.current(s);
  }, [comparando]);
  return (
    <>
      {comparacion && comparando
        ? <Fragment key={comparacion.familia}>{comparar(comparacion, salirExplicito)}</Fragment>
        : rejilla()}
    </>
  );
}
