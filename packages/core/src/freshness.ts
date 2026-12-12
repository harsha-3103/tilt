// How fresh the market data behind the facts is, per asset (shown in the popup). Computed by the
// server with the staleness limits it already applies: nothing here sets a threshold.
export type FreshnessStatus = "usable" | "stale" | "unavailable";

export interface AssetFreshness {
  /** The newest of the parts below, ms. Absent = no data at all. */
  updatedAt?: number;
  source: "CoinGecko";
  /** usable = every part within its limit; stale = a part is old or missing; unavailable = no data. */
  status: FreshnessStatus;
  parts: {
    /** The 1-minute price (simple/price). */
    price: { at?: number; limitMs: number; ok: boolean };
    /** The hourly weather row (volatility / trend / mood). */
    weather: { at?: number; limitMs: number; ok: boolean };
  };
  /** Why it isn't usable, in plain words. */
  reason?: string;
}

/**
 * The same verdict, re-checked at `now` with the limits the server sent (so a popup showing an old
 * answer, e.g. after a failed sync, turns stale on time). No thresholds of its own.
 */
export function freshnessNow(f: AssetFreshness, now: number): AssetFreshness {
  const ok = (p: { at?: number; limitMs: number }) => p.at !== undefined && now - p.at <= p.limitMs;
  const price = { ...f.parts.price, ok: ok(f.parts.price) };
  const weather = { ...f.parts.weather, ok: ok(f.parts.weather) };
  const status = f.updatedAt === undefined ? "unavailable" : price.ok && weather.ok ? "usable" : "stale";
  const why = [price.at === undefined ? "no price yet" : !price.ok ? "price too old" : null, weather.at === undefined ? "no weather yet" : !weather.ok ? "weather too old" : null].filter(Boolean).join("; ");
  return { ...f, status, parts: { price, weather }, ...(status === "usable" ? { reason: undefined } : { reason: f.reason && f.status === status ? f.reason : why }) };
}
