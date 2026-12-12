// The CoinGecko market picture for SOL, ETH, BTC, refreshed in tiers and stored in market_snapshots.
//
//   part          what                                         refresh
//   prices        simple/price (the "now" price)                1 min
//   charts        market_chart 24 h, 5-min steps (per coin)    5 min   -> run-up 1h/4h, volatility
//   derivatives   derivatives/underlyings, all pages           5 min   -> funding crowding, OI change 24h
//   trending      search/trending                               15 min
//   fearGreed     global fear & greed (a daily number)         60 min
//
// The job ticks every minute, but only while someone uses the app: if no /v1/context call came in the
// last 10 minutes it sleeps, and the next /v1/context call wakes it with an immediate refresh.
// A part that fails keeps its last good value (with its old fetch time); /v1/context drops parts too old.
//
// Budget, if someone is active 24/7 (30 days): prices 43.2k + charts 25.9k + derivatives 60.5k
// (7 pages of 250 coins, measured 9 Dec) + trending 2.9k + fear & greed 0.7k = ~133k calls/month of the
// 500k credit. Asleep = 0. Account value adds 1 wallet-balances call per user per minute of use.
//
// Why 5 min for derivatives: measured 9 Dec, CoinGecko's underlyings values changed every 2-5 min
// (irregular; HTTP cache 30 s). Polling faster would mostly re-read the same numbers.
import { desc } from "drizzle-orm";
import type { AssetMarket, MarketSnapshot } from "@tilt/core";
import type { Db } from "../db/client";
import { marketSnapshots, type SnapshotPart } from "../db/schema";
import { COIN_IDS, UNDERLYINGS_PER_PAGE, type CoinGecko, type Underlying } from "../services/coingecko";

const MIN = 60_000;
export const REFRESH_MS: Record<SnapshotPart, number> = {
  prices: 1 * MIN,
  charts: 5 * MIN,
  derivatives: 5 * MIN,
  trending: 15 * MIN,
  fearGreed: 60 * MIN,
};
export const TICK_MS = MIN;
export const IDLE_AFTER_MS = 10 * MIN;
/** Safety cap on derivatives pages (about 250 coins each). */
const MAX_UNDERLYING_PAGES = 10;

type Point = [ms: number, price: number];

// ---------- pure calculations (unit-tested) ----------

/** The chart price at time t: the last point at or before t, if it's within `toleranceMs` of t. */
export function priceAt(chart: Point[], t: number, toleranceMs = 10 * MIN): number | undefined {
  let best: Point | undefined;
  for (const p of chart) if (p[0] <= t && (!best || p[0] > best[0])) best = p;
  return best && t - best[0] <= toleranceMs ? best[1] : undefined;
}

/**
 * % move over `hours`, ending NOW. "Now" is the latest 1-minute simple/price (so a spike in the
 * last few minutes is never missed); the chart only supplies the earlier price.
 */
export function runUpPct(now: { price: number; at: number }, chart: Point[], hours: number): number | undefined {
  const before = priceAt(chart, now.at - hours * 60 * MIN);
  return before ? ((now.price - before) / before) * 100 : undefined;
}

/**
 * Typical 1-hour move over the last 24 h: the standard deviation of hourly % returns, built from the
 * 5-minute chart (one price per hour). Undefined if the chart has gaps (fewer than 20 returns).
 */
export function hourlyVolatilityPct(chart: Point[], end: number): number | undefined {
  const returns: number[] = [];
  for (let h = 24; h >= 1; h--) {
    const a = priceAt(chart, end - h * 60 * MIN);
    const b = priceAt(chart, end - (h - 1) * 60 * MIN);
    if (a && b) returns.push(((b - a) / a) * 100);
  }
  if (returns.length < 20) return undefined;
  const mean = returns.reduce((s, r) => s + r, 0) / returns.length;
  const variance = returns.reduce((s, r) => s + (r - mean) ** 2, 0) / (returns.length - 1);
  return Math.sqrt(variance);
}

/**
 * Where this coin's funding rate ranks among ALL coins' (0 = lowest, 100 = highest). Unit-free on
 * purpose: CoinGecko doesn't document funding_rate's unit or interval, but a rank doesn't need one.
 * High = longs pay the most = longs are crowded.
 */
export function fundingPercentile(rows: Underlying[], coinId: string): number | undefined {
  const rates = rows.map((r) => r.funding_rate).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const mine = rows.find((r) => r.id === coinId)?.funding_rate;
  if (typeof mine !== "number" || rates.length < 10) return undefined;
  const below = rates.filter((r) => r < mine).length;
  const equal = rates.filter((r) => r === mine).length;
  return ((below + equal / 2) / rates.length) * 100;
}

// ---------- the job ----------

interface State {
  prices?: { values: Record<string, { price: number; at: number }>; fetchedAt: number };
  charts?: { bySymbol: Record<string, Point[]>; fetchedAt: number };
  derivatives?: { bySymbol: Record<string, { fundingCrowdingPct?: number; oiChange24hPct?: number }>; fetchedAt: number };
  trending?: { symbols: string[]; fetchedAt: number };
  fearGreed?: { value: number; label: string; at: number; fetchedAt: number };
}

export interface SnapshotJobOptions {
  db: Db;
  cg: CoinGecko;
  now?: () => number;
  log?: (msg: string) => void;
  /** Symbols to watch. Default: every coin in COIN_IDS. */
  symbols?: string[];
  /**
   * Runs after each refresh, without being waited for (the hourly weather job rides this cycle, so
   * it sleeps when the app does). Its errors are logged, never thrown.
   */
  afterRefresh?: () => Promise<void>;
}

/** The point nearest to t, if it's within `toleranceMs` (either side). */
export function nearestPoint(chart: Point[], t: number, toleranceMs: number): Point | undefined {
  let best: Point | undefined;
  for (const p of chart) if (Math.abs(p[0] - t) <= toleranceMs && (!best || Math.abs(p[0] - t) < Math.abs(best[0] - t))) best = p;
  return best;
}

export function createSnapshotJob(opts: SnapshotJobOptions) {
  const { db, cg } = opts;
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((m: string) => console.log(`[snapshot] ${m}`));
  const symbols = opts.symbols ?? Object.keys(COIN_IDS);
  const state: State = {};
  let lastActive = -Infinity;
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  const due = (part: SnapshotPart, t: number) => {
    const s = state[part];
    // Asking CoinGecko a few seconds early is fine: the tick interval can drift slightly.
    return !s || t - s.fetchedAt >= REFRESH_MS[part] - 5_000;
  };
  // Cache TTL just under the tier: the tier decides when to ask; the cache only absorbs duplicates.
  const ttl = (part: SnapshotPart) => REFRESH_MS[part] - 10_000;

  const fetchers: Record<SnapshotPart, (t: number) => Promise<void>> = {
    prices: async (t) => {
      const ids = symbols.map((s) => COIN_IDS[s]!);
      const raw = await cg.simplePrices(ids, ttl("prices"));
      const values: Record<string, { price: number; at: number }> = {};
      for (const s of symbols) {
        const r = raw[COIN_IDS[s]!];
        if (typeof r?.usd === "number") values[s] = { price: r.usd, at: (r.last_updated_at ?? t / 1000) * 1000 };
      }
      state.prices = { values, fetchedAt: t };
    },
    charts: async (t) => {
      const bySymbol: Record<string, Point[]> = {};
      await Promise.all(
        symbols.map(async (s) => {
          bySymbol[s] = (await cg.marketChartDay(COIN_IDS[s]!, ttl("charts"))).prices ?? [];
        }),
      );
      state.charts = { bySymbol, fetchedAt: t };
    },
    derivatives: async (t) => {
      const rows: Underlying[] = [];
      for (let page = 1; page <= MAX_UNDERLYING_PAGES; page++) {
        const got = await cg.underlyings(page, ttl("derivatives"));
        rows.push(...got);
        if (got.length < UNDERLYINGS_PER_PAGE) break;
      }
      const bySymbol: NonNullable<State["derivatives"]>["bySymbol"] = {};
      for (const s of symbols) {
        const row = rows.find((r) => r.id === COIN_IDS[s]);
        bySymbol[s] = {
          fundingCrowdingPct: fundingPercentile(rows, COIN_IDS[s]!),
          oiChange24hPct: row?.open_interest_change_percentage_24h ?? undefined,
        };
      }
      state.derivatives = { bySymbol, fetchedAt: t };
    },
    trending: async (t) => {
      const raw = await cg.trending(ttl("trending"));
      state.trending = { symbols: raw.coins.map((c) => c.item.symbol.toUpperCase()), fetchedAt: t };
    },
    fearGreed: async (t) => {
      const raw = await cg.fearGreed(ttl("fearGreed"));
      const last = raw.fear_and_greed.at(-1);
      if (last) state.fearGreed = { at: last[0], value: last[1], label: last[2], fetchedAt: t };
    },
  };

  /** Builds the snapshot from whatever parts we have. Missing inputs stay undefined. */
  function compose(): { prices: Record<string, number>; market: MarketSnapshot; fetchedAt: Partial<Record<SnapshotPart, number>> } {
    const prices: Record<string, number> = {};
    const assets: Record<string, AssetMarket> = {};
    for (const s of symbols) {
      const p = state.prices?.values[s];
      const chart = state.charts?.bySymbol[s];
      const d = state.derivatives?.bySymbol[s];
      const a: AssetMarket = {};
      if (p) prices[s] = p.price;
      if (p && chart) {
        a.runUp1hPct = runUpPct(p, chart, 1);
        a.runUp4hPct = runUpPct(p, chart, 4);
      }
      if (chart?.length) a.volatilityPct = hourlyVolatilityPct(chart, chart.at(-1)![0]);
      if (d) {
        a.fundingCrowdingPct = d.fundingCrowdingPct;
        a.oiChange24hPct = d.oiChange24hPct;
      }
      const rank = state.trending?.symbols.indexOf(s);
      if (rank !== undefined && rank >= 0) a.trendingRank = rank + 1;
      // JSON drops undefined anyway; removing them keeps the stored row honest and small.
      assets[s] = Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined)) as AssetMarket;
    }
    const market: MarketSnapshot = { assets, at: now() };
    if (state.trending) market.trending = state.trending.symbols;
    if (state.fearGreed) market.fearGreed = { value: state.fearGreed.value, label: state.fearGreed.label, at: state.fearGreed.at };
    const fetchedAt: Partial<Record<SnapshotPart, number>> = {};
    for (const part of Object.keys(REFRESH_MS) as SnapshotPart[]) {
      const f = state[part]?.fetchedAt;
      if (f !== undefined) fetchedAt[part] = f;
    }
    return { prices, market, fetchedAt };
  }

  async function doRefresh(): Promise<void> {
    const t = now();
    const parts = (Object.keys(REFRESH_MS) as SnapshotPart[]).filter((p) => due(p, t));
    const before = cg.calls();
    const results = await Promise.allSettled(parts.map((p) => fetchers[p](t)));
    results.forEach((r, i) => {
      if (r.status === "rejected") log(`${parts[i]} failed, keeping the last value: ${String(r.reason).slice(0, 200)}`);
    });
    if (!state.prices) return; // nothing worth storing yet
    const snap = compose();
    await db.insert(marketSnapshots).values({ takenAt: new Date(t), ...snap });
    log(`refreshed ${parts.join(", ") || "nothing due"} (${cg.calls() - before} CoinGecko calls)`);
    opts.afterRefresh?.().catch((e) => log(`after-refresh work failed: ${String(e).slice(0, 200)}`));
  }

  /** One refresh at a time: a second caller waits for the one already running. */
  function refresh(): Promise<void> {
    running ??= doRefresh().finally(() => (running = undefined));
    return running;
  }

  const asleep = () => now() - lastActive >= IDLE_AFTER_MS;

  return {
    refresh,
    asleep,
    /**
     * Called by /v1/context. Marks the app as in use. If the job was asleep, refreshes now and
     * returns that refresh, so the caller can wait for fresh data.
     */
    touch(): Promise<void> | undefined {
      const wasAsleep = asleep();
      lastActive = now();
      return wasAsleep ? refresh() : undefined;
    },
    /** One timer tick: refresh what's due, unless nobody has used the app for 10 minutes. */
    async tick(): Promise<"asleep" | "refreshed"> {
      if (asleep()) return "asleep";
      await refresh();
      return "refreshed";
    },
    start() {
      timer ??= setInterval(() => {
        this.tick().catch((e) => log(`tick failed: ${String(e).slice(0, 200)}`));
      }, TICK_MS);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
    /** The 5-minute chart price nearest to t (±toleranceMs), from the last chart fetch (memory only). */
    chartPriceNear(symbol: string, t: number, toleranceMs: number): { price: number; at: number } | undefined {
      const p = nearestPoint(state.charts?.bySymbol[symbol] ?? [], t, toleranceMs);
      return p ? { price: p[1], at: p[0] } : undefined;
    },
    /** The newest stored snapshot row, or undefined if none yet. */
    async latest() {
      const [row] = await db.select().from(marketSnapshots).orderBy(desc(marketSnapshots.takenAt)).limit(1);
      return row;
    },
  };
}

export type SnapshotJob = ReturnType<typeof createSnapshotJob>;
