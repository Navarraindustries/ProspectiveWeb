/* UNI-175: «Capas». Cada capa se oculta y vuelve, ocultar no toca nada más
   que lo que se ve, y la cabecera avisa de lo que está oculto. */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// El deslizador «Cabeza» pide las mallas al servidor (cabeza.ts).
const getHead = vi.fn();
vi.mock("../api/client", () => ({
  api: { getHead: (...a: unknown[]) => getHead(...a) },
}));

import { MOTIVO_NO_TC, type EstadoCabeza } from "./cabeza";
import { useCabeza } from "./useCabeza";
import { conCapa, contarOcultas, estadoCapas, textoOcultas, type Capa, type CapasPresentes } from "./capas";
import { CapasControl } from "./hud/CapasControl";

const todas: CapasPresentes = { cuello: true, medidas: true, linea: true, saco: true, dispositivos: true };

describe("el estado de las capas", () => {
  it("de entrada todo se ve, salvo las medidas, que son opcionales y no cuentan como ocultas", () => {
    const e = estadoCapas(new Set(), todas, false);
    expect(e.filter((c) => c.visible).map((c) => c.id)).toEqual(["cuello", "linea", "saco", "dispositivos"]);
    expect(contarOcultas(e)).toBe(0);
  });

  it("cada capa se oculta y vuelve", () => {
    for (const capa of ["cuello", "linea", "saco", "dispositivos"] as Capa[]) {
      const oculta = conCapa(new Set(), capa, false);
      expect(estadoCapas(oculta, todas, false).find((c) => c.id === capa)!.visible).toBe(false);
      const vuelta = conCapa(oculta, capa, true);
      expect(estadoCapas(vuelta, todas, false).find((c) => c.id === capa)!.visible).toBe(true);
    }
  });

  it("solo cuenta lo oculto que existe en la escena", () => {
    const ocultas = new Set<Capa>(["linea", "dispositivos"]);
    expect(contarOcultas(estadoCapas(ocultas, todas, false))).toBe(2);
    expect(contarOcultas(estadoCapas(ocultas, { ...todas, linea: false }, false))).toBe(1);
    expect(textoOcultas(1)).toBe("1 capa oculta");
    expect(textoOcultas(2)).toBe("2 capas ocultas");
  });

  it("no modifica el conjunto de antes", () => {
    const antes = new Set<Capa>(["saco"]);
    conCapa(antes, "linea", false);
    expect([...antes]).toEqual(["saco"]);
  });
});

function Probar({ onMedidas = () => {} }: { onMedidas?: (v: boolean) => void }) {
  const [ocultas, setOcultas] = useState<Set<Capa>>(new Set());
  const [medidas, setMedidas] = useState(false);
  return (
    <CapasControl capas={estadoCapas(ocultas, { ...todas, linea: false }, medidas)}
      onChange={(c, v) => {
        if (c === "medidas") { setMedidas(v); onMedidas(v); } else setOcultas((o) => conCapa(o, c, v));
      }} />
  );
}

describe("el control de la cabecera", () => {
  it("despliega una casilla por capa; la que no existe en el paso sale apagada", () => {
    render(<Probar />);
    fireEvent.click(screen.getByRole("button", { name: /CAPAS/ }));
    expect(screen.getByRole("checkbox", { name: "Marcas del cuello" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Medidas" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Línea central" })).toBeDisabled();
    expect(screen.getByText(/las medidas, el plan y el informe siguen igual/)).toBeInTheDocument();
  });

  it("con una capa oculta lo dice en la cabecera, y deja de decirlo al volver a mostrarla", () => {
    render(<Probar />);
    expect(screen.queryByTestId("capas-ocultas")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /CAPAS/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Dispositivos" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Saco aislado" }));
    expect(screen.getByTestId("capas-ocultas")).toHaveTextContent("2 CAPAS OCULTAS");
    fireEvent.click(screen.getByRole("checkbox", { name: "Dispositivos" }));
    expect(screen.getByTestId("capas-ocultas")).toHaveTextContent("1 CAPA OCULTA");
    fireEvent.click(screen.getByRole("checkbox", { name: "Saco aislado" }));
    expect(screen.queryByTestId("capas-ocultas")).toBeNull();
  });

  it("«Medidas» enciende la misma casilla que Morfometría y no cuenta como oculta", () => {
    const onMedidas = vi.fn();
    render(<Probar onMedidas={onMedidas} />);
    fireEvent.click(screen.getByRole("button", { name: /CAPAS/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Medidas" }));
    expect(onMedidas).toHaveBeenCalledWith(true);
    expect(screen.queryByTestId("capas-ocultas")).toBeNull();
  });

  it("Escape y un clic fuera lo pliegan", () => {
    render(<div><Probar /><button type="button">fuera</button></div>);
    fireEvent.click(screen.getByRole("button", { name: /CAPAS/ }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Capas de la escena 3D" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /CAPAS/ }));
    fireEvent.pointerDown(screen.getByText("fuera"));
    expect(screen.queryByRole("group", { name: "Capas de la escena 3D" })).toBeNull();
  });

  it("sin «Cabeza» no pinta su deslizador", () => {
    render(<Probar />);
    fireEvent.click(screen.getByRole("button", { name: /CAPAS/ }));
    expect(screen.queryByRole("slider")).toBeNull();
  });
});

/* «Cabeza»: la piel y el cráneo de la TC alrededor de los vasos. Un deslizador
   dentro de «Capas» que va de la piel a solo los vasos (donde empieza). */
describe("el deslizador «Cabeza»", () => {
  const VIVO: EstadoCabeza = { t: 1, disponible: true, motivo: "", calculando: false, aviso: "" };
  const abrir = (cabeza: EstadoCabeza, onCabeza: (t: number) => void = () => {}) => {
    render(<CapasControl capas={estadoCapas(new Set(), todas, false)} onChange={() => {}} cabeza={cabeza} onCabeza={onCabeza} />);
    fireEvent.click(screen.getByRole("button", { name: /CAPAS/ }));
    return screen.getByRole("slider", { name: "Cabeza" }) as HTMLInputElement;
  };

  it("empieza en «solo vasos», que es la escena de siempre, y dice de qué a qué va", () => {
    const d = abrir(VIVO);
    expect(d.value).toBe("1");
    expect(d).toBeEnabled();
    expect(d).toHaveAttribute("aria-valuetext", "solo vasos");
    expect(screen.getByTestId("cabeza-estado")).toHaveTextContent("solo vasos");
    for (const marca of ["PIEL", "HUESO", "VASOS"]) expect(screen.getByText(marca)).toBeInTheDocument();
  });

  it("moverlo avisa con la posición, de 0 a 1", () => {
    const onCabeza = vi.fn();
    const d = abrir(VIVO, onCabeza);
    fireEvent.change(d, { target: { value: "0.4" } });
    expect(onCabeza).toHaveBeenCalledWith(0.4);
  });

  it("dice lo que se ve en cada tramo", () => {
    abrir({ ...VIVO, t: 0.6 });
    expect(screen.getByTestId("cabeza-estado")).toHaveTextContent("hueso");
  });

  it("mientras el servidor saca las mallas dice «calculando…», y se puede seguir moviendo", () => {
    const d = abrir({ ...VIVO, t: 0.3, calculando: true });
    expect(screen.getByTestId("cabeza-estado")).toHaveTextContent("calculando…");
    expect(d).toBeEnabled();
  });

  it("si no hay piel ni cráneo que enseñar queda apagado: el motivo es su `title` y se lee debajo", () => {
    const d = abrir({ ...VIVO, disponible: false, motivo: MOTIVO_NO_TC });
    expect(d).toBeDisabled();
    expect(d).toHaveAttribute("title", MOTIVO_NO_TC);
    expect(screen.getByText(MOTIVO_NO_TC)).toBeInTheDocument();
  });

  it("con el control vivo enseña el aviso (falta una de las dos mallas)", () => {
    abrir({ ...VIVO, t: 0, aviso: "No se encontró hueso en la imagen" });
    expect(screen.getByRole("note")).toHaveTextContent("No se encontró hueso en la imagen");
  });
});

/* El control con su estado de verdad (useCabeza), como lo monta el visor. */
function ProbarCabeza({ sesion, modalidad }: { sesion: string; modalidad: string }) {
  const cabeza = useCabeza(sesion, 0, modalidad);
  return <CapasControl capas={estadoCapas(new Set(), todas, false)} onChange={() => {}} cabeza={cabeza} onCabeza={cabeza.setT} />;
}

describe("«Cabeza» con el servidor", () => {
  const DOS = { available: true, reason: "", skin_url: "/piel.vtp?v=1", bone_url: "/hueso.vtp?v=1" };
  const asentar = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
  const deslizador = () => screen.getByRole("slider", { name: "Cabeza" }) as HTMLInputElement;
  const mover = (v: string) => fireEvent.change(deslizador(), { target: { value: v } });

  beforeEach(() => { getHead.mockReset(); getHead.mockResolvedValue(DOS); });

  it("en un estudio que no es TC está apagado y dice por qué, sin pedir nada", async () => {
    render(<ProbarCabeza sesion="s1" modalidad="XA" />);
    fireEvent.click(screen.getByRole("button", { name: /CAPAS/ }));
    await asentar();
    expect(deslizador()).toBeDisabled();
    expect(deslizador()).toHaveAttribute("title", MOTIVO_NO_TC);
    expect(getHead).not.toHaveBeenCalled();
  });

  it("no pide nada mientras está en 1; al bajarlo pide una sola vez", async () => {
    render(<ProbarCabeza sesion="s1" modalidad="CT" />);
    fireEvent.click(screen.getByRole("button", { name: /CAPAS/ }));
    await asentar();
    expect(getHead).not.toHaveBeenCalled();
    mover("0.5");
    expect(screen.getByTestId("cabeza-estado")).toHaveTextContent("calculando…");
    await asentar();
    expect(screen.getByTestId("cabeza-estado")).toHaveTextContent("hueso");
    mover("0.1");
    mover("1");
    mover("0.2");
    await asentar();
    expect(getHead).toHaveBeenCalledTimes(1);
    expect(getHead).toHaveBeenCalledWith("s1");
    expect(deslizador().value).toBe("0.2");
  });

  it("al cambiar de sesión vuelve a 1 y no arrastra las mallas de la anterior", async () => {
    const r = render(<ProbarCabeza sesion="s1" modalidad="CT" />);
    fireEvent.click(screen.getByRole("button", { name: /CAPAS/ }));
    mover("0");
    await asentar();
    expect(deslizador().value).toBe("0");
    r.rerender(<ProbarCabeza sesion="s2" modalidad="CT" />);
    expect(deslizador().value).toBe("1");
    await asentar();
    expect(getHead).toHaveBeenCalledTimes(1);
    mover("0.3");
    await asentar();
    expect(getHead).toHaveBeenLastCalledWith("s2");
  });

  it("si el servidor dice que no hay, se apaga con su motivo", async () => {
    getHead.mockResolvedValue({ available: false, reason: "No hay volumen cargado", skin_url: null, bone_url: null });
    render(<ProbarCabeza sesion="s1" modalidad="CT" />);
    fireEvent.click(screen.getByRole("button", { name: /CAPAS/ }));
    mover("0.5");
    await asentar();
    expect(deslizador()).toBeDisabled();
    expect(deslizador()).toHaveAttribute("title", "No hay volumen cargado");
    expect(deslizador().value).toBe("1");
  });
});
