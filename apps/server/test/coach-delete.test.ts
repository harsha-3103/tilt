// The coach removes and replaces rules (16 Dec): code finds the rule the trader means, every change
// waits for Confirm, and a delete is logged with the trader's own words.
import { describe, expect, it } from "vitest";
import { RuleSchema, type CoachCard, type CoachTurn, type Rule } from "@tilt/core";
import { ruleChanges, rules } from "../src/db/schema";
import { buildCard, buildDeleteCards } from "../src/coach/proposals";
import { intentStrength } from "../src/coach/policy";
import { FakeModel, leverageRule, type Step } from "./coach-fake";
import { post, signIn, testApp } from "./helpers";

const T = "2026-12-15T00:00:00.000Z";
const lev = (id: string, value: number, then: Rule["then"] = "block"): Rule =>
  RuleSchema.parse({ id, when: ["open", "add"], if: [{ fact: "leverage", op: ">", value }], then, traderWords: `max ${value}x`, createdAt: T, updatedAt: T });
const losses = RuleSchema.parse({ id: "losses", when: ["open", "add"], if: [{ fact: "day_loss_pct", op: ">=", value: 5 }], then: "pause", traderWords: "bad day", createdAt: T, updatedAt: T });
let n = 0;
const newId = () => `card-${++n}`;

describe("buildDeleteCards: code finds the rule the trader means", () => {
  it("'remove the 3x leverage rule' with 3x and 5x rules: exactly one delete card", () => {
    const r = buildDeleteCards({ fact: "leverage", value: 3 }, [lev("r3", 3), lev("r5", 5, "pause"), losses], newId);
    expect(r.ok && r.cards).toHaveLength(1);
    expect(r.ok && r.cards[0]).toMatchObject({ kind: "delete", replacesRuleId: "r3", oldReadback: expect.stringContaining("above 3x") });
    expect(r.ok && r.cards[0]!.number).toBeUndefined();
  });

  it("'remove my leverage rule' with 2x and 3x rules: two numbered cards (the coach asks which)", () => {
    const r = buildDeleteCards({ fact: "leverage" }, [lev("r2", 2), lev("r3", 3), losses], newId);
    expect(r.ok && r.cards.map((c) => [c.number, c.replacesRuleId])).toEqual([
      [1, "r2"],
      [2, "r3"],
    ]);
  });

  it("a value nobody has: every rule on that fact, so the trader picks", () => {
    const r = buildDeleteCards({ fact: "leverage", value: 7 }, [lev("r2", 2), lev("r3", 3)], newId);
    expect(r.ok && r.cards).toHaveLength(2);
  });

  it("no rule on that fact: not shown, the coach is told", () => {
    const r = buildDeleteCards({ fact: "cooldown_min" }, [lev("r2", 2)], newId);
    expect(r).toMatchObject({ ok: false });
  });
});

describe("replace and overlap", () => {
  it("a new 2x cap next to an active 3x cap becomes ONE replace card (old -> new)", () => {
    const r = buildCard(leverageRule(2), [lev("r3", 3)], "c", intentStrength("never let me go above 2x"));
    expect(r.ok && r.card).toMatchObject({ kind: "tighten", replacesRuleId: "r3", oldReadback: expect.stringContaining("3x"), selected: "block" });
  });

  it("'replace 3x with 2x' (replacesRuleId given): one card old -> new", () => {
    const r = buildCard({ ...leverageRule(2), replacesRuleId: "r3" }, [lev("r3", 3)], "c");
    expect(r.ok && r.card).toMatchObject({ kind: "tighten", replacesRuleId: "r3", rule: { if: [{ value: 2 }] } });
  });

  it("overlapping two rules: a new card that lists both, so the coach can offer to replace them", () => {
    const r = buildCard(leverageRule(4), [lev("r2", 2), lev("r3", 3)], "c");
    expect(r.ok && r.card.kind).toBe("new");
    expect(r.ok && r.card.overlaps?.map((o) => o.ruleId)).toEqual(["r2", "r3"]);
  });

  it("no overlap: a plain new card", () => {
    const r = buildCard(leverageRule(2), [losses], "c");
    expect(r.ok && r.card).toMatchObject({ kind: "new" });
    expect(r.ok && r.card.overlaps).toBeUndefined();
  });
});

describe("through the coach routes", () => {
  async function setup(steps: Step[]) {
    const t = await testApp(undefined, { coach: { model: new FakeModel(steps) } });
    const token = await signIn(t.app);
    const say = async (text: string) => (await (await post(t.app, "/v1/coach/message", { text }, token)).json()) as CoachTurn;
    const make = async (value: number) => ((await (await post(t.app, "/v1/rules", { when: ["open", "add"], if: [{ fact: "leverage", op: ">", value }], then: "block", traderWords: `max ${value}x` }, token)).json()) as { rule: { id: string } }).rule.id;
    return { ...t, token, say, make };
  }
  const confirm = (s: Awaited<ReturnType<typeof setup>>, card: CoachCard) => post(s.app, `/v1/coach/proposals/${card.id}/confirm`, { outcome: card.selected }, s.token);

  it("'remove the 3x leverage rule': one delete card; nothing deleted until Confirm; logged with the trader's words", async () => {
    const s = await setup([{ tools: [{ name: "propose_delete", input: { fact: "leverage", value: 3 } }] }, { text: "Tap Confirm to delete it." }]);
    const r3 = await s.make(3);
    await s.make(5);
    const turn = await s.say("remove the 3x leverage rule");
    expect(turn.cards).toHaveLength(1);
    expect(turn.cards[0]).toMatchObject({ kind: "delete", replacesRuleId: r3 });
    expect(await s.db.select().from(rules)).toHaveLength(2); // not yet

    expect((await confirm(s, turn.cards[0]!)).status).toBe(200);
    const left = await s.db.select().from(rules);
    expect(left.map((r) => r.rule.if[0]!.value)).toEqual([5]);
    const del = (await s.db.select().from(ruleChanges)).find((c) => c.kind === "delete")!;
    expect(del).toMatchObject({ ruleId: r3, reason: 'Deleted through the coach: "remove the 3x leverage rule"' });
  });

  it("'turn off my leverage rule' with two: numbered cards, and only the confirmed one is deleted", async () => {
    const s = await setup([{ tools: [{ name: "propose_delete", input: { fact: "leverage" } }] }, { text: "Which one: 1 or 2?" }]);
    await s.make(2);
    const r3 = await s.make(3);
    const turn = await s.say("turn off my leverage rule");
    expect(turn.cards.map((c) => c.number)).toEqual([1, 2]);
    expect((await confirm(s, turn.cards.find((c) => c.replacesRuleId === r3)!)).status).toBe(200);
    expect((await s.db.select().from(rules)).map((r) => r.rule.if[0]!.value)).toEqual([2]);
  });
});
