/* Panel «Puerto tubular»: marca la entrada (A) y la boca (B), edita el acople y
   las medidas, guarda en el servidor y enseña lo que midió.

   Lo editado vive en el store (`puerto`), que es también lo que dibujan los
   visores; lo que el servidor devolvió, en `puertoEstado`. Solo se enseñan
   cifras que correspondan a lo que hay escrito ahora: mientras el último
   cambio no tiene respuesta se lee «calculando…», nunca la medida anterior.
   Ninguna cifra se traduce en un veredicto.

   Una sola regla decide cuándo guardar: con A y B y los campos válidos, si la
   medida del store no es la del plan escrito (otro plan, o ninguna porque la
   malla o el volumen cambiaron y el store la quitó), se guarda; una vez por
   plan y por estado del store, para no repetir un 422 ni entrar en bucle. */

import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { PortPlanRequest, PortResultOut, PortState } from "../../api/types";
import { cifra, cifraCorta } from "../../lib/numero";
import { usePlanning } from "../../store/planning";
import {
  aNumero, calculadoPara, cilindroDe, claveDe, planGuardadoEs, puertoDesdePlan, rangoProfundidad, type PuertoLocal,
} from "../../vtk/puerto";
import { textoDeMarcado } from "../../vtk/puertoModo";
import { Button } from "../Button";
import { ConfirmDialog } from "../ConfirmDialog";

/** Espera tras el último cambio antes de guardar: escribir «13,5» no manda «1» y «13». */
export const PUERTO_ESPERA_MS = 400;

export const SIN_MALLA_TEXTO =
  "Sin segmentación de vasos: el puerto se ve solo en los cortes y no se mide la distancia a los vasos";

/** Junto a una distancia propuesta (diseño 5.3): no se lee igual que una tecleada. */
export const DESDE_HUESO_TEXTO = "estimado sobre el hueso de la TC";

/** Clasificación medida de la distancia a los vasos, no un veredicto. */
const ESTADO_TEXTO: Record<string, string> = {
  interseccion: "Intersección", contacto: "Contacto", separacion: "Separación",
};

const smallBtn = { height: 26, padding: "0 8px", fontSize: 12, fontWeight: 600 } as const;
const mono = { fontFamily: "var(--font-mono)" } as const;

type Campos = { dist: string; diam: string; pared: string };

/** Lo que hay que guardar; con origen hueso el servidor propone la distancia,
 *  así que se manda nula (una vieja fuera de rango daría un 422 espurio). */
function peticion(p: PuertoLocal): PortPlanRequest | null {
  if (!p.a || !p.b) return null;
  const pos = (v: [number, number, number]) => ({ x: v[0], y: v[1], z: v[2] });
  return {
    a: pos(p.a), b: pos(p.b),
    dock_distance_mm: p.origenAcople === "hueso" ? null : p.distanciaAcopleMm,
    dock_source: p.origenAcople,
    inner_diameter_mm: p.diametroInteriorMm, wall_mm: p.paredMm,
  };
}

/** El texto de un campo sigue al valor del store cuando este cambia por otra vía
 *  (el servidor propone, se restaura, se quita); lo que se está tecleando no se pisa. */
function alinear(texto: string, valor: number | null, conservarSiNulo: boolean): string {
  if (valor == null) return conservarSiNulo ? texto : "";
  return aNumero(texto) === valor ? texto : cifraCorta(valor);
}

const pos = (v: [number, number, number] | null) =>
  v ? `x ${cifra(v[0])}  y ${cifra(v[1])}  z ${cifra(v[2])}` : "sin marcar";

function voxelTexto(v: number[] | null): string | null {
  if (!v || v.length === 0) return null;
  return v.every((x) => x === v[0]) ? `${cifra(v[0], 2)} mm` : `${v.map((x) => cifra(x, 2)).join(" × ")} mm`;
}

function Fila({ etiqueta, children }: { etiqueta: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12, lineHeight: 1.5 }}>
      <span style={{ color: "var(--muted-foreground)" }}>{etiqueta}</span>
      <span style={{ ...mono, color: "var(--foreground)", textAlign: "right" }}>{children}</span>
    </div>
  );
}

function Resultados({ r }: { r: PortResultOut }) {
  const vox = voxelTexto(r.voxel_mm);
  // Un cruce sin calibre medible es un trozo de malla más pequeño que lo que la
  // malla resuelve (a veces un solo vértice): cuenta en el total, porque es lo
  // que hace negativa la separación, pero no se lista como un vaso con su Ø.
  const medibles = r.crossed.filter((v) => v.calibre_mm != null);
  const sinCalibre = r.crossed.filter((v) => v.calibre_mm == null);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <Fila etiqueta="Profundidad (A→B)">{cifra(r.depth_mm)} mm</Fila>
      <Fila etiqueta="Del acople a la boca (C→B)">{r.dock_to_mouth_mm == null ? "—" : `${cifra(r.dock_to_mouth_mm)} mm`}</Fila>
      {r.vessels_evaluated ? (
        <>
          {ESTADO_TEXTO[r.clearance_state] && <Fila etiqueta="Estado">{ESTADO_TEXTO[r.clearance_state]}</Fila>}
          <Fila etiqueta="Separación mínima a vasos">
            {r.min_clearance_mm == null ? "—" : `${cifra(r.min_clearance_mm)} mm · a ${cifra(r.clearance_depth_mm)} mm de profundidad`}
          </Fila>
          {r.mesh_resolution_mm != null && (
            <div style={{ ...mono, fontSize: 11, color: "var(--muted-foreground)", textAlign: "right" }}>
              (malla ±{cifra(r.mesh_resolution_mm)} mm{vox ? ` · vóxel ${vox}` : ""})
            </div>
          )}
          <Fila etiqueta="Vasos que atraviesa">
            {r.crossed.length === 0
              ? "0"
              : medibles.length > 0
                ? `${r.crossed.length} · Ø ${cifra(medibles[0].calibre_mm)} mm a ${cifra(medibles[0].depth_mm)} mm`
                : `${r.crossed.length} · sin calibre medible`}
          </Fila>
          {medibles.slice(1).map((v, i) => (
            <div key={i} style={{ ...mono, fontSize: 12, textAlign: "right" }}>
              Ø {cifra(v.calibre_mm)} mm a {cifra(v.depth_mm)} mm
            </div>
          ))}
          {sinCalibre.length > 0 && (
            <div style={{ ...mono, fontSize: 12, textAlign: "right", color: "var(--muted-foreground)" }}
                 title="Trozos de malla más pequeños que lo que la malla resuelve: cuentan como cruce, pero su calibre no es una medida.">
              {medibles.length > 0 ? `${sinCalibre.length} sin calibre medible, a ` : "a "}
              {sinCalibre.map((v) => cifra(v.depth_mm)).join(" · ")} mm
            </div>
          )}
        </>
      ) : (
        <>
          <Fila etiqueta="Separación mínima a vasos">—</Fila>
          {r.vessels_reason && (
            <div style={{ fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.5 }}>{r.vessels_reason}</div>
          )}
        </>
      )}
    </div>
  );
}

export function PortPanel() {
  const {
    sessionId, segmentation, puerto, setPuerto, puertoEstado, setPuertoEstado, olvidarPuerto, olvidarMedidaPuerto,
    pickMode, setPickMode, verPorElEje, marcarCambios,
  } = usePlanning();
  const hayAB = !!puerto.a && !!puerto.b;

  // «Proponer» con el origen ya en hueso no cambia nada escrito: esto despierta la regla.
  const [empuje, setEmpuje] = useState(0);
  const clave = claveDe(puerto);
  // El resultado del store se compara con el plan que el servidor devolvió con
  // él, no con nada del componente: así sobrevive al plegado del panel.
  const calculado = calculadoPara(puertoEstado, puerto);
  const [error, setError] = useState<{ clave: string; texto: string } | null>(null);
  const [texto, setTexto] = useState<Campos>(() => ({
    dist: alinear("", puerto.distanciaAcopleMm, false),
    diam: cifraCorta(puerto.diametroInteriorMm), pared: cifraCorta(puerto.paredMm),
  }));
  const [confirmando, setConfirmando] = useState(false);
  const [fallo, setFallo] = useState<string | null>(null);
  // Profundidad del corte «Ver por el eje»: estado de la vista, no del plan (no se guarda).
  const [profundidad, setProfundidad] = useState(0);
  const cilindro = cilindroDe(puerto);
  const rango = cilindro ? rangoProfundidad(cilindro) : null;
  // El rango cambia con A, B y el acople: el valor se acota al leerlo.
  const profundidadAcotada = rango ? Math.min(rango.max, Math.max(rango.min, profundidad)) : 0;
  const alProfundidad = (v: number) => { setProfundidad(v); verPorElEje?.(v); };

  const ultimo = useRef({ puerto, sessionId, puertoEstado });
  ultimo.current = { puerto, sessionId, puertoEstado };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortar = useRef<AbortController | null>(null);
  // El último guardado pedido (en espera, en vuelo o ya respondido): para qué plan
  // y sobre qué estado del store. Si los dos siguen igual, no se pide otra vez.
  const intento = useRef<{ clave: string; estado: PortState | null } | null>(null);
  // ¿Esta instancia ya mandó algún guardado? Desde entonces la lectura inicial
  // es de antes de ese guardado, y lo que cuenta es lo que él devuelva.
  const haGuardado = useRef(false);
  // El plan para el que ya se repitió un guardado que volvió sin medida.
  const repetido = useRef<string | null>(null);

  // Los campos siguen al store.
  useEffect(() => {
    setTexto((t) => ({
      dist: alinear(t.dist, puerto.distanciaAcopleMm, puerto.origenAcople === "manual"),
      diam: alinear(t.diam, puerto.diametroInteriorMm, false),
      pared: alinear(t.pared, puerto.paredMm, false),
    }));
  }, [puerto.distanciaAcopleMm, puerto.origenAcople, puerto.diametroInteriorMm, puerto.paredMm]);

  const invalidos = {
    dist: puerto.origenAcople === "manual" && aNumero(texto.dist) === null,
    diam: aNumero(texto.diam) === null,
    pared: aNumero(texto.pared) === null,
  };
  const hayInvalido = invalidos.dist || invalidos.diam || invalidos.pared;

  const guardar = (p: PuertoLocal, claveGuardada: string) => {
    const sid = ultimo.current.sessionId;
    const req = peticion(p);
    if (!sid || !req) { intento.current = null; return; }
    abortar.current?.abort();
    const ctrl = new AbortController();
    abortar.current = ctrl;
    haGuardado.current = true;
    // Se avisa al enviar y no solo al volver: plegar el panel deja de escuchar la
    // respuesta, pero el servidor puede haber escrito ya el plan, y salir no
    // avisaba. Si el guardado falla, el aviso sobra; es el lado seguro. Si el plan
    // es el que el servidor ya tiene (solo se rehace la medida), no hay cambio.
    if (!planGuardadoEs(ultimo.current.puertoEstado, p)) marcarCambios();
    api.savePort(sid, req, ctrl.signal).then((res) => {
      // Solo cuenta la respuesta del último guardado y de esta sesión.
      if (abortar.current !== ctrl || ultimo.current.sessionId !== sid) return;
      const antes = ultimo.current.puertoEstado;
      // El servidor guarda el plan sin medida si la malla cambió mientras medía.
      // Lo normal es que el store lo sepa y la regla repita; si no se enteró (la
      // malla la cambió otra pestaña), se repite aquí, una vez por plan.
      const sinMedida = !!res.plan && !res.result && res.stale && repetido.current !== claveGuardada;
      if (res.result) repetido.current = null;
      if (sinMedida) {
        repetido.current = claveGuardada;
        if (intento.current?.clave === claveGuardada) intento.current = null;
      } else if (intento.current?.clave === claveGuardada) {
        intento.current = { clave: claveGuardada, estado: res };
      }
      setPuertoEstado(res);
      setError(null);
      // El puerto solo vive en la sesión del servidor: la guardada es una
      // instantánea, y sin esto salir no avisaba. Volver a medir el mismo plan
      // (misma revisión) no es un cambio.
      if (res.plan && res.revision !== antes?.revision) marcarCambios();
      if (p.origenAcople === "hueso" && ultimo.current.puerto.origenAcople === "hueso") {
        setPuerto({ ...ultimo.current.puerto, distanciaAcopleMm: res.plan?.dock_distance_mm ?? null });
      }
    }, (e: unknown) => {
      if (abortar.current !== ctrl) return;
      if (intento.current?.clave === claveGuardada) {
        intento.current = { clave: claveGuardada, estado: ultimo.current.puertoEstado };
      }
      setError({ clave: claveGuardada, texto: e instanceof Error ? e.message : "No se pudo guardar el puerto" });
    });
  };

  /** Quita el guardado a medio esperar, si lo hay; lo que está en vuelo sigue. */
  const cancelarEspera = () => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    intento.current = null;
  };

  // La regla (ver la cabecera). Lo que esté en vuelo se descarta al programar
  // otro: era de otro plan, o de una malla que el store acaba de dar por vieja.
  useEffect(() => {
    if (!hayAB || hayInvalido) {
      // Sin olvidar también el intento, volver al mismo valor tras un tecleo
      // inválido dentro de la espera daba por pedido lo que nunca salió.
      cancelarEspera();
      if (!hayAB) {
        intento.current = null;
        // Sin A o sin B el puerto se ha vaciado (otra serie, otra sesión): la
        // respuesta de un guardado que seguía en vuelo traería de vuelta su plan.
        abortar.current?.abort(); abortar.current = null;
      }
      return;
    }
    if (calculado) { cancelarEspera(); return; }
    const i = intento.current;
    if (i && i.clave === clave && i.estado === puertoEstado) return;
    if (timer.current) clearTimeout(timer.current);
    abortar.current?.abort(); abortar.current = null;
    intento.current = { clave, estado: puertoEstado };
    const p = puerto;
    timer.current = setTimeout(() => { timer.current = null; guardar(p, clave); }, PUERTO_ESPERA_MS);
    // `puerto` solo importa a través de `clave`; `guardar` lee lo vigente por `ultimo`.
  }, [clave, hayAB, hayInvalido, calculado, puertoEstado, empuje]); // eslint-disable-line react-hooks/exhaustive-deps

  // Al abrir con sesión: lo guardado en el servidor. Si no es la medida del
  // plan del store (otro plan, o sin resultado tras cambiar la malla o el
  // volumen), la regla de arriba lo guarda al ver el estado nuevo.
  useEffect(() => {
    if (!sessionId) return;
    let vigente = true;
    api.getPort(sessionId).then((res) => {
      // Si llega después de un guardado de esta instancia, es de antes: ponerlo
      // en el store pisaba la medida nueva, volvía a guardar y avisaba de
      // cambios que no había (la revisión «anterior» era la de esta lectura).
      if (!vigente || !res.plan || haGuardado.current) return;
      const p = ultimo.current.puerto;
      if (!p.a && !p.b) {
        const guardado = puertoDesdePlan(res.plan);
        setPuerto(guardado);
        // El store aún no ha repintado: sin esto la copia de la distancia propuesta
        // partiría del puerto vacío y borraría A y B.
        ultimo.current = { ...ultimo.current, puerto: guardado };
      }
      setPuertoEstado(res);
    }, () => { /* sin plan guardado o sin conexión: el panel arranca vacío */ });
    // Al plegar el panel o cambiar de sesión nada de esta instancia sigue vivo:
    // lo que esté en vuelo o a medio esperar se descarta. Al desplegar, la regla
    // compara el plan guardado con el puerto y recalcula si no coinciden.
    return () => {
      vigente = false;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      abortar.current?.abort(); abortar.current = null;
      // Sin esto el montaje siguiente (StrictMode, o desplegar) creería ya pedido un guardado que se acaba de matar.
      intento.current = null;
      haGuardado.current = false;
    };
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  const marcar = (modo: "port_a" | "port_b") => setPickMode(pickMode === modo ? null : modo);

  const alDiametro = (t: string) => {
    setTexto((x) => ({ ...x, diam: t }));
    const n = aNumero(t);
    if (n !== null) setPuerto({ ...puerto, diametroInteriorMm: n });
  };
  const alGrosor = (t: string) => {
    setTexto((x) => ({ ...x, pared: t }));
    const n = aNumero(t);
    if (n !== null) setPuerto({ ...puerto, paredMm: n });
  };
  const alAcople = (t: string) => {
    setTexto((x) => ({ ...x, dist: t }));
    const n = aNumero(t);
    setPuerto(n === null
      ? { ...puerto, origenAcople: "manual" }
      : { ...puerto, origenAcople: "manual", distanciaAcopleMm: n });
  };
  // Pide otra propuesta aunque el origen ya fuera hueso: la medida que hay deja de valer.
  const proponer = () => {
    // La distancia que hubiera era tecleada: se vacía hasta que el servidor
    // proponga. Conservada, salía rotulada «estimado sobre el hueso» mientras
    // se calculaba, y para siempre si ese guardado fallaba.
    setPuerto({ ...puerto, origenAcople: "hueso", distanciaAcopleMm: null });
    olvidarMedidaPuerto();
    // El error era del intento anterior: a la vista, tapaba el «calculando…» de este.
    setError(null);
    intento.current = null;
    setEmpuje((n) => n + 1);
  };

  const quitar = async () => {
    setConfirmando(false);
    if (!sessionId) return;
    // Lo que esté en vuelo o a medio esperar ya no vale.
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    abortar.current?.abort(); abortar.current = null;
    try {
      await api.clearPort(sessionId);
    } catch (e) {
      setFallo(e instanceof Error ? e.message : "No se pudo quitar el puerto");
      return;
    }
    setFallo(null);
    setPickMode(null);
    olvidarPuerto();
    setError(null); intento.current = null;
    marcarCambios();
  };

  const errorVigente = error && error.clave === clave ? error.texto : null;
  const calculando = hayAB && !hayInvalido && !errorVigente && !calculado;
  const resultado = hayAB && !calculando && !errorVigente && !hayInvalido ? puertoEstado?.result ?? null : null;
  const instruccion = textoDeMarcado(pickMode);
  const exterior = puerto.diametroInteriorMm + 2 * puerto.paredMm;
  const campo = (malo: boolean) => ({
    width: 64, fontSize: 12, padding: "2px 6px", ...mono,
    ...(malo ? { borderColor: "var(--destructive)" } : {}),
  });
  const hayAlgo = !!puerto.a || !!puerto.b || !!puertoEstado?.plan;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <ConfirmDialog
        open={confirmando} title="¿Quitar el puerto tubular?" confirmLabel="Quitar puerto" destructive
        onCancel={() => setConfirmando(false)} onConfirm={() => void quitar()}
      >
        Desaparecen la entrada, la boca y las medidas del puerto, y no se puede recuperar.
      </ConfirmDialog>

      <div style={{ fontSize: 11, color: "var(--muted-foreground)", textAlign: "right" }}>genérico · provisional</div>

      <div role="group" aria-label="Marcar puntos del puerto" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
        <Button variant={pickMode === "port_a" ? "secondary" : "outline"} size="sm" aria-pressed={pickMode === "port_a"}
                onClick={() => marcar("port_a")} style={{ padding: "0 4px", fontSize: 12 }}>
          Marcar entrada A
        </Button>
        <Button variant={pickMode === "port_b" ? "secondary" : "outline"} size="sm" aria-pressed={pickMode === "port_b"}
                onClick={() => marcar("port_b")} style={{ padding: "0 4px", fontSize: 12 }}>
          Marcar boca B
        </Button>
      </div>
      {instruccion && <div style={{ fontSize: 12, color: "var(--brand-deep)", lineHeight: 1.5 }}>{instruccion}</div>}

      <div style={{ ...mono, fontSize: 11.5, lineHeight: 1.6 }}>
        <div>A  {pos(puerto.a)}</div>
        <div>B  {pos(puerto.b)}</div>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, fontSize: 12 }}>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          Acople C a
          <input type="text" inputMode="decimal" aria-label="Distancia del acople (mm)" aria-invalid={invalidos.dist || undefined}
                 value={texto.dist} onChange={(e) => alAcople(e.target.value)} style={campo(invalidos.dist)} />
          mm de A
        </label>
        <Button variant="outline" size="sm" onClick={proponer} style={smallBtn}>Proponer desde el hueso</Button>
      </div>
      {puerto.origenAcople === "hueso" && puerto.distanciaAcopleMm != null && (
        <div style={{ fontSize: 11, color: "var(--muted-foreground)", lineHeight: 1.5 }}>{DESDE_HUESO_TEXTO}</div>
      )}
      {puerto.origenAcople === "hueso" && puerto.distanciaAcopleMm == null && puertoEstado?.dock_note && !calculando && (
        <div style={{ fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.5 }}>{puertoEstado.dock_note}</div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, fontSize: 12 }}>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          Ø interior
          <input type="text" inputMode="decimal" aria-label="Diámetro interior (mm)" aria-invalid={invalidos.diam || undefined}
                 value={texto.diam} onChange={(e) => alDiametro(e.target.value)} style={campo(invalidos.diam)} />
          mm
        </label>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          Pared
          <input type="text" inputMode="decimal" aria-label="Pared (mm)" aria-invalid={invalidos.pared || undefined}
                 value={texto.pared} onChange={(e) => alGrosor(e.target.value)} style={campo(invalidos.pared)} />
          mm
        </label>
        {!hayInvalido && <span style={{ ...mono, color: "var(--muted-foreground)" }}>→ Ø exterior {cifra(exterior)} mm</span>}
      </div>
      {hayInvalido && (
        <div style={{ fontSize: 12, color: "var(--destructive)", lineHeight: 1.5 }}>
          Escribe un número en los campos marcados; mientras tanto no se guarda.
        </div>
      )}
      {errorVigente && (
        <div role="alert" style={{ fontSize: 12, color: "var(--destructive)", lineHeight: 1.5 }}>{errorVigente}</div>
      )}

      {hayAB && calculando && <div style={{ ...mono, fontSize: 12, color: "var(--muted-foreground)" }}>calculando…</div>}
      {resultado && <Resultados r={resultado} />}
      {!segmentation && <div style={{ fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.5 }}>{SIN_MALLA_TEXTO}</div>}

      {rango && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, fontSize: 12 }}>
          <Button variant="outline" size="sm" disabled={!verPorElEje} style={smallBtn}
                  title="Pone el corte oblicuo perpendicular al eje del puerto"
                  onClick={() => verPorElEje?.(profundidadAcotada)}>
            Ver por el eje
          </Button>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, flex: "1 1 160px" }}>
            Profundidad
            <input type="range" aria-label="Profundidad del corte (mm)" min={rango.min} max={rango.max} step={0.5}
                   value={profundidadAcotada} disabled={!verPorElEje} onChange={(e) => alProfundidad(Number(e.target.value))}
                   style={{ flex: 1, minWidth: 60 }} />
            <span style={{ ...mono, minWidth: 56, textAlign: "right" }}>{cifra(profundidadAcotada)} mm</span>
          </label>
        </div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {/* Solo con el plan calculado: con «calculando…», un error o un campo inválido abriría la ficha del anterior. */}
        <Button variant="outline" size="sm" disabled={!resultado} style={smallBtn}
                onClick={() => { if (sessionId) window.open(api.portSheetUrl(sessionId), "_blank", "noopener"); }}>
          Ficha PDF
        </Button>
        <Button variant="outline" size="sm" disabled={!hayAlgo} onClick={() => setConfirmando(true)}
                style={{ ...smallBtn, color: "var(--destructive)" }}>
          Quitar
        </Button>
      </div>
      {fallo && <div role="alert" style={{ fontSize: 12, color: "var(--destructive)", lineHeight: 1.5 }}>{fallo}</div>}

      <div style={{ fontSize: 11, color: "var(--muted-foreground)", lineHeight: 1.5 }}>
        Distancias estimadas sobre imagen previa a la cirugía. El cerebro se desplaza al abrir. No indica que el corredor sea seguro.
      </div>
    </div>
  );
}
