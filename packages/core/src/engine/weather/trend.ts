// Ported verbatim from math-lab/src/core/market/trend.ts (v3-minimal); only import paths differ. Parity: packages/core/test/engine-parity.test.ts
// Trend: the 24-hour move measured in "normal days" of movement.
// Spec: "Axis 2: Trend".
// Pure: no I/O.
import { usableSigma, type VolPoint } from "./ewma";
import { HOUR_MS } from "./series";

/** Spec: z₂₄ = ln(P_h / P_{h−24}) / (σ_{h−24} × √24). σ is taken at the START of the window. */
export function trendZ(pNow: number, p24ago: number, sigma24ago: number): number {
  return Math.log(pNow / p24ago) / (sigma24ago * Math.sqrt(24));
}

export interface TrendPoint {
  t: number;
  z: number | null;
  /** Inputs, for show-your-work. */
  p: number;
  p24: number | null;
  sigma24: number | null;
}

/**
 * z for every hour. P_h is the last completed hourly close. Null when the close 24 h earlier is
 * missing (gap), or σ 24 h earlier is unusable (warm-up / restart), so a gap never fakes a trend.
 */
export function trendSeries(vol: VolPoint[]): TrendPoint[] {
  const idx = new Map(vol.map((v, i) => [v.t, i]));
  return vol.map((v) => {
    const j = idx.get(v.t - 24 * HOUR_MS);
    const then = j === undefined ? undefined : vol[j];
    const s = usableSigma(then);
    const z = then && s ? trendZ(v.p, then.p, s) : null;
    return { t: v.t, z, p: v.p, p24: then?.p ?? null, sigma24: s };
  });
}
