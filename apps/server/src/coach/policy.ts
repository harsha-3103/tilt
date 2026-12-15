// How strong a coach-proposed rule may be. Owner's policy (15 Dec 2026):
//   - "block" only on exact facts about the trader's OWN actions or account (leverage, risk, stop, ...).
//   - Market facts (CoinGecko weather, chase score, US hours, ...) can only pause at most:
//     the market isn't the trader's mistake, and its data can be stale or approximate.
//   - pause/block are never pre-selected: a card starts on the weakest option it allows.
// This is the COACH's policy only. The checker and the rules API are unchanged.
import { FACTS, OUTCOMES, type FactId, type Outcome, type RuleDraft } from "@tilt/core";

/** Facts driven by the market, not by the trader. chase_z mixes both, so it's treated as market (owner's call). */
export const MARKET_FACTS: readonly FactId[] = [
  "volatility",
  "trend",
  "mood",
  "trending",
  "us_market_open",
  "chase_z",
  // legacy market facts: the coach doesn't offer them, listed so the ceiling is right if one appears
  "run_up_1h_pct",
  "run_up_4h_pct",
  "funding_crowding_pct",
];

export const factCeiling = (fact: FactId): Outcome => (MARKET_FACTS.includes(fact) ? "pause" : "block");

const rank = (o: Outcome) => OUTCOMES.indexOf(o);

/** The strongest outcome a rule may have: the weakest ceiling among its conditions. */
export function ruleCeiling(rule: Pick<RuleDraft, "if">): Outcome {
  return rule.if.map((c) => factCeiling(c.fact)).reduce((a, b) => (rank(b) < rank(a) ? b : a), "block" as Outcome);
}

/** Every outcome up to the ceiling, weakest first. */
export const outcomesUpTo = (ceiling: Outcome): Outcome[] => OUTCOMES.filter((o) => rank(o) <= rank(ceiling));

export const isStronger = (a: Outcome, b: Outcome) => rank(a) > rank(b);

/** Facts the coach may use: everything in the catalog except the older overlapping ("legacy") ones. */
export const OFFERED_FACTS = (Object.keys(FACTS) as FactId[]).filter((id) => !FACTS[id].legacy && !FACTS[id].hidden);
