// Ported verbatim from math-lab/src/core/market/series.ts (v3-minimal); only import paths differ. Parity: packages/core/test/engine-parity.test.ts
// Hourly closes: dedupe, sort, align to the hour, find gaps.
// Spec: "Axis 1: Volatility", Step 2 ("deduplicated at window boundaries, sorted, and checked for gaps").
// Pure: no I/O.

export const HOUR_MS = 3_600_000;

/** One closed hour. `t` is the top of the hour the price closes (e.g. 21:00 = close of 20:00-21:00). */
export interface Close {
  t: number;
  p: number;
}

export interface SeriesReport {
  rawPoints: number;
  duplicatesDropped: number;
  /** Points more than `alignToleranceMs` away from a whole hour: dropped, never snapped from far away. */
  misaligned: number;
  closes: Close[];
  /** Every jump between consecutive closes longer than one hour. */
  gaps: { from: number; to: number; hours: number }[];
}

/**
 * CoinGecko's hourly points sit a few seconds to minutes after the hour. Each point is assigned to the
 * nearest whole hour if it is within the tolerance. When two points land on the same hour (the overlap
 * between two chained 90-day windows), the one closest to the hour wins, so the result doesn't depend
 * on which window happened to be fetched first.
 */
export function buildCloses(points: [number, number][], alignToleranceMs = 10 * 60_000): SeriesReport {
  const byHour = new Map<number, { p: number; off: number }>();
  let misaligned = 0;
  let duplicates = 0;
  for (const [ts, p] of points) {
    if (!Number.isFinite(ts) || !Number.isFinite(p) || p <= 0) {
      misaligned++;
      continue;
    }
    const t = Math.round(ts / HOUR_MS) * HOUR_MS;
    const off = Math.abs(ts - t);
    if (off > alignToleranceMs) {
      misaligned++;
      continue;
    }
    const prev = byHour.get(t);
    if (prev) {
      duplicates++;
      if (off < prev.off) byHour.set(t, { p, off });
    } else byHour.set(t, { p, off });
  }
  const closes = [...byHour.entries()].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, p: v.p }));
  const gaps: SeriesReport["gaps"] = [];
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i]!.t - closes[i - 1]!.t;
    if (d > HOUR_MS) gaps.push({ from: closes[i - 1]!.t, to: closes[i]!.t, hours: d / HOUR_MS });
  }
  return { rawPoints: points.length, duplicatesDropped: duplicates, misaligned, closes, gaps };
}
