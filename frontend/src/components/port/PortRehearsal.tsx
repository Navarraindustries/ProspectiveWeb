/* Ensayo de colocación del puerto tubular: la pieza del modelo entra por el eje
   desde fuera de la cabeza hasta dejar la punta en la boca.

   Como el ensayo del clip (ClipRehearsal), el movimiento se escribe en la
   matriz del actor por el manejador que publica el visor, no en el estado de
   React: una matriz por fotograma por el árbol repintaría el espacio de
   trabajo sesenta veces por segundo para mover una pieza. La orientación es la
   final todo el camino; solo viaja la posición (puertoModelo).

   El ensayo es de UN puerto: se tira si cambian A, B, el modelo o el giro, al
   entrar en la vista por el tubo (ahí la pieza no se pinta) y si la pieza deja
   de estar en la escena 3D. Al tirarlo, al salir y al plegar el panel la pieza
   vuelve a su sitio: no se queda flotando fuera de la cabeza.

   Es un dibujo de la colocación prevista, no una simulación: nada aquí
   deforma tejido ni dice que el camino esté libre. No se guarda. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PortModelOut } from "../../api/types";
import { cifra } from "../../lib/numero";
import { usePlanning } from "../../store/planning";
import type { Vec3 } from "../../vtk/geometry";
import { toColumnMajor } from "../../vtk/layerMatrix";
import {
  ANTES_DE_LA_ENTRADA_MM, ID_MODELO_PUERTO, matrizDelModelo, matrizEnElEnsayo, recorridoDeColocacionMm, segundosDeColocacion,
} from "../../vtk/puertoModelo";
import { Button } from "../Button";
import { Card, SectionLabel } from "../PanelHead";
import { Slider } from "../Slider";

const esperar = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Lo que explica el botón de la simulación (solo con tumor). */
export const SIMULAR_TEXTO = "«Simular con luz azul»: la luz pasa de blanca a azul y brilla lo que capta contraste; luego entra la pieza y se mira por el tubo. Ilustrativo: no es la fluorescencia real.";

/** Como el del clip: llega frenando en vez de pararse en seco. */
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/** Como los botones del panel del puerto. */
const smallBtn = { height: 26, padding: "0 8px", fontSize: 12, fontWeight: 600 } as const;

/** Cómo se saca el vídeo: no hay otro botón, es el de la barra superior. */
const COMO_GRABAR = "Para el vídeo, «● Grabar» en la barra superior y después «Reproducir»; con «Cabeza» a la vista en Capas se ve entrar por el cráneo.";

export function PortRehearsal({ a, b, giroGrados, modelo }: {
  /** Entrada y boca del puerto: con las dos marcadas y un modelo elegido hay ensayo. */
  a: Vec3; b: Vec3;
  giroGrados: number;
  modelo: PortModelOut;
}) {
  const { clipParts, vistaTubo, setVistaTubo, puedeVerPorElTubo, sessionId, modeloPuertoEnEscena, tumor, encenderLuz } = usePlanning();
  // La simulación con luz azul (solo con tumor): la luz se enciende, el puerto
  // entra y la cámara acaba mirando por el tubo. Cada una lleva su número;
  // parar o salir lo sube y los pasos que queden de la anterior no siguen.
  const [simulando, setSimulando] = useState<null | "luz" | "colocacion">(null);
  const simulacion = useRef(0);
  const alAcabar = useRef<(() => void) | null>(null);
  // Con qué puerto se preparó el ensayo que hay; null si no hay ninguno.
  const [preparado, setPreparado] = useState<string | null>(null);
  const [cambio, setCambio] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const raf = useRef<number | null>(null);
  const startedAt = useRef(0);

  const clave = JSON.stringify([sessionId, a, b, giroGrados, modelo.id]);
  // `clipParts` se publica antes de que la malla del modelo termine de cargar y
  // no avisa después; la cuenta del almacén sí sube, y con ella se le vuelve a preguntar.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const enEscena = useMemo(() => !!clipParts?.has(ID_MODELO_PUERTO), [clipParts, modeloPuertoEnEscena]);
  // Por el tubo la pieza va a opacidad 0: se ensayaría algo que no se ve.
  const disponible = enEscena && !vistaTubo;
  // Derivado, no un estado: en el mismo render en que el puerto cambia, el
  // ensayo ya no cuenta, y la pieza no se queda un fotograma en la pose de antes.
  const ensayando = preparado === clave && disponible;

  /** Pone la pieza donde toca en el momento t (0 = fuera, 1 = en su sitio). */
  const poseAt = useCallback((t: number) => {
    if (!clipParts?.has(ID_MODELO_PUERTO)) return;
    // Por columnas, como lee vtk.js: `setMatrix` no traspone (MeshLayer.userMatrix sí).
    clipParts.setMatrix(ID_MODELO_PUERTO, toColumnMajor(matrizEnElEnsayo(a, b, giroGrados, easeOut(t))));
    // El recorte de la cámara, con ella: empieza fuera de todo lo que había en escena.
    clipParts.render(true);
  }, [clipParts, a, b, giroGrados]);
  const poseRef = useRef(poseAt);
  poseRef.current = poseAt;

  // La pieza en su sitio, con el puerto y la escena de AHORA: quien la repone
  // (salir, tirar el ensayo, plegar el panel) corre después de que cambien.
  const reponer = useRef(() => {});
  reponer.current = () => {
    if (!clipParts?.has(ID_MODELO_PUERTO)) return;
    clipParts.setMatrix(ID_MODELO_PUERTO, toColumnMajor(matrizDelModelo(a, b, giroGrados)));
    clipParts.render(true);
  };

  const stop = useCallback(() => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
    alAcabar.current = null;
    setPlaying(false);
  }, []);
  const cortarSimulacion = useCallback(() => { simulacion.current += 1; setSimulando(null); }, []);

  const play = (fromT: number) => {
    stop();
    setPlaying(true);
    const totalMs = segundosDeColocacion(recorridoDeColocacionMm(a, b)) * 1000;
    startedAt.current = performance.now() - fromT * totalMs;
    const tick = () => {
      const t = Math.min(1, (performance.now() - startedAt.current) / totalMs);
      poseRef.current(t);
      setProgress(t);
      if (t < 1) raf.current = requestAnimationFrame(tick);
      else {
        raf.current = null; setPlaying(false);
        const fin = alAcabar.current; alAcabar.current = null; fin?.();
      }
    };
    raf.current = requestAnimationFrame(tick);
  };

  // Mientras hay ensayo la pieza está donde él diga, empezando por fuera; al
  // acabarse por lo que sea (salir, tirarlo, plegar el panel) vuelve a su sitio.
  useEffect(() => {
    if (!ensayando) return;
    poseRef.current(0);
    return () => reponer.current();
  }, [ensayando]);

  // Tirar de verdad el ensayo que ya no vale: si no, volver al giro de antes lo resucitaría.
  useEffect(() => {
    if (preparado === null || ensayando) return;
    stop();
    setPreparado(null);
    setProgress(0);
    // Solo se explica cuando lo que cambió es el puerto; entrar en la vista por
    // el tubo o quedarse sin escena ya se ve.
    setCambio(preparado !== clave);
  }, [preparado, ensayando, clave, stop]);

  // Plegar el panel o quitar el modelo no deja un bucle de animación vivo.
  useEffect(() => () => {
    simulacion.current += 1;
    if (raf.current !== null) cancelAnimationFrame(raf.current);
  }, []);

  /** La luz pasa a azul con la pieza fuera, entra la pieza y se mira por el tubo. */
  const simular = async () => {
    const mia = ++simulacion.current;
    const sigue = () => simulacion.current === mia;
    stop();
    setCambio(false); setProgress(0); setPreparado(clave);
    setSimulando("luz");
    await encenderLuz(false);
    await esperar(400);
    if (!sigue()) return;
    await encenderLuz(true);
    await esperar(500);
    if (!sigue()) return;
    setSimulando("colocacion");
    await new Promise<void>((resolver) => { play(0); alAcabar.current = resolver; });
    if (!sigue()) return;
    await esperar(700);
    if (!sigue()) return;
    setSimulando(null);
    if (puedeVerPorElTubo) setVistaTubo(true);
  };

  if (!ensayando) {
    const empezar = () => { setCambio(false); setProgress(0); setPreparado(clave); };
    return (
      <div>
        <SectionLabel>Ensayo de colocación</SectionLabel>
        <div style={{ fontSize: 12, color: "var(--muted-foreground)", margin: "4px 0 8px", lineHeight: 1.5 }}>
          Muestra cómo entra {modelo.name} por el eje, desde fuera de la cabeza hasta dejar la punta en la boca. {COMO_GRABAR}
        </div>
        {cambio && (
          <div role="status" style={{ fontSize: 12, color: "var(--warning)", margin: "0 0 8px", lineHeight: 1.5 }}>
            El puerto cambió: el ensayo que había era el de antes. Prepáralo otra vez.
          </div>
        )}
        {tumor && (
          <div style={{ fontSize: 12, color: "var(--muted-foreground)", margin: "0 0 8px", lineHeight: 1.5 }}>
            {SIMULAR_TEXTO}
          </div>
        )}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        <Button variant="outline" size="sm" disabled={!disponible} style={smallBtn} onClick={empezar}
                title={disponible ? "La pieza recorre el eje del puerto hasta su sitio; no cambia el plan"
                  : vistaTubo ? "Dentro de la vista por el tubo la pieza no se pinta: sal de ella para ensayar"
                  : "Hace falta la pieza en la escena 3D: la malla de vasos o el tumor a la vista, y el modelo ya cargado"}>
          Ensayar colocación
        </Button>
        {tumor && (
          <Button variant="outline" size="sm" disabled={!disponible} style={smallBtn} onClick={() => void simular()}
                  title="La luz pasa de blanca a azul, la pieza entra por el eje y la cámara acaba mirando por el tubo">
            Simular con luz azul
          </Button>
        )}
        </div>
      </div>
    );
  }

  const total = recorridoDeColocacionMm(a, b);
  const falta = (1 - easeOut(progress)) * total;
  const dentro = total - ANTES_DE_LA_ENTRADA_MM;
  const fase = simulando === "luz" ? "Encendiendo la luz azul: el tejido se apaga y brilla lo que capta"
    : progress >= 1 ? "En su sitio: la punta en la boca (B)"
    : falta > dentro ? `Llegando a la entrada · la punta a ${cifra(falta - dentro)} mm de A`
    : `Entrando por el eje · la punta a ${cifra(falta)} mm de la boca`;
  const ir = (t: number) => { stop(); setProgress(t); poseAt(t); };

  return (
    <div>
      <SectionLabel>Ensayo de colocación</SectionLabel>
      <Card style={{ marginTop: 6 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: "var(--foreground)" }}>{modelo.name}</div>
        <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 4, lineHeight: 1.5 }}>{fase}</div>

        <div style={{ marginTop: 10 }}>
          <Slider label="Momento de la maniobra" min={0} max={100} step={1}
                  value={Math.round(progress * 100)} unit=" %" onChange={(pct) => ir(pct / 100)} />
        </div>

        <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
          <Button size="sm" onClick={() => { cortarSimulacion(); if (playing) stop(); else play(progress >= 1 ? 0 : progress); }}>
            {playing ? "Pausar" : progress >= 1 ? "Repetir" : "Reproducir"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => { cortarSimulacion(); ir(0); }}>Al inicio</Button>
          <Button size="sm" variant="ghost" onClick={() => { cortarSimulacion(); stop(); setPreparado(null); setProgress(0); }}>
            Salir del ensayo
          </Button>
        </div>

        <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 10, lineHeight: 1.5 }}>
          {COMO_GRABAR} Es un dibujo de la colocación prevista, no una simulación: no dice que el camino esté libre.
        </div>
      </Card>
    </div>
  );
}
