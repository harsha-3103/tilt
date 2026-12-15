// The coach's pure parts: honesty guard, strength policy, rule cards, context, one turn.
// The model is always FakeModel; the record is the REAL engine's output on the synthetic demo trader.
import { describe, expect, it } from "vitest";
import type { Findings } from "@tilt/core";
import DEMO from "@tilt/core/demo/findings.json";
import { DEMO_PAGE_RULES } from "@tilt/core/demo-rules";
import { Allowed, collectNumbers, numbersIn, strip, unbacked } from "../src/coach/guard";
import { factCeiling, ruleCeiling } from "../src/coach/policy";
import { buildCard } from "../src/coach/proposals";
import { activeCooldowns, activityBlock, buildContext, dataSufficiency, NOT_AVAILABLE, type ActivityInput } from "../src/coach/context";
import { relatedCards, runTurn, type TurnInput } from "../src/coach/coach";
import { STABLE_SYSTEM, systemBlocks, TOOLS } from "../src/coach/prompt";
import { coachModelFromEnv } from "../src/coach/model";
import { FakeModel, leverageRule, type Step } from "./coach-fake";

const FINDINGS = DEMO.findings as unknown as Findings;
const ctx = () => buildContext({ findings: FINDINGS, rules: DEMO_PAGE_RULES, weather: null, declarations: {} });
let n = 0;
const newId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const turn = (steps: Step[], over: Partial<TurnInput> = {}) => {
  const model = new FakeModel(steps);
  return { model, run: runTurn({ model, route: "user", context: ctx(), history: [], userText: "Explain my record", activeRules: DEMO_PAGE_RULES, newId, ...over }) };
};

describe("honesty guard", () => {
  const allowed = new Allowed(collectNumbers({ rate: 0.7647058823529411, n: 17, x: 13, big: 1234.5 }));

  it("reads numbers as written, not digits inside words", () => {
    expect(numbersIn("T1 v3-minimal: 13 of 17 trades (76%), 1,234.5 USD, -3, 10x, 15min").map((w) => w.value)).toEqual([13, 17, 76, 1234.5, -3, 10, 15]);
  });

  it("allows context numbers, rates written as %, at the precision written", () => {
    for (const ok of ["13 of 17", "76%", "76.5%", "0.76", "1,234.5"]) expect(unbacked(ok, allowed)).toEqual([]);
  });

  it("catches numbers with no source", () => {
    expect(unbacked("about 80% of 40 trades", allowed)).toEqual(["80", "40"]);
    expect(unbacked("76.6%", allowed)).toEqual(["76.6"]); // 76.47 does not round to 76.6
  });

  it("whitelist stays narrow: counts 0-10 and years only", () => {
    expect(unbacked("3 rules since 2026", allowed)).toEqual([]);
    expect(unbacked("11 rules", allowed)).toEqual(["11"]);
  });

  it("strip removes only the sentences with unbacked numbers", () => {
    const r = strip("13 of 17 trades had a severe loss. That's 40x the usual rate! An observation, not proof.", allowed);
    expect(r.text).toBe("13 of 17 trades had a severe loss. An observation, not proof.");
    expect(r.removed).toEqual(["That's 40x the usual rate!"]);
  });
});

describe("strength policy", () => {
  it("own actions may block; market facts pause at most (chase_z counts as market)", () => {
    expect(factCeiling("leverage")).toBe("block");
    expect(factCeiling("size_ratio")).toBe("block");
    expect(factCeiling("cooldown_min")).toBe("block");
    expect(factCeiling("chase_z")).toBe("pause");
    expect(factCeiling("mood")).toBe("pause");
  });

  it("a rule's ceiling is the weakest of its conditions", () => {
    expect(ruleCeiling({ if: [{ fact: "leverage", op: ">", value: 5 }, { fact: "volatility", op: "=", value: "high" }] })).toBe("pause");
  });
});

describe("rule cards", () => {
  it("new rule: valid, starts on remind, readback written by code for each option", () => {
    const r = buildCard(leverageRule(10, "block"), [], "c1");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.card).toMatchObject({ kind: "new", options: ["remind", "pause", "block"], selected: "remind", ceiling: "block", capped: false });
    expect(r.card.rule.then).toBe("remind");
    expect(r.card.readbacks.block).toBe("Stop me if leverage is above 10x · opens and adds.");
  });

  it("market fact asked to block: capped at pause, never pre-selected", () => {
    const r = buildCard({ when: ["open"], if: [{ fact: "mood", op: "=", value: "extreme_greed" }], then: "block", traderWords: "greed", why: "" }, [], "c2");
    expect(r.ok && r.card).toMatchObject({ options: ["remind", "pause"], selected: "remind", ceiling: "pause", capped: true });
  });

  it("rejects facts outside the catalog, values out of range, and legacy facts", () => {
    expect(buildCard({ ...leverageRule(), if: [{ fact: "weekday", op: "=", value: "friday" }] }, [], "x").ok).toBe(false);
    expect(buildCard(leverageRule(5000), [], "x")).toMatchObject({ ok: false, error: expect.stringContaining("between") });
    expect(buildCard({ ...leverageRule(), if: [{ fact: "losses_today", op: ">", value: 2 }] }, [], "x")).toMatchObject({ ok: false, error: expect.stringContaining("older fact") });
  });

  it("tighten: shows old -> new, and only outcomes that are provably tighter", () => {
    const old = DEMO_PAGE_RULES.find((r) => r.id === "demo-cooldown")!; // cooldown_min < 15, pause
    const r = buildCard({ when: ["open", "add"], if: [{ fact: "cooldown_min", op: "<", value: 30 }], then: "pause", traderWords: "longer", why: "", replacesRuleId: old.id }, DEMO_PAGE_RULES, "c3");
    expect(r.ok && r.card).toMatchObject({ kind: "tighten", replacesRuleId: "demo-cooldown", options: ["pause", "block"], selected: "pause" });
    expect(r.ok && r.card.oldReadback).toContain("15 min");
    expect(r.ok && r.card.readbacks.pause).toContain("30 min");
  });

  it("never loosens: a looser change to an existing rule is refused", () => {
    const r = buildCard({ when: ["open", "add"], if: [{ fact: "cooldown_min", op: "<", value: 5 }], then: "pause", traderWords: "shorter", why: "", replacesRuleId: "demo-cooldown" }, DEMO_PAGE_RULES, "c4");
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("not clearly tighter") });
  });

  it("can't target a rule that isn't active", () => {
    expect(buildCard({ ...leverageRule(), replacesRuleId: "nope" }, DEMO_PAGE_RULES, "x").ok).toBe(false);
  });
});

describe("coach reply above a redundant card", () => {
  it("is ONE short sentence, whatever the AI wrote; a normal card keeps the AI's text", async () => {
    const T = "2026-12-01T00:00:00.000Z";
    const mine = [{ ...leverageRule(5, "block"), id: "b5", traderWords: "", createdAt: T, updatedAt: T }] as never;
    const long = "Here's a remind above 6x. It overlaps your cap. Tap Confirm if you still want it.";
    const red = await turn([{ text: long, tools: [{ name: "propose_rule", input: leverageRule(6, "remind") }] }, { text: long }], { activeRules: mine }).run;
    expect(red.reply).toBe("This is already covered by one of your rules.");
    const fresh = await turn([{ text: "Here's a cap.", tools: [{ name: "propose_rule", input: leverageRule(10, "block") }] }, { text: "Tap Confirm to save it." }], { userText: "Block me above 10x leverage" }).run;
    expect(fresh.reply).not.toBe("This is already covered by one of your rules.");
  });
});

describe("rule cards: redundant rules and ladders", () => {
  const T = "2026-12-01T00:00:00.000Z";
  const active = (id: string, value: number, then: "remind" | "pause" | "block") =>
    ({ ...leverageRule(value, then), id, traderWords: "", createdAt: T, updatedAt: T }) as Parameters<typeof buildCard>[1][number];
  it("a new remind 6x under an active block 5x: 'already covered by #2' at remind, and the card still offers Confirm", () => {
    const rules = [active("other", 20, "remind"), active("b5", 5, "block")];
    const r = buildCard(leverageRule(6, "remind"), rules, "c1");
    if (!r.ok) throw new Error(r.error);
    expect(r.card.kind).toBe("new");
    expect(r.card.coveredBy?.remind).toMatchObject({ ruleId: "b5", number: 2 });
    expect(r.card.options).toContain("remind");
  });
  it("the card carries its one-line reason, per strength, from the strictest covering rule", () => {
    const rules = [active("r5", 5, "remind"), active("b5", 5, "block")];
    const r = buildCard(leverageRule(6, "remind"), rules, "c4");
    if (!r.ok) throw new Error(r.error);
    expect(r.card.coveredBy?.remind?.reason).toBe("Rule #2 already blocks above 5x, so this would never fire (+1 more).");
    expect(r.card.coveredBy?.block?.ruleId).toBe("b5"); // a block above 6x is covered by a block above 5x too
  });
  it("a new block 5x over an active remind 6x: a replace card for the weaker rule (Confirm required)", () => {
    const r = buildCard(leverageRule(5, "block"), [active("r6", 6, "remind")], "c2");
    if (!r.ok) throw new Error(r.error);
    expect(r.card).toMatchObject({ kind: "tighten", replacesRuleId: "r6" });
  });
  it("a new block 6x over an active remind 5x is a ladder: no overlap warning, not covered", () => {
    const r = buildCard(leverageRule(6, "block"), [active("r5", 5, "remind")], "c3");
    if (!r.ok) throw new Error(r.error);
    expect(r.card.kind).toBe("new");
    expect(r.card.overlaps).toBeUndefined();
    expect(r.card.coveredBy?.block).toBeUndefined();
  });
});

describe("context", () => {
  it("has the record, rules and counts, and nothing about a wallet", () => {
    const c = ctx();
    expect(c.tradeCounts).toMatchObject({ closedTrades: 234, enoughData: true });
    expect(c.findings?.tests.find((t) => t.id === "T1")).toMatchObject({ label: "pattern", tradesIn: 17, severeLossIn: 13 });
    expect(c.activeRules).toHaveLength(DEMO_PAGE_RULES.length);
    const json = JSON.stringify(c);
    expect(json).not.toMatch(/example_episode_ids|"p":|q_bh|seed|signature|wallet/);
  });

  it("few trades: 'not enough data', and baseRate 0.5 flagged as a placeholder with 0 trades", () => {
    expect(dataSufficiency(null)).toMatchObject({ closedTrades: 0, enoughData: false, note: expect.stringContaining("placeholder (0.5)") });
    const thin = { ...FINDINGS, record: { ...FINDINGS.record, closedWithOutcome: 6 }, tests: FINDINGS.tests.map((t) => ({ ...t, label: "not enough data" as const })) };
    expect(dataSufficiency(thin)).toMatchObject({ enoughData: false, note: expect.stringContaining("not enough data") });
  });

  it("prompt cache: tools + the first system block are byte-stable; the trader's context comes after", () => {
    const a = systemBlocks(ctx());
    const b = systemBlocks({ other: 1 });
    expect(a[0]).toBe(STABLE_SYSTEM);
    expect(b[0]).toBe(STABLE_SYSTEM);
    expect(STABLE_SYSTEM.cache_control).toEqual({ type: "ephemeral" });
    expect(STABLE_SYSTEM.text).not.toMatch(/202\d-\d\d-\d\d/); // no dates in the cached part
    expect(TOOLS.map((t) => t.name)).toEqual(["show_snapshot", "show_findings", "show_rule_activity", "suggest", "propose_rule", "propose_delete", "propose_tighten", "show_replay", "cant_track"]);
  });

  it("no key, no model: the coach rests", () => {
    expect(coachModelFromEnv({})).toBeUndefined();
    expect(coachModelFromEnv({ ANTHROPIC_API_KEY: "  " })).toBeUndefined();
  });
});

describe("recent activity (stored rows only)", () => {
  const NOW = Date.parse("2026-12-15T12:00:00Z");
  const cooldown = DEMO_PAGE_RULES.find((r) => r.id === "demo-cooldown")!; // cooldown_min < 15
  const fired = { ruleId: cooldown.id, then: "pause" as const, reason: "time since last losing close is 6 min", traderWords: cooldown.traderWords };
  const a: ActivityInput = {
    now: NOW,
    verdicts: [
      { decidedAt: NOW - 3_600_000, verdict: "pause", choice: "proceeded", reason: "I'm sure this one is different", fired: [fired], actions: [{ type: "open", asset: "SOL" }] },
      { decidedAt: NOW - 2 * 86_400_000, verdict: "pause", choice: "cancelled", reason: null, fired: [fired], actions: [{ type: "open", asset: "SOL" }] },
      { decidedAt: NOW - 3 * 86_400_000, verdict: "remind", choice: "released", reason: null, fired: [], actions: [{ type: "open", asset: "ETH" }] },
    ],
    ruleChanges: [{ at: NOW - 5 * 86_400_000, kind: "loosen", ruleId: cooldown.id, oldRule: { ...cooldown, if: [{ fact: "cooldown_min", op: "<", value: 30 }] }, newRule: cooldown, reason: "30 minutes felt too long" }],
    lastLosingCloseAt: NOW - 6 * 60_000,
    recordComputedAt: NOW - 10 * 60_000,
  };

  it("pauses with the typed reason and the trader's choice; counts", () => {
    const b = activityBlock(a, DEMO_PAGE_RULES);
    expect(b.pausesAndOverrides.counts).toEqual({ paused: 2, blocked: 0, reminded: 1, tradedAnyway: 1, cancelled: 1 });
    expect(b.pausesAndOverrides.recent[0]).toMatchObject({ verdict: "pause", outcome: "traded anyway (typed a reason)", typedReason: "I'm sure this one is different", market: ["SOL"] });
    expect(b.pausesAndOverrides.recent[0]!.rules[0]!.rule).toContain("time since my last losing trade closed is below 15 min");
  });

  it("rule activity: before -> after readbacks, the reason, and overrides since the change", () => {
    const [c] = activityBlock(a, DEMO_PAGE_RULES).ruleActivity;
    expect(c).toMatchObject({ change: "loosen", reason: "30 minutes felt too long", overridesSinceChange: 1 });
    expect(c!.before).toContain("30 min");
    expect(c!.after).toContain("15 min");
  });

  it("live state from stored data: when the last losing close was and the cooldown still running, in relative words", () => {
    const b = activityBlock(a, DEMO_PAGE_RULES);
    expect(b.liveState).toMatchObject({ lastLosingClose: "within the last hour", activeCooldowns: [{ ruleId: "demo-cooldown", ends: "in under an hour" }] });
    expect(b.liveState.lastLosingCloseSource).toContain("a loss after that isn't seen");
    expect(activeCooldowns(DEMO_PAGE_RULES, NOW - 20 * 60_000, NOW)).toEqual([]); // over
    expect(activeCooldowns(DEMO_PAGE_RULES, null, NOW)).toEqual([]); // no loss known
  });

  it("says exactly what isn't stored instead of guessing", () => {
    expect(activityBlock(a, DEMO_PAGE_RULES).notAvailable).toEqual(NOT_AVAILABLE);
    expect(NOT_AVAILABLE.join(" ")).toMatch(/today's trading damage.*open positions.*result of a trade/s);
  });

  it("the guard accepts the activity's numbers when quoted back", async () => {
    const context = buildContext({ findings: FINDINGS, rules: DEMO_PAGE_RULES, weather: null, declarations: {}, activity: a });
    const reply = "You traded anyway once in the last 30 days, within the last hour of a losing close.";
    const { run } = turn([{ text: reply }], { context });
    expect((await run).reply).toBe(reply);
  });

  it("the demo has no activity, and says so", () => {
    expect(ctx().recentActivity).toEqual({ note: "demo trader: no recorded pauses, overrides or rule changes" });
  });
});

describe("one turn", () => {
  it("explain my record: numbers from the context pass untouched", async () => {
    const reply = "Trades opened within 15 min of a losing close: 13 of 17 (76%) had a severe loss, vs 25 of 217 (12%) otherwise, a pattern. An observation from your history, not proof.";
    const { model, run } = turn([{ text: reply }]);
    const r = await run;
    expect(r).toMatchObject({ reply, cards: [], resting: false, guard: { retried: false } });
    expect(model.used).toBe(1);
    expect(model.calls[0]!.system[1]!.text).toMatch(/^CONTEXT/);
  });

  it("invented number: retried once with the bad numbers named, and the clean answer is used", async () => {
    const { model, run } = turn([{ text: "You lose 90% of cooldown trades." }, { text: "13 of 17 cooldown trades (76%) had a severe loss." }]);
    const r = await run;
    expect(r.reply).toBe("13 of 17 cooldown trades (76%) had a severe loss.");
    expect(r.guard).toEqual({ retried: true, removed: [] });
    const retryMsg = model.calls[1]!.messages.at(-1)!.content as { text: string }[];
    expect(retryMsg[1]!.text).toContain("90");
  });

  it("still invented after the retry: that sentence is removed and reported for the log", async () => {
    const { run } = turn([{ text: "You lose 90% of them." }, { text: "13 of 17 had a severe loss. That's 91% worse. Not proof." }]);
    const r = await run;
    expect(r.reply).toBe("13 of 17 had a severe loss. Not proof.");
    expect(r.guard.removed).toEqual([{ sentence: "That's 91% worse.", numbers: ["91"] }]);
  });

  it("make me a rule: the tool call becomes a validated card, and the model hears it isn't saved", async () => {
    const { model, run } = turn([{ text: "Here's a cap.", tools: [{ name: "propose_rule", input: leverageRule(10, "block") }] }, { text: "Tap Confirm to save it." }], { userText: "Block me above 10x leverage" });
    const r = await run;
    expect(r.cards).toHaveLength(1);
    // "Block me" in the trader's own words: the card opens on block (still needs Confirm).
    expect(r.cards[0]).toMatchObject({ selected: "block", options: ["remind", "pause", "block"], intent: { outcome: "block", words: "block me" } });
    expect(r.reply).toBe("Here's a cap.\n\nTap Confirm to save it.");
    const results = model.calls[1]!.messages.at(-1)!.content as { content: string; is_error: boolean }[];
    expect(results[0]).toMatchObject({ is_error: false, content: expect.stringContaining("Not saved until they tap Confirm") });
  });

  it("an invalid card goes back to the model as an error and is not shown", async () => {
    const { model, run } = turn([{ tools: [{ name: "propose_rule", input: leverageRule(9999) }] }, { text: "Leverage can go up to the catalog's limit; try a lower cap." }]);
    const r = await run;
    expect(r.cards).toEqual([]);
    const results = model.calls[1]!.messages.at(-1)!.content as { is_error: boolean }[];
    expect(results[0]!.is_error).toBe(true);
  });

  it("I can't track that, nothing related (Fridays): logged, no card, even if the model tries one", async () => {
    const marketHours = { when: ["open"], if: [{ fact: "us_market_open", op: "=", value: true }], then: "pause", traderWords: "no Friday trading", why: "" };
    const { run } = turn([{ text: "Tilt can't track the day of the week yet. I've logged it.", tools: [{ name: "cant_track", input: { wish: "stop me trading on Fridays" } }, { name: "propose_rule", input: marketHours }] }, { text: "Logged for the team." }], { userText: "Stop me trading on Fridays" });
    const r = await run;
    expect(r.cantTrack).toEqual([{ wish: "stop me trading on Fridays", closestFact: null }]);
    expect(r.cards).toEqual([]);
  });

  it("I can't track that, something genuinely related: the closest rule uses that fact", async () => {
    const cooldown = { when: ["open", "add"], if: [{ fact: "cooldown_min", op: "<", value: 30 }], then: "pause", traderWords: "two losses and I chase", why: "closest: a wait after any losing close" };
    const { run } = turn([{ text: "Tilt can't count losses in a row yet. The closest is a wait after a losing close.", tools: [{ name: "cant_track", input: { wish: "stop me after two losses in a row", closestFact: "cooldown_min" } }, { name: "propose_rule", input: cooldown }] }, { text: "Card ready." }], { userText: "Stop me after two losses in a row" });
    const r = await run;
    expect(r.cantTrack[0]!.closestFact).toBe("cooldown_min");
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0]!.rule.if[0]!.fact).toBe("cooldown_min");
  });

  it("a card that doesn't use the named closest fact is dropped", () => {
    const card = buildCard(leverageRule(), [], "c9");
    if (!card.ok) throw new Error("fixture");
    expect(relatedCards([card.card], [{ wish: "x", closestFact: "cooldown_min" }])).toEqual([]);
    expect(relatedCards([card.card], [])).toHaveLength(1); // no cant_track: cards untouched
  });

  it("the prompt tells the model weekdays have no stand-in", () => {
    expect(STABLE_SYSTEM.text).toContain("no fact measures that, so offer nothing");
  });

  it("no model, timeout, API error, refusal: resting, never a throw", async () => {
    expect((await runTurn({ model: undefined, route: "user", context: ctx(), history: [], userText: "hi", activeRules: [], newId })).resting).toBe(true);
    for (const steps of [[{ throw: new Error("timeout") }], [{ stop: "refusal" }]] as Step[][]) expect((await turn(steps).run).resting).toBe(true);
  });

  it("stops after 3 rounds even if the model keeps calling tools", async () => {
    const loop: Step = { tools: [{ name: "cant_track", input: { wish: "x" } }] };
    const { model, run } = turn([loop, loop, loop, loop]);
    await run;
    expect(model.used).toBe(3);
  });

  it("history goes to the model oldest first, then the new message", async () => {
    const { model, run } = turn([{ text: "ok" }], { history: [{ role: "user", text: "hi" }, { role: "assistant", text: "hello" }] });
    await run;
    expect(model.calls[0]!.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  });
});
