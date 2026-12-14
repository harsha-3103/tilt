// GET /v1/weather: PUBLIC, read-only. The latest market weather the weather job already stored, per
// asset (SOL, ETH, BTC), plus how fresh it is. For the demo page (extension + hosted /demo).
//
//   - No user data: no session, nothing about any wallet.
//   - Never calls CoinGecko: it only reads the stored rows (and doesn't wake the weather job).
//   - One answer is cached for WEATHER_CACHE_MS; each IP gets at most WEATHER_RATE_MAX calls per window.
import { Hono } from "hono";
import type { AssetFreshness } from "@tilt/core";
import { WEATHER_MAX_AGE_MS, weatherInput, type WeatherJob } from "../jobs/marketWeather";
import { ATTRIBUTION, COIN_IDS } from "../services/coingecko";
import { RATE_LIMITER_MAX_KEYS, WEATHER_CACHE_MS, WEATHER_RATE_MAX, WEATHER_RATE_WINDOW_MS } from "../config";
export { WEATHER_CACHE_MS, WEATHER_RATE_MAX, WEATHER_RATE_WINDOW_MS };


export interface PublicWeather {
  /** The newest hour across assets, ms (0 = nothing stored yet). */
  at: number;
  assets: Record<string, { price: number; hourAt: number; volatility: string | null; trend: string | null; mood: string | null; sigma: number | null }>;
  freshness: Record<string, AssetFreshness>;
  attribution: string;
}

/** Per asset: the weather row's age against the limit /v1/context already uses. The price here is that hour's close. */
export function publicWeather(rows: Awaited<ReturnType<WeatherJob["latest"]>>, now: number): PublicWeather {
  const assets: PublicWeather["assets"] = {};
  const freshness: PublicWeather["freshness"] = {};
  for (const sym of Object.keys(COIN_IDS)) {
    const row = rows[sym];
    if (!row) {
      freshness[sym] = { source: "CoinGecko", status: "unavailable", parts: { price: { limitMs: WEATHER_MAX_AGE_MS, ok: false }, weather: { limitMs: WEATHER_MAX_AGE_MS, ok: false } }, reason: "no weather yet" };
      continue;
    }
    const w = weatherInput(row);
    assets[sym] = { price: row.p, hourAt: row.t, volatility: w.volatility, trend: w.trend, mood: w.mood, sigma: w.sigma };
    const ok = now - row.t <= WEATHER_MAX_AGE_MS;
    const part = { at: row.t, limitMs: WEATHER_MAX_AGE_MS, ok };
    freshness[sym] = { updatedAt: row.t, source: "CoinGecko", status: ok ? "usable" : "stale", parts: { price: part, weather: part }, ...(ok ? {} : { reason: "weather older than 3 h" }) };
  }
  const at = Math.max(0, ...Object.values(assets).map((a) => a.hourAt));
  return { at, assets, freshness, attribution: ATTRIBUTION };
}

/** Fixed-window counter per IP. In memory: one server process (Railway, one service). */
export function rateLimiter(max: number, windowMs: number) {
  const hits = new Map<string, { start: number; n: number }>();
  return (ip: string, now: number): boolean => {
    if (hits.size > RATE_LIMITER_MAX_KEYS) for (const [k, v] of hits) if (now - v.start >= windowMs) hits.delete(k); // keep memory bounded
    const h = hits.get(ip);
    if (!h || now - h.start >= windowMs) {
      hits.set(ip, { start: now, n: 1 });
      return true;
    }
    h.n++;
    return h.n <= max;
  };
}

/** The caller's IP: Railway's proxy puts it first in x-forwarded-for. */
export const ipOf = (h: (name: string) => string | undefined) => h("x-forwarded-for")?.split(",")[0]?.trim() || h("x-real-ip") || "unknown";

export function weatherRoutes(weather: WeatherJob | undefined, now: () => number) {
  const app = new Hono();
  const allow = rateLimiter(WEATHER_RATE_MAX, WEATHER_RATE_WINDOW_MS);
  let cache: { at: number; body: PublicWeather } | undefined;

  app.get("/", async (c) => {
    const t = now();
    if (!allow(ipOf((n) => c.req.header(n)), t)) return c.json({ error: "too many requests" }, 429, { "retry-after": String(WEATHER_RATE_WINDOW_MS / 1000) });
    if (!weather) return c.json({ error: "market weather not configured" }, 503);
    if (!cache || t - cache.at >= WEATHER_CACHE_MS) cache = { at: t, body: publicWeather(await weather.latest(), t) };
    return c.json(cache.body, 200, { "cache-control": `public, max-age=${WEATHER_CACHE_MS / 1000}` });
  });
  return app;
}
