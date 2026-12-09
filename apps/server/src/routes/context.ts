// GET /v1/context?tz=Asia/Kolkata  -> everything the extension needs for a check, in ONE call:
//   context  exactly core's FactContext (positions, account value, prices, today, market)
//   rules    the trader's active rules
//   notes    why a missing value is missing, and that the account value is approximate
// PUT /v1/account {manualAccountValueUsd: number | null}  -> set or clear the manual account value
//
// Missing input = the field is left out (never filled in): the checker then skips rules needing it.
import { and, asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AssetMarket, FactContext, MarketSnapshot, Rule } from "@tilt/core";
import type { AuthVars } from "../auth";
import type { Db } from "../db/client";
import { rules, type SnapshotPart } from "../db/schema";
import type { SnapshotJob } from "../jobs/marketSnapshot";
import type { Account } from "../services/account";
import { withAttribution } from "../services/coingecko";
import { toFactPosition, type Positions, type WalletPositions } from "../services/positions";
import { startOfDay, type Today, type TodayAnswer } from "../services/today";

export interface LiveServices {
  job: SnapshotJob;
  positions: Positions;
  today: Today;
  account: Account;
}

const MIN = 60_000;
/** Older than this, a part of the snapshot is left out instead of served stale. */
export const MAX_AGE_MS: Record<SnapshotPart, number> = {
  prices: 3 * MIN,
  charts: 15 * MIN,
  derivatives: 15 * MIN,
  trending: 45 * MIN,
  fearGreed: 3 * 60 * MIN,
};
/** How long a /v1/context call waits for the wake-up refresh before answering with what it has. */
export const WAKE_WAIT_MS = 8_000;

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

    const context: FactContext = { now: now() };
    if (positions) context.positions = positions.open.map(toFactPosition);
    if (account.valueUsd !== undefined) context.accountValueUsd = account.valueUsd;
    if (prices) context.prices = prices;
    if (today.summary) context.today = today.summary;
    if (market) context.market = market;

    return c.json(
      withAttribution({
        context,
        rules: ruleRows.map((r) => r.rule as Rule),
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
