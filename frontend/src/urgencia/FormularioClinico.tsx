/* Los pocos datos clínicos de la vía rápida: roto o no, su gradación y la edad.
   WFNS y Fisher solo tienen sentido si el aneurisma está roto. */
import { useId } from "react";

export type DatosClinicos = {
  roto: boolean | null;
  wfns: number | null;
  fisher: number | null;
  edad: number | null;
};

const num = (s: string): number | null => (s === "" ? null : Number(s));

export function FormularioClinico({ valor, onCambio }: {
  valor: DatosClinicos;
  onCambio: (v: DatosClinicos) => void;
}) {
  const nombre = useId();
  return (
    <form aria-label="Datos clínicos" onSubmit={(e) => e.preventDefault()} style={{ display: "grid", gap: 10 }}>
      <fieldset style={{ border: 0, padding: 0, margin: 0, display: "flex", gap: 14, alignItems: "center" }}>
        <legend style={{ fontSize: 12, fontWeight: 600 }}>¿Aneurisma roto?</legend>
        <label>
          <input type="radio" name={nombre} checked={valor.roto === true}
            onChange={() => onCambio({ ...valor, roto: true })} /> Roto
        </label>
        <label>
          <input type="radio" name={nombre} checked={valor.roto === false}
            onChange={() => onCambio({ ...valor, roto: false, wfns: null, fisher: null })} /> No roto
        </label>
      </fieldset>
      {valor.roto === true && (
        <>
          <label style={{ display: "grid", gap: 4 }}>
            WFNS
            <select value={valor.wfns ?? ""} onChange={(e) => onCambio({ ...valor, wfns: num(e.target.value) })}>
              <option value="">Sin dato</option>
              {[1, 2, 3, 4, 5].map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
          </label>
          <label style={{ display: "grid", gap: 4 }}>
            Fisher
            <select value={valor.fisher ?? ""} onChange={(e) => onCambio({ ...valor, fisher: num(e.target.value) })}>
              <option value="">Sin dato</option>
              {[1, 2, 3, 4].map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
          </label>
        </>
      )}
      <label style={{ display: "grid", gap: 4 }}>
        Edad (años)
        <input type="number" min={0} max={120} value={valor.edad ?? ""}
          onChange={(e) => onCambio({ ...valor, edad: num(e.target.value) })} />
      </label>
    </form>
  );
}
