// My rules: numbers (#1, #2 ... active rules, oldest first), "covered by #N" for rules another
// rule makes redundant, and one ladder line per same-fact group ("Leverage: 5–6x remind · above 6x
// block"). Display only: a redundant rule still runs in the checker, it just never changes the outcome.
import { ladders, redundantRules } from "@tilt/core/redundant";
import type { Rule } from "@tilt/core";

interface Row {
  id: string;
  status?: "active" | "disabled";
  rule?: Rule;
}

export interface RuleListView {
  /** Row id -> its number in the list. Disabled rules have none. */
  number: Map<string, number>;
  /** Row id -> number of the rule that covers it. */
  coveredBy: Map<string, number>;
  ladders: string[];
}

export function ruleListView(rows: readonly Row[]): RuleListView {
  const active = rows.filter((r): r is Row & { rule: Rule } => r.status !== "disabled" && !!r.rule);
  const number = new Map(active.map((r, i) => [r.id, i + 1]));
  // Rows are keyed by their own id; the rule inside carries the same id, but map through the row to be safe.
  const rules = active.map((r) => ({ ...r.rule, id: r.id }));
  const coveredBy = new Map(redundantRules(rules).map((c) => [c.ruleId, number.get(c.coveredBy)!]));
  return { number, coveredBy, ladders: ladders(rules).map((l) => l.text) };
}
