// GET /v1/context?tz=Asia/Kolkata  -> everything the extension needs for a check, in ONE call:
//   context  exactly core's FactContext (positions, account value, prices, today, market)
//   rules    the trader's active rules
//   notes    why a missing value is missing, and that the account value is approximate
// PUT /v1/account {manualAccountValueUsd: number | null}  -> set or clear the manual account value
//
// Missing input = the field is left out (never filled in): the checker then skips rules needing it.
//
// v3-minimal engine (additive; older extensions ignore it):
//   context.engine   EngineInputs: weather per asset, price ~60 min ago, last losing close, previous
//                    opening sizes, today's first account value. The extension computes the
//                    action-dependent facts from these at click time.
//   findings         the latest stored record (Layer 3) with computedAt, or null; notes.engine says why.
import { and, asc, between, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { CUSTODIES, engine, type AssetFreshness, type AssetMarket, type EngineInputs, type FactContext, type MarketSnapshot, type Rule } from "@tilt/core";
import type { AuthVars } from "../auth";
import type { Db } from "../db/client";
import { marketSnapshots, rules, type SnapshotPart } from "../db/schema";
import type { SnapshotJob } from "../jobs/marketSnapshot";
import { WEATHER_MAX_AGE_MS, weatherInput, type WeatherJob } from "../jobs/marketWeather";
import type { RecordJob } from "../jobs/record";
import type { DayStart } from "../services/dayStart";
import type { PriceHours } from "../services/priceHours";
import type { Account } from "../services/account";
import { COIN_IDS, withAttribution } from "../services/coingecko";
import { toFactPosition, type Positions, type WalletPositions } from "../services/positions";
import { startOfDay, type Today, type TodayAnswer } from "../services/today";
import { WAKE_WAIT_MS } from "../config";
export { WAKE_WAIT_MS };

export interface LiveServices {
  job: SnapshotJob;
  positions: Positions;
  today: Today;
  account: Account;
  /** The v3-minimal engine services. Each is optional: missing = its inputs are left out, with a note. */
  weather?: WeatherJob;
  record?: RecordJob;
  /** Hourly prices for trade replays (stored once). Missing = replays say "No price data for this period". */
  priceHours?: PriceHours;
  dayStart?: DayStart;
  /**
   * USD price per Solana mint (CoinGecko onchain). Used only for pool tokens with no symbol price,
   * so a trade paid in that token still gets a leverage. Missing = those collateral values stay unknown.
   */
  tokenPrices?: (mints: string[]) => Promise<Record<string, number>>;
}

/**
 * "Price 60 min ago" (owner's decision): the 1-min snapshot within ±3 min, else the 5-min chart within ±3 min.
 * Both numbers are core's (engine/constants.ts), so the live chase_z and the record's T3 measure the same thing.
 */
export const PRICE_AGO_MS = engine.PRICE_AGO_MS;
export const PRICE_AGO_TOLERANCE_MS = engine.PRICE_AGO_TOLERANCE_MS;

/** Pure: the best 1-minute snapshot price per symbol for `target`, from stored rows. */
export function snapshotPriceNear(rows: { prices: Record<string, number>; fetchedAt: Partial<Record<SnapshotPart, number>> }[], target: number, tolerance = PRICE_AGO_TOLERANCE_MS) {
  const out: Record<string, { price: number; at: number }> = {};
  for (const r of rows) {
    const at = r.fetchedAt.prices;
    if (at === undefined || Math.abs(at - target) > tolerance) continue;
    for (const [sym, price] of Object.entries(r.prices)) {
      const prev = out[sym];
      if (!prev || Math.abs(at - target) < Math.abs(prev.at - target)) out[sym] = { price, at };
    }
  }
  return out;
}

const age = (t: number, now: number) => (now - t < 3_600_000 ? `${Math.round((now - t) / MIN)} min` : `${Math.round((now - t) / 3_600_000)} h`);
const limit = (ms: number) => (ms < 3_600_000 ? `${ms / MIN} min` : `${ms / 3_600_000} h`);

/**
 * Per asset: is the CoinGecko data behind the facts usable? Uses the limits /v1/context already
 * applies (MAX_AGE_MS.prices for the 1-minute price, WEATHER_MAX_AGE_MS for the hourly weather;
 * the weather row's mood already applies the engine's 36 h Fear & Greed rule). No new thresholds.
 */
export function assetFreshness(row: Row | undefined, weather: Record<string, engine.HourRow> | undefined, now: number, symbols: string[]): Record<string, AssetFreshness> {
  const out: Record<string, AssetFreshness> = {};
  for (const sym of symbols) {
    const priceAt = row && row.prices[sym] !== undefined ? row.fetchedAt.prices : undefined;
    const weatherAt = weather?.[sym]?.t;
    const price = { ...(priceAt !== undefined ? { at: priceAt } : {}), limitMs: MAX_AGE_MS.prices, ok: priceAt !== undefined && now - priceAt <= MAX_AGE_MS.prices };
    const wx = { ...(weatherAt !== undefined ? { at: weatherAt } : {}), limitMs: WEATHER_MAX_AGE_MS, ok: weatherAt !== undefined && now - weatherAt <= WEATHER_MAX_AGE_MS };
    const why: string[] = [];
    if (priceAt === undefined) why.push("no price yet");
    else if (!price.ok) why.push(`price ${age(priceAt, now)} old (limit ${limit(MAX_AGE_MS.prices)})`);
    if (weatherAt === undefined) why.push("no weather yet");
    else if (!wx.ok) why.push(`weather ${age(weatherAt, now)} old (limit ${limit(WEATHER_MAX_AGE_MS)})`);
    const times = [priceAt, weatherAt].filter((t): t is number => t !== undefined);
    out[sym] = {
      ...(times.length ? { updatedAt: Math.max(...times) } : {}),
      source: "CoinGecko",
      status: !times.length ? "unavailable" : price.ok && wx.ok ? "usable" : "stale",
      parts: { price, weather: wx },
      ...(why.length ? { reason: why.join("; ") } : {}),
    };
  }
  return out;
}

/** Builds EngineInputs + the stored findings. Throws only on a programming error (caught by the caller). */
async function engineBlock(db: Db, live: LiveServices, userId: string, wallet: string, tz: string, t: number, ctx: FactContext, todayLastClose: number | null) {
  const eng: EngineInputs = {};
  const why: string[] = [];

  let weatherRows: Record<string, engine.HourRow> | undefined;
  if (live.weather) {
    const latest = await live.weather.latest();
    weatherRows = latest;
    for (const [asset, row] of Object.entries(latest)) {
      if (t - row.t > WEATHER_MAX_AGE_MS) why.push(`${asset} weather is ${Math.round((t - row.t) / 3_600_000)} h old: left out`);
      else (eng.weather ??= {})[asset] = weatherInput(row);
    }
    if (!Object.keys(latest).length) why.push("no market weather computed yet");
  } else why.push("market weather not configured");

  const target = t - PRICE_AGO_MS;
  const rows = await db
    .select({ prices: marketSnapshots.prices, fetchedAt: marketSnapshots.fetchedAt })
    .from(marketSnapshots)
    .where(between(marketSnapshots.takenAt, new Date(target - 2 * PRICE_AGO_TOLERANCE_MS), new Date(target + 2 * PRICE_AGO_TOLERANCE_MS)));
  const snap = snapshotPriceNear(rows, target);
  for (const sym of Object.keys(ctx.prices ?? {})) {
    const s1 = snap[sym];
    const s5 = s1 ? undefined : live.job.chartPriceNear(sym, target, PRICE_AGO_TOLERANCE_MS);
    if (s1) (eng.price60mAgo ??= {})[sym] = { ...s1, source: "1m" };
    else if (s5) (eng.price60mAgo ??= {})[sym] = { ...s5, source: "5m" };
    else why.push(`${sym}: no price within ±3 min of an hour ago`);
  }

  let findings = null;
  if (live.record) {
    const rec = await live.record.latest(userId);
    if (rec) {
      findings = { engineVersion: rec.engineVersion, computedAt: rec.computedAt.getTime(), seed: rec.seed, json: rec.json };
      eng.previousOpenings = rec.inputs.previousOpenings;
    } else why.push("no record computed yet");
    // The record's last losing close, or a newer one the today service saw.
    const lastLoss = Math.max(rec?.inputs.lastLosingCloseAt ?? -Infinity, ctx.today?.lastLossAt ?? -Infinity);
    if (Number.isFinite(lastLoss)) eng.lastLosingCloseAt = lastLoss;
    else if (rec) eng.lastLosingCloseAt = null;
    const due = await live.record.due(userId, todayLastClose);
    if (due) {
      void live.record.start(userId, wallet, tz, due);
      why.push(`record refreshing in the background (${due})`);
    }
  } else why.push("record not configured");

  if (live.dayStart) {
    const ds = await live.dayStart.get(userId, tz, ctx.accountValueUsd);
    if (ds) eng.dayStart = ds;
    else why.push("no account value seen today yet: daily trading damage (realised) unknown");
  }

  return { eng, findings, why, weatherRows };
}

const MIN = 60_000;
/** Older than this, a part of the snapshot is left out instead of served stale. */
export const MAX_AGE_MS: Record<SnapshotPart, number> = {
  prices: 3 * MIN,
  charts: 15 * MIN,
  derivatives: engine.DERIV_STALE_MS,
  trending: 45 * MIN,
  fearGreed: 3 * 60 * MIN,
};

type Row = { prices: Record<string, number>; market: MarketSnapshot; fetchedAt: Partial<Record<SnapshotPart, number>> };

/** Keep only the parts of the stored snapshot that are fresh enough; say which ones were dropped. */
export function freshMarket(row: Row | undefined, now: number) {
  const stale: string[] = [];
  if (!row) return { stale: ["no market snapshot yet"] };
  const fresh = (p: SnapshotPart) => {
    const at = row.fetchedAt[p];
    const ok = at !== undefined && now - at <= MAX_AGE_MS[p];
    if (!ok) stale.push(at === undefined ? `${p}: never fetched` : `${p}: ${Math.round((now - at) / MIN)} min old`);
    return ok;
  };
  const [prices, charts, derivatives, trending, fearGreed] = (["prices", "charts", "derivatives", "trending", "fearGreed"] as const).map(fresh);

  const assets: Record<string, AssetMarket> = {};
  for (const [sym, a] of Object.entries(row.market.assets)) {
    const out: AssetMarket = {};
    // Run-up uses "now" from prices AND the earlier price from charts: both must be fresh.
    if (prices && charts) {
      if (a.runUp1hPct !== undefined) out.runUp1hPct = a.runUp1hPct;
      if (a.runUp4hPct !== undefined) out.runUp4hPct = a.runUp4hPct;
    }
    if (charts && a.volatilityPct !== undefined) out.volatilityPct = a.volatilityPct;
    if (derivatives) {
      if (a.fundingCrowdingPct !== undefined) out.fundingCrowdingPct = a.fundingCrowdingPct;
      if (a.oiChange24hPct !== undefined) out.oiChange24hPct = a.oiChange24hPct;
    }
    if (trending && a.trendingRank !== undefined) out.trendingRank = a.trendingRank;
    assets[sym] = out;
  }
  const market: MarketSnapshot = { assets, ...(row.market.at !== undefined ? { at: row.market.at } : {}) };
  if (trending && row.market.trending) market.trending = row.market.trending;
  if (fearGreed && row.market.fearGreed) market.fearGreed = row.market.fearGreed;
  return { prices: prices ? row.prices : undefined, market, stale };
}

function validZone(tz: string): boolean {
  try {
    startOfDay(0, tz);
    return true;
  } catch {
    return false;
  }
}

export function contextRoutes(db: Db, live: LiveServices, now: () => number) {
  const app = new Hono<AuthVars>();

  app.get("/", async (c) => {
    const tz = c.req.query("tz") ?? "UTC";
    if (!validZone(tz)) return c.json({ error: `unknown time zone "${tz}" (use an IANA name like Asia/Kolkata)` }, 400);
    const userId = c.get("userId");
    const wallet = c.get("wallet");

    // Wake the snapshot job if it was asleep, and give the fresh data a few seconds to land.
    const wake = live.job.touch();
    if (wake) await Promise.race([wake.catch(() => undefined), new Promise((r) => setTimeout(r, WAKE_WAIT_MS))]);

    const notes: Record<string, string | string[]> = {};
    const [row, positions, ruleRows] = await Promise.all([
      live.job.latest(),
      live.positions.get(wallet).catch((e): undefined => {
        notes.positions = `couldn't read positions from chain: ${String(e).slice(0, 160)}`;
        return undefined;
      }),
      db.select().from(rules).where(and(eq(rules.userId, userId), eq(rules.status, "active"))).orderBy(asc(rules.createdAt)),
    ]);
    const { prices, market, stale } = freshMarket(row, now());
    if (stale.length) notes.market = stale;

    const [account, today] = await Promise.all([
      live.account.value(userId, wallet, positions?.open, prices),
      positions
        ? live.today.get(wallet, positions.accounts, tz)
        : Promise.resolve<TodayAnswer>({ reason: "positions unavailable, so trade history wasn't read" }),
    ]);
    if (account.valueUsd !== undefined) notes.accountValue = account.note;
    else notes.accountValue = account.reason;
    if (today.reason !== undefined) notes.today = today.reason;

    // Pool tokens (non-stable) with no symbol price: ask CoinGecko onchain by mint, so a trade paid
    // in that token is still valued. Fail open: no price = the collateral stays unknown.
    let tokenPrices: Record<string, number> | undefined;
    const unpriced = CUSTODIES.filter((c) => !c.stable && prices?.[c.symbol] === undefined).map((c) => c.mint);
    if (unpriced.length && live.tokenPrices) {
      tokenPrices = await live.tokenPrices(unpriced).catch((e): undefined => {
        notes.tokenPrices = `couldn't price tokens by mint: ${String(e).slice(0, 120)}`;
        return undefined;
      });
    }

    const context: FactContext = { now: now() };
    if (positions) context.positions = positions.open.map(toFactPosition);
    if (account.valueUsd !== undefined) context.accountValueUsd = account.valueUsd;
    if (prices) context.prices = prices;
    if (today.summary) context.today = today.summary;
    if (market) context.market = market;

    // Fail open: anything wrong in the engine block leaves it out with a reason, never a 500.
    let findings: Awaited<ReturnType<typeof engineBlock>>["findings"] = null;
    let weatherRows: Record<string, engine.HourRow> | undefined;
    try {
      const e = await engineBlock(db, live, userId, wallet, tz, now(), context, today.lastCloseAt ?? null);
      if (Object.keys(e.eng).length) context.engine = e.eng;
      findings = e.findings;
      weatherRows = e.weatherRows;
      if (e.why.length) notes.engine = e.why;
    } catch (err) {
      console.error(err);
      notes.engine = `engine inputs unavailable: ${String(err).slice(0, 160)}`;
    }

    return c.json(
      withAttribution({
        context,
        findings,
        freshness: assetFreshness(row, weatherRows, now(), Object.keys(COIN_IDS)),
        rules: ruleRows.map((r) => r.rule as Rule),
        ...(tokenPrices && Object.keys(tokenPrices).length ? { tokenPrices } : {}),
        account: account.valueUsd !== undefined ? account : undefined,
        positionDetails: positions ? detail(positions) : undefined,
        notes,
        timeZone: tz,
      }),
    );
  });

  return app;
}

/** Extra per-position detail for the UI (partial orders aren't part of the facts). */
const detail = (p: WalletPositions) =>
  p.open.map((o) => ({ address: o.address, asset: o.asset, side: o.side, partialOrders: o.partialOrders }));

const ManualBody = z.object({ manualAccountValueUsd: z.number().positive().max(1e12).nullable() });

export function accountRoutes(live: LiveServices) {
  const app = new Hono<AuthVars>();
  app.put("/", async (c) => {
    const parsed = ManualBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "manualAccountValueUsd must be a positive number, or null to clear it" }, 400);
    await live.account.setManualValue(c.get("userId"), parsed.data.manualAccountValueUsd);
    return c.json({ manualAccountValueUsd: parsed.data.manualAccountValueUsd });
  });
  return app;
}
