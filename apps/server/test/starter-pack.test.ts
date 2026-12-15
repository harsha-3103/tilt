// The new-trader starter pack: 5 safe rules for a signed-in trader with no active rules.
// Cards are built by code from a fixed list (readback sentences, strength policy); "Add these rules"
// saves exactly the chosen set through the same confirm path as any coach card.
import { describe, expect, it } from "vitest";
import { readback, type CoachCard, type Rule } from "@tilt/core";
import { coachProposals, rules } from "../src/db/schema";
import { STARTER_PACK, starterCard, starterCards } from "../src/coach/starter-pack";
import { post, signIn, testApp } from "./helpers";

const asRule = (c: CoachCard, then = c.selected) => ({ ...c.rule, then, id: "x", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }) as Rule;

describe("the pack", () => {
  it("5 cards, opening on block / block / pause / remind / remind, each sentence written by readback", () => {
    const cards = starterCards();
    expect(cards.map((c) => c.selected)).toEqual(["block", "block", "pause", "remind", "remind"]);
    for (const c of cards) {
      for (const o of c.options) expect(c.readbacks[o]).toBe(readback(asRule(c, o)));
      expect(c.why.length).toBeGreaterThan(10);
    }
    expect(cards.map((c) => c.readbacks[c.selected])).toEqual([
      "Stop me if I move my stop further away while the position is losing.",
      "Stop me if I add to a losing position.",
      "Make me pause if the time since my last losing trade closed is below 15 min when I open a position or add to a position.",
      "Remind me if I open without a stop.",
      "Remind me if my planned risk (for an add: the whole position's after it) is above 2% when I open a position or add to a position.",
    ]);
  });

  it("the strength policy still caps a market fact at pause, even if the list asked for block", () => {
    const c = starterCard({ key: "vol", rule: { when: ["open"], if: [{ fact: "volatility", op: "=", value: "high" }] }, strength: "block", why: "test" });
    expect(c).toMatchObject({ ceiling: "pause", capped: true, selected: "pause", options: ["remind", "pause"] });
    expect(c.rule.then).toBe("pause");
  });
});

describe("routes", () => {
  async function setup() {
    const t = await testApp();
    const token = await signIn(t.app);
    const get = async () => (await (await t.app.request("/v1/coach/starter-pack", { headers: { authorization: `Bearer ${token}` } })).json()) as { cards: CoachCard[] };
    const add = (items: unknown) => post(t.app, "/v1/coach/starter-pack", { items }, token);
    return { ...t, token, get, add };
  }

  it("shows with 0 rules; showing it saves nothing", async () => {
    const s = await setup();
    expect((await s.get()).cards).toHaveLength(5);
    expect(await s.db.select().from(rules)).toEqual([]);
    expect(await s.db.select().from(coachProposals)).toEqual([]);
  });

  it("'Add these rules' saves exactly the shown set, with the chosen strengths, then the pack is gone", async () => {
    const s = await setup();
    // The trader removed 2 cards and turned the cooldown down to a reminder.
    const res = await s.add([
      { key: "no-widening", outcome: "block" },
      { key: "cooldown", outcome: "remind" },
      { key: "risk-2pct", outcome: "remind" },
    ]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { saved: { key: string }[]; failed: unknown[] };
    expect(body.saved.map((x) => x.key)).toEqual(["no-widening", "cooldown", "risk-2pct"]);
    expect(body.failed).toEqual([]);
    const saved = (await s.db.select().from(rules)).map((r) => [r.rule.if[0]!.fact, r.rule.then, r.status]);
    expect(saved.sort()).toEqual([
      ["cooldown_min", "remind", "active"],
      ["risk_pct", "remind", "active"],
      ["stop_widened_underwater", "block", "active"],
    ]);
    // Through the normal confirm path: each one a confirmed proposal linked to its rule.
    const props = await s.db.select().from(coachProposals);
    expect(props.map((p) => p.status)).toEqual(["confirmed", "confirmed", "confirmed"]);
    expect(props.every((p) => p.savedRuleId)).toBe(true);

    expect((await s.get()).cards).toEqual([]); // any rule = no pack
    expect((await s.add([{ key: "stop-at-open", outcome: "remind" }])).status).toBe(409);
    expect(await s.db.select().from(rules)).toHaveLength(3);
  });

  it("refuses: an unknown key, the same rule twice, an empty list, a bad outcome; nothing saved", async () => {
    const s = await setup();
    expect((await s.add([{ key: "yolo", outcome: "block" }])).status).toBe(400);
    expect((await s.add([{ key: "cooldown", outcome: "pause" }, { key: "cooldown", outcome: "block" }])).status).toBe(400);
    expect((await s.add([])).status).toBe(400);
    expect((await s.add([{ key: "cooldown", outcome: "nuke" }])).status).toBe(400);
    expect(await s.db.select().from(rules)).toEqual([]);
  });

  it("the client can't send its own rule: only keys and outcomes are read", async () => {
    const s = await setup();
    await s.add([{ key: "risk-2pct", outcome: "remind", rule: { if: [{ fact: "risk_pct", op: ">", value: 99 }] } }]);
    const [r] = await s.db.select().from(rules);
    expect(r!.rule.if).toEqual(STARTER_PACK.find((e) => e.key === "risk-2pct")!.rule.if);
  });

  it("the demo page gets the same cards, publicly", async () => {
    const t = await testApp();
    const r = (await (await t.app.request("/demo-api/coach/starter-pack")).json()) as { cards: CoachCard[] };
    expect(r.cards).toEqual(starterCards());
  });
});
