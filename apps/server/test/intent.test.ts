// Strength from intent (owner's decision, 16 Dec): the trader's own words set the card's opening
// strength, still capped by the policy, still saved only on Confirm.
import { describe, expect, it } from "vitest";
import { intentStrength, pickOption } from "../src/coach/policy";
import { buildCard } from "../src/coach/proposals";
import { leverageRule } from "./coach-fake";

describe("intentStrength", () => {
  it.each([
    ["never let me take higher than 2x leverage", "block"],
    ["hye listen i wanna create a rule which prohibits me from taking a higher than 3x leverage", "block"],
    ["Block me above 10x", "block"],
    ["don't allow more than 5x", "block"],
    ["Don’t let me trade after two losses", "block"],
    ["stop me from moving my stop", "block"],
    ["slow me down after a loss", "pause"],
    ["make me think before a big trade", "pause"],
    ["remind me if leverage goes above 3x", "remind"],
    ["remind me, don't block me", "remind"],
  ])("%s -> %s", (text, outcome) => {
    expect(intentStrength(text)?.outcome).toBe(outcome);
  });

  it("no clear words: undefined (the card opens on remind)", () => {
    expect(intentStrength("a rule for leverage above 3x")).toBeUndefined();
    expect(intentStrength("no higher than 3x leverage")).toBeUndefined();
  });
});

describe("the card opens on the intent, capped by policy", () => {
  it("never let me + leverage -> opens on block", () => {
    const r = buildCard(leverageRule(2, "remind"), [], "c1", intentStrength("never let me take higher than 2x leverage"));
    expect(r.ok && r.card).toMatchObject({ selected: "block", rule: { then: "block" }, intent: { outcome: "block", words: "never let me" } });
  });

  it("remind me -> remind; slow me down -> pause; nothing -> remind", () => {
    expect(buildCard(leverageRule(3), [], "c", intentStrength("remind me above 3x")).ok && buildCard(leverageRule(3), [], "c", intentStrength("remind me above 3x"))).toMatchObject({ card: { selected: "remind" } });
    const p = buildCard(leverageRule(3), [], "c", intentStrength("slow me down above 3x"));
    expect(p.ok && p.card.selected).toBe("pause");
    const n = buildCard(leverageRule(3, "block"), [], "c");
    expect(n.ok && n.card.selected).toBe("remind");
    expect(n.ok && n.card.intent).toBeUndefined();
  });

  it("a market fact asked to block opens on pause (the policy's cap), saying so", () => {
    const r = buildCard({ when: ["open"], if: [{ fact: "volatility", op: "=", value: "high" }], then: "block", traderWords: "x" }, [], "c", intentStrength("never let me trade in high volatility"));
    expect(r.ok && r.card).toMatchObject({ selected: "pause", options: ["remind", "pause"], intent: { outcome: "pause" } });
  });

  it("pickOption never goes past the options", () => {
    expect(pickOption(["remind", "pause"], "block")).toBe("pause");
    expect(pickOption(["pause", "block"], "remind")).toBe("pause");
    expect(pickOption(["remind", "pause", "block"], undefined)).toBe("remind");
  });
});
