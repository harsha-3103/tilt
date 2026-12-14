// The trader's record, for the popup's Record tab (mounted under /v1: a session is required).
//   GET /v1/record/rules               active rules, each with its backtest on the trader's past trades
//   GET /v1/record/trades              the latest closed trades (newest first)
//   GET /v1/record/trades/:id/replay   one trade's hourly price chart: 24 h before entry to 24 h after exit
// Pure computation on stored data: no AI. The replay may fetch missing CoinGecko hours once (priceHours).
// Fail open: no record / no prices = a plain line ("No price data for this period"), never an error page.
import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { backtestRule, buildReplay, readback, replayWindow, type RecordTrade } from "@tilt/core";
import type { AuthVars } from "../auth";
import type { Db } from "../db/client";
import { recordFindings, rules } from "../db/schema";
import type { PriceHours } from "../services/priceHours";
import { RECORD_TRADES_LISTED } from "../config";

/** Shown when the record has no stored trades yet (still being built, or from before trades were stored). */
export const NO_TRADES_YET = "Your record is still being built: backtests and replays appear after the next update.";

export function recordRoutes(db: Db, priceHours: PriceHours | undefined, log: (m: string) => void = (m) => console.log(`[record-routes] ${m}`)) {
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
      db.select().from(rules).where(and(eq(rules.userId, userId), eq(rules.status, "active"))),
      latestTrades(userId),
    ]);
    return c.json({
      note: trades ? null : NO_TRADES_YET,
      rules: active.map((r) => ({ id: r.id, readback: readback(r.rule), backtest: trades ? backtestRule(r.rule, trades) : null })),
    });
  });

  app.get("/trades", async (c) => {
    const trades = await latestTrades(c.get("userId"));
    if (!trades) return c.json({ note: NO_TRADES_YET, trades: [] });
    const list = [...trades]
      .sort((a, b) => b.closeAt - a.closeAt)
      .slice(0, RECORD_TRADES_LISTED)
      .map((t) => ({ id: t.id, asset: t.asset, side: t.side, openAt: t.openAt, closeAt: t.closeAt, severeLoss: t.severeLoss, liquidated: t.liquidated, netPnl: t.netPnl }));
    return c.json({ note: null, trades: list });
  });

  app.get("/trades/:id/replay", async (c) => {
    const trades = await latestTrades(c.get("userId"));
    const trade = trades?.find((t) => t.id === c.req.param("id"));
    if (!trade) return c.json({ error: "no such trade in your record" }, 404);
    let prices: Awaited<ReturnType<PriceHours["series"]>> = [];
    try {
      if (priceHours) {
        const w = replayWindow(trade);
        prices = await priceHours.series(trade.asset, w.from, w.to);
      }
    } catch (e) {
      // Fail open: the chart says "No price data for this period".
      log(`replay prices failed: ${String(e).slice(0, 200)}`);
    }
    return c.json(buildReplay(trade, prices, "coingecko"));
  });

  return app;
}
