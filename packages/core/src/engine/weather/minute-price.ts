// Ported verbatim from math-lab/src/data/geckoterminal.ts (v3-minimal): the pure parts only (Candle,
// priceAtMinute). The fetch lives in apps/server/src/services/minutePrices.ts.

import { PRICE_AGO_TOLERANCE_MS } from "../constants";

export interface Candle {
  /** Minute start, ms. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

/**
 * Price at time t from 1-minute candles: the candle whose minute contains t, else the nearest candle
 * within ±3 minutes (its close if before t, its open if after). Null when none is that close.
 * Spec v3 T3: "null if no candle within ±3 min".
 */
export function priceAtMinute(candles: Candle[], t: number, tolMs = PRICE_AGO_TOLERANCE_MS): { price: number; candleT: number; offMs: number } | null {
  let best: { price: number; candleT: number; offMs: number } | null = null;
  for (const c of candles) {
    if (t >= c.t && t < c.t + 60_000) return { price: c.c, candleT: c.t, offMs: 0 };
    const off = t < c.t ? c.t - t : t - (c.t + 60_000);
    if (off <= tolMs && (!best || off < best.offMs)) best = { price: t < c.t ? c.o : c.c, candleT: c.t, offMs: off };
  }
  return best;
}
