/* Panel «Puerto tubular»: marca la entrada (A) y la boca (B), edita el acople y
   las medidas, guarda en el servidor y enseña lo que midió.

   Lo editado vive en el store (`puerto`), que es también lo que dibujan los
   visores; lo que el servidor devolvió, en `puertoEstado`. Solo se enseñan
   cifras que correspondan a lo que hay escrito ahora: mientras el último
   cambio no tiene respuesta se lee «calculando…», nunca la medida anterior.
   Ninguna cifra se traduce en un veredicto.

   Una sola regla decide cuándo guardar: con A y B y los campos válidos, si lo
   que hay en el store no es el plan escrito ya medido (otro plan, o ninguna
   medida porque la malla o el volumen cambiaron y el store la quitó), se
   guarda; una vez por plan y por estado del store, para no repetir un 422 ni
   entrar en bucle.

   El plan lleva también el modelo de la pieza y su giro (cuando el servidor
   tiene modelos). Cambiarlos es cambiar el plan, y la regla lo guarda; pero no
   cambian el cilindro que se mide, así que las cifras siguen a la vista
   mientras tanto: «el plan es el guardado» y «las cifras son de este cilindro»
   son dos preguntas (`planGuardadoEs` y `calculadoPara`). */

import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { PortPlanRequest, PortResultOut, PortState } from "../../api/types";
import { cifra, cifraCorta } from "../../lib/numero";
import { usePlanning } from "../../store/planning";
import {
  aNumero, calculadoPara, cilindroDe, claveDe, planGuardadoEs, puertoDesdePlan, rangoProfundidad, type PuertoLocal,
} from "../../vtk/puerto";
import { modeloElegido, piezaAMedida } from "../../vtk/puertoModelo";
import { TumorPuerto } from "./TumorPuerto";
import { textoDeMarcado } from "../../vtk/puertoModo";
import { Button } from "../Button";
import { ConfirmDialog } from "../ConfirmDialog";
import { PortRehearsal } from "./PortRehearsal";

/** Espera tras el último cambio antes de guardar: escribir «13,5» no manda «1» y «13». */
export const PUERTO_ESPERA_MS = 400;

/** Guardados mandados al plegar el panel que aún no han vuelto, por sesión y
 *  plan. Fuera del componente porque la instancia que los mandó ya no existe:
 *  la siguiente, si se despliega antes de la respuesta, la espera en vez de
 *  mandar otro igual (y StrictMode, que desmonta al montar, no manda dos). */
const enviadosAlPlegar = new Map<string, Promise<PortState>>();
const marcaDe = (sid: string, clave: string) => `${sid}|${clave}`;
/** Para las pruebas: cada una empieza sin guardados de la anterior en vuelo. */
export const olvidarEnviosAlPlegar = () => enviadosAlPlegar.clear();

export const SIN_MALLA_TEXTO =
  "Sin segmentación de vasos: el puerto se ve solo en los cortes y no se mide la distancia a los vasos";

/** Junto a una distancia propuesta (diseño 5.3): no se lee igual que una tecleada. */
export const DESDE_HUESO_TEXTO = "estimado sobre el hueso de la TC";

/** Con un modelo elegido: se mide con un cilindro del ancho mayor de su punta
 *  (el servidor lo toma del modelo, no de los campos). Antes se medía con el
 *  diámetro tecleado, y en los modelos de punta ancha la distancia a los vasos
 *  salía más holgada de lo que deja la pieza. */
export const MEDIDA_DEL_CILINDRO_TEXTO =
  "La medida usa un cilindro del ancho mayor de la punta del modelo; el modelo se ensancha hacia el cabezal y eso no se mide";
/** Un modelo cuya punta no se pudo medir: entonces sí manda el cilindro de los campos. */
export const MEDIDA_SIN_PUNTA_TEXTO =
  "La punta de este modelo no se pudo medir: la medida usa el cilindro de los campos de arriba";

/** Clasificación medida de la distancia a los vasos, no un veredicto. */
const ESTADO_TEXTO: Record<string, string> = {
  interseccion: "Intersección", contacto: "Contacto", separacion: "Separación",
};

const smallBtn = { height: 26, padding: "0 8px", fontSize: 12, fontWeight: 600 } as const;
const mono = { fontFamily: "var(--font-mono)" } as const;

type Campos = { dist: string; diam: string; pared: string };

/** Lo que hay que guardar; con origen hueso el servidor propone la distancia,
 *  así que se manda nula (una vieja fuera de rango daría un 422 espurio).
 *  El modelo y el giro van siempre: el POST sustituye el plan entero, y un
 *  guardado sin ellos devolvería la pieza al genérico. La serie es la del
 *  store, que es en la que se marcaron A y B (cambiarla vacía el puerto): si
 *  el guardado llega al servidor con la sesión ya en otra, es un 409. */
function peticion(p: PuertoLocal, serie: string | null): PortPlanRequest | null {
  if (!p.a || !p.b) return null;
  const pos = (v: [number, number, number]) => ({ x: v[0], y: v[1], z: v[2] });
  return {
    a: pos(p.a), b: pos(p.b),
    dock_distance_mm: p.origenAcople === "hueso" ? null : p.distanciaAcopleMm,
    dock_source: p.origenAcople,
    inner_diameter_mm: p.diametroInteriorMm, wall_mm: p.paredMm,
    model_id: p.modeloId, roll_deg: p.giroGrados,
    series_id: serie,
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
    pickMode, setPickMode, verPorElEje, vistaTubo, setVistaTubo, puedeVerPorElTubo, marcarCambios,
    profundidadPuerto: profundidad, setProfundidadPuerto, modelosPuerto, setModelosPuerto, series,
  } = usePlanning();
  const serie = series?.series_id ?? null;
  const hayAB = !!puerto.a && !!puerto.b;

  // «Proponer» con el origen ya en hueso no cambia nada escrito: esto despierta la regla.
  const [empuje, setEmpuje] = useState(0);
  const clave = claveDe(puerto);
  // El resultado del store se compara con el plan que el servidor devolvió con
  // él, no con nada del componente: así sobrevive al plegado del panel.
  const calculado = calculadoPara(puertoEstado, puerto);
  // Y el plan del servidor, con su modelo y su giro, ¿es el escrito? Con las
  // cifras vigentes puede no serlo aún: se acaba de cambiar de modelo o de giro.
  const guardado = planGuardadoEs(puertoEstado, puerto);
  const alDia = calculado && guardado;
  const [error, setError] = useState<{ clave: string; texto: string } | null>(null);
  const [texto, setTexto] = useState<Campos>(() => ({
    dist: alinear("", puerto.distanciaAcopleMm, false),
    diam: cifraCorta(puerto.diametroInteriorMm), pared: cifraCorta(puerto.paredMm),
  }));
  const [confirmando, setConfirmando] = useState(false);
  const [fallo, setFallo] = useState<string | null>(null);
  // La profundidad de «Ver por el eje» y de la vista por el tubo es una y vive
  // en el store, de donde también la lee la cámara: con una copia aquí, plegar y
  // abrir el panel dentro de la vista devolvía el deslizador a 0 con la cámara
  // donde estaba. Estado de la vista, no del plan (no se guarda).
  const cilindro = cilindroDe(puerto);
  const rangoCorte = cilindro ? rangoProfundidad(cilindro) : null;
  // Por el tubo solo hay tubo que mirar de A a B: ni el tramo del acople ni el
  // margen que el corte tiene pasada la boca.
  const rangoTubo = cilindro ? { min: 0, max: Math.hypot(cilindro.fin[0] - cilindro.a[0], cilindro.fin[1] - cilindro.a[1], cilindro.fin[2] - cilindro.a[2]) } : null;
  const rango = vistaTubo ? rangoTubo : rangoCorte;
  // El rango cambia con A, B, el acople y la vista: el valor se acota al leerlo.
  const acotar = (r: { min: number; max: number } | null) => (r ? Math.min(r.max, Math.max(r.min, profundidad)) : 0);
  const profundidadAcotada = acotar(rango);
  // El deslizador mueve la vista que hay. Dentro del tubo basta con escribir la
  // profundidad: la cámara la sigue. El corte no se pide desde ahí: ocupa la
  // misma celda que la escena, desmontaría el 3D y sacaría de la vista.
  const alProfundidad = (v: number) => { setProfundidadPuerto(v); if (!vistaTubo) verPorElEje?.(v); };
  const alternarTubo = () => {
    if (vistaTubo) { setVistaTubo(false); return; }
    // La cámara entra a la profundidad que hay, acotada al tubo como el deslizador.
    if (puedeVerPorElTubo) setVistaTubo(true);
  };

  const ultimo = useRef({ puerto, sessionId, puertoEstado, serie });
  ultimo.current = { puerto, sessionId, puertoEstado, serie };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Lo que el temporizador va a guardar, y en qué sesión: si el panel se pliega
  // antes de que salga, se manda ahí mismo (ver `enviarAlPlegar`).
  const enEspera = useRef<{ p: PuertoLocal; clave: string; sid: string; serie: string | null } | null>(null);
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
    const req = peticion(p, ultimo.current.serie);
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
    atender(api.savePort(sid, req, ctrl.signal), ctrl, sid, p, claveGuardada);
  };

  /** Lo que se hace con la respuesta de un guardado: el de esta instancia o el
   *  que mandó al plegarse la anterior. */
  const atender = (promesa: Promise<PortState>, ctrl: AbortController, sid: string, p: PuertoLocal, claveGuardada: string) => {
    promesa.then((res) => {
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
    enEspera.current = null;
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    intento.current = null;
  };

  /** Al plegar con un guardado a medio esperar. Tirarlo dejaba el 3D con el
   *  puerto nuevo y el servidor con el viejo —el de la ficha y la instantánea—,
   *  y salir no avisaba. Va a la sesión en la que se editó, avisa de cambios y
   *  su respuesta no se aplica: esta instancia ya no existe y el store puede ser
   *  ya de otra sesión. Al desplegar, la lectura inicial trae lo guardado. */
  const enviarAlPlegar = ({ p, clave: claveGuardada, sid, serie: serieMarcada }: { p: PuertoLocal; clave: string; sid: string; serie: string | null }) => {
    const req = peticion(p, serieMarcada);
    const marca = marcaDe(sid, claveGuardada);
    if (!req || enviadosAlPlegar.has(marca)) return;
    if (!planGuardadoEs(ultimo.current.puertoEstado, p)) marcarCambios();
    const promesa = api.savePort(sid, req);
    enviadosAlPlegar.set(marca, promesa);
    // Sin panel donde decir un fallo: si se despliega, la regla lo intenta otra vez.
    promesa.then(() => {}, () => {}).finally(() => { enviadosAlPlegar.delete(marca); });
  };

  /** Desplegar mientras vuelve el guardado que mandó la instancia anterior al
   *  plegarse: se espera ese en vez de mandar otro igual. */
  const adoptar = (promesa: Promise<PortState>, sid: string, p: PuertoLocal, claveGuardada: string) => {
    abortar.current?.abort();
    const ctrl = new AbortController();
    abortar.current = ctrl;
    haGuardado.current = true;
    atender(promesa, ctrl, sid, p, claveGuardada);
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
    if (alDia) { cancelarEspera(); return; }
    const i = intento.current;
    if (i && i.clave === clave && i.estado === puertoEstado) return;
    if (timer.current) clearTimeout(timer.current);
    abortar.current?.abort(); abortar.current = null;
    intento.current = { clave, estado: puertoEstado };
    const p = puerto;
    const yaEnviado = sessionId ? enviadosAlPlegar.get(marcaDe(sessionId, clave)) : undefined;
    if (sessionId && yaEnviado) { enEspera.current = null; timer.current = null; adoptar(yaEnviado, sessionId, p, clave); return; }
    enEspera.current = sessionId ? { p, clave, sid: sessionId, serie } : null;
    timer.current = setTimeout(() => { timer.current = null; enEspera.current = null; guardar(p, clave); }, PUERTO_ESPERA_MS);
    // `puerto` solo importa a través de `clave`; `guardar` lee lo vigente por `ultimo`.
  }, [clave, hayAB, hayInvalido, alDia, puertoEstado, empuje]); // eslint-disable-line react-hooks/exhaustive-deps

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
      const pendiente = timer.current ? enEspera.current : null;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      enEspera.current = null;
      abortar.current?.abort(); abortar.current = null;
      // Plegar (o cambiar de sesión) con un guardado a medio esperar: sale ya, a la
      // sesión en la que se editó. Lo que ya estaba en vuelo se descarta como antes.
      if (pendiente) enviarAlPlegar(pendiente);
      // Sin esto el montaje siguiente (StrictMode, o desplegar) creería ya pedido un guardado que se acaba de matar.
      intento.current = null;
      haGuardado.current = false;
    };
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Los modelos del servidor, cada vez que se abre el panel: quien deja un
  // fichero en la carpeta lo ve al desplegarlo. Van al store, de donde el visor
  // saca la malla que pinta. Sin carpeta llega una lista vacía, y si no se
  // puede pedir se queda lo que hubiera: en los dos casos, el panel de siempre.
  useEffect(() => {
    if (!sessionId) return;
    let vigente = true;
    api.portModels().then(
      (modelos) => { if (vigente) setModelosPuerto(modelos); },
      () => { /* sin catálogo: el puerto genérico */ },
    );
    return () => { vigente = false; };
  }, [sessionId, setModelosPuerto]);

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
    enEspera.current = null;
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
  // El modelo que se pinta: el del plan, si el catálogo puede servirlo.
  const modelo = modeloElegido(modelosPuerto, puerto.modeloId);
  // Con un modelo de punta medida se mide con su ancho mayor (routers/puerto.py).
  const puntaDelModelo = modelo?.tip_outer_mm?.[0] ?? null;
  // El plan nombra uno que este catálogo no tiene (o cuyo fichero ya no vale):
  // se pinta el genérico y se dice. El plan no se toca: en un servidor sin la
  // carpeta de modelos, abrir el panel no debe borrar la pieza elegida en otro.
  const modeloPerdido = modelosPuerto !== null && puerto.modeloId !== null && !modelo;
  // La pieza se fabrica a medida (Santiago, 15-12-2026): el tubo del modelo, hasta la boca.
  const alcance = modelo && cilindro
    ? piezaAMedida(rangoTubo?.max ?? Number.NaN, modelo.measured_tube_length_mm ?? modelo.tube_length_mm)
    : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <ConfirmDialog
        open={confirmando} title="¿Quitar el puerto tubular?" confirmLabel="Quitar puerto" destructive
        onCancel={() => setConfirmando(false)} onConfirm={() => void quitar()}
      >
        Desaparecen la entrada, la boca y las medidas del puerto, y no se puede recuperar.
      </ConfirmDialog>

      {/* Qué puerto se pinta: el modelo elegido o, sin uno que el catálogo sirva, el genérico. */}
      <div style={{ fontSize: 11, color: "var(--muted-foreground)", textAlign: "right" }}>{modelo ? modelo.name : "genérico · provisional"}</div>

      <TumorPuerto />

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
        {!hayInvalido && (puntaDelModelo !== null
          ? <span style={{ ...mono, color: "var(--muted-foreground)" }}>→ se mide con la punta del modelo: Ø {cifra(puntaDelModelo)} mm</span>
          : <span style={{ ...mono, color: "var(--muted-foreground)" }}>→ Ø exterior {cifra(exterior)} mm</span>)}
      </div>
      {hayInvalido && (
        <div style={{ fontSize: 12, color: "var(--destructive)", lineHeight: 1.5 }}>
          Escribe un número en los campos marcados; mientras tanto no se guarda.
        </div>
      )}

      {/* Solo si el servidor tiene modelos: sin ellos el panel es el de siempre. */}
      {modelosPuerto && modelosPuerto.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, fontSize: 12 }}>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, flex: "1 1 160px", minWidth: 0 }}>
            Modelo
            <select aria-label="Modelo del puerto" value={modelo?.id ?? ""}
                    onChange={(e) => setPuerto({ ...puerto, modeloId: e.target.value || null })}
                    style={{ flex: 1, minWidth: 0, fontSize: 12, padding: "2px 6px", fontFamily: "var(--font-sans)" }}>
              <option value="">Genérico</option>
              {modelosPuerto.map((m) => (
                <option key={m.id} value={m.id} disabled={!m.valid} title={m.valid ? undefined : m.reason}>{m.name}</option>
              ))}
            </select>
          </label>
          {/* La luz es ovalada y los conectores miran a un lado: el cilindro no tiene giro que dar. */}
          {modelo && (
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, flex: "1 1 160px" }}>
              Giro
              <input type="range" aria-label="Giro del modelo (°)" min={0} max={359} step={1}
                     value={puerto.giroGrados} onChange={(e) => setPuerto({ ...puerto, giroGrados: Number(e.target.value) })}
                     style={{ flex: 1, minWidth: 60 }} />
              <span style={{ ...mono, minWidth: 56, textAlign: "right" }}>{cifraCorta(puerto.giroGrados)}°</span>
            </label>
          )}
        </div>
      )}
      {modeloPerdido && (
        <div style={{ fontSize: 11, color: "var(--muted-foreground)", lineHeight: 1.5 }}>
          El modelo guardado («{puerto.modeloId}») no está en el catálogo de este servidor: se pinta el genérico.
        </div>
      )}
      {alcance && <div style={{ fontSize: 12, lineHeight: 1.5 }}>{alcance}</div>}
      {modelo && <div style={{ fontSize: 11, color: "var(--muted-foreground)", lineHeight: 1.5 }}>
        {puntaDelModelo !== null ? MEDIDA_DEL_CILINDRO_TEXTO : MEDIDA_SIN_PUNTA_TEXTO}
      </div>}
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
          <Button variant={vistaTubo ? "secondary" : "outline"} size="sm" disabled={!puedeVerPorElTubo && !vistaTubo} aria-pressed={vistaTubo} style={smallBtn}
                  title={puedeVerPorElTubo || vistaTubo
                    ? "Pone la cámara 3D sobre el eje del puerto, mirando de la entrada a la boca; el deslizador de profundidad la avanza"
                    : "Hace falta la escena 3D (la malla de vasos o el tumor marcado) y estar del paso 2 en adelante"}
                  onClick={alternarTubo}>
            {vistaTubo ? "Salir de la vista por el tubo" : "Vista por el tubo"}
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

      {modelo && puerto.a && puerto.b && cilindro && (
        <PortRehearsal a={puerto.a} b={puerto.b} giroGrados={puerto.giroGrados} modelo={modelo} />
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {/* Solo con el plan calculado y guardado: con «calculando…», un error, un campo inválido
            o un modelo recién elegido abriría la ficha del anterior. */}
        <Button variant="outline" size="sm" disabled={!resultado || !guardado} style={smallBtn}
                onClick={() => { if (sessionId) window.open(api.portSheetUrl(sessionId), "_blank", "noopener"); }}>
          Ficha PDF
        </Button>
        {/* La pieza a medida del plan guardado: el tubo del modelo estirado hasta la boca. */}
        {modelo && (
          <Button variant="outline" size="sm" disabled={!resultado || !guardado} style={smallBtn}
                  title="El modelo con el tubo estirado o recortado hasta la boca, en STL, para el taller"
                  onClick={() => { if (sessionId) window.open(api.piezaPuertoStlUrl(sessionId), "_blank", "noopener"); }}>
            STL de la pieza
          </Button>
        )}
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
