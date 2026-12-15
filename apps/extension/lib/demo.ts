// DEMO DATA. Every number here is made up for live testing before the server exists.
// The background serves this as the doorway's context; later the server sends the real thing.
import { DEMO_RULES, type FactPosition } from "@tilt/core";
import type { Activity } from "./messages";
import type { DoorwayContext } from "./messages";

export { DEMO_RULES };

/**
 * The demo trader: $1,000 account (entered by hand), SOL at $60, two losses today,
 * the last one 30 minutes before the extension started. Positions are passed in because
 * the doorway keeps them up to date as trades are signed (temporary, see lib/positions.ts).
 */
export function demoContext(positions: FactPosition[], startedAt: number, now: number): DoorwayContext {
  return {
    state: "ok",
    accountValueUsd: 1000,
    prices: { SOL: 60 },
    today: { lossesToday: 2, lastLossAt: startedAt - 30 * 60_000 },
    positions,
    rules: DEMO_RULES,
    sentAt: now,
  };
}

/** Demo mode's made-up "what Tilt did" (Status tab): DEMO DATA, never about the trader. */
export const DEMO_ACTIVITY = (now: number): Activity => ({
  today: { checked: 4, remind: 1, pause: 1, block: 1 },
  last: { verdict: "block", what: "a stop move on SOL", at: now - 2 * 24 * 3_600_000 },
  fired: Object.fromEntries(DEMO_RULES.map((r, i) => [r.id, [3, 1, 0, 2, 5, 0][i % 6]!])),
});
