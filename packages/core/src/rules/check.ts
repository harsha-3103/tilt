// Facts + rules -> one verdict. Pure and synchronous: it runs while a sign request is in flight.
//
// Order matters:
//   1. Unknown action      -> "unreadable" (the UI says "couldn't read this trade").
//   2. SAFETY GATE         -> exits, reductions and tighter stops always "pass", whatever the rules say.
//                             This is enforced HERE, in code, so no rule (or AI-written rule) can block an exit.
//   3. Every other action  -> each matching rule fires, is skipped (missing data), or doesn't apply.
//                             Strictest outcome wins: block > pause > remind > pass.
import { FACTS, factLabel, formatValue, type FactId, type FactValues, type Facts } from "../facts/catalog";
import { OUTCOMES, type Condition, type Outcome, type Rule } from "./schema";
import { ATTACH_WINDOW_MS } from "../engine/constants";

export type VerdictKind = "pass" | Outcome | "unreadable";

export interface FiredRule {
  ruleId: string;
  then: Outcome;
  /** One line in numbers: "stop moved 5.2% further away, $58 -> $55". */
  reason: string;
  traderWords: string;
}

export interface SkippedRule {
  ruleId: string;
  /** "skipped: missing data (risk_pct_of_account)". */
  reason: string;
}

export interface Verdict {
  verdict: VerdictKind;
  fired: FiredRule[];
  skipped: SkippedRule[];
  /** Set when the safety gate decided, e.g. "exits are never blocked". */
  safety?: string;
}

/** Why an action is always allowed, or undefined if the rules should run. */
export function safetyReason(v: Partial<FactValues>): string | undefined {
  switch (v.action_type) {
    case "close":
    case "reduce":
      return "exits and reductions are never blocked";
    case "set_stop":
      return "adding a stop only lowers risk";
    case "move_stop":
      // Tighter (or unchanged) is safe. If we can't tell the direction, the rules run.
      if (v.stop_moved_away_pct !== undefined && v.stop_moved_away_pct <= 0) return "tightening a stop is never blocked";
      return undefined;
    default:
      // Note: cancel_order is NOT here. Cancelling the only stop leaves a position unprotected.
      return undefined;
  }
}

function holds(c: Condition, actual: number | boolean | string): boolean {
  switch (c.op) {
    case ">":
      return typeof actual === "number" && actual > (c.value as number);
    case ">=":
      return typeof actual === "number" && actual >= (c.value as number);
    case "<":
      return typeof actual === "number" && actual < (c.value as number);
    case "<=":
      return typeof actual === "number" && actual <= (c.value as number);
    case "=":
      return actual === c.value;
    case "!=":
      return actual !== c.value;
  }
}

/** What the trader sees when an open has no stop (a reminder in the default rules). */
export const NO_STOP_AT_OPEN_TEXT = `No stop yet. Add one within ${ATTACH_WINDOW_MS / 60_000} minutes and it counts.`;

/** One fact as a short phrase with its real number: "leverage for this trade is 7x, ...". */
function describe(id: FactId, value: number | boolean | string, note: string | undefined, action: FactValues["action_type"] | undefined): string {
  const def = FACTS[id];
  let text: string;
  if (id === "stop_moved_away_pct" && typeof value === "number") {
    text = value >= 0 ? `stop moved ${formatValue(id, value)} further away` : `stop moved ${formatValue(id, -value)} closer`;
  } else if (id === "no_stop_at_open" && value === true) {
    // jup.ag usually sends the stop as a separate request after the open; the record counts a stop
    // added within 2 minutes (engine episodes), so the reminder says so. The note is left out on purpose.
    return NO_STOP_AT_OPEN_TEXT;
  } else if (def.kind === "boolean") {
    text = value ? def.whenTrue : def.whenFalse;
  } else {
    text = `${factLabel(id, action)} is ${formatValue(id, value)}`;
  }
  return note ? `${text}, ${note}` : text;
}

export function check(facts: Facts, rules: Rule[]): Verdict {
  const v = facts.values;
  if (v.action_type === undefined || v.action_type === "unknown") {
    return { verdict: "unreadable", fired: [], skipped: [] };
  }
  const safety = safetyReason(v);
  if (safety) return { verdict: "pass", fired: [], skipped: [], safety };

  const fired: FiredRule[] = [];
  const skipped: SkippedRule[] = [];

  for (const rule of rules) {
    if (!(rule.when as readonly string[]).includes(v.action_type)) continue;

    const missing: string[] = [];
    if (rule.assets) {
      if (v.asset === undefined) missing.push("asset");
      else if (!rule.assets.includes(v.asset)) continue;
    }

    let anyFalse = false;
    for (const c of rule.if) {
      const actual = v[c.fact];
      if (actual === undefined) missing.push(c.fact);
      else if (!holds(c, actual)) anyFalse = true;
    }
    // A known condition that fails means the rule can't fire, whatever the missing data would say.
    if (anyFalse) continue;
    if (missing.length) {
      skipped.push({ ruleId: rule.id, reason: `skipped: missing data (${missing.join(", ")})` });
      continue;
    }
    fired.push({
      ruleId: rule.id,
      then: rule.then,
      traderWords: rule.traderWords,
      reason: rule.if.map((c) => describe(c.fact, v[c.fact]!, facts.notes[c.fact], v.action_type)).join("; "),
    });
  }

  const strictest = fired.reduce<VerdictKind>(
    (worst, f) => (worst === "pass" || OUTCOMES.indexOf(f.then) > OUTCOMES.indexOf(worst as Outcome) ? f.then : worst),
    "pass",
  );
  return { verdict: strictest, fired, skipped };
}
