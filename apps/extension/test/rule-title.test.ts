import { describe, expect, it } from "vitest";
import { DEMO_PAGE_RULES } from "@tilt/core/demo-rules";
import { ruleTitle } from "../lib/rule-title";

describe("short rule titles", () => {
  it("one line per demo rule, from its first condition", () => {
    expect(DEMO_PAGE_RULES.map(ruleTitle)).toEqual([
      "Cooldown 15 min after a loss",
      "Risk over 5%",
      "Capital committed over 5%",
      "Opening without a stop",
      "Widening a losing stop",
      "Adding to a loser",
      ...DEMO_PAGE_RULES.slice(6).map(ruleTitle),
    ]);
    for (const r of DEMO_PAGE_RULES) expect(ruleTitle(r).length).toBeLessThan(40);
  });
  it("more conditions: says how many more", () => {
    expect(ruleTitle({ if: [{ fact: "risk_pct", op: ">", value: 2 }, { fact: "volatility", op: "=", value: "high" }] } as never)).toBe("Risk over 2% +1");
  });
});
