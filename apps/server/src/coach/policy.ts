// How strong a coach-proposed rule may be. Owner's policy (15 Dec 2026):
//   - "block" only on exact facts about the trader's OWN actions or account (leverage, risk, stop, ...).
//   - Market facts (CoinGecko weather, chase score, US hours, ...) can only pause at most:
//     the market isn't the trader's mistake, and its data can be stale or approximate.
//   - A card opens on the strength the trader's OWN words clearly ask for (owner's decision, 16 Dec,
//     replacing "pause/block never pre-selected"): "never let me / block me / don't allow / stop me"
//     -> block, "slow me down / make me think" -> pause, "remind me" -> remind. Anything else opens on
//     the weakest option. Always capped by the ceiling, always needs Confirm. Code reads the words, not the AI.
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

/** Phrases that clearly ask for a strength, strongest first within each group. Lower-cased, apostrophes normalised. */
const INTENT: { outcome: Outcome; re: RegExp }[] = [
  {
    outcome: "block",
    re: /\b(never let me|never allow me|don'?t let me|do not let me|don'?t allow|do not allow|not allow me|block me|stop me|prohibits?|forbids?|prevents? me|never ever let me)\b/,
  },
  { outcome: "pause", re: /\b(slow me down|make me (?:think|pause|stop and think|wait)|pause me|give me a pause|make me slow down)\b/ },
  { outcome: "remind", re: /\b(remind me|warn me|nudge me|just tell me|let me know)\b/ },
];

/**
 * The strength the trader's words clearly ask for, or undefined. When several phrases appear, the
 * one that comes FIRST in their message wins ("remind me, don't block me" -> remind).
 */
export function intentStrength(text: string): { outcome: Outcome; words: string } | undefined {
  const t = text.toLowerCase().replace(/[\u2018\u2019]/g, "'");
  let best: { outcome: Outcome; words: string; at: number } | undefined;
  for (const { outcome, re } of INTENT) {
    const m = re.exec(t);
    if (m && (!best || m.index < best.at)) best = { outcome, words: m[0], at: m.index };
  }
  return best && { outcome: best.outcome, words: best.words };
}

/** The strongest offered option that doesn't go past `wanted` (options are weakest first). */
export function pickOption(options: readonly Outcome[], wanted: Outcome | undefined): Outcome {
  if (!wanted) return options[0]!;
  const fit = options.filter((o) => rank(o) <= rank(wanted));
  return fit.length ? fit[fit.length - 1]! : options[0]!;
}
