/* Los pocos datos clínicos de la vía rápida: roto o no, su gradación y la edad.
   WFNS y Fisher solo tienen sentido si el aneurisma está roto.

   Táctil: cada respuesta es una pastilla de la app (`Pastillas`), no un
   desplegable; «Roto» pulsado va en el tono destructivo de los tokens. La
   edad es el campo de la app (`Input`). Pulsar la pastilla ya elegida no
   avisa: cada aviso recalcula la recomendación y la guarda. */
import type { CSSProperties } from "react";
import { Input } from "../components/Input";
import { Pastillas, type OpcionPastilla } from "../components/Pastillas";

export type DatosClinicos = {
  roto: boolean | null;
  wfns: number | null;
  fisher: number | null;
  edad: number | null;
};

const num = (s: string): number | null => (s === "" ? null : Number(s));

/** «Sin dato» es una respuesta: la gradación queda en null. */
const SIN_DATO: OpcionPastilla = { id: "", label: "Sin dato" };
const ROTO: OpcionPastilla[] = [
  { id: "si", label: "Roto", tono: "destructive" },
  { id: "no", label: "No roto" },
];
const ROMANOS = ["I", "II", "III", "IV", "V"];
const WFNS: OpcionPastilla[] = [...ROMANOS.map((r, i) => ({ id: String(i + 1), label: r })), SIN_DATO];
const FISHER: OpcionPastilla[] = [...[1, 2, 3, 4].map((g) => ({ id: String(g), label: String(g) })), SIN_DATO];

/** El rótulo de cada pregunta, como el de los campos de la app (`Input`). */
const ROTULO: CSSProperties = {
  fontSize: "var(--text-label)", fontWeight: "var(--weight-label)", color: "var(--muted-foreground)", marginBottom: 6,
};

export function FormularioClinico({ valor, onCambio }: {
  valor: DatosClinicos;
  onCambio: (v: DatosClinicos) => void;
}) {
  // Sin responder, ninguna pastilla pulsada (ni «Roto» ni «No roto»).
  const roto = valor.roto === null ? "" : valor.roto ? "si" : "no";
  return (
    <form aria-label="Datos clínicos" onSubmit={(e) => e.preventDefault()} style={{ display: "grid", gap: 14 }}>
      <div>
        <div style={ROTULO}>¿Aneurisma roto?</div>
        <Pastillas
          rotulo="¿Aneurisma roto?"
          opciones={ROTO}
          valor={roto}
          onCambiar={(id) => {
            if (id === roto) return;
            onCambio(id === "si"
              ? { ...valor, roto: true }
              : { ...valor, roto: false, wfns: null, fisher: null });
          }}
        />
      </div>
      {valor.roto === true && (
        <>
          <div>
            <div style={ROTULO}>WFNS</div>
            <Pastillas rotulo="WFNS" opciones={WFNS} valor={String(valor.wfns ?? "")}
              onCambiar={(id) => { if (num(id) !== valor.wfns) onCambio({ ...valor, wfns: num(id) }); }} />
          </div>
          <div>
            <div style={ROTULO}>Fisher</div>
            <Pastillas rotulo="Fisher" opciones={FISHER} valor={String(valor.fisher ?? "")}
              onCambiar={(id) => { if (num(id) !== valor.fisher) onCambio({ ...valor, fisher: num(id) }); }} />
          </div>
        </>
      )}
      <div style={{ maxWidth: 180 }}>
        <Input label="Edad (años)" type="number" inputMode="numeric" min={0} max={120} value={valor.edad ?? ""}
          onChange={(e) => onCambio({ ...valor, edad: num(e.target.value) })} />
      </div>
    </form>
  );
}
