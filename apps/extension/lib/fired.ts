// The rules behind a card, with their sentence and the trader's own words. Shared by the doorway
// (jup.ag) and the demo page, so both show exactly the same card for the same decision.
import { readback, type Rule } from "@tilt/core";
import type { ActionResult } from "./decide";
import type { FiredView } from "../ui/cards";
import type { DoorwayContext } from "./messages";

export function firedViews(results: ActionResult[], outcome: "remind" | "pause" | "block", rulesList: Rule[]): FiredView[] {
  const rules = new Map<string, Rule>(rulesList.map((r) => [r.id, r]));
  const seen = new Set<string>();
  return results
    .flatMap((r) => r.verdict.fired.filter((f) => !r.acknowledged?.includes(f.ruleId)))
    .filter((f) => {
      if (f.then !== outcome || seen.has(f.ruleId)) return false; // one line per rule, even if two actions fired it
      seen.add(f.ruleId);
      return true;
    })
    .map((f) => {
      const rule = rules.get(f.ruleId);
      return { ruleId: f.ruleId, rule: rule ? readback(rule) : f.ruleId, traderWords: f.traderWords, reason: f.reason };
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
