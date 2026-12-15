// Hourly prices for trade replays, from CoinGecko, stored in price_hours so each past hour is fetched
// at most once, ever. The CoinGecko client (services/coingecko.ts) still does the caching, retries and
// 429 back-off; this file only decides WHICH hours are missing and stores the answer.
//
// Rules:
//   - Stored hours are never refetched: a stored null means "CoinGecko had no point near that hour".
//   - Hours newer than PRICE_HOURS_SETTLE_MS aren't asked for or stored (the latest point can still move).
//   - Fail open: a CoinGecko error leaves those hours missing (not stored, tried again next time);
//     the chart then shows what it has, or "No price data for this period".
import { and, between, eq } from "drizzle-orm";
import { engine, hoursIn, type PricePoint } from "@tilt/core";
import type { Db } from "../db/client";
import { priceHours } from "../db/schema";
import { COIN_IDS, type CoinGecko } from "./coingecko";
import { PRICE_HOURS_MAX_FETCHES, PRICE_HOURS_MIN_RANGE_MS, PRICE_HOURS_SETTLE_MS, WINDOW_DAYS } from "../config";

const H = 3_600_000;
const DAY = 86_400_000;
/** One fetch covers missing hours this far apart at most (a little under CoinGecko's hourly limit). */
const SPAN_MS = (WINDOW_DAYS - 3) * DAY;

/** Group sorted hours into fetch windows: each window spans ≤ SPAN_MS and at least 2 days (hourly steps). */
export function fetchWindows(missing: number[]): { from: number; to: number; hours: number[] }[] {
  const out: { from: number; to: number; hours: number[] }[] = [];
  for (const h of missing) {
    const w = out.at(-1);
    if (w && h - w.hours[0]! <= SPAN_MS) w.hours.push(h);
    else out.push({ from: 0, to: 0, hours: [h] });
  }
  for (const w of out) {
    w.to = w.hours.at(-1)! + H;
    w.from = Math.min(w.hours[0]! - H, w.to - PRICE_HOURS_MIN_RANGE_MS);
  }
  return out;
}

export function createPriceHours(db: Db, cg: CoinGecko, now: () => number = Date.now, log: (m: string) => void = (m) => console.log(`[price-hours] ${m}`)) {
  return {
    /** Stored hours only: never calls CoinGecko (the Record tab's sparklines). Missing hours are just absent. */
    async cached(asset: string, from: number, to: number): Promise<PricePoint[]> {
      if (!COIN_IDS[asset]) return [];
      const last = Math.floor((now() - PRICE_HOURS_SETTLE_MS) / H) * H;
      const want = hoursIn(from, Math.min(to, last));
      if (!want.length) return [];
      const rows = await db
        .select()
        .from(priceHours)
        .where(and(eq(priceHours.asset, asset), between(priceHours.hourAt, want[0]!, want.at(-1)!)));
      return rows.flatMap((r) => (r.price === null ? [] : [{ t: r.hourAt, p: r.price }])).sort((a, b) => a.t - b.t);
    },
    /** Hourly prices for `asset` in [from, to]: stored ones, plus any missing hours fetched once and stored. */
    async series(asset: string, from: number, to: number): Promise<PricePoint[]> {
      const id = COIN_IDS[asset];
      if (!id) return [];
      const last = Math.floor((now() - PRICE_HOURS_SETTLE_MS) / H) * H;
      const want = hoursIn(from, Math.min(to, last));
      if (!want.length) return [];

      const rows = await db
        .select()
        .from(priceHours)
        .where(and(eq(priceHours.asset, asset), between(priceHours.hourAt, want[0]!, want.at(-1)!)));
      const have = new Map<number, number | null>(rows.map((r) => [r.hourAt, r.price]));
      const missing = want.filter((h) => !have.has(h));

      const windows = fetchWindows(missing);
      if (windows.length > PRICE_HOURS_MAX_FETCHES) log(`${asset}: ${windows.length} windows needed, fetching ${PRICE_HOURS_MAX_FETCHES}`);
      for (const w of windows.slice(0, PRICE_HOURS_MAX_FETCHES)) {
        let points: [number, number][];
        try {
          // ttl 0: these hours are stored right after, so the in-memory cache adds nothing.
          points = (await cg.rangeHourly(id, Math.floor(w.from / 1000), Math.ceil(w.to / 1000), 0)).prices;
        } catch (e) {
          log(`${asset}: CoinGecko failed, those hours stay missing (${String(e).slice(0, 160)})`);
          continue;
        }
        // Same hour alignment as the market weather (core's buildCloses: nearest whole hour within 10 min).
        const closes = new Map(engine.buildCloses(points).closes.map((c) => [c.t, c.p]));
        const fresh = w.hours.map((h) => ({ asset, hourAt: h, price: closes.get(h) ?? null }));
        for (const f of fresh) have.set(f.hourAt, f.price);
        for (let i = 0; i < fresh.length; i += 1000) await db.insert(priceHours).values(fresh.slice(i, i + 1000)).onConflictDoNothing();
      }
      return want.flatMap((h) => {
        const p = have.get(h);
        return p === null || p === undefined ? [] : [{ t: h, p }];
      });
    },
  };
}

export type PriceHours = ReturnType<typeof createPriceHours>;
