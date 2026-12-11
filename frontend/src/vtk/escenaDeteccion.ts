/* «Ver la detección», lo que se pinta: una franja de luz que recorre el árbol
   entre dos mitades (la recorrida, con su aspecto; la otra, a oscuras), las zonas
   de los sitios con su color y su opacidad, sus rótulos y sus ondas.

   MeshView abre la película sobre la escena montada y la cierra; aquí no se sabe
   de tiempos ni de React: cada `pintar` deja la escena como dice el fotograma. */
import vtkPlane from "@kitware/vtk.js/Common/DataModel/Plane";
import vtkActor from "@kitware/vtk.js/Rendering/Core/Actor";
import vtkMapper from "@kitware/vtk.js/Rendering/Core/Mapper";
import type { Vec3 } from "./geometry";
import { tramoBarrido } from "./meshSweep";
import type { CameraState } from "./MeshView";
import { ARBOL_A_OSCURAS, type Fotograma, type Rgb, type SitioDeteccion, type Tramo } from "./secuenciaDeteccion";

/** La luz de la franja: blanca azulada, que no se confunde con ningún sitio. */
const FRANJA_RGB: Rgb = [0.55, 0.78, 1];

/** Lo que MeshView presta para la película. */
export interface EscenaDeteccion {
  /** La escena ya cargó, con todo lo que le han pedido. */
  lista(): boolean;
  /** null: la escena aún no está lista. `antes`, la cámara a la que hay que
   *  volver si la escena se rehace a mitad; entonces se llama a `alCortar`. */
  abrir(o: { sitios: readonly SitioDeteccion[]; antes: CameraState | null; alCortar: () => void }): PeliculaEnEscena | null;
}

export interface PeliculaEnEscena {
  /** El recorrido de la franja sobre `eje`, que va de la cabeza a los pies. */
  tramo: Tramo;
  eje: Vec3;
  /** El centro del árbol: por donde pasan los cortes durante el barrido. */
  centro: Vec3;
  /** `giro`: grados que gira además la cámara en este fotograma. */
  pintar(f: Fotograma, giro?: number): void;
  /** Todo como estaba, menos la cámara. */
  cerrar(): void;
}

interface Piezas {
  renderer: { addActor(a: vtkActor): void; removeActor(a: vtkActor): void };
  arbol: vtkActor;
  /** El color y la opacidad del árbol ahora mismo, sin película. */
  aspectoArbol: () => { color: Rgb; opacidad: number };
  /** El actor de una capa con nombre. */
  zona: (capa: string) => vtkActor | undefined;
  /** Las demás zonas de candidatos (los descartados a la vista): no salen. */
  otras: () => vtkActor[];
  svg: () => SVGSVGElement | null;
  /** Un punto del paciente, en píxeles de la celda; null si no se ve. */
  px: (p: Vec3) => { x: number; y: number } | null;
  superior: Vec3;
  sitios: readonly SitioDeteccion[];
}

/** Monta lo que la película añade a la escena. `quitar(false)`: la escena ya se fue con sus actores. */
export function montarPelicula(o: Piezas) {
  const mapper = o.arbol.getMapper() as vtkMapper;
  const poly = mapper.getInputData();
  const b = poly.getBounds();
  const eje: Vec3 = [-o.superior[0], -o.superior[1], -o.superior[2]];
  const tramo = tramoBarrido(b, eje);
  const en = (d: number): Vec3 => [eje[0] * d, eje[1] * d, eje[2] * d];
  const plano = (signo: 1 | -1) => vtkPlane.newInstance({ normal: [signo * eje[0], signo * eje[1], signo * eje[2]], origin: en(tramo.desde) });

  // La mitad recorrida es el propio árbol, recortado; la otra, otro actor con su misma malla.
  const recorrido = plano(-1), porRecorrer = plano(1), desdeFranja = plano(1), hastaFranja = plano(-1);
  const otro = (...planos: vtkPlane[]) => {
    const m = vtkMapper.newInstance();
    m.setInputData(poly);
    m.setScalarVisibility(false);
    planos.forEach((p) => m.addClippingPlane(p));
    const a = vtkActor.newInstance();
    a.setMapper(m);
    a.setPickable(false);
    a.setVisibility(false);
    o.renderer.addActor(a);
    return a;
  };
  const oscuro = otro(porRecorrer), franja = otro(desdeFranja, hastaFranja);
  const op = oscuro.getProperty();
  op.setInterpolationToPhong();
  op.setAmbient(0.15); op.setDiffuse(0.85); op.setSpecular(0.1);
  const fp = franja.getProperty();
  fp.setColor(...FRANJA_RGB);
  fp.setLighting(false);
  let recortado = false;

  const ondas = o.sitios.map(() => {
    const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    c.setAttribute("fill", "none");
    c.setAttribute("stroke-width", "2.5");
    c.setAttribute("display", "none");
    return c;
  });
  const textos = () => o.svg()?.querySelectorAll("text");

  const pintar = (f: Fotograma) => {
    const { color, opacidad } = o.aspectoArbol();
    o.arbol.getProperty().setOpacity(opacidad * f.arbol);
    const barre = f.frente !== null;
    if (f.frente !== null) {
      // Sin árbol debajo de la franja: translúcido como es, le restaría luz.
      for (const p of [porRecorrer, hastaFranja]) p.setOrigin(en(f.frente));
      for (const p of [recorrido, desdeFranja]) p.setOrigin(en(f.frente - tramo.franja));
      op.setColor(color[0] * ARBOL_A_OSCURAS, color[1] * ARBOL_A_OSCURAS, color[2] * ARBOL_A_OSCURAS);
      op.setOpacity(opacidad);
    }
    if (barre !== recortado) {
      if (barre) mapper.addClippingPlane(recorrido); else mapper.removeClippingPlane(recorrido);
      recortado = barre;
    }
    oscuro.setVisibility(barre);
    franja.setVisibility(barre);
    for (const a of o.otras()) a.setVisibility(false);
    const svg = o.svg(), rotulos = textos();
    f.zonas.forEach((z, i) => {
      const s = o.sitios[i];
      const a = s.capa ? o.zona(s.capa) : undefined;
      if (a) {
        a.getProperty().setColor(...z.color);
        a.getProperty().setOpacity(z.opacidad);
        a.setVisibility(z.opacidad > 0);
      }
      const css = `rgb(${z.color.map((v) => Math.round(v * 255)).join(",")})`;
      const t = rotulos?.[i];
      if (t) { t.style.opacity = String(z.rotulo); t.style.fill = css; }
      const c = ondas[i];
      const px = z.onda === null ? null : o.px(s.p);
      if (z.onda === null || !px || !svg) { c.setAttribute("display", "none"); return; }
      if (c.parentNode !== svg) svg.appendChild(c);
      // Se abre rápido y se apaga despacio, como el halo de la entrada.
      const abre = 1 - (1 - z.onda) * (1 - z.onda);
      c.setAttribute("stroke", css);
      c.setAttribute("cx", px.x.toFixed(1));
      c.setAttribute("cy", px.y.toFixed(1));
      c.setAttribute("r", (6 + 40 * abre).toFixed(1));
      c.setAttribute("opacity", (0.95 * (1 - z.onda)).toFixed(3));
      c.removeAttribute("display");
    });
  };

  const quitar = (escenaViva: boolean) => {
    for (const c of ondas) c.remove();
    textos()?.forEach((t) => { t.style.opacity = ""; t.style.fill = ""; });
    if (!escenaViva) return;
    if (recortado) mapper.removeClippingPlane(recorrido);
    o.renderer.removeActor(oscuro);
    o.renderer.removeActor(franja);
  };

  const centro: Vec3 = [(b[0] + b[1]) / 2, (b[2] + b[3]) / 2, (b[4] + b[5]) / 2];
  return { tramo, eje, centro, pintar, quitar };
}
