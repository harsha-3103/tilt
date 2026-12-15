// A rule's SHORT title for list rows ("Cooldown 15 min after a loss"). Display only, built by code
// from the rule's first condition; the full meaning is still readback() (shown when the row opens).
import { FACTS } from "@tilt/core/catalog";
import type { Rule } from "@tilt/core";

type Cond = Rule["if"][number];
const n = (v: Cond["value"]) => (typeof v === "number" ? v : Number(v));

const TITLE: Partial<Record<Cond["fact"], (c: Cond) => string>> = {
  cooldown_min: (c) => `Cooldown ${n(c.value)} min after a loss`,
  minutes_since_last_loss: (c) => `Cooldown ${n(c.value)} min after a loss`,
  risk_pct: (c) => `Risk over ${n(c.value)}%`,
  risk_pct_of_account: (c) => `Risk over ${n(c.value)}%`,
  collateral_exposure_pct: (c) => `Capital committed over ${n(c.value)}%`,
  size_ratio: (c) => `Size over ${n(c.value)}× usual`,
  leverage: (c) => `Leverage over ${n(c.value)}×`,
  day_loss_pct: (c) => `Day loss over ${n(c.value)}%`,
  losses_today: (c) => `${n(c.value)}+ losses today`,
  chase_z: () => "Chasing a fast move",
  no_stop_at_open: () => "Opening without a stop",
  has_stop: () => "Opening without a stop",
  added_to_loser: () => "Adding to a loser",
  adding_to_loser: () => "Adding to a loser",
  stop_widened_underwater: () => "Widening a losing stop",
  stop_moved_away_pct: () => "Moving a stop further away",
  volatility: (c) => `Trading in ${c.value} volatility`,
  mood: (c) => `Trading in ${String(c.value).replace(/_/g, " ")}`,
  trend: (c) => `Trading in a ${c.value} trend`,
};

export function ruleTitle(rule: Pick<Rule, "if">): string {
  const c = rule.if[0];
  if (!c) return "Rule";
  const t = TITLE[c.fact]?.(c) ?? `${FACTS[c.fact].label.charAt(0).toUpperCase()}${FACTS[c.fact].label.slice(1)}`;
  return rule.if.length > 1 ? `${t} +${rule.if.length - 1}` : t;
}
