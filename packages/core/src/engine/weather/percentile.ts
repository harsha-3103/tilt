// Ported verbatim from math-lab/src/core/market/percentile.ts (v3-minimal); only import paths differ. Parity: packages/core/test/engine-parity.test.ts
// Percentile rank with ties counting half, against a trailing reference set.
// Spec: "Axis 1: Volatility", Step 2 (vol_pct formula) and Q1 of the v2.4.1 addendum.
// Pure: no I/O.

/** Spec: vol_pct = 100 × (#{σ_i < σ_now} + 0.5 #{σ_i = σ_now}) / N. Null if the reference set is empty. */
export function percentileRank(value: number, reference: ArrayLike<number>): number | null {
  const n = reference.length;
  if (n === 0) return null;
  let below = 0;
  let equal = 0;
  for (let i = 0; i < n; i++) {
    const x = reference[i]!;
    if (x < value) below++;
    else if (x === value) equal++;
  }
  return (100 * (below + 0.5 * equal)) / n;
}

/** Spec: trailing 360 days. */
export const BASELINE_DAYS = 360;
/** Addendum Q1: at least 30 days of usable reference values (720 hourly σ's), else null. */
export const MIN_REFERENCE_VALUES = 30 * 24;

/**
 * vol_pct for every hour of a σ series (hourly, oldest first).
 * The reference for hour h is every usable σ_i with t_h − 360 d ≤ t_i < t_h ("only values strictly
 * before t"). Unusable (null) σ's are left out, so N counts only real values.
 * Returns also N, so the UI can show how big the baseline was.
 */
export function trailingPercentiles(
  ts: number[],
  sigmas: (number | null)[],
  baselineMs = BASELINE_DAYS * 86_400_000,
  minRef = MIN_REFERENCE_VALUES,
): { pct: (number | null)[]; n: number[] } {
  const pct: (number | null)[] = new Array(ts.length).fill(null);
  const nOut: number[] = new Array(ts.length).fill(0);
  let lo = 0;
  for (let h = 0; h < ts.length; h++) {
    const t = ts[h]!;
    while (ts[lo]! < t - baselineMs) lo++;
    const now = sigmas[h];
    let below = 0;
    let equal = 0;
    let n = 0;
    for (let i = lo; i < h; i++) {
      const s = sigmas[i];
      if (s === null || s === undefined) continue;
      n++;
      if (s < now!) below++;
      else if (s === now) equal++;
    }
    nOut[h] = n;
    if (now === null || now === undefined || n < minRef) continue;
    pct[h] = (100 * (below + 0.5 * equal)) / n;
  }
  return { pct, n: nOut };
}
