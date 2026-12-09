// compareRules: "tighter" must be proven, because tightening skips the reason box.
import { describe, expect, it } from "vitest";
import { compareRules, implies } from "../src/rules/compare";
import { RuleSchema, type Rule } from "../src/rules/schema";

const T = "2026-12-09T00:00:00.000Z";
const base = {
  id: "max-lev",
  when: ["open", "add"],
  if: [{ fact: "leverage", op: ">", value: 5 }],
  then: "pause",
  traderWords: "",
  createdAt: T,
  updatedAt: T,
};
const rule = (extra: Record<string, unknown> = {}): Rule => RuleSchema.parse({ ...base, ...extra });
const lev = (op: string, value: number) => ({ if: [{ fact: "leverage", op, value }] });

describe("implies", () => {
  const c = (op: string, value: number | boolean | string, fact = "leverage") => ({ fact, op, value }) as never;
  it("numbers", () => {
    expect(implies(c(">", 5), c(">", 4))).toBe(true);
    expect(implies(c(">", 4), c(">", 5))).toBe(false);
    expect(implies(c(">", 5), c(">=", 5))).toBe(true);
    expect(implies(c(">=", 5), c(">", 5))).toBe(false);
    expect(implies(c("<", 3), c("<=", 3))).toBe(true);
    expect(implies(c("=", 7), c(">", 5))).toBe(true);
    expect(implies(c(">", 5), c("!=", 3))).toBe(true);
    expect(implies(c(">", 5), c("!=", 6))).toBe(false);
  });
  it("booleans: != true is the same as = false", () => {
    expect(implies(c("!=", true, "has_stop"), c("=", false, "has_stop"))).toBe(true);
    expect(implies(c("=", false, "has_stop"), c("!=", true, "has_stop"))).toBe(true);
  });
  it("different facts never imply each other", () => {
    expect(implies(c(">", 5), c(">", 5, "size_usd"))).toBe(false);
  });
});

describe("compareRules", () => {
  it("lower leverage limit = tighter, higher = looser", () => {
    expect(compareRules(rule(), rule(lev(">", 4)))).toBe("tighter");
    expect(compareRules(rule(), rule(lev(">", 6)))).toBe("looser");
  });

  it("stronger outcome = tighter, weaker = looser", () => {
    expect(compareRules(rule(), rule({ then: "block" }))).toBe("tighter");
    expect(compareRules(rule(), rule({ then: "remind" }))).toBe("looser");
  });

  it("more action types or all markets = tighter", () => {
    expect(compareRules(rule(), rule({ when: ["open", "add", "move_stop"] }))).toBe("tighter");
    expect(compareRules(rule({ assets: ["SOL"] }), rule())).toBe("tighter");
    expect(compareRules(rule(), rule({ assets: ["SOL"] }))).toBe("looser");
  });

  it("an extra condition narrows the rule = looser", () => {
    const extra = { if: [...base.if, { fact: "losses_today", op: ">=", value: 1 }] };
    expect(compareRules(rule(), rule(extra))).toBe("looser");
  });

  it("stronger outcome but higher threshold = unclear (needs a reason)", () => {
    expect(compareRules(rule(), rule({ then: "block", ...lev(">", 8) }))).toBe("unclear");
  });

  it("a different fact = unclear", () => {
    expect(compareRules(rule(), rule({ if: [{ fact: "size_usd", op: ">", value: 500 }] }))).toBe("unclear");
  });

  it("same rule, new words = same", () => {
    expect(compareRules(rule(), rule({ traderWords: "new words" }))).toBe("same");
  });
});
