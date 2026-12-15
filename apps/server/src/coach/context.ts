// What the coach is allowed to know: its ONLY source of truth. Nothing else reaches the AI:
// no wallet address, no transactions, no prices beyond the weather summary.
// Times reach the coach RELATIVE, worked out here by code ("about 5 days ago", "in under an hour"):
// never a timestamp it could do sums on, never a minute count it would quote back.
//
// Two parts, so the prompt cache works:
//   catalogBlock()  fixed for every user (fact ids, units, ranges, categories, strength ceilings)
//   buildContext()  this trader, this turn (findings, active rules, weather, counts, starter answers)
import { FACTS, findingBadge, readback, relativeAgo, relativeIn, type Action, type FactId, type Findings, type FiredRule, type Rule } from "@tilt/core";
import { factCeiling, OFFERED_FACTS } from "./policy";
import { ACTIVITY_DAYS, ACTIVITY_MAX } from "../config";
export { ACTIVITY_DAYS, ACTIVITY_MAX };

export interface WeatherSummary {
  price: number;
  hourAt: number;
  volatility: string | null;
  trend: string | null;
  mood: string | null;
}

export interface ContextInput {
  findings: Findings | null;
  rules: readonly Rule[];
  weather: Record<string, WeatherSummary> | null;
  declarations: Record<string, string>;
  /** Recent behaviour from stored rows. Absent (demo): left out with a note. */
  activity?: ActivityInput;
  /** Past trades the coach may show with show_replay, per record test, clearest first. */
  replayable?: ReplayableGroup[];
  /** "Now" for relative times. Defaults to the activity's clock, then the system clock. */
  now?: number;
}

export interface ReplayableGroup {
  test: string;
  trades: { episodeId: string; market: string; side: "long" | "short"; opened: number; severeLoss: boolean | null }[];
}

/** The replayable trades in the shape the coach reads. Empty = no chart can be shown. */
export function replayableBlock(groups: readonly ReplayableGroup[] | undefined, now: number) {
  const byTest = (groups ?? []).filter((g) => g.trades.length);
  return {
    note: byTest.length
      ? "Trades you may show with show_replay (one per reply), per record test, clearest example first."
      : "No trade can be shown on a chart yet.",
    byTest: byTest.map((g) => ({
      test: g.test,
      trades: g.trades.map((t) => ({ episodeId: t.episodeId, market: t.market, side: t.side, opened: relativeAgo(t.opened, now), severeLoss: t.severeLoss })),
    })),
  };
}


/** Stored rows the coach reads about recent behaviour (all from the database, nothing live). */
export interface ActivityInput {
  now: number;
  /** pause/block/remind verdicts in the last ACTIVITY_DAYS, newest first. */
  verdicts: { decidedAt: number; verdict: string; choice: "released" | "cancelled" | "proceeded"; reason: string | null; fired: FiredRule[]; actions: Partial<Action>[] }[];
  /** rule_changes in the last ACTIVITY_DAYS, newest first. */
  ruleChanges: { at: number; kind: "create" | "tighten" | "loosen" | "disable" | "enable" | "delete"; ruleId: string; oldRule: Rule | null; newRule: Rule | null; reason: string | null }[];
  /** From the latest stored record (record_findings.inputs): may miss a loss newer than the record. */
  lastLosingCloseAt: number | null;
  recordComputedAt: number | null;
}

/** What the trader's choice means, in words. */
const CHOICE = { proceeded: "traded anyway (typed a reason)", cancelled: "didn't trade", released: "went to the wallet" } as const;

/** What the coach must say it doesn't know: data that exists only live, or isn't linked. Exact, so it never guesses. */
export const NOT_AVAILABLE = [
  "today's trading damage (day_loss_pct): computed live from the chain at each check, not stored",
  "open positions: read live from the chain at each check, not stored",
  "the result of a trade after a pause or override: verdicts are not linked to how the trade ended",
];

const minutes = (ms: number) => Math.floor(ms / 60_000);

/**
 * Cooldown rules (cooldown_min < N or <= N) still running since the last losing close we have.
 * From stored data only: a loss newer than the record isn't seen, which the context says.
 */
export function activeCooldowns(rules: readonly Rule[], lastLosingCloseAt: number | null, now: number) {
  if (lastLosingCloseAt === null) return [];
  const since = minutes(now - lastLosingCloseAt);
  return rules.flatMap((r) =>
    r.if
      .filter((c) => c.fact === "cooldown_min" && (c.op === "<" || c.op === "<=") && typeof c.value === "number" && since < (c.value as number))
      .map((c) => ({ ruleId: r.id, readback: readback(r), ends: relativeIn(lastLosingCloseAt + (c.value as number) * 60_000, now) })),
  );
}

export function activityBlock(a: ActivityInput, rules: readonly Rule[]) {
  const known = new Map(rules.map((r) => [r.id, r]));
  for (const ch of a.ruleChanges) for (const r of [ch.oldRule, ch.newRule]) if (r && !known.has(r.id)) known.set(r.id, r);
  const ruleText = (f: FiredRule) => (known.has(f.ruleId) ? readback(known.get(f.ruleId)!) : f.traderWords || f.ruleId);

  const flagged = a.verdicts.slice(0, ACTIVITY_MAX).map((v) => ({
    when: relativeAgo(v.decidedAt, a.now),
    verdict: v.verdict,
    rules: v.fired.map((f) => ({ rule: ruleText(f), why: f.reason })),
    market: [...new Set(v.actions.map((x) => x.asset).filter(Boolean))],
    outcome: CHOICE[v.choice],
    typedReason: v.reason,
  }));
  const overrides = a.verdicts.filter((v) => v.choice === "proceeded");

  return {
    window: `last ${ACTIVITY_DAYS} days`,
    pausesAndOverrides: {
      counts: {
        paused: a.verdicts.filter((v) => v.verdict === "pause").length,
        blocked: a.verdicts.filter((v) => v.verdict === "block").length,
        reminded: a.verdicts.filter((v) => v.verdict === "remind").length,
        tradedAnyway: overrides.length,
        cancelled: a.verdicts.filter((v) => v.choice === "cancelled").length,
      },
      recent: flagged,
    },
    ruleActivity: a.ruleChanges.slice(0, ACTIVITY_MAX).map((c) => ({
      when: relativeAgo(c.at, a.now),
      change: c.kind,
      before: c.oldRule ? readback(c.oldRule) : null,
      after: c.newRule ? readback(c.newRule) : null,
      reason: c.reason,
      overridesSinceChange: overrides.filter((v) => v.decidedAt >= c.at && v.fired.some((f) => f.ruleId === c.ruleId)).length,
    })),
    liveState: {
      lastLosingClose: a.lastLosingCloseAt === null ? null : relativeAgo(a.lastLosingCloseAt, a.now),
      lastLosingCloseSource:
        a.recordComputedAt === null ? "no record yet" : `the stored record (computed ${relativeAgo(a.recordComputedAt, a.now)}); a loss after that isn't seen here`,
      activeCooldowns: activeCooldowns(rules, a.lastLosingCloseAt, a.now),
    },
    notAvailable: NOT_AVAILABLE,
  };
}

/** The fact catalog the coach may build rules from. Same for everyone: part of the cached prefix. */
export function catalogBlock() {
  return {
    facts: OFFERED_FACTS.map((id: FactId) => {
      const f = FACTS[id];
      return {
        id,
        category: f.category,
        kind: f.kind,
        ...(f.kind === "number" ? { unit: f.unit, range: f.range } : {}),
        ...(f.kind === "text" && f.values ? { values: f.values } : {}),
        ...(f.onlyFor ? { onlyFor: f.onlyFor } : {}),
        description: f.description,
        strongestOutcome: factCeiling(id),
      };
    }),
  };
}

const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString().slice(0, 10));

/** The findings, minus the statistics plumbing the coach must not quote (p-values, seeds, shrunk rates). */
function slimFindings(f: Findings) {
  return {
    engineVersion: f.engineVersion,
    outcome: `severe loss = ${f.outcomeDefinition}`,
    history: { transactions: f.history.transactions, basedOn: f.history.basedOn, from: iso(f.history.from), to: iso(f.history.to) },
    record: f.record,
    tests: f.tests.map((t) => ({
      id: t.id,
      name: t.name,
      condition: t.condition,
      /** The label as shown in the app. Quote it exactly. */
      label: findingBadge(t),
      observationOnly: t.descriptiveOnly,
      tradesIn: t.n_in,
      severeLossIn: t.severe_loss_in,
      tradesOut: t.n_out,
      severeLossOut: t.severe_loss_out,
      rateIn: t.rate_in,
      rateOut: t.rate_out,
      stableHalves: t.stable_halves,
      untestableWhy: t.untestable_why,
      sentence: t.sentence,
      suggestsReminder: t.suggestion !== null,
    })),
  };
}

/** How much history there is, in words the coach can't misread. No new thresholds: it reads the engine's labels. */
export function dataSufficiency(f: Findings | null) {
  const closedTrades = f?.record.closedWithOutcome ?? 0;
  const anyTestable = f?.tests.some((t) => t.label !== "not enough data") ?? false;
  return {
    closedTrades,
    transactions: f?.history.transactions ?? 0,
    enoughData: anyTestable,
    note:
      closedTrades === 0
        ? "No closed trades yet: the record's baseRate is a placeholder (0.5), not a measurement. Say 'not enough data yet'."
        : anyTestable
          ? `baseRate is ${f!.record.severeLoss} severe-loss trades out of ${closedTrades} closed trades. Always give the counts with it.`
          : `Only ${closedTrades} closed trades: every test says 'not enough data'. Say 'not enough data yet' and explain what Tilt watches meanwhile (the active rules).`,
  };
}

export function buildContext(i: ContextInput) {
  const now = i.now ?? i.activity?.now ?? Date.now();
  return {
    tradeCounts: dataSufficiency(i.findings),
    findings: i.findings ? slimFindings(i.findings) : null,
    activeRules: i.rules.map((r) => ({ id: r.id, readback: readback(r), rule: { when: r.when, if: r.if, then: r.then, assets: r.assets } })),
    marketWeather: i.weather
      ? {
          source: "Powered by CoinGecko API",
          assets: Object.fromEntries(
            Object.entries(i.weather).map(([sym, w]) => [sym, { price: Math.round(w.price * 100) / 100, volatility: w.volatility, trend: w.trend, mood: w.mood, asOf: relativeAgo(w.hourAt, now) }]),
          ),
        }
      : null,
    starterAnswers: i.declarations,
    recentActivity: i.activity ? activityBlock(i.activity, i.rules) : { note: "demo trader: no recorded pauses, overrides or rule changes" },
    replayableTrades: replayableBlock(i.replayable, now),
  };
}

export type CoachContext = ReturnType<typeof buildContext>;
