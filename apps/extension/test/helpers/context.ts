// Test-only: a made-up trader context for the doorway's decision tests (the extension itself has no
// Demo mode since 16 Dec). $1,000 account, SOL at $60, two losses today, the 3 demo rules from core.
import { DEMO_RULES, type FactPosition } from "@tilt/core";
import type { DoorwayContext } from "../../lib/messages";

export { DEMO_RULES };

export function testContext(positions: FactPosition[], startedAt: number, now: number): DoorwayContext {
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
