// The 3 demo rules (DEMO DATA, made up for live testing and the judge demo).
// Shared: the extension's demo context and the server's dev seed both use them.
import { RuleSchema, type Rule } from "./schema";

const T = "2026-12-09T00:00:00.000Z";

/** Each demo rule goes through the real schema, so a typo fails loudly at startup. */
export const DEMO_RULES: Rule[] = [
  {
    id: "demo-no-looser-stops",
    when: ["move_stop"],
    if: [{ fact: "stop_moved_away_pct", op: ">", value: 0 }],
    then: "block",
    traderWords: "My stop only moves closer. Moving it away is how I turned a small loss into a big one.",
  },
  {
    id: "demo-max-5x",
    when: ["open", "add"],
    if: [{ fact: "leverage", op: ">", value: 5 }],
    then: "pause",
    traderWords: "Above 5x I stop thinking about the trade and start staring at the liquidation price.",
  },
  {
    id: "demo-two-losses",
    when: ["open", "add"],
    if: [{ fact: "losses_today", op: ">=", value: 2 }],
    then: "remind",
    traderWords: "Two losses in a day means I'm probably trading to win it back.",
  },
].map((r) => RuleSchema.parse({ ...r, createdAt: T, updatedAt: T }));
