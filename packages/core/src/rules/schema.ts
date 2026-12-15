// A rule is DATA, never code: WHEN <action types> IF <fact> <op> <value> [AND ...] THEN remind | pause | block.
// Zod checks every rule before it's stored or used, including that each value fits its fact
// (a number for leverage, true/false for has_stop, a value in range).
import { z } from "zod";
import { FACTS, FACT_IDS, RULE_ACTION_TYPES } from "../facts/catalog";

export const OPS = [">", ">=", "<", "<=", "=", "!="] as const;
export type Op = (typeof OPS)[number];

/** Strictness order. The checker returns the strictest outcome among the rules that fired. */
export const OUTCOMES = ["remind", "pause", "block"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const ConditionSchema = z
  .object({
    fact: z.enum(FACT_IDS),
    op: z.enum(OPS),
    value: z.union([z.number(), z.boolean(), z.string()]),
  })
  .superRefine((c, ctx) => {
    const def = FACTS[c.fact];
    const fail = (message: string) => ctx.addIssue({ code: "custom", message, path: ["value"] });
    if (def.kind === "number") {
      if (typeof c.value !== "number" || !Number.isFinite(c.value)) return fail(`${c.fact} needs a number`);
      if (c.value < def.range.min || c.value > def.range.max)
        fail(`${c.fact} must be between ${def.range.min} and ${def.range.max}`);
      return;
    }
    // Booleans and text only make sense with "=" / "!=".
    if (c.op !== "=" && c.op !== "!=") fail(`${c.fact} only supports = and !=`);
    if (def.kind === "boolean" && typeof c.value !== "boolean") fail(`${c.fact} needs true or false`);
    if (def.kind === "text") {
      if (typeof c.value !== "string" || c.value === "") return fail(`${c.fact} needs text`);
      if (def.values && !def.values.includes(c.value)) fail(`${c.fact} must be one of: ${def.values.join(", ")}`);
    }
  });
export type Condition = z.infer<typeof ConditionSchema>;

export const RuleSchema = z.object({
  id: z.string().min(1),
  /** Which action types the rule watches. */
  when: z.array(z.enum(RULE_ACTION_TYPES)).min(1),
  /** All conditions must hold for the rule to fire. */
  if: z.array(ConditionSchema).min(1),
  then: z.enum(OUTCOMES),
  /** Only these markets (e.g. ["SOL"]). Absent = every market. */
  assets: z.array(z.string().min(1)).min(1).optional(),
  /** What the trader actually said, kept so the warning can quote them back. */
  traderWords: z.string(),
  /** Saved from the coach's starter pack. Only used so "Remove all starter rules" can find them; the checker ignores it. */
  starter: z.literal(true).optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Rule = z.infer<typeof RuleSchema>;
