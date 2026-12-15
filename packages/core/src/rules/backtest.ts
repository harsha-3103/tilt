// Rule backtest: "on your past trades, how often would this rule have fired, and how did those trades end?"
// Pure and deterministic. No AI, no network: it reads the per-trade facts the record job already stored
// (the engine's T1-T8 facts, measured at each trade's OPEN with only data from before it).
//
// Two promises:
//   1. Never guess. A rule fact with no stored historical equivalent -> "Can't backtest this rule on your
//      history", with the reason. A trade whose value is unknown is left out and counted as such.
//   2. Same answer as the checker. Each past trade's values go through the REAL check(), so "would have
//      fired" means exactly what it means at the doorway.
// Wording: "would have fired on", counts next to every rate. Never "would have saved you $X".
import type { Episode } from "../engine/record/episodes";
import type { EpisodeFacts } from "../engine/behaviour/episode-facts";
import { SEVERE_LOSS_DEFINITION } from "../engine/record/engine";
import { zoneOf } from "../engine/weather/sentiment";
import { FACTS, type FactId, type FactValues } from "../facts/catalog";
import { replayTradeOf, type ReplayTrade } from "../engine/trade-replay";
import { check } from "./check";
import type { Rule } from "./schema";

/** The label every backtest carries, word for word. */
export const BACKTEST_LABEL = "Backtest on your history: hindsight, not a guarantee.";
/** Shown when a market fact (CoinGecko data) was part of the backtest. */
export const BACKTEST_COINGECKO = "Powered by CoinGecko API";
/** The demo trader's market facts are made up: never credit them to CoinGecko. */
export const BACKTEST_SYNTHETIC_MARKET = "Market data: synthetic (demo), not real prices.";

/** The facts a past trade has a value for, and where that value comes from. Anything else: no equivalent. */
export const BACKTEST_FACTS = {
  action_type: { market: false, from: "every past trade is checked at its open" },
  asset: { market: false, from: "the trade's market" },
  side: { market: false, from: "the trade's side" },
  size_usd: { market: false, from: "the opening size" },
  leverage: { market: false, from: "opening size ÷ collateral put in at the open" },
  cooldown_min: { market: false, from: "minutes since the last losing close before the open (T1)" },
  size_ratio: { market: false, from: "opening size vs the previous openings (T2)" },
  chase_z: { market: true, from: "the 1-hour move before the open (T3, SOL only)" },
  no_stop_at_open: { market: false, from: "a stop attached within 2 minutes of the open (T4)" },
  losses_today: { market: false, from: "losing closes earlier the same day (T5)" },
  volatility: { market: true, from: "the volatility state at the open (T6)" },
  trend: { market: true, from: "the trend state at the open (T7)" },
  mood: { market: true, from: "the Fear & Greed zone at the open (T8)" },
} as const satisfies Partial<Record<FactId, { market: boolean; from: string }>>;
export type BacktestFact = keyof typeof BACKTEST_FACTS;

/** Why a fact can't be backtested. Specific where we know the reason; a general line otherwise. */
const NO_EQUIVALENT: Partial<Record<FactId, string>> = {
  risk_pct: "it needs your account value at the time of each past trade, which isn't on record",
  collateral_exposure_pct: "it needs your account value at the time of each past trade, which isn't on record",
  risk_pct_of_account: "it needs your account value at the time of each past trade, which isn't on record",
  day_loss_pct: "it needs your account value at the start of each past day, which isn't on record",
  has_stop: "past trades only record whether a stop came within 2 minutes of the open (use \"opening without a stop\" instead)",
  added_to_loser: "it is checked on adds, and past trades are checked at their open",
  stop_widened_underwater: "it is checked on stop moves, and past trades are checked at their open",
  stop_moved_away_pct: "it is checked on stop moves, and past trades are checked at their open",
  adding_to_loser: "it is checked on adds, and past trades are checked at their open",
  minutes_since_last_loss: "it is an older fact; \"time since my last losing trade closed\" is the one on record",
  run_up_1h_pct: "the hourly move isn't stored per past trade (the chase score is)",
  run_up_4h_pct: "the 4-hour move isn't stored per past trade",
  stop_vs_volatility: "stop distance vs volatility isn't stored per past trade",
  funding_crowding_pct: "crowding isn't stored per past trade",
  trending: "CoinGecko's trending list isn't stored per past trade",
  us_market_open: "US market hours aren't stored per past trade",
};

/** One closed past trade as the backtest sees it. Absent value = unknown (never a guess). */
export interface PastTrade {
  id: string;
  openAt: number;
  asset: string;
  side: "long" | "short";
  /** Severe-loss outcome (SEVERE_LOSS_DEFINITION); null = outcome unknown, left out. */
  severeLoss: boolean | null;
  values: Partial<Pick<FactValues, BacktestFact>>;
}

const known = <T>(x: T | null | undefined): x is T => x !== null && x !== undefined;

/** The stored per-trade values, from the engine's episodes and facts (only closed episodes). */
export function pastTradeOf(ep: Episode, f: EpisodeFacts): PastTrade {
  const values: PastTrade["values"] = { action_type: "open", asset: ep.asset, side: ep.side, size_usd: ep.openingNotional };
  const open = ep.actions.find((a) => a.type === "open");
  if (open && open.collateralIn > 0) values.leverage = open.sizeAfter / open.collateralIn;
  if (known(f.cooldownMin)) values.cooldown_min = f.cooldownMin;
  if (known(f.sizeRatio)) values.size_ratio = f.sizeRatio;
  if (known(f.chase.z)) values.chase_z = f.chase.z;
  if (known(f.t4)) values.no_stop_at_open = f.t4;
  if (known(f.lossesToday)) values.losses_today = f.lossesToday;
  if (known(f.vol)) values.volatility = f.vol as FactValues["volatility"];
  if (known(f.trend)) values.trend = f.trend as FactValues["trend"];
  if (known(f.fg)) values.mood = zoneOf(f.fg);
  return { id: ep.id, openAt: ep.openAt, asset: ep.asset, side: ep.side, severeLoss: ep.severeLoss, values };
}

/** Group counts: n trades, of which `severe` had a severe-loss outcome. */
export interface Group {
  n: number;
  severe: number;
}

export type Backtest =
  | {
      ok: true;
      label: typeof BACKTEST_LABEL;
      /** "Powered by CoinGecko API" (or the synthetic line) when a market fact was used; else absent. */
      attribution?: string;
      fired: Group;
      rest: Group;
      /** Trades with a known outcome but a missing value: not counted in either group. */
      unknown: number;
      /** Plain-English lines, built by code (counts next to every rate). */
      lines: string[];
    }
  | { ok: false; label: typeof BACKTEST_LABEL; reason: string; lines: string[] };

const pct = (x: number, n: number) => `${Math.round((x / n) * 100)}%`;
const trades = (n: number) => `${n} past ${n === 1 ? "trade" : "trades"}`;

/** Why this rule can't be backtested on stored history, or null when it can. */
export function cantBacktest(rule: Pick<Rule, "when" | "if">): string | null {
  if (!rule.when.includes("open")) return `it checks ${rule.when.join(" / ").replaceAll("_", " ")} actions, and past trades are checked at their open`;
  for (const c of rule.if) {
    if (!(c.fact in BACKTEST_FACTS)) return `"${FACTS[c.fact].label}" has no equivalent in your history: ${NO_EQUIVALENT[c.fact] ?? "it isn't stored per past trade"}`;
  }
  return null;
}

export interface BacktestOptions {
  /** Where the trades' market facts came from. The demo trader's are synthetic. Default: CoinGecko. */
  marketSource?: "coingecko" | "synthetic";
}

/** Run one rule over the trader's closed past trades. */
export function backtestRule(rule: Pick<Rule, "when" | "if" | "assets">, history: readonly PastTrade[], opts: BacktestOptions = {}): Backtest {
  const reason = cantBacktest(rule);
  if (reason) return { ok: false, label: BACKTEST_LABEL, reason, lines: [`Can't backtest this rule on your history: ${reason}.`] };

  // The real checker, one past trade at a time. "open" is never behind the safety gate.
  const asRule: Rule = { id: "backtest", when: rule.when, if: rule.if, then: "remind", traderWords: "", createdAt: "", updatedAt: "", ...(rule.assets ? { assets: rule.assets } : {}) };
  const fired: Group = { n: 0, severe: 0 };
  const rest: Group = { n: 0, severe: 0 };
  let unknown = 0;
  for (const t of history) {
    if (t.severeLoss === null) continue;
    const v = check({ values: { ...t.values, action_type: "open" }, notes: {} }, [asRule]);
    if (v.skipped.length) unknown++;
    else {
      const g = v.fired.length ? fired : rest;
      g.n++;
      if (t.severeLoss) g.severe++;
    }
  }

  const total = fired.n + rest.n;
  const lines: string[] = [];
  if (total === 0) lines.push("No past trades with known data to check this rule on yet.");
  else {
    lines.push(`Would have fired on ${fired.n} of your ${trades(total)}.`);
    if (fired.n > 0) {
      const restPart = rest.n > 0 ? `, vs ${rest.severe} of ${rest.n} (${pct(rest.severe, rest.n)}) of the rest` : "; there are no other trades to compare with";
      lines.push(`Of those ${fired.n}, ${fired.severe} (${pct(fired.severe, fired.n)}) ended in a severe loss${restPart}.`);
      lines.push(`Severe loss: ${SEVERE_LOSS_DEFINITION}.`);
    }
  }
  if (unknown > 0) lines.push(`${trades(unknown)} left out: data missing.`);
  if (rule.when.some((w) => w !== "open")) lines.push("Checked at each trade's open.");

  const market = rule.if.some((c) => BACKTEST_FACTS[c.fact as BacktestFact].market);
  const attribution = market ? (opts.marketSource === "synthetic" ? BACKTEST_SYNTHETIC_MARKET : BACKTEST_COINGECKO) : undefined;
  return { ok: true, label: BACKTEST_LABEL, ...(attribution ? { attribution } : {}), fired, rest, unknown, lines };
}

/** What the record job stores per CLOSED trade: the backtest's values plus the replay's events. */
export type RecordTrade = PastTrade & ReplayTrade & { netPnl: number | null };

/** Every closed episode as a stored trade, oldest first. */
export function recordTrades(eps: readonly Episode[], facts: Record<string, EpisodeFacts>): RecordTrade[] {
  return [...eps]
    .sort((a, b) => a.openAt - b.openAt)
    .flatMap((ep) => {
      const replay = replayTradeOf(ep);
      const f = facts[ep.id];
      return replay && f ? [{ ...pastTradeOf(ep, f), ...replay, netPnl: ep.netPnl }] : [];
    });
}
