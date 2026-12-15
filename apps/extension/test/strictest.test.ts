// Which rule leads a card, and the facts behind the bar. Display only: the checker has already decided.
import { describe, expect, it } from "vitest";
import { sortStrictest, splitStrictest } from "../lib/strictest";
import { firedViews } from "../lib/fired";
import type { FiredView } from "../ui/cards";

const v = (ruleId: string, strength: FiredView["strength"], value?: number, limit = 2, over = true): FiredView => ({
  ruleId, rule: ruleId, traderWords: "", reason: ruleId, strength,
  meter: value === undefined ? undefined : { fact: "leverage", value, limit, over, valueText: `${value}x`, limitText: `${limit}x` },
});

describe("strictest rule", () => {
  it("block beats pause beats remind, whatever the order", () => {
    expect(sortStrictest([v("r", "remind", 9), v("p", "pause", 3), v("b", "block", 2.1)]).map((f) => f.ruleId)).toEqual(["b", "p", "r"]);
  });
  it("among equals, the bigger overshoot leads (4x vs 2x beats 2.2x vs 2x)", () => {
    expect(splitStrictest([v("small", "pause", 2.2), v("big", "pause", 4)]).lead.ruleId).toBe("big");
  });
  it("a 'below the limit' rule counts its overshoot the other way round (5 min vs 15 min)", () => {
    expect(splitStrictest([v("a", "pause", 10, 15, false), v("b", "pause", 5, 15, false)]).lead.ruleId).toBe("b");
  });
  it("a tie, or no numbers, keeps the order the rules came in", () => {
    expect(splitStrictest([v("first", "pause"), v("second", "pause")]).lead.ruleId).toBe("first");
  });
  it("the others are counted for '+N more rules'", () => {
    expect(splitStrictest([v("a", "pause"), v("b", "pause"), v("c", "remind")]).others).toHaveLength(2);
  });
});

// A fired rule with its facts, as decide.ts hands it over.
function result(facts: Record<string, number | boolean | string>, fired: { ruleId: string; then: "remind" | "pause" | "block"; reason: string }[]) {
  return [{ facts, verdict: { verdict: "pause", fired: fired.map((f) => ({ ...f, traderWords: "mine" })), skipped: [] } }] as unknown as Parameters<typeof firedViews>[0];
}
const rule = (id: string, fact: string, op: string, value: number | boolean) =>
  ({ id, name: id, when: ["open"], if: [{ fact, op, value }], then: "pause", traderWords: "mine" }) as unknown as Parameters<typeof firedViews>[2][number];

describe("firedViews: the number against the limit", () => {
  it("takes the value from the computed facts and the limit from the rule's own condition", () => {
    const [f] = firedViews(result({ leverage: 4, action_type: "open" }, [{ ruleId: "lev", then: "pause", reason: "x" }]), "pause", [rule("lev", "leverage", ">", 2)]);
    expect(f!.title).toBe("Leverage for this trade above your 2x limit");
    expect(f!.fact).toBe("Leverage for this trade: 4x · your limit 2x");
    expect(f!.meter).toMatchObject({ value: 4, limit: 2, over: true, valueText: "4x", limitText: "2x" });
    expect(f!.strength).toBe("pause");
  });
  it("an add is worded as the whole position after it", () => {
    const [f] = firedViews(result({ leverage: 6, action_type: "add" }, [{ ruleId: "lev", then: "pause", reason: "x" }]), "pause", [rule("lev", "leverage", ">", 5)]);
    expect(f!.fact).toBe("Position leverage after this add: 6x · your limit 5x");
  });
  it("hides the bar when the fact is missing or the rule is yes/no", () => {
    const [a] = firedViews(result({}, [{ ruleId: "lev", then: "pause", reason: "no data" }]), "pause", [rule("lev", "leverage", ">", 2)]);
    expect(a!.meter).toBeUndefined();
    const [b] = firedViews(result({ has_stop: false }, [{ ruleId: "s", then: "pause", reason: "no stop set" }]), "pause", [rule("s", "has_stop", "=", false)]);
    expect(b!.meter).toBeUndefined();
    expect(b!.title).toBe("No stop set");
  });
  it("credits CoinGecko for Market facts, chase score and trending only", () => {
    const m = (fact: string, value: number | boolean) => firedViews(result({ [fact]: value }, [{ ruleId: "r", then: "pause", reason: "x" }]), "pause", [rule("r", fact, "=", value)])[0]!.market;
    expect(m("funding_crowding_pct", 5)).toBe(true); // Market
    expect(m("chase_z", 3)).toBe(true);
    expect(m("trending", true)).toBe(true);
    expect(m("leverage", 4)).toBe(false);
    expect(m("cooldown_min", 5)).toBe(false);
  });
});
