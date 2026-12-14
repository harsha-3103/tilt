// Layer 1, the market weather: volatility / trend / mood per asset, from 720 days of CoinGecko hourly
// prices, replayed with core's engine (the math lab's code, parity-tested). The latest row per asset
// is stored in market_weather; /v1/context ships it, and its σ feeds chase_z at click time.
//
// Rides the snapshot job: it runs after each snapshot refresh, so it sleeps when nobody uses the app.
// Work happens at most once per hour (the hourly close is the smallest unit the engine reads).
//
// Budget: first run after a restart = 8 windows × 3 assets + 1 Fear & Greed = 25 calls. After that,
// 1 window per asset + 1 Fear & Greed = 4 calls per active hour (≤ 2.9k/month).
import { engine } from "@tilt/core";
import type { Db } from "../db/client";
import { marketWeather } from "../db/schema";
import { COIN_IDS, type CoinGecko } from "../services/coingecko";
import { WEATHER_FETCH_CACHE_MS, WINDOW_DAYS } from "../config";
export { WINDOW_DAYS };

const MIN = 60_000;
const H = 3_600_000;
const DAY = 86_400_000;
/** Spec (v2.4.1 addendum Q1): 720 days, so the last 360 days have a full 360-day baseline. */
export const HISTORY_DAYS = 720;
/** /v1/context leaves the weather out if its hour is older than this (a stalled job, not a guess). */
export const WEATHER_MAX_AGE_MS = 3 * H;

type Point = [ms: number, price: number];

/**
 * Replace everything from `from` on with the freshly fetched window. Points before it are history
 * that never changes; the window's own points are CoinGecko's latest word on those hours.
 */
export function mergeWindow(points: Point[], fresh: Point[], from: number): Point[] {
  return [...points.filter((p) => p[0] < from), ...fresh].sort((a, b) => a[0] - b[0]);
}

/** The weather inputs the extension uses for one asset (see core's EngineInputs.weather). */
export function weatherInput(row: engine.HourRow) {
  return {
    volatility: row.vol === "unknown" ? null : row.vol,
    trend: row.trend === "unknown" ? null : row.trend,
    mood: row.zone,
    sigma: row.warmup ? null : row.sigma,
    hourAt: row.t,
  };
}

export interface WeatherJobOptions {
  db: Db;
  cg: CoinGecko;
  now?: () => number;
  log?: (msg: string) => void;
  symbols?: string[];
}

export function createWeatherJob(opts: WeatherJobOptions) {
  const { db, cg } = opts;
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((m: string) => console.log(`[weather] ${m}`));
  const symbols = opts.symbols ?? Object.keys(COIN_IDS);
  const points: Record<string, Point[]> = {};
  const rows: Record<string, Map<number, engine.HourRow>> = {};
  let doneHour: number | null = null;
  let running: Promise<void> | undefined;

  async function loadAsset(s: string, hour: number) {
    const id = COIN_IDS[s]!;
    if (!points[s]) {
      const all: Point[] = [];
      for (let k = 0; k < HISTORY_DAYS / WINDOW_DAYS; k++) {
        const to = hour - k * WINDOW_DAYS * DAY;
        all.push(...(await cg.rangeHourly(id, (to - WINDOW_DAYS * DAY) / 1000, to / 1000, WEATHER_FETCH_CACHE_MS)).prices);
      }
      points[s] = all.sort((a, b) => a[0] - b[0]);
    } else {
      const from = hour - WINDOW_DAYS * DAY;
      const fresh = (await cg.rangeHourly(id, from / 1000, hour / 1000, WEATHER_FETCH_CACHE_MS)).prices;
      // Keep 720 days: drop what slid out of the window.
      points[s] = mergeWindow(points[s], fresh, from).filter((p) => p[0] >= hour - HISTORY_DAYS * DAY);
    }
  }

  async function doRefresh(): Promise<void> {
    const t = now();
    const hour = Math.floor(t / H) * H;
    if (doneHour === hour) return;
    const before = cg.calls();
    const loaded = await Promise.allSettled(symbols.map((s) => loadAsset(s, hour)));
    loaded.forEach((r, i) => {
      if (r.status === "rejected") log(`${symbols[i]} history failed, keeping the last weather: ${String(r.reason).slice(0, 200)}`);
    });
    let fg: engine.FgPoint[] = [];
    try {
      fg = engine.fgPoints((await cg.fearGreedAll(WEATHER_FETCH_CACHE_MS)).fear_and_greed);
    } catch (e) {
      log(`Fear & Greed failed: mood unknown this hour (${String(e).slice(0, 160)})`);
    }
    for (const s of symbols) {
      if (!points[s]?.length) continue;
      const replay = engine.replayAsset(points[s], fg);
      rows[s] = new Map(replay.rows.map((r) => [r.t, r]));
      const last = replay.rows.at(-1);
      if (!last) continue;
      await db
        .insert(marketWeather)
        .values({ asset: s, hourAt: new Date(last.t), row: last, computedAt: new Date(t) })
        .onConflictDoUpdate({ target: marketWeather.asset, set: { hourAt: new Date(last.t), row: last, computedAt: new Date(t) } });
    }
    if (loaded.every((r) => r.status === "fulfilled")) doneHour = hour;
    log(`weather for ${new Date(hour).toISOString()} (${cg.calls() - before} CoinGecko calls)`);
  }

  function refresh(): Promise<void> {
    running ??= doRefresh().finally(() => (running = undefined));
    return running;
  }

  return {
    refresh,
    /** All replayed hours per asset, for the record job (empty until the first refresh). */
    rows: () => rows,
    /** The stored latest weather per asset (survives restarts; works across server instances). */
    async latest(): Promise<Record<string, engine.HourRow>> {
      const all = await db.select().from(marketWeather);
      return Object.fromEntries(all.map((r) => [r.asset, r.row]));
    },
  };
}

export type WeatherJob = ReturnType<typeof createWeatherJob>;
