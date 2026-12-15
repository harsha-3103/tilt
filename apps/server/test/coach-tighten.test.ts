// "Make my rule stronger" from the coach: in place, only ever stronger, matched and checked by code.
import { describe, expect, it } from "vitest";
import type { Rule } from "@tilt/core";
import { buildTightenCards } from "../src/coach/proposals";
import { FIXED_TIGHTEN } from "../src/coach/coach";
import { coachProposals, ruleChanges, rules } from "../src/db/schema";
import { FakeModel } from "./coach-fake";
import { runTurn } from "../src/coach/coach";
import { post, signIn, testApp, maxLeverage } from "./helpers";

const T = "2026-12-01T00:00:00.000Z";
const lev = (id: string, value: number, then: Rule["then"]): Rule => ({ id, when: ["open", "add"], if: [{ fact: "leverage", op: ">", value }], then, traderWords: "", createdAt: T, updatedAt: T });
let n = 0;
const newId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

describe("matching (code, not the AI)", () => {
  it("one match: one card, old → new, in place", () => {
    const r = buildTightenCards({ fact: "leverage", value: 5, to: "block" }, [lev("a", 5, "remind"), lev("b", 10, "remind")], newId);
    if (!r.ok) throw new Error(r.error);
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0]).toMatchObject({ kind: "strength", replacesRuleId: "a", selected: "block", options: ["block"] });
    expect(r.cards[0]!.number).toBeUndefined();
  });
  it("several plausible matches: numbered options (each a card), the trader picks", () => {
    const r = buildTightenCards({ fact: "leverage", to: "block" }, [lev("a", 5, "remind"), lev("b", 10, "pause")], newId);
    if (!r.ok) throw new Error(r.error);
    expect(r.cards.map((c) => [c.number, c.replacesRuleId])).toEqual([[1, "a"], [2, "b"]]);
  });
  it("no match: no card, reason 'none'", () => {
    expect(buildTightenCards({ fact: "cooldown_min", to: "block" }, [lev("a", 5, "remind")], newId)).toMatchObject({ ok: false, reason: "none" });
  });
  it("loosening and same level: no card", () => {
    expect(buildTightenCards({ fact: "leverage", to: "remind" }, [lev("a", 5, "block")], newId)).toMatchObject({ ok: false, reason: "loosen" });
    expect(buildTightenCards({ fact: "leverage", to: "pause" }, [lev("a", 5, "block")], newId)).toMatchObject({ ok: false, reason: "loosen" });
    expect(buildTightenCards({ fact: "leverage", to: "pause" }, [lev("a", 5, "pause")], newId)).toMatchObject({ ok: false, reason: "same" });
  });
});

describe("what the coach says (a fixed sentence, whatever the AI wrote)", () => {
  const ask = (tool: unknown, rulesNow: Rule[]) =>
    runTurn({ model: new FakeModel([{ text: "I logged your request for the team.", tools: [{ name: "propose_tighten", input: tool }] }, { text: "I logged your request for the team." }]), route: "user", context: "ctx" as never, history: [], userText: "x", activeRules: rulesNow, newId });
  it("no match → find-it-in-My-rules sentence; no 'logged for the team'", async () => {
    const r = await ask({ fact: "cooldown_min", to: "block" }, [lev("a", 5, "remind")]);
    expect(r.reply).toBe(FIXED_TIGHTEN.none);
    expect(r.reply).not.toMatch(/logged/i);
    expect(r.cards).toEqual([]);
  });
  it("loosen → one sentence: only stricter, loosen in My rules", async () => {
    const r = await ask({ fact: "leverage", to: "remind" }, [lev("a", 5, "block")]);
    expect(r.reply).toBe(FIXED_TIGHTEN.loosen);
    expect(r.cards).toEqual([]);
  });
  it("same level → says so, no card", async () => {
    expect((await ask({ fact: "leverage", to: "block" }, [lev("a", 5, "block")])).reply).toBe(FIXED_TIGHTEN.same);
  });
});

describe("the server guard", () => {
  async function setup(then: Rule["then"]) {
    const t = await testApp();
    const token = await signIn(t.app);
    const created = (await (await post(t.app, "/v1/rules", maxLeverage(5, then), token)).json()) as { rule: { id: string } };
    const id = created.rule.id;
    const [row] = await t.db.select().from(rules);
    const card = (to: Rule["then"], cid: string) => ({
      id: cid, kind: "strength", replacesRuleId: id, oldReadback: "", rule: { ...row!.rule, then: to }, options: [to], selected: to, ceiling: "block", capped: false, readbacks: {}, why: "",
    });
    const propose = async (to: Rule["then"], cid: string) => {
      await t.db.insert(coachProposals).values({ id: cid, userId: row!.userId, card: card(to, cid) as never, expiresAt: new Date(Date.now() + 3_600_000) });
      return post(t.app, `/v1/coach/proposals/${cid}/confirm`, { outcome: to }, token);
    };
    return { ...t, id, propose };
  }
  const C = (k: number) => `00000000-0000-4000-9000-${String(k).padStart(12, "0")}`;

  it("remind → block: the same rule gets stronger (not deleted), history says 'Tightened by coach: remind → block'", async () => {
    const s = await setup("remind");
    expect((await s.propose("block", C(1))).status).toBe(200);
    const all = await s.db.select().from(rules);
    expect(all).toHaveLength(1);
    expect(all[0]!.id).toBe(s.id);
    expect(all[0]!.rule.then).toBe("block");
    const log = (await s.db.select().from(ruleChanges)).filter((c) => c.kind === "tighten");
    expect(log.map((c) => c.reason)).toEqual(["Tightened by coach: remind → block"]);
  });
  it("loosening or same level through the coach path: 409, rule unchanged, nothing logged", async () => {
    const s = await setup("block");
    expect((await s.propose("remind", C(2))).status).toBe(409);
    expect((await s.propose("block", C(3))).status).toBe(409);
    expect((await s.db.select().from(rules))[0]!.rule.then).toBe("block");
    expect((await s.db.select().from(ruleChanges)).filter((c) => c.kind === "tighten")).toEqual([]);
  });
});
