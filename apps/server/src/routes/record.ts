// The trader's record, for the popup's Record tab (mounted under /v1: a session is required).
//   GET /v1/record/rules               active rules, each with its backtest on the trader's past trades
//   GET /v1/record/trades              the latest closed trades (newest first)
//   GET /v1/record/trades/:id/replay   one trade's hourly price chart: 24 h before entry to 72 h after exit
//   GET /v1/record/activity?tz=        what Tilt did: today's counts, the last warning, fires per rule (30 days)
// Each listed trade may carry `spark` (a tiny line from price hours ALREADY stored; never fetches).
// Pure computation on stored data: no AI. The replay may fetch missing CoinGecko hours once (priceHours).
// Fail open: no record / no prices = a plain line ("No price data for this period"), never an error page.
import { and, asc, desc, eq, gte } from "drizzle-orm";
import { Hono } from "hono";
import { backtestRule, readback, type RecordTrade } from "@tilt/core";
import type { AuthVars } from "../auth";
import type { Db } from "../db/client";
import { recordFindings, rules, verdicts } from "../db/schema";
import type { PriceHours } from "../services/priceHours";
import { chartFor } from "../services/replay";
import { ACTIVITY_WINDOW_MS, summarizeActivity } from "../services/activity";
import { SPARK_AFTER_MS, sparkOf, type Spark } from "../services/spark";
import { startOfDay } from "../services/today";
import { RECORD_TRADES_LISTED } from "../config";

/** Shown when the record has no stored trades yet (still being built, or from before trades were stored). */
export const NO_TRADES_YET = "Your record is still being built: backtests and replays appear after the next update.";

/** Price move from the first entry to the exit, in the trade's direction, % (1 decimal). null = no prices on the events. */
export function movePct(t: Pick<RecordTrade, "side" | "events">): number | null {
  const entry = t.events.find((e) => e.kind === "entry")?.price;
  const exit = [...t.events].reverse().find((e) => e.kind === "exit" || e.kind === "liquidation")?.price;
  if (!entry || !exit) return null;
  const pct = ((exit - entry) / entry) * 100 * (t.side === "short" ? -1 : 1);
  return Math.round(pct * 10) / 10;
}

export function recordRoutes(
  db: Db,
  priceHours: PriceHours | undefined,
  log: (m: string) => void = (m) => console.log(`[record-routes] ${m}`),
  now: () => number = Date.now,
) {
  const app = new Hono<AuthVars>();

  async function latestTrades(userId: string): Promise<RecordTrade[] | null> {
    const [row] = await db
      .select({ trades: recordFindings.trades })
      .from(recordFindings)
      .where(eq(recordFindings.userId, userId))
      .orderBy(desc(recordFindings.computedAt))
      .limit(1);
    return row?.trades ?? null;
  }

  app.get("/rules", async (c) => {
    const userId = c.get("userId");
    const [active, trades] = await Promise.all([
      // Active and disabled: My rules lists both (a disabled rule can be turned back on or deleted).
      db.select().from(rules).where(eq(rules.userId, userId)).orderBy(asc(rules.createdAt)),
      latestTrades(userId),
    ]);
    return c.json({
      note: trades ? null : NO_TRADES_YET,
      // `rule` (the trader's own rule JSON) lets the Record tab show its strength and a short title.
      rules: active.map((r) => ({ id: r.id, status: r.status, rule: r.rule, readback: readback(r.rule), backtest: trades ? backtestRule(r.rule, trades) : null })),
    });
  });

  app.get("/trades", async (c) => {
    const trades = await latestTrades(c.get("userId"));
    if (!trades) return c.json({ note: NO_TRADES_YET, trades: [] });
    const list = [...trades]
      .sort((a, b) => b.closeAt - a.closeAt)
      .slice(0, RECORD_TRADES_LISTED)
      .map((t) => ({ id: t.id, asset: t.asset, side: t.side, openAt: t.openAt, closeAt: t.closeAt, severeLoss: t.severeLoss, liquidated: t.liquidated, netPnl: t.netPnl, movePct: movePct(t) }));
    // Sparklines from stored hours only. Any trouble: no sparkline, the list still answers.
    const sparks = await Promise.all(
      list.map(async (t): Promise<Spark | null> => {
        if (!priceHours) return null;
        try {
          return sparkOf(await priceHours.cached(t.asset, t.openAt - 3_600_000, t.closeAt + SPARK_AFTER_MS), t.openAt, t.closeAt);
        } catch (e) {
          log(`spark failed: ${String(e).slice(0, 160)}`);
          return null;
        }
      }),
    );
    return c.json({ note: null, trades: list.map((t, i) => (sparks[i] ? { ...t, spark: sparks[i] } : t)) });
  });

  app.get("/activity", async (c) => {
    const tz = c.req.query("tz") || "UTC";
    const t = now();
    let dayStart: number;
    try {
      dayStart = startOfDay(t, tz);
    } catch {
      return c.json({ error: "unknown time zone" }, 400);
    }
    const since = new Date(Math.min(dayStart, t - ACTIVITY_WINDOW_MS));
    const rows = await db
      .select({ verdict: verdicts.verdict, actions: verdicts.actions, fired: verdicts.fired, decidedAt: verdicts.decidedAt })
      .from(verdicts)
      .where(and(eq(verdicts.userId, c.get("userId")), gte(verdicts.decidedAt, since)));
    return c.json(summarizeActivity(rows.map((r) => ({ ...r, decidedAt: r.decidedAt.getTime() })), dayStart, t));
  });

  app.get("/trades/:id/replay", async (c) => {
    const trades = await latestTrades(c.get("userId"));
    const trade = trades?.find((t) => t.id === c.req.param("id"));
    if (!trade) return c.json({ error: "no such trade in your record" }, 404);
    return c.json(await chartFor(trade, priceHours, log));
  });

  return app;
}
