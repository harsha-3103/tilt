// "Losses today" and "time of last loss", from the trader's own confirmed Jupiter Perps trades.
//
// For each of the wallet's Position accounts touched today: read its transactions (newest first)
// back to the start of the trader's day, decode Jupiter's trade events (core: history.ts), and
// cut them into trades. A trade that closed today but OPENED earlier needs its opening deposit, so
// we keep reading older pages until every trade closed today is complete, up to a cap.
// If anything can't be decoded or valued, the answer is "unknown" with the reason. Never a guess.
import {
  closedTrades,
  perpsEvents,
  todaySummary,
  type ConfirmedTx,
  type OnchainPosition,
  type PerpsEvent,
  type TodaySummary,
} from "@tilt/core";
import type { Rpc } from "./helius";

export const TODAY_TTL_MS = 60_000;
const PAGE = 100;
/** Most transactions we read per position account before giving up on a long-running trade. */
export const MAX_TXS_PER_POSITION = 500;

/** `lastCloseAt`: the newest close today (any result), so the record job can tell a new trade closed. */
export type TodayAnswer = { summary: TodaySummary; lastCloseAt?: number; reason?: undefined } | { summary?: undefined; lastCloseAt?: undefined; reason: string };

/** Midnight in `timeZone` for the day containing `now`, as ms since epoch. Throws on a bad zone. */
export function startOfDay(now: number, timeZone: string): number {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const wall = (t: number) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return { y: +p.year!, m: +p.month!, d: +p.day!, ms: Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) };
  };
  const today = wall(now);
  const midnightAsUtc = Date.UTC(today.y, today.m - 1, today.d);
  // Offset of the zone at that moment (ms ahead of UTC); twice, in case midnight is near a DST change.
  let guess = midnightAsUtc - (wall(midnightAsUtc).ms - midnightAsUtc);
  guess = midnightAsUtc - (wall(guess).ms - guess);
  return guess;
}

interface SigInfo {
  signature: string;
  blockTime?: number | null;
  err: unknown;
}

export function createToday(rpc: Rpc, now: () => number = Date.now) {
  /** Confirmed transactions never change: decoded events are kept for good (bounded). */
  const eventsBySig = new Map<string, PerpsEvent[]>();
  const answers = new Map<string, { at: number; value: Promise<TodayAnswer> }>();

  async function eventsOf(signature: string): Promise<PerpsEvent[]> {
    const hit = eventsBySig.get(signature);
    if (hit) return hit;
    const tx = await rpc<ConfirmedTx | null>("getTransaction", [
      signature,
      { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" },
    ]);
    if (!tx) throw new Error(`transaction ${signature} not found yet`);
    const events = perpsEvents(tx);
    if (eventsBySig.size > 20_000) eventsBySig.clear();
    eventsBySig.set(signature, events);
    return events;
  }

  /** Trades closed today on one position account, reading further back until each one is complete. */
  async function forPosition(position: string, dayStart: number): Promise<TodayAnswer> {
    const sigs: SigInfo[] = [];
    let before: string | undefined;
    let exhausted = false;

    const readPage = async () => {
      const page = await rpc<SigInfo[]>("getSignaturesForAddress", [position, { limit: PAGE, ...(before ? { before } : {}), commitment: "confirmed" }]);
      sigs.push(...page);
      before = page.at(-1)?.signature;
      if (page.length < PAGE) exhausted = true;
    };

    // First: everything back to the start of the day.
    do await readPage();
    while (!exhausted && (sigs.at(-1)?.blockTime ?? 0) * 1000 >= dayStart && sigs.length < MAX_TXS_PER_POSITION);

    for (;;) {
      // Oldest first. Failed transactions changed nothing, so they're skipped without a fetch.
      const ok = sigs.filter((s) => s.err == null).reverse();
      let events: PerpsEvent[];
      try {
        events = (await Promise.all(ok.map((s) => eventsOf(s.signature)))).flat();
      } catch (e) {
        return { reason: `couldn't read a Jupiter trade event: ${String(e).slice(0, 160)}` };
      }
      const r = todaySummary(closedTrades(events), dayStart);
      if (r.ok) return { summary: r.summary, ...(r.trades.length ? { lastCloseAt: Math.max(...r.trades.map((x) => x.closedAt)) } : {}) };
      const needsOlder = /started before the history we read/.test(r.reason);
      if (!needsOlder) return { reason: r.reason };
      if (exhausted) return { reason: `${r.reason} (no older history exists for this position)` };
      if (sigs.length >= MAX_TXS_PER_POSITION) {
        return { reason: `a trade closed today opened more than ${MAX_TXS_PER_POSITION} transactions ago; not read` };
      }
      await readPage(); // its opening is older: read one more page and try again
    }
  }

  async function compute(accounts: OnchainPosition[], timeZone: string): Promise<TodayAnswer> {
    const dayStart = startOfDay(now(), timeZone);
    // An account not changed since midnight had no trade today.
    const touched = accounts.filter((a) => a.updateTime >= dayStart);
    const parts = await Promise.all(touched.map((a) => forPosition(a.address, dayStart)));
    const failed = parts.find((p) => !p.summary);
    if (failed?.reason !== undefined) return { reason: failed.reason };
    const summaries = parts.map((p) => p.summary!);
    const summary: TodaySummary = {
      lossesToday: summaries.reduce((n, s) => n + s.lossesToday, 0),
      realisedUsd: summaries.reduce((n, s) => n + (s.realisedUsd ?? 0), 0),
    };
    const last = summaries.map((s) => s.lastLossAt).filter((t): t is number => t !== undefined);
    if (last.length) summary.lastLossAt = Math.max(...last);
    const closes = parts.map((p) => p.lastCloseAt).filter((t): t is number => t !== undefined);
    return { summary, ...(closes.length ? { lastCloseAt: Math.max(...closes) } : {}) };
  }

  return {
    /**
     * Today's losses for a wallet, given its Position accounts (from the positions service).
     * Cached 60 s per wallet + time zone. Errors become an answer with a reason, never a throw.
     */
    get(wallet: string, accounts: OnchainPosition[], timeZone: string): Promise<TodayAnswer> {
      const key = `${wallet}|${timeZone}`;
      const hit = answers.get(key);
      if (hit && now() - hit.at < TODAY_TTL_MS) return hit.value;
      const value = compute(accounts, timeZone).catch((e): TodayAnswer => ({ reason: `trade history unavailable: ${String(e).slice(0, 160)}` }));
      answers.set(key, { at: now(), value });
      return value;
    },
  };
}

export type Today = ReturnType<typeof createToday>;
