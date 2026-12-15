// The rules behind a card, with their sentence and the trader's own words. Shared by the doorway
// (jup.ag) and the demo page, so both show exactly the same card for the same decision.
import { FACTS, detailSentences, factLabel, formatValue, readback, type Condition, type FactId, type FactValues, type Rule } from "@tilt/core";
import type { ActionResult } from "./decide";
import type { FiredView } from "../ui/cards";
import type { DoorwayContext } from "./messages";

/** Facts that come from CoinGecko prices without being in the "Market" category. */
const COINGECKO_FACTS: readonly FactId[] = ["chase_z", "trending"];
const usesCoinGecko = (rule: Rule | undefined) => (rule?.if ?? []).some((c) => FACTS[c.fact].category === "Market" || COINGECKO_FACTS.includes(c.fact));

/** The first "number against a limit" condition in the rule that the trade actually crosses. */
function meterFor(rule: Rule | undefined, facts: Partial<FactValues> | undefined): FiredView["meter"] {
  for (const c of rule?.if ?? []) {
    const actual = facts?.[c.fact];
    if (typeof actual !== "number" || typeof c.value !== "number" || !Number.isFinite(actual)) continue;
    const over = isOver(c, actual);
    if (over === undefined) continue;
    return { fact: c.fact, value: actual, limit: c.value, over, valueText: formatValue(c.fact, actual), limitText: formatValue(c.fact, c.value) };
  }
  return undefined;
}
/** true = the rule fires when the value is above the limit, false = below; undefined = not a limit (= and !=). */
function isOver(c: Condition, actual: number): boolean | undefined {
  const limit = c.value as number;
  if ((c.op === ">" && actual > limit) || (c.op === ">=" && actual >= limit)) return true;
  if ((c.op === "<" && actual < limit) || (c.op === "<=" && actual <= limit)) return false;
  return undefined;
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export function firedViews(results: ActionResult[], outcome: "remind" | "pause" | "block", rulesList: Rule[]): FiredView[] {
  const rules = new Map<string, Rule>(rulesList.map((r) => [r.id, r]));
  const seen = new Set<string>();
  return results
    .flatMap((r) => r.verdict.fired.filter((f) => !r.acknowledged?.includes(f.ruleId)).map((f) => ({ f, facts: r.facts, display: r.display })))
    .filter(({ f }) => {
      if (f.then !== outcome || seen.has(f.ruleId)) return false; // one line per rule, even if two actions fired it
      seen.add(f.ruleId);
      return true;
    })
    .map(({ f, facts, display }): FiredView => {
      const rule = rules.get(f.ruleId);
      const meter = meterFor(rule, facts);
      // Worded for this action: "Leverage for this trade" (open), "Position leverage after this add" (add).
      const label = meter ? cap(factLabel(meter.fact, facts?.action_type)) : undefined;
      return {
        ruleId: f.ruleId,
        rule: rule ? readback(rule) : f.ruleId,
        // The two sentences under "Details". No rule on file (removed mid-flight) = the checker's own line.
        details: rule ? detailSentences(rule, facts ?? {}, display) : cap(f.reason),
        reason: f.reason,
        strength: f.then,
        // With a number and a limit: "Leverage for this trade above your 2x limit" / "Leverage for this trade: 4x · your limit 2x".
        // Without one (a yes/no rule), the checker's own sentence says it.
        title: meter ? `${label} ${meter.over ? "above" : "below"} your ${meter.limitText} limit` : cap(f.reason),
        fact: meter ? `${label}: ${meter.valueText} · your limit ${meter.limitText}` : cap(f.reason),
        meter,
        market: usesCoinGecko(rule),
      };
    });
}

/**
 * The card's ONE receipt line: from the first rule on the card (in card order) whose fact has a
 * record finding worth showing. A lookup in receipts the background already built, so it costs
 * nothing at click time. No receipts (none cached, older server, no matching finding) = no line.
 */
export function cardReceipt(items: FiredView[], rulesList: Rule[], receipts: DoorwayContext["receipts"]): string | undefined {
  if (!receipts) return undefined;
  const rules = new Map<string, Rule>(rulesList.map((r) => [r.id, r]));
  for (const item of items) {
    for (const c of rules.get(item.ruleId)?.if ?? []) {
      const line = receipts[c.fact];
      if (line) return line;
    }
  }
  return undefined;
}
