// AI tool call -> a rule card the trader can trust. Code, not the AI, decides everything here:
//   1. the rule must pass the real RuleSchema (facts from the catalog, values in range);
//   2. only "offered" facts (no legacy ones);
//   3. the strength policy caps the outcome (policy.ts); the card opens on the strength the trader's
//      own words ask for (intentStrength), else the weakest;
//   4. a change to an existing rule must be PROVEN tighter (compareRules); the coach never loosens;
//   5. the sentences on the card come from readback(), so they say exactly what the checker enforces.
import { z } from "zod";
import { compareRules, FACTS, readback, RuleSchema, type CoachCard, type Outcome, type Rule, type RuleDraft } from "@tilt/core";
import { isStronger, outcomesUpTo, pickOption, ruleCeiling } from "./policy";
import { CARD_WHY_CHARS } from "../config";

const Draft = RuleSchema.omit({ id: true, createdAt: true, updatedAt: true });
export const ProposalInput = Draft.extend({
  replacesRuleId: z.string().min(1).optional(),
  why: z.string().max(CARD_WHY_CHARS).default(""),
});

export type CardResult = { ok: true; card: CoachCard } | { ok: false; error: string };

const asRule = (d: RuleDraft): Rule => ({ ...d, id: "card", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" });

/**
 * @param raw     the tool call's input, untrusted
 * @param active  the trader's ACTIVE rules (a change may only target one of these)
 * @param intent  the strength the trader's own words asked for (policy.ts intentStrength), if any
 */
export function buildCard(raw: unknown, active: readonly Rule[], id: string, intent?: { outcome: Outcome; words: string }): CardResult {
  const parsed = ProposalInput.safeParse(raw);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return { ok: false, error: i ? `${i.path.join(".") || "input"}: ${i.message}` : "invalid rule" };
  }
  const { replacesRuleId, why, ...draft } = parsed.data;
  const legacy = draft.if.find((c) => FACTS[c.fact].legacy || FACTS[c.fact].hidden);
  if (legacy) return { ok: false, error: `${legacy.fact} is an older fact the coach doesn't offer: use a fact from the catalog` };

  const ceiling = ruleCeiling(draft);
  const capped = isStronger(draft.then, ceiling);
  let options = outcomesUpTo(ceiling);
  let old: Rule | undefined;

  if (replacesRuleId) {
    old = active.find((r) => r.id === replacesRuleId);
    if (!old) return { ok: false, error: "replacesRuleId is not one of the trader's active rules" };
    // Only outcomes that make the change provably tighter. None = it would loosen (or is unclear):
    // that goes through the rules page with a typed reason, never through the coach.
    options = options.filter((o) => compareRules(old!, asRule({ ...draft, then: o })) === "tighter");
    if (!options.length)
      return { ok: false, error: "that change is not clearly tighter than the current rule; the coach only proposes new or tighter rules" };
  }

  const selected = pickOption(options, intent?.outcome);
  const readbacks: Partial<Record<Outcome, string>> = {};
  for (const o of options) readbacks[o] = readback(asRule({ ...draft, then: o }));

  return {
    ok: true,
    card: {
      id,
      kind: old ? "tighten" : "new",
      ...(old ? { replacesRuleId: old.id, oldReadback: readback(old) } : {}),
      rule: { ...draft, then: selected },
      options,
      selected,
      ceiling,
      capped,
      readbacks,
      why,
      ...(intent ? { intent: { outcome: selected, words: intent.words } } : {}),
    },
  };
}

/** Numbers a card puts on screen (rule values). The honesty guard allows these in the reply. */
export const cardNumbers = (card: CoachCard): number[] =>
  card.rule.if.flatMap((c) => (typeof c.value === "number" ? [c.value] : []));
