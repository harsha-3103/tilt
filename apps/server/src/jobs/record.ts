// Layer 3, the trader's record: episodes → T1-T8 facts → discovery → the findings JSON the coach reads.
// All the maths is core's engine (the math lab's code, parity-tested); this file only gathers inputs
// and stores the result in record_findings, with its engine version, seed and time, plus each closed
// trade's facts and events (for the rule backtest and the trade replay).
//
// When it runs (checked on each /v1/context call, then run in the background, never awaited):
//   - no record yet, or the trader signed in since the last one (a new session row), or
//   - a trade closed after the last record's newest close (the today service saw it),
//   and never more often than once per RECORD_MIN_GAP_MS per trader.
import { desc, eq, max } from "drizzle-orm";
import { buildFindings, engine, recordTrades, type Findings } from "@tilt/core";
import type { Db } from "../db/client";
import { recordFindings, sessions, type RecordInputs } from "../db/schema";
import { SOL_CANDLES_FROM, type PricePoints } from "../services/pricePoints";
import type { WalletHistory } from "../services/walletHistory";
import type { WeatherJob } from "./marketWeather";
import { RECORD_MIN_GAP_MS } from "../config";
export { RECORD_MIN_GAP_MS };

const H = 3_600_000;
/** Fixed, so the same history always gives the same record (the permutation test is seeded). */
export const RECORD_SEED = 1;
/** T2 and the live size_ratio both compare against the previous SIZE_RATIO_WINDOW opening sizes (core). */
const OPENINGS_KEPT = engine.SIZE_RATIO_WINDOW;

/** The click-time inputs that come from the record (core's EngineInputs). */
export function recordInputs(eps: engine.Episode[]): RecordInputs {
  const closed = eps.filter((e) => e.closeAt !== null);
  const losing = closed.filter((e) => e.netPnl !== null && e.netPnl < 0);
  return {
    lastLosingCloseAt: losing.length ? Math.max(...losing.map((e) => e.closeAt!)) : null,
    previousOpenings: [...eps].sort((a, b) => a.openAt - b.openAt).map((e) => e.openingNotional).slice(-OPENINGS_KEPT),
    lastCloseAt: closed.length ? Math.max(...closed.map((e) => e.closeAt!)) : null,
  };
}

export interface RecordJobOptions {
  db: Db;
  history: WalletHistory;
  weather: WeatherJob;
  prices: PricePoints;
  now?: () => number;
  log?: (msg: string) => void;
}

export function createRecordJob(opts: RecordJobOptions) {
  const { db, history, weather, prices } = opts;
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((m: string) => console.log(`[record] ${m}`));
  const running = new Map<string, Promise<void>>();
  /** Last start per user, so failures also respect the gap (no retry storm). */
  const lastStart = new Map<string, number>();

  async function latest(userId: string) {
    const [row] = await db.select().from(recordFindings).where(eq(recordFindings.userId, userId)).orderBy(desc(recordFindings.computedAt)).limit(1);
    return row;
  }

  async function run(userId: string, wallet: string, timeZone: string): Promise<Findings> {
    const t0 = now();
    const h = await history.load(wallet);
    const eps = engine.buildEpisodes(h.txs, h.meta);
    if (!Object.keys(weather.rows()).length) await weather.refresh();
    const times = eps.filter((e) => e.asset === "SOL").flatMap((e) => [e.openAt, e.openAt - H, ...e.stopWidenings.map((w) => w.t)]);
    const priceAt = await prices.lookup(times);
    const ctx = { market: weather.rows(), priceAt, priceFrom: { SOL: SOL_CANDLES_FROM }, tz: timeZone, historyStart: h.meta.truncatedBefore };
    const facts = Object.fromEntries(eps.map((e) => [e.id, engine.episodeFacts(e, eps, ctx)]));
    const findings = buildFindings({ episodes: eps, facts, now: now(), seed: RECORD_SEED, timeZone, history: h.history });
    await db.insert(recordFindings).values({
      userId,
      engineVersion: findings.engineVersion,
      seed: findings.seed,
      computedAt: new Date(findings.computedAt),
      json: findings,
      inputs: recordInputs(eps),
      // Per closed trade: the facts at its open + its events, for the rule backtest and the replay.
      trades: recordTrades(eps, facts),
    });
    log(`${eps.length} episodes from ${h.txs.length} transactions in ${now() - t0} ms${h.notes.length ? ` (${h.notes.join("; ")})` : ""}`);
    return findings;
  }

  return {
    latest,
    run,
    /** Why a new record is due now, or null. */
    async due(userId: string, newestCloseSeen: number | null): Promise<string | null> {
      const t = now();
      if (running.has(userId) || t - (lastStart.get(userId) ?? -Infinity) < RECORD_MIN_GAP_MS) return null;
      const row = await latest(userId);
      if (!row) return "no record yet";
      if (t - row.computedAt.getTime() < RECORD_MIN_GAP_MS) return null;
      const [s] = await db.select({ at: max(sessions.createdAt) }).from(sessions).where(eq(sessions.userId, userId));
      // Both times are the database's own clock (created_at defaults), so server clock skew can't matter.
      if (s?.at && s.at.getTime() > row.createdAt.getTime()) return "signed in since the last record";
      if (newestCloseSeen !== null && newestCloseSeen > (row.inputs.lastCloseAt ?? -Infinity)) return "a trade closed since the last record";
      return null;
    },
    /** Start a run in the background (one per trader at a time). Errors are logged, never thrown. */
    start(userId: string, wallet: string, timeZone: string, why: string): Promise<void> {
      const existing = running.get(userId);
      if (existing) return existing;
      lastStart.set(userId, now());
      log(`starting: ${why}`);
      const p = run(userId, wallet, timeZone)
        .then(() => undefined)
        .catch((e) => log(`failed: ${String(e).slice(0, 300)}`))
        .finally(() => running.delete(userId));
      running.set(userId, p);
      return p;
    },
  };
}

export type RecordJob = ReturnType<typeof createRecordJob>;
