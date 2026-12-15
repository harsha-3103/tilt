// The demo page's rules (DEMO DATA; also the demo coach's rules). Separate from DEMO_RULES (the jup.ag Demo mode), so the
// live demo behaviour doesn't change. Each goes through the real schema: a typo fails loudly.
import { RuleSchema, type Rule } from "../src/rules/schema";

const T = "2026-12-13T00:00:00.000Z";

export const DEMO_PAGE_RULES: Rule[] = [
  {
    id: "demo-cooldown",
    when: ["open", "add"],
    if: [{ fact: "cooldown_min", op: "<", value: 15 }],
    then: "pause",
    traderWords: "After a loss I want back in right away. Fifteen minutes and the urge is gone.",
  },
  {
    id: "demo-risk-5pct",
    when: ["open", "add"],
    if: [{ fact: "risk_pct", op: ">", value: 5 }],
    then: "pause",
    traderWords: "More than 5% on one idea means one bad trade can wreck my week.",
  },
  {
    id: "demo-capital-5pct",
    when: ["open", "add"],
    if: [{ fact: "collateral_exposure_pct", op: ">", value: 5 }],
    then: "pause",
    traderWords: "Without a stop, everything I put in is at risk. Not more than 5% of my account.",
  },
  {
    id: "demo-no-stop",
    when: ["open"],
    if: [{ fact: "no_stop_at_open", op: "=", value: true }],
    then: "remind",
    traderWords: "Every trade gets a stop. I set it while I'm still calm.",
  },
  {
    id: "demo-no-widening",
    when: ["move_stop"],
    if: [{ fact: "stop_widened_underwater", op: "=", value: true }],
    then: "block",
    traderWords: "Moving my stop away while losing is how small losses become big ones.",
  },
  {
    id: "demo-no-adding-to-losers",
    when: ["add"],
    if: [{ fact: "added_to_loser", op: "=", value: true }],
    then: "block",
    traderWords: "I don't add to a trade that's going against me.",
  },
].map((r) => RuleSchema.parse({ ...r, createdAt: T, updatedAt: T }));

/**
 * Extra rules for the demo page's scenario library only (DEMO DATA). Kept out of DEMO_PAGE_RULES so the
 * demo coach and its record stay exactly as before; the scenarios check against both lists.
 */
export const DEMO_SCENARIO_RULES: Rule[] = [
  {
    id: "demo-day-loss-3pct",
    when: ["open", "add"],
    if: [{ fact: "day_loss_pct", op: ">", value: 3 }],
    then: "pause",
    traderWords: "After a bad day I stop. Two losses and I'm trading angry.",
  },
  {
    id: "demo-size-3x",
    when: ["open"],
    if: [{ fact: "size_ratio", op: ">", value: 3 }],
    then: "pause",
    traderWords: "When I go 3x my usual size, I'm not trading my plan.",
  },
  {
    id: "demo-no-chasing",
    when: ["open", "add"],
    if: [{ fact: "chase_z", op: ">", value: 3 }],
    then: "pause",
    traderWords: "If it already ripped, I missed it. I don't chase.",
  },
  {
    id: "demo-calm-markets",
    when: ["open"],
    if: [
      { fact: "volatility", op: "=", value: "high" },
      { fact: "mood", op: "=", value: "extreme_fear" },
    ],
    then: "pause",
    traderWords: "Wild market plus panic: I wait for it to settle.",
  },
].map((r) => RuleSchema.parse({ ...r, createdAt: T, updatedAt: T }));
