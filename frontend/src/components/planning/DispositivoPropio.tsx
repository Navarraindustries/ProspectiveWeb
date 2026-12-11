/* Dispositivos endovasculares propios (backend services/dispositivos_propios.py):
   la malla real del dispositivo, a su tamaño, doblada sobre la línea central con
   su zona densa frente al cuello. Sus ficheros no están en git: sin ellos en el
   servidor, esta tarjeta no aparece. */
import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { DispositivoPropio, DispositivoPropioColocado } from "../../api/types";
import { cifra } from "../../lib/numero";
import { usePlanning } from "../../store/planning";
import { Button } from "../Button";
import { Card, ErrorNote, SectionLabel } from "../PanelHead";
import { Slider } from "../Slider";

const letra = { fontSize: 12, color: "var(--muted-foreground)", lineHeight: 1.5 } as const;
const ESPERA_MS = 350;

export function DispositivoPropioCard() {
  const { sessionId, centerlineMesh, propio, setPropio, marcarCambios } = usePlanning();
  const [catalogo, setCatalogo] = useState<DispositivoPropio[]>([]);
  const [colocado, setColocado] = useState<DispositivoPropioColocado | null>(null);
  const [desplazamiento, setDesplazamiento] = useState(0);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const espera = useRef<ReturnType<typeof setTimeout> | null>(null);
  const turno = useRef(0);

  useEffect(() => {
    let vivo = true;
    api.dispositivosPropios().then((c) => { if (vivo) setCatalogo(c); }).catch(() => { /* sin catálogo no hay tarjeta */ });
    return () => { vivo = false; };
  }, []);

  // Lo colocado en esta sesión.
  useEffect(() => {
    if (!sessionId) return;
    let vivo = true;
    api.leerDispositivoPropio(sessionId).then((r) => {
      if (!vivo || !r) return;
      setColocado(r);
      setDesplazamiento(r.desplazamiento_mm);
      setPropio({ url: r.url });
    }).catch(() => { /* nada colocado */ });
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);
  useEffect(() => () => { if (espera.current) clearTimeout(espera.current); }, []);

  const d = catalogo[0];
  if (!d) return null;

  const colocar = async (mm: number) => {
    if (!sessionId) return;
    const mio = ++turno.current;
    setOcupado(true);
    setError(null);
    try {
      const r = await api.colocarDispositivoPropio(sessionId, { id: d.id, desplazamiento_mm: mm });
      if (mio !== turno.current) return;
      setColocado(r);
      setPropio({ url: r.url });
      marcarCambios();
    } catch (err) {
      if (mio === turno.current) setError(err instanceof Error ? err.message : "No se pudo colocar el dispositivo.");
    } finally {
      if (mio === turno.current) setOcupado(false);
    }
  };

  const mover = (mm: number) => {
    setDesplazamiento(mm);
    if (espera.current) clearTimeout(espera.current);
    espera.current = setTimeout(() => void colocar(mm), ESPERA_MS);
  };

  const quitar = async () => {
    if (!sessionId) return;
    turno.current++;
    try {
      await api.quitarDispositivoPropio(sessionId);
      setColocado(null);
      setPropio(null);
      setDesplazamiento(0);
      marcarCambios();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo quitar el dispositivo.");
    }
  };

  const densa = d.tramos.find((t) => t.desde_mm === d.zona_densa_mm[0]);
  return (
    <Card style={{ marginBottom: 14 }}>
      <SectionLabel>Dispositivo propio · {d.nombre}</SectionLabel>
      <div style={{ ...letra, margin: "4px 0 10px" }}>
        Ø {cifra(d.diametro_mm, 1)} × {cifra(d.largo_mm, 0)} mm, {d.hilos} hilos de {cifra(d.hilo_mm, 2)} mm. Zona densa
        de {cifra(d.zona_densa_mm[1] - d.zona_densa_mm[0], 0)} mm{densa && <> (cubre el {cifra(densa.cobertura_pct, 0)} % de la pared)</>}: se
        coloca frente al cuello, siguiendo la línea central.
      </div>
      {!centerlineMesh && <div style={{ ...letra, marginBottom: 8 }}>Primero la línea central: usa los tres clics de arriba.</div>}
      <ErrorNote>{error}</ErrorNote>

      {colocado && (
        <>
          <div role="status" style={{ fontSize: 13, lineHeight: 1.5, color: "var(--foreground)", margin: "6px 0" }}>
            Arteria bajo el dispositivo: Ø {cifra(colocado.diametro_proximal_mm, 1)} mm antes del cuello,
            {" "}{cifra(colocado.diametro_denso_mm, 1)} frente a él y {cifra(colocado.diametro_distal_mm, 1)} después.
          </div>
          {colocado.avisos.map((t) => <div key={t} style={{ fontSize: 12, lineHeight: 1.45, color: "var(--warning)", marginBottom: 6 }}>{t}</div>)}
          <Slider label="Mover la zona densa" unit=" mm" min={-10} max={10} step={0.5} value={desplazamiento} onChange={mover} />
        </>
      )}

      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <Button style={{ flex: 1 }} disabled={!centerlineMesh || ocupado} onClick={() => void colocar(desplazamiento)}>
          {ocupado ? "Colocando…" : colocado ? "Volver a colocar" : "Colocar frente al cuello"}
        </Button>
        {colocado && <Button variant="outline" onClick={() => void quitar()} disabled={ocupado || !propio}>Quitar</Button>}
      </div>
      <div style={{ ...letra, marginTop: 8 }}>
        Se dibuja a su tamaño, sin comprimir. No entra en el plan ni en el informe.
      </div>
    </Card>
  );
}
