// Ported verbatim from math-lab/src/core/market/ewma.ts (v3-minimal); only import paths differ. Parity: packages/core/test/engine-parity.test.ts
// EWMA hourly volatility with a 12-hour half-life, gap handling and warm-up.
// Spec: "Notation and base series" (r_h = ln(P_h / P_{h-1})) and "Axis 1: Volatility", Steps 1-2.
// Pure: no I/O.
import { HOUR_MS, type Close } from "./series";

/** Spec Axis 1 Step 1: λ = 0.5^(1/12) ≈ 0.9439, so an hour's weight halves after 12 hours. */
export const HALF_LIFE_HOURS = 12;
export const LAMBDA = 0.5 ** (1 / HALF_LIFE_HOURS);
/** Spec: σ² starts as the plain variance of the first 24 hourly returns. */
export const SEED_RETURNS = 24;
/** Spec: the first 48 hours of the window (and after a restart) are warm-up, never used. */
export const WARMUP_HOURS = 48;
/** Spec: after any gap longer than 6 hours the EWMA restarts. */
export const RESTART_GAP_HOURS = 6;

/** Spec Axis 1 Step 1: σ²_h = λ σ²_{h-1} + (1 − λ) r_h². */
export function ewmaUpdate(prevVariance: number, r: number, lambda = LAMBDA): number {
  return lambda * prevVariance + (1 - lambda) * r * r;
}

/**
 * "Plain variance" of the seed returns: population variance around their mean (divide by n).
 * Interpretation note (REPORT.md): the spec says "plain variance"; we read it as the ordinary
 * population variance. Its effect fades by λ^24 ≈ 25% before the first value leaves warm-up.
 */
export function plainVariance(xs: number[]): number {
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
  return xs.reduce((s, x) => s + (x - mean) ** 2, 0) / xs.length;
}

export interface VolPoint {
  t: number;
  p: number;
  /** Log return from the previous hour; null at a segment start or across a gap. */
  r: number | null;
  /** EWMA σ after this hour (a fraction, 0.009 = 0.9%); null before the seed is complete. */
  sigma: number | null;
  /** True during the 48-hour warm-up of a segment: σ exists (maybe) but is unknown to every axis. */
  warmup: boolean;
  /** Start time of the segment this hour belongs to (a segment restarts after a gap > 6 h). */
  segmentStart: number;
}

/**
 * Walks the closes once, oldest first.
 * - No return is computed across a gap longer than one hour (spec Step 2).
 * - A gap longer than 6 hours restarts the EWMA: a new seed and a fresh 48-hour warm-up.
 * - Within a segment: σ² is seeded from the first 24 returns, then updated by ewmaUpdate.
 *   A 2-6 hour gap just skips: the next return is measured from the hour after the gap.
 * - Warm-up = hours earlier than segmentStart + 48 h. Their σ is never used (σ is reported as
 *   `sigma` for show-your-work, but `usableSigma` below returns null).
 */
export function ewmaSeries(closes: Close[]): VolPoint[] {
  const out: VolPoint[] = [];
  let segStart = closes[0]?.t ?? 0;
  let variance: number | null = null;
  let seed: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    const c = closes[i]!;
    const prev = closes[i - 1];
    let r: number | null = null;
    if (prev) {
      const gapH = (c.t - prev.t) / HOUR_MS;
      if (gapH > RESTART_GAP_HOURS) {
        segStart = c.t;
        variance = null;
        seed = [];
      } else if (gapH === 1) {
        r = Math.log(c.p / prev.p);
      }
    }
    if (r !== null) {
      if (variance === null) {
        seed.push(r);
        if (seed.length === SEED_RETURNS) variance = plainVariance(seed);
      } else {
        variance = ewmaUpdate(variance, r);
      }
    }
    out.push({
      t: c.t,
      p: c.p,
      r,
      sigma: variance === null ? null : Math.sqrt(variance),
      warmup: c.t < segStart + WARMUP_HOURS * HOUR_MS,
      segmentStart: segStart,
    });
  }
  return out;
}

/** The σ an axis may use: null during warm-up or before the seed exists. */
export const usableSigma = (v: VolPoint | undefined): number | null => (v && !v.warmup ? v.sigma : null);
