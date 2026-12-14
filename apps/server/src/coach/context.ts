// What the coach is allowed to know: its ONLY source of truth. Nothing else reaches the AI:
// no wallet address, no transactions, no prices beyond the weather summary.
//
// Two parts, so the prompt cache works:
//   catalogBlock()  fixed for every user (fact ids, units, ranges, categories, strength ceilings)
//   buildContext()  this trader, this turn (findings, active rules, weather, counts, starter answers)
import { FACTS, findingBadge, readback, type FactId, type Findings, type Rule } from "@tilt/core";
import { factCeiling, OFFERED_FACTS } from "./policy";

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
  return {
    tradeCounts: dataSufficiency(i.findings),
    findings: i.findings ? slimFindings(i.findings) : null,
    activeRules: i.rules.map((r) => ({ id: r.id, readback: readback(r), rule: { when: r.when, if: r.if, then: r.then, assets: r.assets } })),
    marketWeather: i.weather
      ? {
          source: "Data by Coingecko API",
          assets: Object.fromEntries(
            Object.entries(i.weather).map(([sym, w]) => [sym, { price: Math.round(w.price * 100) / 100, volatility: w.volatility, trend: w.trend, mood: w.mood, hour: new Date(w.hourAt).toISOString() }]),
          ),
        }
      : null,
    starterAnswers: i.declarations,
  };
}

export type CoachContext = ReturnType<typeof buildContext>;
