// A trade's tiny sparkline for the Record tab: entry -> exit -> up to 72 h after, from price hours
// ALREADY stored (priceHours.cached). Never calls CoinGecko: a trade without stored hours gets no
// sparkline (opening its replay still fetches the missing hours once, as before).
import type { PricePoint } from "@tilt/core";

export const SPARK_AFTER_MS = 72 * 3_600_000;
/** Points kept: enough for a 120 px line, small enough for a list of 30 trades. */
export const SPARK_POINTS = 32;

export interface Spark {
  /** Prices, oldest first; the first is at (or just before) the entry. */
  points: PricePoint[];
  openAt: number;
  closeAt: number;
  /** % the price moved from the exit to the last point (up to 72 h later). null = no point after the exit. */
  sinceExitPct: number | null;
}

/** Nearest stored hour to `t`, within 90 minutes. */
function near(series: PricePoint[], t: number): PricePoint | undefined {
  let best: PricePoint | undefined;
  for (const p of series) if (Math.abs(p.t - t) <= 90 * 60_000 && (!best || Math.abs(p.t - t) < Math.abs(best.t - t))) best = p;
  return best;
}

/** Pure. null when the stored hours don't cover both the entry and the exit. */
export function sparkOf(series: PricePoint[], openAt: number, closeAt: number): Spark | null {
  const inRange = series.filter((p) => p.t >= openAt - 60 * 60_000 && p.t <= closeAt + SPARK_AFTER_MS);
  const exit = near(inRange, closeAt);
  if (!near(inRange, openAt) || !exit || inRange.length < 2) return null;
  const step = Math.max(1, Math.ceil(inRange.length / SPARK_POINTS));
  const points = inRange.filter((_, i) => i % step === 0 || i === inRange.length - 1);
  const after = inRange.filter((p) => p.t > exit.t);
  const lastAfter = after.at(-1);
  return { points, openAt, closeAt, sinceExitPct: lastAfter ? Math.round(((lastAfter.p - exit.p) / exit.p) * 1000) / 10 : null };
}
