import { describe, expect, it } from "vitest";
import { segmentRequestPorDefecto } from "./segDefaults";

describe("segmentRequestPorDefecto", () => {
  it("usa la banda sugerida redondeada y los valores de siempre", () => {
    expect(
      segmentRequestPorDefecto("s", "1", { lower: 180.4, upper: 610.6, vmin: 0, vmax: 1000 }),
    ).toEqual({
      session_id: "s", series_id: "1",
      lower: 180, upper: 611, method: "tubular", smoothing: 3, cleanup: 7,
      reclaim_mm: 3, half_resolution: false, main_tree_only: true,
    });
  });

  it("sin banda cae en la reserva 150 / 500", () => {
    const r = segmentRequestPorDefecto("s", "1", null);
    expect(r.lower).toBe(150);
    expect(r.upper).toBe(500);
  });
});
