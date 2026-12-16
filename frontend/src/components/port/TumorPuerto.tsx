// frontend/src/components/port/TumorPuerto.tsx
/* El tumor marcado y el puerto a medida de un glioma.

   Se sube el DICOM SEG del tumor (el servidor lo lleva a la serie cargada y saca
   la parte que capta contraste) y «Ajustar al tumor» aplica la regla de
   services/puerto_a_medida.py: la boca apoyada en la superficie del tumor sobre
   el eje desde A, la sección más pequeña que abarque su ancho visto desde el
   tubo y el giro del óvalo a lo largo de él. La propuesta se escribe en el plan
   como cualquier cambio del panel, que la guarda y la mide. */
import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { PortTailorOut } from "../../api/types";
import { cifra, cifraCorta } from "../../lib/numero";
import { usePlanning } from "../../store/planning";
import { Button } from "../Button";

const smallBtn = { height: 26, padding: "0 8px", fontSize: 12, fontWeight: 600 } as const;
const nota = { fontSize: 11.5, color: "var(--muted-foreground)", lineHeight: 1.5 } as const;

/** Lo que dice el panel tras ajustar: dónde queda la boca y por qué esa sección. */
export function resumenDelAjuste(p: PortTailorOut): string {
  const [w0, w1] = p.tumor_width_mm;
  const visto = `visto desde el tubo, el tumor mide ${cifra(w0)} × ${cifra(w1)} mm`;
  const seccion = p.section_mm
    ? `sección ${cifraCorta(p.section_mm[0])} × ${cifraCorta(p.section_mm[1])} mm${p.covers ? ", que lo abarca" : ""}`
    : "sin sección: no hay modelos en el servidor";
  return `Boca sobre el tumor a ${cifra(p.depth_mm)} mm de A; ${visto}; ${seccion}.`;
}

export function TumorPuerto() {
  const { sessionId, tumor, setTumor, puerto, setPuerto, marcarCambios } = usePlanning();
  const fichero = useRef<HTMLInputElement>(null);
  const ficheroCerebro = useRef<HTMLInputElement>(null);
  const [subiendoCerebro, setSubiendoCerebro] = useState(false);
  const [subiendo, setSubiendo] = useState(false);
  const [ajustando, setAjustando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ajuste, setAjuste] = useState<PortTailorOut | null>(null);

  // Al abrir una sesión, el tumor que ya tuviera.
  useEffect(() => {
    if (!sessionId || tumor) return;
    let vivo = true;
    api.leerTumor(sessionId).then((t) => { if (vivo && t) setTumor(t); }).catch(() => { /* sin tumor */ });
    return () => { vivo = false; };
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  const subir = async (f: File | undefined) => {
    if (!f || !sessionId) return;
    setSubiendo(true); setError(null); setAjuste(null);
    try {
      setTumor(await api.subirTumor(sessionId, f));
      marcarCambios();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo cargar el tumor.");
    } finally {
      setSubiendo(false);
      if (fichero.current) fichero.current.value = "";
    }
  };

  const subirCerebro = async (f: File | undefined) => {
    if (!f || !sessionId) return;
    setSubiendoCerebro(true); setError(null);
    try {
      setTumor(await api.subirCerebro(sessionId, f));
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo cargar el cerebro.");
    } finally {
      setSubiendoCerebro(false);
      if (ficheroCerebro.current) ficheroCerebro.current.value = "";
    }
  };

  const quitarCerebro = async () => {
    if (!sessionId || !tumor) return;
    try { await api.quitarCerebro(sessionId); } catch { /* ya no estaba */ }
    setTumor({ ...tumor, brain_mesh_url: null });
  };

  const quitar = async () => {
    if (!sessionId) return;
    try { await api.quitarTumor(sessionId); } catch { /* ya no estaba */ }
    setTumor(null); setAjuste(null); marcarCambios();
  };

  const ajustar = async () => {
    if (!sessionId || !puerto.a) return;
    setAjustando(true); setError(null);
    try {
      const [x, y, z] = puerto.a;
      const b = puerto.b ? { x: puerto.b[0], y: puerto.b[1], z: puerto.b[2] } : null;
      const p = await api.ajustarPuertoAlTumor(sessionId, { a: { x, y, z }, b });
      setAjuste(p);
      setPuerto({ ...puerto, b: [p.b.x, p.b.y, p.b.z], modeloId: p.model_id ?? puerto.modeloId, giroGrados: p.roll_deg });
      marcarCambios();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo ajustar el puerto al tumor.");
    } finally {
      setAjustando(false);
    }
  };

  return (
    <div role="group" aria-label="Tumor marcado" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <input ref={fichero} type="file" accept=".dcm,application/dicom" aria-label="Fichero DICOM SEG del tumor"
             style={{ display: "none" }} onChange={(e) => void subir(e.target.files?.[0])} />
      <input ref={ficheroCerebro} type="file" accept=".dcm,application/dicom" aria-label="Fichero DICOM SEG del cerebro"
             style={{ display: "none" }} onChange={(e) => void subirCerebro(e.target.files?.[0])} />
      {!tumor ? (
        <Button variant="outline" size="sm" disabled={subiendo || !sessionId} style={smallBtn}
                title="El DICOM SEG con el tumor marcado sobre la serie cargada"
                onClick={() => fichero.current?.click()}>
          {subiendo ? "Cargando el tumor…" : "Cargar tumor marcado (DICOM SEG)"}
        </Button>
      ) : (
        <>
          <div style={{ fontSize: 12, lineHeight: 1.5 }}>
            <b>Tumor marcado</b> · {cifra(tumor.volume_cc)} cc · capta contraste {cifra(tumor.enhancing_cc)} cc
          </div>
          {tumor.warnings.map((w) => <div key={w} style={nota}>{w}</div>)}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <Button variant="outline" size="sm" disabled={!puerto.a || ajustando} style={smallBtn}
                    title={puerto.a ? "Boca sobre la superficie del tumor, la sección más pequeña que lo abarque y el giro del óvalo"
                                    : "Marca antes la entrada A"}
                    onClick={() => void ajustar()}>
              {ajustando ? "Ajustando…" : "Ajustar al tumor"}
            </Button>
            <Button variant="outline" size="sm" style={smallBtn} onClick={() => void quitar()}>Quitar tumor</Button>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            {tumor.brain_mesh_url ? (
              <>
                <span style={nota}>Cerebro a la vista, translúcido</span>
                <Button variant="outline" size="sm" style={smallBtn} onClick={() => void quitarCerebro()}>Quitar cerebro</Button>
              </>
            ) : (
              <Button variant="outline" size="sm" disabled={subiendoCerebro} style={smallBtn}
                      title="El DICOM SEG con el cerebro marcado: se pinta translúcido alrededor del tumor"
                      onClick={() => ficheroCerebro.current?.click()}>
                {subiendoCerebro ? "Cargando el cerebro…" : "Cargar cerebro (DICOM SEG)"}
              </Button>
            )}
          </div>
          {ajuste && (
            <>
              <div role="status" style={{ fontSize: 12, lineHeight: 1.5 }}>{resumenDelAjuste(ajuste)}</div>
              {ajuste.warnings.map((w) => <div key={w} style={{ ...nota, color: "var(--hud-amber, var(--muted-foreground))" }}>{w}</div>)}
            </>
          )}
        </>
      )}
      {error && <div role="alert" style={{ fontSize: 12, color: "var(--destructive)", lineHeight: 1.5 }}>{error}</div>}
    </div>
  );
}
