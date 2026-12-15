// Rule -> one plain-English sentence, written by code (never by the AI), so what the trader
// reads is exactly what the checker enforces. Example: "Stop me if I move my stop further away."
import type { ActionType } from "../action";
import { FACTS, RULE_ACTION_TYPES, factSubject, formatValue, scopeWords } from "../facts/catalog";
import type { Condition, Outcome, Rule } from "./schema";

const LEAD: Record<Outcome, string> = {
  block: "Stop me",
  pause: "Make me pause",
  remind: "Remind me",
};

/** "I ..." phrases, used for `action_type = x` and for the "when I ..." part. */
const DOING: Record<Exclude<ActionType, "unknown">, string> = {
  open: "open a position",
  add: "add to a position",
  reduce: "reduce a position",
  close: "close a position",
  set_stop: "set a stop",
  move_stop: "move a stop",
  set_target: "set a target",
  move_target: "move a target",
  cancel_order: "cancel an order",
};

const OP_WORDS = { ">": "is above", ">=": "is at least", "<": "is below", "<=": "is at most", "=": "is", "!=": "is not" };

function clause(c: Condition, when: Rule["when"]): string {
  const def = FACTS[c.fact];

  if (c.fact === "stop_moved_away_pct" && typeof c.value === "number") {
    if (c.value === 0 && (c.op === ">" || c.op === ">=")) return "I move my stop further away";
    if (c.op === ">" || c.op === ">=") return `I move my stop more than ${formatValue(c.fact, c.value)} further away`;
  }
  if (c.fact === "action_type" && typeof c.value === "string") {
    const doing = DOING[c.value as keyof typeof DOING];
    return c.op === "=" ? `I ${doing}` : `I do anything but ${doing}`;
  }
  if (def.kind === "boolean") {
    // "= false" and "!= true" mean the same thing.
    const isTrue = (c.op === "=") === (c.value === true);
    return isTrue ? def.whenTrue : def.whenFalse;
  }
  const text = `${factSubject(c.fact)} ${OP_WORDS[c.op]} ${formatValue(c.fact, c.value)}`;
  // A position fact says what it covers right here, so the "when I ..." part isn't needed.
  return def.position ? `${text} · ${scopeWords(when)}` : text;
}

function list(items: string[], joiner: string): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${joiner} ${items.at(-1)}`;
}

export function readback(rule: Rule): string {
  const parts = [`${LEAD[rule.then]} if ${list(rule.if.map((c) => clause(c, rule.when)), "and")}`];

  // Skip "when I ..." when it adds nothing: the rule covers every action, or every condition
  // already implies the action (stop_moved_away_pct only exists for move_stop).
  const coversAll = RULE_ACTION_TYPES.every((t) => rule.when.includes(t));
  const implied = rule.if.some((c) => {
    if (FACTS[c.fact].position) return true; // the condition already names its scope
    const only = FACTS[c.fact].onlyFor ?? (c.fact === "action_type" && c.op === "=" ? [c.value as ActionType] : undefined);
    return only !== undefined && rule.when.every((t) => only.includes(t));
  });
  if (!coversAll && !implied) parts.push(`when I ${list(rule.when.map((t) => DOING[t]), "or")}`);

  if (rule.assets) parts.push(`on ${list(rule.assets, "or")}`);
  return `${parts.join(" ")}.`;
}
