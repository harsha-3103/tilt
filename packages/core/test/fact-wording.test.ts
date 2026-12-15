// Position facts are worded for the action they're shown with, so "after this trade" is never
// used where it would mislead: an open has no "before", an add's number is the whole position's.
import { describe, expect, it } from "vitest";
import { factLabel, factSubject } from "../src/facts/catalog";

describe("factLabel: per action", () => {
  it("leverage, risk and capital committed: open = this trade, add = the position after the add", () => {
    expect(factLabel("leverage", "open")).toBe("leverage for this trade");
    expect(factLabel("leverage", "add")).toBe("position leverage after this add");
    expect(factLabel("risk_pct", "add")).toBe("position risk after this add");
    expect(factLabel("collateral_exposure_pct", "open")).toBe("capital committed for this trade");
    expect(factLabel("leverage", "move_stop")).toBe("position leverage after this change");
  });
  it("no action known, or a fact that isn't about the position: the plain label", () => {
    expect(factLabel("leverage")).toBe("leverage");
    expect(factLabel("leverage", "unknown")).toBe("leverage");
    expect(factLabel("size_usd", "add")).toBe("trade size");
  });
});

describe("factSubject: per the actions a rule watches", () => {
  it("opens only / adds only / both", () => {
    expect(factSubject("leverage", ["open"])).toBe("my leverage for the trade");
    expect(factSubject("leverage", ["add"])).toBe("my position leverage after the add");
    expect(factSubject("leverage", ["open", "add"])).toBe("my leverage (for an add: the whole position's after it)");
    expect(factSubject("leverage", ["open", "move_stop"])).toBe("my leverage (for an add or change: the whole position's after it)");
    expect(factSubject("trending", ["open", "add"])).toBe("trending");
  });
});
