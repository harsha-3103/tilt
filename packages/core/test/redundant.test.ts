// Redundant rules and ladders: a rule adds nothing when another fires wherever it does, at least as
// strong. Display and coach advice only: the checker's decisions don't depend on this.
import { describe, expect, it } from "vitest";
import { coverReason, coveringRule, coveringRules, ladders, redundantRules, rulesMadeRedundant, type RuleLike } from "../src/rules/redundant";
import type { Outcome } from "../src/rules/schema";

const lev = (id: string, then: Outcome, value: number, extra: Partial<RuleLike> = {}): RuleLike => ({
  id, when: ["open", "add"], if: [{ fact: "leverage", op: ">", value }], then, ...extra,
});
const ids = (rules: RuleLike[]) => redundantRules(rules).map((c) => `${c.ruleId}<${c.coveredBy}`);

describe("redundantRules: the four examples", () => {
  it("block 5x + remind 6x: the remind is redundant (above 6x it's blocked anyway)", () => {
    expect(ids([lev("b5", "block", 5), lev("r6", "remind", 6)])).toEqual(["r6<b5"]);
    expect(ladders([lev("b5", "block", 5), lev("r6", "remind", 6)])).toEqual([]);
  });
  it("remind 5x + block 6x: neither, it's a ladder", () => {
    const rules = [lev("r5", "remind", 5), lev("b6", "block", 6)];
    expect(ids(rules)).toEqual([]);
    expect(ladders(rules).map((l) => l.text)).toEqual(["Leverage: 5–6x remind · above 6x block"]);
  });
  it("remind 5x + block 5x: the remind is redundant", () => {
    expect(ids([lev("r5", "remind", 5), lev("b5", "block", 5)])).toEqual(["r5<b5"]);
  });
  it("pause 4x + remind 5x + block 6x: the remind is redundant; pause and block are a ladder", () => {
    const rules = [lev("p4", "pause", 4), lev("r5", "remind", 5), lev("b6", "block", 6)];
    expect(ids(rules)).toEqual(["r5<p4"]);
    expect(ladders(rules).map((l) => l.text)).toEqual(["Leverage: 4–6x pause · above 6x block"]);
  });
});

describe("redundantRules: other cases", () => {
  const cool = (id: string, then: Outcome, value: number): RuleLike => ({ id, when: ["open", "add"], if: [{ fact: "cooldown_min", op: "<", value }], then });
  it("'<' rules mirror: block under 15 min covers remind under 5 min; remind under 15 + block under 5 is a ladder", () => {
    expect(ids([cool("b15", "block", 15), cool("r5", "remind", 5)])).toEqual(["r5<b15"]);
    const ladder = [cool("r15", "remind", 15), cool("b5", "block", 5)];
    expect(ids(ladder)).toEqual([]);
    expect(ladders(ladder).map((l) => l.text)).toEqual(["Time since last losing close: 5–15 min remind · below 5 min block"]);
  });
  it("yes/no facts: the strongest stays, weaker duplicates are redundant", () => {
    const stop = (id: string, then: Outcome): RuleLike => ({ id, when: ["open"], if: [{ fact: "no_stop_at_open", op: "=", value: true }], then });
    expect(ids([stop("r", "remind"), stop("p", "pause"), stop("b", "block")])).toEqual(["r<b", "p<b"]);
  });
  it("two identical rules: only the later one is marked", () => {
    expect(ids([lev("a", "pause", 5), lev("b", "pause", 5)])).toEqual(["b<a"]);
  });
  it("opposite directions never cover each other", () => {
    expect(ids([lev("b5", "block", 5), { id: "r", when: ["open", "add"], if: [{ fact: "leverage", op: "<", value: 6 }], then: "remind" }])).toEqual([]);
  });
  it("'>=' vs '>' at the same number: '>= 5' covers '> 5', not the other way round", () => {
    const ge: RuleLike = { id: "ge", when: ["open", "add"], if: [{ fact: "leverage", op: ">=", value: 5 }], then: "block" };
    expect(ids([lev("gt", "block", 5), ge])).toEqual(["gt<ge"]);
  });
});

describe("redundantRules: scope (actions and markets)", () => {
  it("a broader rule covers a narrower one; a narrower one never covers a broader one", () => {
    // block 5x on opens+adds covers remind 6x on opens only...
    expect(ids([lev("b5", "block", 5), lev("r6", "remind", 6, { when: ["open"] })])).toEqual(["r6<b5"]);
    // ...but block 5x on opens only doesn't cover remind 6x on opens+adds (adds aren't blocked).
    expect(ids([lev("b5", "block", 5, { when: ["open"] }), lev("r6", "remind", 6)])).toEqual([]);
  });
  it("markets: every market covers SOL only; SOL only doesn't cover every market", () => {
    expect(ids([lev("b5", "block", 5), lev("r6", "remind", 6, { assets: ["SOL"] })])).toEqual(["r6<b5"]);
    expect(ids([lev("b5", "block", 5, { assets: ["SOL"] }), lev("r6", "remind", 6)])).toEqual([]);
  });
  it("different scopes are never one ladder", () => {
    expect(ladders([lev("r5", "remind", 5, { assets: ["SOL"] }), lev("b6", "block", 6)])).toEqual([]);
  });
  it("a rule with an extra condition is covered by the plain one (it fires in fewer cases)", () => {
    const both: RuleLike = { id: "x", when: ["open"], if: [{ fact: "leverage", op: ">", value: 6 }, { fact: "side", op: "=", value: "long" }], then: "pause" };
    expect(ids([lev("b5", "block", 5), both])).toEqual(["x<b5"]);
  });
});

describe("coach helpers", () => {
  it("coveringRule: a new remind 6x next to block 5x is already covered", () => {
    const active = [lev("b5", "block", 5)];
    expect(coveringRule({ when: ["open", "add"], if: [{ fact: "leverage", op: ">", value: 6 }], then: "remind" }, active)?.id).toBe("b5");
    expect(coveringRule({ when: ["open", "add"], if: [{ fact: "leverage", op: ">", value: 4 }], then: "remind" }, active)).toBeUndefined();
  });
  it("rulesMadeRedundant: a new block 5x makes an existing remind 6x add nothing", () => {
    const active = [lev("r6", "remind", 6), lev("x", "remind", 4)];
    expect(rulesMadeRedundant({ when: ["open", "add"], if: [{ fact: "leverage", op: ">", value: 5 }], then: "block" }, active).map((r) => r.id)).toEqual(["r6"]);
  });
});

describe("coverReason: the one line on a redundant card", () => {
  it("'>' names the threshold: 'above 5x'", () => {
    expect(coverReason(3, lev("b5", "block", 5), "remind")).toBe("Rule #3 already blocks above 5x, so this would never fire.");
  });
  it("'>=' reads '5x or more'", () => {
    const r: RuleLike = { id: "x", when: ["open"], if: [{ fact: "leverage", op: ">=", value: 5 }], then: "block" };
    expect(coverReason(3, r, "remind")).toBe("Rule #3 already blocks at 5x or more, so this would never fire.");
  });
  it("'<' reads 'below 15 min' and the verb follows the strength", () => {
    const r: RuleLike = { id: "x", when: ["open"], if: [{ fact: "cooldown_min", op: "<", value: 15 }], then: "pause" };
    expect(coverReason(1, r, "remind")).toBe("Rule #1 already pauses below 15 min, so this would never fire.");
  });
  it("yes/no rules: 'covers this at a stronger level' (plain 'covers this' at the same strength)", () => {
    const r: RuleLike = { id: "x", when: ["open"], if: [{ fact: "no_stop_at_open", op: "=", value: true }], then: "block" };
    expect(coverReason(2, r, "remind")).toBe("Rule #2 already covers this at a stronger level.");
    expect(coverReason(2, r, "block")).toBe("Rule #2 already covers this.");
  });
  it("several covering rules: names the strictest and adds '+N more'", () => {
    const active = [lev("r5", "remind", 5), lev("b5", "block", 5), lev("p5", "pause", 5)];
    const all = coveringRules({ when: ["open", "add"], if: [{ fact: "leverage", op: ">", value: 8 }], then: "remind" }, active);
    expect(all.map((r) => r.id)[0]).toBe("b5");
    expect(coverReason(2, all[0]!, "remind", all.length - 1)).toBe("Rule #2 already blocks above 5x, so this would never fire (+2 more).");
  });
});
