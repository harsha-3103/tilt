// The coach's visual blocks: "the AI chooses, the code renders".
// The model is always FakeModel; the record is the REAL engine's output on the synthetic demo trader.
// What these prove: each tool validates its input, every number in a block comes from stored data
// (never from the model), the context has no minute counts, and a reply is cut to 2 sentences.
import { afterEach, describe, expect, it, vi } from "vitest";
import { findingBadge, type CoachMessage, type CoachTurn, type Findings, type SuggestionsBlock } from "@tilt/core";
import { COACH_CHIPS } from "@tilt/core/coach-types";
import DEMO from "@tilt/core/demo/findings.json";
import DEMO_PAST from "@tilt/core/demo/history.json";
import { DEMO_PAGE_RULES } from "@tilt/core/demo-rules";
import { PLAIN_REASON, SUGGEST_FACTS, findingsBlock, reasonFor, ruleActivityBlock, snapshotBlock, suggestBlock, type BlockSources } from "../src/coach/blocks";
import { buildContext, type ActivityInput } from "../src/coach/context";
import { runTurn, type TurnInput } from "../src/coach/coach";
import { limitSentences } from "../src/coach/guard";
import { TOOLS } from "../src/coach/prompt";
import { DEMO_COACH_PATH, DEMO_REPLAYABLE } from "../src/routes/demo-coach";
import { coachMessages, coachProposals, recordFindings, users } from "../src/db/schema";
import { FakeModel, type Step } from "./coach-fake";
import { post, signIn, testApp } from "./helpers";

const FINDINGS = DEMO.findings as unknown as Findings;
const T1 = FINDINGS.tests.find((t) => t.id === "T1")!;
const NOW = Date.parse("2026-12-15T12:00:00Z");
const SOURCES: BlockSources = { findings: FINDINGS, replayable: DEMO_REPLAYABLE };
let n = 0;
const newId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const tool = (name: string, input: unknown = {}) => ({ name, input });

const ACTIVITY: ActivityInput = {
  now: NOW,
  verdicts: [
    {
      decidedAt: NOW - 2 * 86_400_000,
      verdict: "pause",
      choice: "proceeded",
      reason: "I have a plan",
      fired: [{ ruleId: "demo-cooldown", outcome: "pause", reason: "cooldown", traderWords: "" } as never],
      actions: [{ type: "open", asset: "SOL" }],
    },
    { decidedAt: NOW - 5 * 3_600_000, verdict: "remind", choice: "cancelled", reason: null, fired: [{ ruleId: "demo-no-stop", outcome: "remind", reason: "no stop", traderWords: "" } as never], actions: [] },
  ],
  ruleChanges: [{ at: NOW - 9 * 86_400_000, kind: "create", ruleId: "demo-cooldown", oldRule: null, newRule: DEMO_PAGE_RULES[0]!, reason: null }],
  lastLosingCloseAt: NOW - 47 * 60_000,
  recordComputedAt: NOW - 3 * 60_000,
};

const turn = (steps: Step[], over: Partial<TurnInput> = {}) => {
  const model = new FakeModel(steps);
  const context = buildContext({ now: NOW, findings: FINDINGS, rules: DEMO_PAGE_RULES, weather: null, declarations: {}, replayable: DEMO_REPLAYABLE });
  return { model, run: runTurn({ model, route: "user", context, history: [], userText: "Explain my record", activeRules: DEMO_PAGE_RULES, newId, sources: SOURCES, ...over }) };
};

afterEach(() => vi.restoreAllMocks());

describe("tools: strict schemas", () => {
  it("the four new tools are offered, strict, with no free-text field a number could hide in", () => {
    for (const name of ["show_snapshot", "show_findings", "show_rule_activity", "suggest"]) {
      const t = TOOLS.find((x) => x.name === name)!;
      expect(t.strict).toBe(true);
      expect(JSON.stringify(t.input_schema)).not.toMatch(/"type":"string"(?!,"enum")/);
    }
  });
});

describe("show_snapshot", () => {
  it("fills the big numbers from the stored record", () => {
    const r = snapshotBlock({}, SOURCES);
    expect(r).toEqual({
      ok: true,
      block: { type: "snapshot", closedTrades: 234, severeLosses: 38, liquidations: 3, sessions: 100, from: Math.round(FINDINGS.history.from!), to: Math.round(FINDINGS.history.to!) },
    });
  });
  it("refuses numbers from the model, and an empty record", () => {
    expect(snapshotBlock({ closedTrades: 999 }, SOURCES).ok).toBe(false);
    expect(snapshotBlock({}, { findings: null })).toMatchObject({ ok: false, error: expect.stringContaining("not enough data") });
  });
});

describe("show_findings", () => {
  it("8 tiles: names, badges and counts straight from the findings; focus highlights one", () => {
    const r = findingsBlock({ focus: "T1" }, SOURCES);
    if (!r.ok) throw new Error(r.error);
    expect(r.block.focus).toBe("T1");
    expect(r.block.tiles).toHaveLength(8);
    for (const tile of r.block.tiles) {
      const t = FINDINGS.tests.find((x) => x.id === tile.id)!;
      expect(tile).toEqual({ id: t.id, name: t.name, badge: findingBadge(t), severeIn: t.severe_loss_in, nIn: t.n_in, severeOut: t.severe_loss_out, nOut: t.n_out, sentence: t.sentence });
    }
    expect(r.block.tiles[0]).toMatchObject({ id: "T1", badge: "pattern", severeIn: 13, nIn: 17, severeOut: 25, nOut: 217 });
  });
  it("no focus is fine; an unknown focus or extra field is refused", () => {
    expect(findingsBlock({}, SOURCES)).toMatchObject({ ok: true, block: { focus: null } });
    expect(findingsBlock({ focus: "T9" }, SOURCES).ok).toBe(false);
    expect(findingsBlock({ focus: "T1", nIn: 3 }, SOURCES).ok).toBe(false);
  });
});

describe("show_rule_activity", () => {
  it("what each rule did and what the trader chose, newest first, with timestamps (shown relatively)", () => {
    const r = ruleActivityBlock({}, { ...SOURCES, activity: ACTIVITY }, DEMO_PAGE_RULES);
    if (!r.ok) throw new Error(r.error);
    expect(r.block.days).toBe(30);
    expect(r.block.items.map((i) => i.kind)).toEqual(["verdict", "verdict", "change"]);
    expect(r.block.items[0]).toMatchObject({ kind: "verdict", verdict: "remind", choice: "cancelled" });
    expect(r.block.items[1]).toMatchObject({ kind: "verdict", verdict: "pause", choice: "proceeded", at: NOW - 2 * 86_400_000 });
    expect(r.block.items[1]!.rule).toContain("15 min");
    expect(r.block.items[2]).toMatchObject({ kind: "change", change: "create" });
  });
  it("the demo has no activity: refused, the AI is told why", () => {
    expect(ruleActivityBlock({}, SOURCES, DEMO_PAGE_RULES)).toMatchObject({ ok: false, error: expect.stringContaining("demo") });
  });
});

describe("suggest", () => {
  it("keep_rule on the cooldown: title and reason by code from the T1 finding, with an example trade", () => {
    const r = suggestBlock({ items: [{ kind: "keep_rule", factId: "cooldown_min" }] }, SOURCES, DEMO_PAGE_RULES, newId);
    const [s] = r.block!.items;
    expect(s).toMatchObject({ kind: "keep_rule", title: "Keep your cooldown rule", exampleId: DEMO_REPLAYABLE.find((g) => g.test === "T1")!.trades[0]!.episodeId });
    // One plain sentence; the evidence (13 of 17 trades...) stays on the card's "why".
    expect(s!.reason).toBe(PLAIN_REASON.cooldown_min);
    expect(s!.card).toBeUndefined();
  });

  it("add_rule: a real, validated rule card (starts on remind); an existing rule on the fact becomes 'stricter'", () => {
    const r = suggestBlock({ items: [{ kind: "add_rule", factId: "size_ratio" }, { kind: "add_rule", factId: "cooldown_min", minutes: 30 }] }, SOURCES, DEMO_PAGE_RULES, newId);
    const [size, cool] = r.block!.items;
    expect(size).toMatchObject({ title: "Watch size jumps (2× your usual)", card: { kind: "new", selected: "remind", rule: { if: [{ fact: "size_ratio", op: ">=", value: 2 }] } } });
    // T2 did no worse in the demo record: the card's evidence line says so plainly; the visible sentence stays plain.
    expect(size!.reason).toBe(PLAIN_REASON.size_ratio);
    expect(size!.card!.why).toBe("Your record shows no link here so far: this would be a guard, not a fix.");
    expect(cool).toMatchObject({ title: "Make your cooldown rule stricter", card: { kind: "tighten", replacesRuleId: "demo-cooldown" } });
  });

  it("refused: keep_rule with no rule on that fact, a value out of range, an unknown fact, more than 3, or a free-text reason", () => {
    expect(suggestBlock({ items: [{ kind: "keep_rule", factId: "chase_z" }] }, SOURCES, DEMO_PAGE_RULES, newId)).toMatchObject({ block: null, notes: [expect.stringContaining("no active rule")] });
    expect(suggestBlock({ items: [{ kind: "add_rule", factId: "cooldown_min", minutes: -5 }] }, SOURCES, [], newId).block).toBeNull();
    expect(suggestBlock({ items: [{ kind: "add_rule", factId: "leverage" }] }, SOURCES, [], newId).block).toBeNull();
    const four = Array.from({ length: 4 }, () => ({ kind: "add_rule", factId: "chase_z" }));
    expect(suggestBlock({ items: four }, SOURCES, [], newId).block).toBeNull();
    expect(suggestBlock({ items: [{ kind: "add_rule", factId: "chase_z", reason: "90% of your chases lose" }] }, SOURCES, [], newId).block).toBeNull();
  });

  it("every suggestion sentence is one short, jargon-free sentence", () => {
    for (const f of SUGGEST_FACTS) {
      const t = PLAIN_REASON[f];
      expect(t.length).toBeLessThan(110);
      expect(t.match(/[.!?]/g)).toHaveLength(1); // one sentence
      expect(t).not.toMatch(/_|[<>=]|\d|\bz\b|score|ratio|chase_z/i); // no fact names, thresholds or maths
    }
  });

  it("honest reasons for weak findings", () => {
    expect(reasonFor(FINDINGS.tests.find((t) => t.id === "T3"))).toBe("Early sign: severe loss in 3 of 14 trades opened chasing a strong 1-hour move (chase_z > 2), vs 30 of 199 otherwise.");
    expect(reasonFor({ ...T1, label: "not enough data" })).toBe("Not enough trades yet to tell if this matters for you.");
    expect(reasonFor({ ...T1, severe_loss_in: 0 })).toMatch(/no link/);
  });
});

describe("one turn with blocks", () => {
  it("blocks come back in the order chosen, numbers from data; the AI's text is still guarded", async () => {
    const { run } = turn([
      { text: "Your cooldown habit stands out.", tools: [tool("show_snapshot"), tool("show_findings", { focus: "T1" })] },
      { text: "That's 99% of your losses." },
    ]);
    const r = await run;
    expect(r.blocks.map((b) => b.type)).toEqual(["snapshot", "findings"]);
    expect(r.blocks[0]).toMatchObject({ closedTrades: 234, severeLosses: 38 });
    // The invented "99%" was retried (the fake has no more steps: the first answer is cleaned).
    expect(r.reply).not.toContain("99");
  });

  it("the text may quote a block's numbers (they came from data)", async () => {
    const { run } = turn([{ text: "13 of 17 quick re-entries had a severe loss.", tools: [tool("show_findings", { focus: "T1" })] }, { text: "" }]);
    const r = await run;
    expect(r.guard.retried).toBe(false);
    expect(r.reply).toBe("13 of 17 quick re-entries had a severe loss.");
  });

  it("one block of each type per reply; a bad call is refused and the AI is told", async () => {
    const { run, model } = turn([{ tools: [tool("show_snapshot"), tool("show_snapshot"), tool("show_findings", { focus: "T42" })] }, { text: "Done." }]);
    const r = await run;
    expect(r.blocks.map((b) => b.type)).toEqual(["snapshot"]);
    const results = JSON.stringify(model.calls[1]!.messages.at(-1));
    expect(results).toContain("one of these per reply");
    expect(results).toContain("focus must be one of");
  });

  it("at most 2 sentences: the rest is cut and logged (a count, never the text)", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { run } = turn([{ text: "One. Two. Three. Four." }]);
    const r = await run;
    expect(r.reply).toBe("One. Two.");
    expect(r.trimmed).toBe(2);
    expect(log).toHaveBeenCalledWith(JSON.stringify({ coach_trim: { route: "user", dropped: 2 } }));
  });

  it("limitSentences keeps decimals and line breaks, counts list items as sentences", () => {
    expect(limitSentences("Rate is 0.5 here. Second one!", 2)).toEqual({ text: "Rate is 0.5 here. Second one!", dropped: 0 });
    expect(limitSentences("First.\n\n- a\n- b", 2)).toEqual({ text: "First.\n\n- a", dropped: 1 });
  });
});

describe("context: relative times only", () => {
  it("no minute counts and no timestamps for recent events: relative words computed by code", () => {
    const c = buildContext({ now: NOW, findings: FINDINGS, rules: DEMO_PAGE_RULES, weather: { SOL: { price: 140, hourAt: NOW - 2 * 3_600_000, volatility: "normal", trend: "up", mood: "neutral" } }, declarations: {}, activity: ACTIVITY, replayable: DEMO_REPLAYABLE });
    // Trade ids carry their open time ("SOL-long-2026-06-22T12:52-0000"): an id, not a time to quote.
    const json = JSON.stringify(c).replace(/"episodeId":"[^"]*"/g, "");
    expect(json).not.toMatch(/minutes?(Since|Left)/i);
    expect(json).not.toMatch(/\d+ min(ute)?s? ago/);
    expect(json).not.toMatch(/\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/); // no timestamps with a time of day
    const act = c.recentActivity as { pausesAndOverrides: { recent: { when: string }[] }; liveState: { lastLosingClose: string; activeCooldowns: { ends: string }[] } };
    expect(act.pausesAndOverrides.recent.map((r) => r.when)).toEqual(["about 2 days ago", "about 5 hours ago"]);
    expect(act.liveState.lastLosingClose).toBe("within the last hour");
    expect(c.marketWeather!.assets.SOL).toMatchObject({ asOf: "about 2 hours ago" });
    expect(c.replayableTrades.byTest[0]!.trades[0]!.opened).toMatch(/^about \d+ (weeks|months) ago$/);
  });
});

describe("demo: 'Explain my record' (scripted model)", () => {
  const EXPLAIN: Step[] = [
    {
      text: "Your quick re-entries after a loss stand out.",
      tools: [tool("show_snapshot"), tool("show_findings", { focus: "T1" }), tool("suggest", { items: [{ kind: "keep_rule", factId: "cooldown_min" }] })],
    },
    { text: "An observation from your history, not proof." },
  ];

  it("snapshot + findings (cooldown tile = pattern, highlighted) + 'Keep your cooldown rule' with an example replay", async () => {
    const t = await testApp(undefined, { coach: { model: new FakeModel(EXPLAIN) } });
    const turnOut = (await (await post(t.app, DEMO_COACH_PATH, { text: COACH_CHIPS[0] })).json()) as CoachTurn;
    expect(turnOut.reply).toBe("Your quick re-entries after a loss stand out.\n\nAn observation from your history, not proof.");
    expect(turnOut.blocks!.map((b) => b.type)).toEqual(["snapshot", "findings", "suggestions"]);
    const [snap, find, sugg] = turnOut.blocks!;
    expect(snap).toMatchObject({ closedTrades: 234, severeLosses: 38, liquidations: 3, sessions: 100 });
    expect(find).toMatchObject({ focus: "T1" });
    expect((find as { tiles: { id: string; badge: string }[] }).tiles.find((x) => x.id === "T1")!.badge).toBe("pattern");
    const s = (sugg as SuggestionsBlock).items[0]!;
    expect(s.title).toBe("Keep your cooldown rule");
    expect(s.example).toMatchObject({ tradeId: s.exampleId, source: "synthetic" });
    expect((DEMO_PAST.replays as { tradeId: string }[]).some((c) => c.tradeId === s.exampleId)).toBe(true);
  });
});

describe("signed in: blocks are stored, suggestion cards can be confirmed, history rebuilds them", () => {
  it("add_rule suggestion -> stored proposal -> confirm saves the rule; history shows the block with its status", async () => {
    const steps: Step[] = [{ text: "Here's one idea.", tools: [tool("suggest", { items: [{ kind: "add_rule", factId: "chase_z" }] })] }, { text: "" }];
    const t = await testApp(undefined, { coach: { model: new FakeModel(steps) } });
    const token = await signIn(t.app);
    const userId = (await t.db.select().from(users))[0]!.id;
    await t.db.insert(recordFindings).values({
      userId, engineVersion: "v3-minimal", seed: 1, computedAt: new Date(t.clock.t - 3_600_000), json: DEMO.findings as never,
      inputs: { lastLosingCloseAt: null, previousOpenings: [], lastCloseAt: null },
    });
    const out = (await (await post(t.app, "/v1/coach/message", { text: "Any ideas?" }, token)).json()) as CoachTurn;
    const card = (out.blocks![0] as SuggestionsBlock).items[0]!.card!;
    expect(card.rule.if).toEqual([{ fact: "chase_z", op: ">", value: 2 }]);
    expect(await t.db.select().from(coachProposals)).toHaveLength(1);
    const [, stored] = await t.db.select().from(coachMessages).orderBy(coachMessages.createdAt);
    expect(stored!.blocks).toHaveLength(1);

    expect((await post(t.app, `/v1/coach/proposals/${card.id}/confirm`, { outcome: "remind" }, token)).status).toBe(200);
    const h = (await (await t.app.request("/v1/coach/history", { headers: { authorization: `Bearer ${token}` } })).json()) as { messages: CoachMessage[] };
    expect((h.messages.at(-1)!.blocks![0] as SuggestionsBlock).items[0]!.card!.status).toBe("confirmed");
  });
});
