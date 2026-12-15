// Is a rule edit tighter or looser? The server lets "tighten" through instantly, but loosening
// needs a typed reason. So "tighter" must be PROVEN, or the tighten button becomes a back door.
//
// A rule fires on a set of situations. New rule B is at least as strict as old rule A when:
//   - B fires in every situation A fires in (B watches at least the same action types and
//     markets, and every condition of B is implied by A's conditions), and
//   - B's outcome is at least as strong (remind < pause < block).
// "tighter" = B at least as strict as A, and different. "looser" = the reverse.
// Anything mixed (stronger outcome but narrower condition, a different fact, ...) is "unclear",
// which the server treats like loosening: allowed, but only with a reason.
import { OUTCOMES, type Condition, type Rule } from "./schema";

export type RuleChange = "same" | "tighter" | "looser" | "unclear";

/** Booleans: "!= true" means "= false". One form makes the comparison simpler. */
function normal(c: Condition): Condition {
  if (typeof c.value === "boolean" && c.op === "!=") return { ...c, op: "=", value: !c.value };
  return c;
}

/** Does `a` holding guarantee `b` holds? Same fact only. Conservative: false when unsure. */
export function implies(a0: Condition, b0: Condition): boolean {
  const a = normal(a0);
  const b = normal(b0);
  if (a.fact !== b.fact) return false;

  if (typeof a.value === "number" && typeof b.value === "number") {
    const x = a.value;
    const y = b.value;
    switch (b.op) {
      case ">":
        return (a.op === ">" && x >= y) || ((a.op === ">=" || a.op === "=") && x > y);
      case ">=":
        return (a.op === ">" || a.op === ">=" || a.op === "=") && x >= y;
      case "<":
        return (a.op === "<" && x <= y) || ((a.op === "<=" || a.op === "=") && x < y);
      case "<=":
        return (a.op === "<" || a.op === "<=" || a.op === "=") && x <= y;
      case "=":
        return a.op === "=" && x === y;
      case "!=":
        if (a.op === "=") return x !== y;
        if (a.op === "!=") return x === y;
        if (a.op === ">") return y <= x;
        if (a.op === ">=") return y < x;
        if (a.op === "<") return y >= x;
        return y > x; // "<="
    }
  }
  // Text and booleans only use = and !=.
  if (b.op === "=") return a.op === "=" && a.value === b.value;
  if (b.op === "!=") return (a.op === "=" && a.value !== b.value) || (a.op === "!=" && a.value === b.value);
  return false;
}

const covers = <T>(big: readonly T[], small: readonly T[]) => small.every((x) => big.includes(x));

/** Does `b` fire in every situation where `a` fires? */
export function firesWherever(a: Pick<Rule, "when" | "if" | "assets">, b: Pick<Rule, "when" | "if" | "assets">): boolean {
  if (!covers(b.when, a.when)) return false;
  // No asset list = every market.
  if (b.assets && (!a.assets || !covers(b.assets, a.assets))) return false;
  return b.if.every((cb) => a.if.some((ca) => implies(ca, cb)));
}

const strength = (r: Rule) => OUTCOMES.indexOf(r.then);

export function compareRules(before: Rule, after: Rule): RuleChange {
  const atLeastAsStrict = firesWherever(before, after) && strength(after) >= strength(before);
  const atMostAsStrict = firesWherever(after, before) && strength(after) <= strength(before);
  if (atLeastAsStrict && atMostAsStrict) return "same";
  if (atLeastAsStrict) return "tighter";
  if (atMostAsStrict) return "looser";
  return "unclear";
}
