// "Never silent": when Tilt lets a trade through WITHOUT having checked it against every rule
// that applies, the trader is told so on jup.ag. Pure, so it is unit-tested without a browser.
//
// The cases, most serious first:
//   signed out          no rules on this computer at all
//   not synced yet      signed in, but the first sync hasn't answered (rules not loaded)
//   unreadable          a transaction we couldn't decode was released
//   rules skipped       a rule that applies to this trade needed a fact we didn't have (e.g. leverage)
// A pause or block already stops the trade, so no note is needed then.
import { APP_NAME, FACTS, factLabel, type ActionType, type FactId, type SkippedRule } from "@tilt/core";
import { releases, type Decision } from "./decide";
import type { DoorwayContext } from "./messages";

export interface Unchecked {
  /** The line shown on jup.ag. */
  text: string;
  /** The rules skipped for missing data (one entry per rule), for the verdict record. */
  skipped: SkippedRule[];
}

/** "missing data (leverage, has_stop)" -> ["leverage", "has_stop"]. */
const missingFacts = (reason: string): string[] => reason.match(/\(([^)]*)\)/)?.[1]?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];

/** Worded for the trade when the request has one action ("leverage for this trade"), else plain. */
const labelFor = (id: string, action: ActionType | undefined) => (id in FACTS ? factLabel(id as FactId, action) : id);

export function uncheckedNote(d: Decision, ctx: DoorwayContext | undefined): Unchecked | undefined {
  // No Perps trade in this request (a swap, a sign-in message): nothing to check.
  if (d.results.length === 0 && d.kind !== "unreadable") return undefined;
  if (!releases(d.kind)) return undefined;

  if (!ctx || ctx.state === "signed-out")
    return { text: `${APP_NAME} isn't connected, so this trade wasn't checked against your rules. Open ${APP_NAME} to connect.`, skipped: [] };
  if (ctx.state === "syncing") return { text: `${APP_NAME} hadn't loaded your rules yet, so this trade was let through unchecked.`, skipped: [] };

  const seen = new Set<string>();
  const skipped = d.results.flatMap((r) => r.verdict.skipped).filter((s) => !seen.has(s.ruleId) && seen.add(s.ruleId));

  if (d.kind === "unreadable") return { text: `${APP_NAME} couldn't read this trade, so it was let through unchecked.`, skipped };
  if (!skipped.length) return undefined;

  const facts = [...new Set(skipped.flatMap((s) => missingFacts(s.reason)))].map((id) => labelFor(id, d.results.length === 1 ? d.results[0]!.action.type : undefined));
  const rules = skipped.length === 1 ? "1 of your rules" : `${skipped.length} of your rules`;
  return {
    text: `${APP_NAME} couldn't check this trade against ${rules} (${facts.join(", ") || "data"} unknown), so it was let through.`,
    skipped,
  };
}
