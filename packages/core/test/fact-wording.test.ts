// Position facts are worded for the action they're shown with, so "after this trade" is never
// used where it would mislead: an open has no "before", an add's number is the whole position's.
import { describe, expect, it } from "vitest";
import { factLabel, factSubject, scopeWords } from "../src/facts/catalog";
import { readback } from "../src/rules/readback";
import type { Rule } from "../src/rules/schema";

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

describe("factSubject / scopeWords: the short rule form", () => {
  it("a position fact is its plain label; the scope says what it covers", () => {
    expect(factSubject("leverage")).toBe("leverage");
    expect(factSubject("risk_pct")).toBe("risk");
    expect(factSubject("collateral_exposure_pct")).toBe("capital committed");
    expect(factSubject("trending")).toBe("trending");
    expect(scopeWords(["open", "add"])).toBe("opens and adds");
    expect(scopeWords(["open"])).toBe("opens only");
    expect(scopeWords(["add"])).toBe("adds only");
    expect(scopeWords(["open", "add", "move_stop"])).toBe("opens, adds and changes");
  });
  it("readback uses it: 'leverage is above 5x · opens and adds'", () => {
    const rule = { id: "r", when: ["open", "add"], if: [{ fact: "leverage", op: ">", value: 5 }], then: "pause", assets: undefined, traderWords: "" } as unknown as Rule;
    expect(readback(rule)).toBe("Make me pause if leverage is above 5x · opens and adds.");
    expect(readback({ ...rule, if: [{ fact: "risk_pct", op: ">", value: 2 }] } as unknown as Rule)).toBe("Make me pause if risk is above 2% · opens and adds.");
    expect(readback({ ...rule, if: [{ fact: "collateral_exposure_pct", op: ">", value: 20 }] } as unknown as Rule)).toBe("Make me pause if capital committed is above 20% · opens and adds.");
    expect(readback(rule)).not.toContain("whole position");
  });
});
