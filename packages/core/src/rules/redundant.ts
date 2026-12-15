// Which rules add nothing, and which form a ladder. Pure: display and coach advice only, the
// checker never reads this (a redundant rule still fires; it just never changes the outcome).
//
// Strength order: remind < pause < block. Rule R is REDUNDANT when another rule S:
//   - fires wherever R fires: same fact and direction, threshold the same or looser
//     ("> 5" covers "> 6"; "< 15" covers "< 5"; the same yes/no condition), on the same or
//     more actions and markets (compare.ts firesWherever), and
//   - is at least as strong.
// Examples: block 5x + remind 6x -> remind is redundant (above 6x it's blocked anyway).
//           remind 5x + block 6x -> neither: a ladder ("5-6x remind · above 6x block").
// Two rules that cover each other at the same strength: only the later one is marked.
import { FACTS, formatValue } from "../facts/catalog";
import { firesWherever } from "./compare";
import { OUTCOMES, type Outcome, type Rule } from "./schema";

export type RuleLike = Pick<Rule, "id" | "when" | "if" | "then" | "assets">;

export interface Covered {
  ruleId: string;
  /** A rule that is NOT itself redundant and makes this one add nothing. */
  coveredBy: string;
}

const strength = (r: RuleLike) => OUTCOMES.indexOf(r.then);

/** Does `s` make `r` add nothing? `sIsEarlier` breaks ties between two identical rules. */
function covers(s: RuleLike, r: RuleLike, sIsEarlier: boolean): boolean {
  if (!firesWherever(r, s) || strength(s) < strength(r)) return false;
  const same = firesWherever(s, r) && strength(s) === strength(r);
  return !same || sIsEarlier;
}

/** The redundant rules among `rules` (pass only the active ones), in list order. */
export function redundantRules(rules: readonly RuleLike[]): Covered[] {
  const coverers = rules.map((r, i) => rules.filter((s, j) => j !== i && covers(s, r, j < i)));
  const redundant = new Set(rules.filter((_, i) => coverers[i]!.length).map((r) => r.id));
  return rules.flatMap((r, i) => {
    const by = coverers[i]!;
    if (!by.length) return [];
    // Point at a rule that stays: the strongest one that isn't redundant itself (coverage is
    // transitive, so one exists). Fallback: the strongest coverer.
    const keep = [...by].sort((a, b) => strength(b) - strength(a));
    return [{ ruleId: r.id, coveredBy: (keep.find((s) => !redundant.has(s.id)) ?? keep[0]!).id }];
  });
}

/** Would adding `draft` give nothing new? Returns the active rule that already covers it. */
export function coveringRule(draft: Omit<RuleLike, "id">, active: readonly RuleLike[]): RuleLike | undefined {
  return coveringRules(draft, active)[0];
}

/** Every active rule that already covers `draft`, strictest first. */
export function coveringRules(draft: Omit<RuleLike, "id">, active: readonly RuleLike[]): RuleLike[] {
  const candidate = { ...draft, id: "\u0000draft" };
  // The draft comes last, so an identical active rule counts as covering it.
  return active.filter((s) => covers(s, candidate, true)).sort((a, b) => strength(b) - strength(a));
}

const VERB: Record<Outcome, string> = { remind: "reminds", pause: "pauses", block: "blocks" };
const AT: Record<string, (v: string) => string> = {
  ">": (v) => `above ${v}`,
  ">=": (v) => `at ${v} or more`,
  "<": (v) => `below ${v}`,
  "<=": (v) => `at ${v} or less`,
};

/**
 * The one line a redundant card shows, written by code: "Rule #3 already blocks at 5x or more, so this would
 * never fire." `by` = the strictest covering rule, `number` = its place in My rules, `more` = how many other
 * rules cover it too. Yes/no rules have no threshold to name.
 */
export function coverReason(number: number, by: RuleLike, draftThen: Outcome, more = 0): string {
  const num = by.if.find((c) => typeof c.value === "number" && AT[c.op]);
  const tail = more > 0 ? ` (+${more} more)` : "";
  if (!num) return `Rule #${number} already covers this${strength(by) > OUTCOMES.indexOf(draftThen) ? " at a stronger level" : ""}${tail}.`;
  return `Rule #${number} already ${VERB[by.then]} ${AT[num.op]!(formatValue(num.fact, num.value as number))}, so this would never fire${tail}.`;
}

/** Active rules that `draft` would make redundant (it fires wherever they do, at least as strong). */
export function rulesMadeRedundant(draft: Omit<RuleLike, "id">, active: readonly RuleLike[]): RuleLike[] {
  const candidate = { ...draft, id: "\u0000draft" };
  return active.filter((r) => covers(candidate, r, false));
}

export interface LadderStep {
  ruleId: string;
  then: Outcome;
  value: number;
}
export interface Ladder {
  fact: Rule["if"][number]["fact"];
  direction: "above" | "below";
  /** Weakest first. */
  steps: LadderStep[];
  /** "Leverage: 5–6x remind · above 6x block". */
  text: string;
}

/** "5x" + "6x" -> "5–6x"; "5 min" + "15 min" -> "5–15 min"; "$5" + "$6" -> "$5–$6". */
function range(a: string, b: string): string {
  const unit = a.match(/[^\d.]+$/)?.[0];
  return `${unit && b.endsWith(unit) ? a.slice(0, -unit.length) : a}–${b}`;
}

/**
 * Same-fact rules with one number condition, same direction, same actions and markets, none
 * redundant: one line each, weakest step first. Fewer than two steps is not a ladder.
 */
export function ladders(rules: readonly RuleLike[]): Ladder[] {
  const redundant = new Set(redundantRules(rules).map((c) => c.ruleId));
  const groups = new Map<string, { r: RuleLike; op: string; value: number }[]>();
  for (const r of rules) {
    const c = r.if[0];
    if (r.if.length !== 1 || !c || typeof c.value !== "number" || redundant.has(r.id)) continue;
    if (!(c.op === ">" || c.op === ">=" || c.op === "<" || c.op === "<=")) continue;
    const dir = c.op.startsWith(">") ? "above" : "below";
    const key = [c.fact, dir, [...r.when].sort().join(","), r.assets ? [...r.assets].sort().join(",") : "*"].join("|");
    groups.set(key, [...(groups.get(key) ?? []), { r, op: c.op, value: c.value }]);
  }
  const out: Ladder[] = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const fact = g[0]!.r.if[0]!.fact;
    const above = g[0]!.op.startsWith(">");
    // Weakest first: lowest threshold for "above", highest for "below".
    g.sort((a, b) => (above ? a.value - b.value : b.value - a.value) || strength(a.r) - strength(b.r));
    const fmt = (v: number) => formatValue(fact, v);
    const parts = g.map((s, i) => {
      const next = g[i + 1];
      if (!next) {
        const word = above ? (s.op === ">" ? "above" : "from") : s.op === "<" ? "below" : "at most";
        return `${word} ${fmt(s.value)} ${s.r.then}`;
      }
      return `${above ? range(fmt(s.value), fmt(next.value)) : range(fmt(next.value), fmt(s.value))} ${s.r.then}`;
    });
    const label = FACTS[fact].label;
    out.push({
      fact,
      direction: above ? "above" : "below",
      steps: g.map((s) => ({ ruleId: s.r.id, then: s.r.then, value: s.value })),
      text: `${label.charAt(0).toUpperCase()}${label.slice(1)}: ${parts.join(" · ")}`,
    });
  }
  return out;
}
