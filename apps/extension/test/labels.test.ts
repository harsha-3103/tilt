// The line after Proceed: says how long the trade is unlocked, and names the Jupiter button to click.
import { describe, expect, it } from "vitest";
import type { Action } from "@tilt/core";
import { DEMO_UNLOCKED_TEXT, unlockedText } from "../lib/labels";

const act = (type: Action["type"], side: Action["side"]): Action => ({
  venue: "jupiter-perps",
  type,
  asset: "SOL",
  side,
  contextMissing: false,
  raw: [],
});

describe("unlockedText", () => {
  it("says the trade is unlocked for 60 seconds and names Long or Short", () => {
    expect(unlockedText([act("open", "long")])).toBe("Unlocked for this trade for 60 seconds. Click Long again on Jupiter to continue.");
    expect(unlockedText([act("add", "short")])).toBe("Unlocked for this trade for 60 seconds. Click Short again on Jupiter to continue.");
  });

  it("doesn't guess a label for other actions", () => {
    expect(unlockedText([act("move_stop", "long")])).toBe("Unlocked for this trade for 60 seconds. Click again on Jupiter to continue.");
  });

  it("the demo page says to run the trade again", () => {
    expect(DEMO_UNLOCKED_TEXT).toBe("Unlocked for this trade for 60 seconds. Run the trade again to continue.");
  });

  it("never says 'pass' (jargon)", () => {
    for (const t of [unlockedText([act("open", "long")]), DEMO_UNLOCKED_TEXT]) expect(t).not.toMatch(/\bpass\b/i);
  });
});
