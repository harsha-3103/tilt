// AI tool call -> a rule card the trader can trust. Code, not the AI, decides everything here:
//   1. the rule must pass the real RuleSchema (facts from the catalog, values in range);
//   2. only "offered" facts (no legacy ones);
//   3. the strength policy caps the outcome (policy.ts); the card opens on the strength the trader's
//      own words ask for (intentStrength), else the weakest;
//   4. a change to an existing rule must be PROVEN tighter (compareRules); the coach never loosens;
//   5. the sentences on the card come from readback(), so they say exactly what the checker enforces.
import { z } from "zod";
import { compareRules, coverReason, OUTCOMES, coveringRule, coveringRules, FACTS, ladders, readback, redundantRules, RuleSchema, rulesMadeRedundant, type CoachCard, type Outcome, type Rule, type RuleDraft } from "@tilt/core";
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

  // A new rule that overlaps active ones (same fact, same actions). Exactly one that it can provably
  // tighten (or exactly one it makes redundant): it becomes a replace card (old -> new), so a weaker
  // rule doesn't sit under a stronger one. Otherwise the card lists the overlaps and the coach offers
  // to replace them. A ladder (remind above 5x, block above 6x) is NOT an overlap: both rules matter.
  let overlaps: { ruleId: string; readback: string }[] | undefined;
  if (!replacesRuleId) {
    const same = overlapping(draft, active);
    // Already covered at the strength asked for: no replace; the card says "covered by #N" instead.
    const covered = coveringRule(draft, active);
    const weaker = rulesMadeRedundant(draft, active);
    const target = covered ? undefined : same.length === 1 ? same[0] : weaker.length === 1 ? weaker[0] : undefined;
    if (target) {
      const asReplace = buildCard({ ...(raw as object), replacesRuleId: target.id }, active, id, intent);
      if (asReplace.ok) return asReplace;
    }
    const ladder = (r: Rule) => {
      const pair = [r, { ...draft, id: "\u0000draft" }];
      return redundantRules(pair).length === 0 && ladders(pair).length === 1;
    };
    const real = same.filter((r) => !ladder(r));
    if (real.length) overlaps = real.map((r) => ({ ruleId: r.id, readback: readback(r) }));
  }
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
  // Per strength: does an active rule already cover it? Numbered as in My rules (active, oldest first).
  const coveredBy: NonNullable<CoachCard["coveredBy"]> = {};
  if (!old)
    for (const o of options) {
      const all = coveringRules({ ...draft, then: o }, active);
      const by = all[0];
      if (by) {
        const number = active.indexOf(by as Rule) + 1;
        coveredBy[o] = { ruleId: by.id, number, readback: readback(by as Rule), reason: coverReason(number, by, o, all.length - 1) };
      }
    }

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
      ...(overlaps ? { overlaps } : {}),
      ...(Object.keys(coveredBy).length ? { coveredBy } : {}),
    },
  };
}

/** Numbers a card puts on screen (rule values). The honesty guard allows these in the reply. */
export const cardNumbers = (card: CoachCard): number[] =>
  card.rule.if.flatMap((c) => (typeof c.value === "number" ? [c.value] : []));

/** Active rules that test any of the same facts on any of the same actions (and markets). */
export function overlapping(draft: Pick<RuleDraft, "if" | "when" | "assets">, active: readonly Rule[]): Rule[] {
  const facts = new Set(draft.if.map((c) => c.fact));
  return active.filter(
    (r) =>
      r.if.some((c) => facts.has(c.fact)) &&
      r.when.some((w) => (draft.when as readonly string[]).includes(w)) &&
      (!r.assets || !draft.assets || r.assets.some((a) => draft.assets!.includes(a))),
  );
}

/** What the coach passes to propose_delete: which rule the trader means, in catalog terms. */
export const DeleteInput = z.object({
  fact: z.string().min(1),
  /** The number the trader named ("the 3x rule" -> 3). Optional: "remove my leverage rule". */
  value: z.union([z.number(), z.string(), z.boolean()]).optional(),
});

/**
 * Delete cards for the active rules the trader means. CODE does the matching: rules on that fact;
 * with a value, those whose condition has that value (if none has it, every rule on the fact, so the
 * trader picks). One match = one card; several = numbered cards, and the coach asks which.
 */
export function buildDeleteCards(raw: unknown, active: readonly Rule[], newId: () => string): { ok: true; cards: CoachCard[] } | { ok: false; error: string } {
  const parsed = DeleteInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "fact is required" };
  const { fact, value } = parsed.data;
  const onFact = active.filter((r) => r.if.some((c) => c.fact === fact));
  if (!onFact.length) return { ok: false, error: `no active rule tests ${fact}: tell the trader which rules they have` };
  const exact = value === undefined ? onFact : onFact.filter((r) => r.if.some((c) => c.fact === fact && c.value === value));
  const matches = exact.length ? exact : onFact;
  return {
    ok: true,
    cards: matches.map((r, i) => ({
      id: newId(),
      kind: "delete",
      replacesRuleId: r.id,
      oldReadback: readback(r),
      rule: { when: r.when, if: r.if, then: r.then, traderWords: r.traderWords, ...(r.assets ? { assets: r.assets } : {}) },
      options: [r.then],
      selected: r.then,
      ceiling: r.then,
      capped: false,
      readbacks: { [r.then]: readback(r) },
      why: "",
      ...(matches.length > 1 ? { number: i + 1 } : {}),
    })),
  };
}

/** What the coach passes to propose_tighten: which rule the trader means, and the stronger level they want. */
export const TightenInput = z.object({
  fact: z.string().min(1),
  value: z.union([z.number(), z.string(), z.boolean()]).optional(),
  to: z.enum(OUTCOMES),
});

export type TightenResult =
  | { ok: true; cards: CoachCard[] }
  | { ok: false; reason: "none" | "loosen" | "same" | "invalid"; error: string };

/**
 * Cards that make an existing rule STRONGER, in place. CODE does the matching (same as delete) and the
 * direction check: a card exists only where `to` is stronger than the rule's level today. Weaker or equal
 * = no card, whatever the AI or the trader asked.
 */
export function buildTightenCards(raw: unknown, active: readonly Rule[], newId: () => string): TightenResult {
  const parsed = TightenInput.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid", error: "fact and to (remind, pause or block) are required" };
  const { fact, value, to } = parsed.data;
  const onFact = active.filter((r) => r.if.some((c) => c.fact === fact));
  if (!onFact.length) return { ok: false, reason: "none", error: `no active rule tests ${fact}` };
  const exact = value === undefined ? onFact : onFact.filter((r) => r.if.some((c) => c.fact === fact && c.value === value));
  const matches = exact.length ? exact : onFact;
  const rank = (o: Outcome) => OUTCOMES.indexOf(o);
  const stronger = matches.filter((r) => rank(to) > rank(r.then));
  if (!stronger.length) {
    const same = matches.some((r) => r.then === to);
    return { ok: false, reason: same ? "same" : "loosen", error: same ? "already at that level" : "that would loosen the rule" };
  }
  // The new level may not exceed what the rule's facts allow (a market fact can only pause).
  const cards: CoachCard[] = [];
  for (const r of stronger) {
    const ceiling = ruleCeiling(r);
    if (isStronger(to, ceiling)) continue;
    const next = { ...r, then: to };
    cards.push({
      id: newId(),
      kind: "strength",
      replacesRuleId: r.id,
      oldReadback: readback(r),
      from: r.then,
      rule: { when: r.when, if: r.if, then: to, traderWords: r.traderWords, ...(r.assets ? { assets: r.assets } : {}) },
      options: [to],
      selected: to,
      ceiling,
      capped: false,
      readbacks: { [to]: readback(next) },
      why: "",
      ...(stronger.length > 1 ? { number: cards.length + 1 } : {}),
    });
  }
  if (!cards.length) return { ok: false, reason: "invalid", error: "the rule's facts don't allow that strength" };
  return { ok: true, cards };
}
