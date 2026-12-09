// DEMO DATA. Every number here is made up for live testing before the server exists.
// The background serves this as the doorway's context; later the server sends the real thing.
import { RuleSchema, type FactPosition, type Rule } from "@tilt/core";
import type { DoorwayContext } from "./messages";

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

/**
 * The demo trader: $1,000 account (entered by hand), SOL at $60, two losses today,
 * the last one 30 minutes before the extension started. Positions are passed in because
 * the doorway keeps them up to date as trades are signed (temporary, see lib/positions.ts).
 */
export function demoContext(positions: FactPosition[], startedAt: number, now: number): DoorwayContext {
  return {
    demo: true,
    accountValueUsd: 1000,
    prices: { SOL: 60 },
    today: { lossesToday: 2, lastLossAt: startedAt - 30 * 60_000 },
    positions,
    rules: DEMO_RULES,
    sentAt: now,
  };
}
