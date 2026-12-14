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
