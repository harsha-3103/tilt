// Historical prices at exact moments, for the record job's T3 (chase at open) and T7 (stop widened
// under water). Same source and rule as the math lab (math-lab/src/report/wallet.ts makeSolPrices):
// SOL only, CoinGecko onchain 1-minute candles of the Orca SOL/USDC pool, fetched in 1000-minute
// windows; core's priceAtMinute picks the candle within ±3 min. ETH/BTC have no source: null (spec).
//
// Each resolved moment is stored in price_points, so a past moment costs at most one request, ever.
import { and, eq, inArray } from "drizzle-orm";
import { engine } from "@tilt/core";
import type { Db } from "../db/client";
import { pricePoints } from "../db/schema";
import type { CoinGecko } from "./coingecko";
import { PRICE_SETTLE_MS } from "../config";

const MIN = 60_000;
const H = 3_600_000;
/** Spec v3 T3: Orca SOL/USDC, the deepest pool in the lab's Stage 2 check. */
export const SOL_POOL = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
/** The pool's 1-minute history starts about here (lab probe: data 180 d back, none at 270 d). */
export const SOL_CANDLES_FROM = Date.UTC(2026, 4, 1);
/** A moment this recent may still gain candles: resolve it, but don't store the answer (config.ts). */
const SETTLE_MS = PRICE_SETTLE_MS;

export type PriceLookup = (asset: string, t: number) => engine.PriceAt | null;

export function createPricePoints(db: Db, cg: CoinGecko, now: () => number = Date.now) {
  return {
    /** Resolve every moment in `times` (SOL), from the table or CoinGecko; returns a lookup. */
    async lookup(times: number[]): Promise<PriceLookup> {
      const want = [...new Set(times.filter((t) => t >= SOL_CANDLES_FROM))].sort((a, b) => a - b);
      const known = new Map<number, engine.PriceAt | null>();
      for (let i = 0; i < want.length; i += 1000) {
        const chunk = want.slice(i, i + 1000);
        const rows = await db.select().from(pricePoints).where(and(eq(pricePoints.asset, "SOL"), inArray(pricePoints.at, chunk)));
        for (const r of rows) known.set(r.at, r.price === null ? null : { price: r.price, offMs: r.offMs ?? 0 });
      }

      // The lab's window logic, unchanged: skip a moment an already-fetched window covers by ±3 min;
      // otherwise fetch 1000 minutes ending on the whole hour ≥ 4 h after it (nearby moments share it).
      const windows: engine.Candle[][] = [];
      const missing = want.filter((t) => !known.has(t));
      for (const t of missing) {
        if (windows.some((w) => w.length && w[0]!.t <= t - 3 * MIN && w.at(-1)!.t >= t + 3 * MIN)) continue;
        const before = Math.ceil((t + 4 * H) / H) * 3600;
        const r = await cg.minuteCandles(SOL_POOL, before, 0);
        windows.push(r.data.attributes.ohlcv_list.map(([s, o, h, l, c, v]) => ({ t: s * 1000, o, h, l, c, v })).sort((a, b) => a.t - b.t));
      }
      const fresh: { asset: string; at: number; price: number | null; offMs: number | null }[] = [];
      for (const t of missing) {
        let p: engine.PriceAt | null = null;
        for (const w of windows) {
          if (!w.length || t < w[0]!.t - 3 * MIN || t > w.at(-1)!.t + 4 * MIN) continue;
          const m = engine.priceAtMinute(w, t);
          if (m) {
            p = { price: m.price, offMs: m.offMs };
            break;
          }
        }
        known.set(t, p);
        if (now() - t > SETTLE_MS) fresh.push({ asset: "SOL", at: t, price: p?.price ?? null, offMs: p?.offMs ?? null });
      }
      for (let i = 0; i < fresh.length; i += 1000) await db.insert(pricePoints).values(fresh.slice(i, i + 1000)).onConflictDoNothing();

      return (asset, t) => (asset === "SOL" && t >= SOL_CANDLES_FROM ? (known.get(t) ?? null) : null);
    },
  };
}

export type PricePoints = ReturnType<typeof createPricePoints>;
