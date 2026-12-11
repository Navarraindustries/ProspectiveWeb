/* Control de las arterias (backend services/control_arterias.py): se marcan las
   que llegan al aneurisma y las ramas que salen, en el orden en que se
   cerrarían con un clip temporal si sangrara, y se cierran una a una para ver
   en el 3D qué deja de recibir sangre.

   A mano y no en automático: en una angio-TC las venas y el hueso salen pegados
   a las arterias, y el programa no sabe por dónde entra la sangre. */
import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { ArteriaControl, ControlArteriasResult } from "../../api/types";
import { cifra } from "../../lib/numero";
import { usePlanning } from "../../store/planning";
import { calcularFlujo, coloresDeControl, nombreDeArteria } from "../../vtk/flujoArterias";
import { Button } from "../Button";
import { Card, ErrorNote, SectionLabel } from "../PanelHead";
import { Slider } from "../Slider";

/** Entre un cierre y el siguiente al ver la secuencia: lo que tarda en apagarse y un respiro. */
const PASO_SECUENCIA_MS = 2600, ARRANQUE_MS = 1200;
const GUARDAR_MS = 450;

const letra = { fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.5 } as const;
const enFrase = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} y ${xs[xs.length - 1]}`);

/** Las que llegan, delante de las ramas: el orden de partida. */
export function enOrden(arterias: readonly ArteriaControl[], nueva: ArteriaControl): ArteriaControl[] {
  const k = nueva.papel === "rama" ? -1 : arterias.findIndex((a) => a.papel === "rama");
  return k < 0 ? [...arterias, nueva] : [...arterias.slice(0, k), nueva, ...arterias.slice(k)];
}

/** Lo que pasa con lo cerrado ahora, en una frase. */
export function resultadoDelCierre(arterias: readonly ArteriaControl[], cerradas: readonly string[], retorno: boolean) {
  const f = calcularFlujo(arterias, new Set(cerradas), retorno);
  const sin = f.sinRiego.map((id) => { const i = arterias.findIndex((a) => a.id === id); return nombreDeArteria(arterias[i], i + 1); });
  const queda = sin.length === 1 ? "queda" : "quedan";
  // Contando con el retorno, a una rama cortada le sigue llegando sangre por el otro extremo.
  const ramas = !sin.length ? "" : retorno ? ` Se ${queda} sin sangre directa: ${enFrase(sin)}.`
    : ` ${f.saco === "nada" ? "También se" : "Se"} ${queda} sin sangre: ${enFrase(sin)}.`;
  const texto = f.saco === "nada" ? "El aneurisma se queda sin sangre."
    : f.saco === "retorno" ? "La sangre vuelve por las ramas y sigue llegando al aneurisma."
    : "El aneurisma recibe sangre.";
  return { saco: f.saco, texto: texto + ramas };
}

export function ControlArterias() {
  const { sessionId, segmentation, pickMode, setPickMode, control, setControl, marcarCambios } = usePlanning();
  const { arterias, cerradas, retorno, activo, clic } = control;
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cuelloMedido, setCuelloMedido] = useState(true);
  const [secuencia, setSecuencia] = useState(false);
  const [ajustando, setAjustando] = useState<string | null>(null);
  const turno = useRef(0);
  const espera = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hayMalla = !!segmentation?.mesh_url;

  const recibir = (r: ControlArteriasResult) => {
    setCuelloMedido(r.cuello_medido);
    setControl((c) => ({ ...c, arterias: r.arterias, cerradas: c.cerradas.filter((id) => r.arterias.some((a) => a.id === id)) }));
  };

  // Lo guardado con la sesión.
  useEffect(() => {
    if (!sessionId || !hayMalla || arterias.length) return;
    let vivo = true;
    api.leerControlArterias(sessionId)
      .then((r) => { if (vivo && r?.arterias.length) recibir(r); })
      .catch(() => { /* sin nada guardado se empieza de cero */ });
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, hayMalla]);

  // Al salir de la pestaña, el 3D vuelve a lo suyo.
  useEffect(() => () => {
    if (espera.current) clearTimeout(espera.current);
    setControl((c) => ({ ...c, activo: false, cerradas: [], clic: null }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const guardar = async (nuevas: ArteriaControl[]): Promise<boolean> => {
    if (!sessionId) return false;
    const mio = ++turno.current;
    setOcupado(true);
    setError(null);
    try {
      const r = await api.guardarControlArterias(sessionId, {
        arterias: nuevas.map((a) => ({ id: a.id, papel: a.papel, nombre: a.nombre, clic: a.clic, cierre_mm: a.puntos.length ? a.cierre_mm : null })),
      });
      if (mio === turno.current) recibir(r);
      marcarCambios();
      return true;
    } catch (err) {
      if (mio === turno.current) setError(err instanceof Error ? err.message : "No se pudo trazar la arteria. Vuelve a intentarlo.");
      return false;
    } finally {
      if (mio === turno.current) setOcupado(false);
    }
  };

  /** Cambia la lista ya y la guarda cuando se deja de tocar. */
  const cambiar = (nuevas: ArteriaControl[]) => {
    setControl((c) => ({ ...c, arterias: nuevas, cerradas: c.cerradas.filter((id) => nuevas.some((a) => a.id === id)) }));
    if (espera.current) clearTimeout(espera.current);
    espera.current = setTimeout(() => void guardar(nuevas), GUARDAR_MS);
  };
  const cambiarUna = (id: string, que: Partial<ArteriaControl>) => cambiar(arterias.map((a) => (a.id === id ? { ...a, ...que } : a)));

  // Un clic en el 3D: otra arteria.
  useEffect(() => {
    if (!clic) return;
    setControl((c) => ({ ...c, clic: null, activo: true }));
    if (espera.current) clearTimeout(espera.current);
    const nueva: ArteriaControl = {
      id: `a${Date.now().toString(36)}`, papel: clic.papel, nombre: "", clic: { x: clic.p[0], y: clic.p[1], z: clic.p[2] },
      puntos: [], radios: [], largo_mm: 0, cierre_mm: 0, diametro_mm: 0, une_a: null, une_mm: 0, avisos: [],
    };
    void guardar(enOrden(arterias, nueva));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clic]);

  const alternar = (id: string) => {
    setSecuencia(false);
    setControl((c) => ({ ...c, activo: true, cerradas: c.cerradas.includes(id) ? c.cerradas.filter((x) => x !== id) : [...c.cerradas, id] }));
  };

  // La secuencia: se parte de todo abierto y se cierra una a una, hasta que el aneurisma se apaga.
  useEffect(() => {
    if (!secuencia) return;
    const apagado = calcularFlujo(arterias, new Set(cerradas), retorno).saco === "nada";
    const siguiente = apagado ? undefined : arterias.find((a) => !cerradas.includes(a.id));
    if (!siguiente) { setSecuencia(false); return; }
    const t = setTimeout(() => setControl((c) => ({ ...c, cerradas: [...c.cerradas, siguiente.id] })), cerradas.length ? PASO_SECUENCIA_MS : ARRANQUE_MS);
    return () => clearTimeout(t);
  }, [secuencia, arterias, cerradas, retorno, setControl]);

  const mover = (i: number, d: -1 | 1) => {
    const n = [...arterias];
    [n[i], n[i + d]] = [n[i + d], n[i]];
    cambiar(n);
  };

  const colores = coloresDeControl(arterias);
  const hayEntrada = arterias.some((a) => a.papel === "entrada");
  const res = resultadoDelCierre(arterias, cerradas, retorno);
  const marcando = pickMode === "ctl_entrada" || pickMode === "ctl_rama";

  // Cancelar el primer marcado, o que falle, devuelve el 3D a los dispositivos.
  useEffect(() => {
    if (activo && !marcando && !ocupado && !clic && !arterias.length) setControl((c) => ({ ...c, activo: false }));
  }, [activo, marcando, ocupado, clic, arterias.length, setControl]);

  const boton = (modo: "ctl_entrada" | "ctl_rama", texto: string, titulo: string) => (
    <Button variant={pickMode === modo ? "default" : "outline"} size="sm" style={{ flex: 1 }} disabled={!hayMalla || ocupado} title={titulo}
            onClick={() => {
              setSecuencia(false);
              setControl((c) => ({ ...c, activo: true }));
              setPickMode(pickMode === modo ? null : modo);
            }}>
      {pickMode === modo ? "Haz clic…" : texto}
    </Button>
  );

  return (
    <Card style={{ marginBottom: 16, padding: "14px 16px" }}>
      <SectionLabel>Control de las arterias</SectionLabel>
      <div style={{ ...letra, margin: "6px 0 10px" }}>
        {!arterias.length && "¿Qué arterias cerrarías si el aneurisma sangra? "}
        Marca las que le traen la sangre (entrada) y las ramas que salen de él.
      </div>
      <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
        {boton("ctl_entrada", "+ Entrada", "Marcar una arteria que lleva sangre al aneurisma")}
        {boton("ctl_rama", "+ Rama", "Marcar una rama que sale del aneurisma")}
      </div>
      {marcando && (
        <div style={{ ...letra, marginBottom: 10 }}>
          Arrastra para girar hasta verla y haz clic en ella, a 1 o 2 cm del aneurisma: se colorea desde ahí hasta el cuello.
        </div>
      )}
      {ocupado && <div role="status" style={{ ...letra, marginBottom: 8 }}>Trazando…</div>}
      <ErrorNote>{error}</ErrorNote>

      {arterias.length > 0 && !hayEntrada && <div style={{ ...letra, color: "var(--warning)" }}>Falta marcar la arteria de entrada.</div>}
      {hayEntrada && (
        <>
          <div style={{ display: "flex", gap: 8 }}>
            <Button size="sm" style={{ flex: 1 }} disabled={ocupado}
                    onClick={() => {
                      if (secuencia) { setSecuencia(false); return; }
                      setPickMode(null);
                      setControl((c) => ({ ...c, activo: true, cerradas: [] }));
                      setSecuencia(true);
                    }}>
              {secuencia ? "Parar" : "Ver la secuencia"}
            </Button>
            <Button size="sm" variant="outline" disabled={!cerradas.length}
                    onClick={() => { setSecuencia(false); setControl((c) => ({ ...c, cerradas: [] })); }}>
              Abrir todas
            </Button>
          </div>
          <div role="status" data-testid="control-resultado"
               style={{ marginTop: 10, padding: "8px 10px", borderRadius: "var(--radius-md)", fontSize: 13, lineHeight: 1.45, color: "var(--foreground)",
                        background: "var(--glass-hover)", borderLeft: `3px solid var(${res.saco === "nada" ? "--success" : "--warning"})` }}>
            {res.texto}
          </div>
        </>
      )}

      {arterias.map((a, i) => {
        const cerrada = cerradas.includes(a.id), color = colores.get(a.id)!, nombre = nombreDeArteria(a, i + 1);
        const madre = arterias.findIndex((x) => x.id === a.une_a);
        return (
          <div key={a.id} data-testid="control-arteria"
               style={{ padding: "8px 10px", marginTop: 6, borderRadius: "var(--radius-md)", background: "var(--glass-hover)", borderLeft: `3px solid ${color}` }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span aria-hidden style={{ fontFamily: "var(--font-mono)", fontWeight: 700, color, fontSize: 14 }}>{i + 1}</span>
              <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: "var(--foreground)", overflow: "hidden", textOverflow: "ellipsis" }}>
                {a.nombre || (a.papel === "entrada" ? "Entrada" : "Rama")}
                <span style={{ color: "var(--muted-foreground)", fontSize: 12 }}> · Ø {cifra(a.diametro_mm, 1)} mm</span>
              </span>
              <Button size="sm" variant={cerrada ? "default" : "outline"} aria-label={`${cerrada ? "Abrir" : "Cerrar"} ${nombre}`}
                      disabled={!a.puntos.length} onClick={() => alternar(a.id)}>
                {cerrada ? "Abrir" : "Cerrar"}
              </Button>
              <Button size="sm" variant="ghost" aria-label={`Ajustar ${nombre}`} aria-expanded={ajustando === a.id} style={{ padding: "0 8px" }}
                      onClick={() => setAjustando(ajustando === a.id ? null : a.id)}>
                {ajustando === a.id ? "▴" : "▾"}
              </Button>
            </div>
            {a.avisos.map((t) => <div key={t} style={{ fontSize: 12, lineHeight: 1.45, color: "var(--warning)", marginTop: 4 }}>{t}</div>)}
            {ajustando === a.id && (
              <div style={{ marginTop: 8 }}>
                {madre >= 0 && <div style={{ ...letra, marginBottom: 6 }}>Nace de {nombreDeArteria(arterias[madre], madre + 1)}.</div>}
                <input aria-label={`Nombre de la arteria ${i + 1}`} value={a.nombre} maxLength={40} placeholder="Nombre (M1, A2…)"
                       onChange={(e) => cambiarUna(a.id, { nombre: e.target.value })}
                       style={{ width: "100%", background: "transparent", border: 0, borderBottom: "1px dashed var(--border)", color: "var(--foreground)", fontSize: 13, padding: "2px 0", marginBottom: 8 }} />
                {a.largo_mm > 2 && (
                  <Slider label={madre >= 0 ? "Clip, desde donde nace" : "Clip, desde el cuello"} unit=" mm" min={1} max={Math.max(1.5, Math.floor((a.largo_mm - 1) * 2) / 2)} step={0.5}
                          value={a.cierre_mm} onChange={(v) => cambiarUna(a.id, { cierre_mm: v })} />
                )}
                <div style={{ display: "flex", gap: 4, marginTop: 4 }}>
                  <Button size="sm" variant="ghost" disabled={i === 0} aria-label={`Subir ${nombre}`} onClick={() => mover(i, -1)}>↑</Button>
                  <Button size="sm" variant="ghost" disabled={i === arterias.length - 1} aria-label={`Bajar ${nombre}`} onClick={() => mover(i, 1)}>↓</Button>
                  <span style={{ flex: 1 }} />
                  <Button size="sm" variant="ghost" aria-label={`Quitar ${nombre}`} onClick={() => cambiar(arterias.filter((x) => x.id !== a.id))}>Quitar</Button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {arterias.length > 0 && (
        <>
          <label style={{ display: "flex", gap: 8, alignItems: "flex-start", ...letra, marginTop: 10, cursor: "pointer" }}>
            <input type="checkbox" checked={retorno} onChange={(e) => setControl((c) => ({ ...c, retorno: e.target.checked }))} style={{ marginTop: 2 }} />
            Contar con que la sangre puede volver por las ramas
          </label>
          <Button size="sm" variant="ghost" style={{ width: "100%", marginTop: 6 }}
                  onClick={() => { setSecuencia(false); setControl((c) => ({ ...c, activo: !c.activo, cerradas: c.activo ? [] : c.cerradas })); }}>
            {activo ? "Volver a ver los dispositivos" : "Ver las arterias en el 3D"}
          </Button>
          <div style={{ ...letra, marginTop: 8 }}>
            {!cuelloMedido && "Sin cuello medido, las arterias se trazan hasta el centro del candidato. "}
            Solo cuenta los vasos marcados: no ve perforantes ni colaterales, y no dice cuánto tiempo se puede tener
            cerrada una arteria.
          </div>
        </>
      )}
    </Card>
  );
}
