// The toast after Proceed names the Jupiter button to click, and never shows the 60 s expiry.
import { describe, expect, it } from "vitest";
import type { Action } from "@tilt/core";
import { passReadyText } from "../lib/labels";

const act = (type: Action["type"], side: Action["side"]): Action => ({
  venue: "jupiter-perps",
  type,
  asset: "SOL",
  side,
  contextMissing: false,
  raw: [],
});

describe("passReadyText", () => {
  it("names Long or Short for an open or add", () => {
    expect(passReadyText([act("open", "long")])).toBe("Pass ready. Click Long on Jupiter again to continue.");
    expect(passReadyText([act("add", "short")])).toBe("Pass ready. Click Short on Jupiter again to continue.");
  });

  it("doesn't guess a label for other actions", () => {
    expect(passReadyText([act("move_stop", "long")])).toBe("Pass ready. Click the same button on Jupiter again to continue.");
  });

  it("never mentions the expiry", () => {
    expect(passReadyText([act("open", "long")])).not.toMatch(/\d/);
  });
});
