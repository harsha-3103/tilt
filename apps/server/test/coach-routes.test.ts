// The coach over HTTP, on the real app + in-memory Postgres (PGlite) with the real migrations.
// The model is FakeModel (or the real client on a stub fetch): no test calls the real API.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COACH_RESTING, type CoachCard, type CoachTurn } from "@tilt/core";
import { coachGuardLog, coachMessages, coachProposals, missingFactRequests, recordFindings, ruleChanges, rules, userDeclarations, users, verdicts } from "../src/db/schema";
import DEMO from "@tilt/core/demo/findings.json";
import { COACH_DAILY_LIMIT } from "../src/routes/coach";
import { DEMO_COACH_PATH, DEMO_PER_IP_PER_DAY, dailyCounter } from "../src/routes/demo-coach";
import { anthropicModel, type CoachModel } from "../src/coach/model";
import { FakeModel, leverageRule, type Step } from "./coach-fake";
import { post, signIn, testApp } from "./helpers";

async function setup(model?: CoachModel) {
  const t = await testApp(undefined, { coach: { model } });
  const token = await signIn(t.app);
  const get = (path: string, tok = token) => t.app.request(path, { headers: { authorization: `Bearer ${tok}` } });
  const say = async (text: string, tz?: string, tok = token) => (await (await post(t.app, "/v1/coach/message", { text, tz }, tok)).json()) as CoachTurn;
  const userId = async () => (await t.db.select().from(users))[0]!.id;
  return { ...t, token, get, say, userId };
}

afterEach(() => vi.restoreAllMocks());

describe("coach: resting and limits", () => {
  it("no key: 200 with the resting line, and it doesn't count", async () => {
    const s = await setup(undefined);
    const r = await s.say("Explain my record");
    expect(r).toMatchObject({ reply: COACH_RESTING, cards: [], resting: true, left: COACH_DAILY_LIMIT });
  });

  it("API failure (timeout, 529, no credit): resting, never an error page", async () => {
    const s = await setup(new FakeModel([{ throw: new Error("Request timed out") }]));
    const res = await post(s.app, "/v1/coach/message", { text: "hi" }, s.token);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reply: COACH_RESTING, resting: true });
  });

  it("30 a day; 'today' is the user's time zone when sent, else UTC", async () => {
    const model = new FakeModel([{ text: "ok" }]);
    const s = await setup(model);
    const userId = await s.userId();
    // 20:00 UTC on 8 Dec = yesterday in UTC, but 01:30 on 9 Dec (today) in Kolkata. The clock is 9 Dec 15:00 UTC.
    await s.db.insert(coachMessages).values(Array.from({ length: COACH_DAILY_LIMIT }, () => ({ userId, role: "user" as const, text: "q", createdAt: new Date("2026-12-08T20:00:00Z") })));
    const ist = await s.say("one more", "Asia/Kolkata");
    expect(ist).toMatchObject({ resting: true, left: 0, reply: expect.stringContaining(`${COACH_DAILY_LIMIT} coach messages`) });
    expect(model.used).toBe(0);
    const utc = await s.say("one more");
    expect(utc).toMatchObject({ reply: "ok", left: COACH_DAILY_LIMIT - 1 });
  });

  it("a bad time zone falls back to UTC instead of failing", async () => {
    const s = await setup(new FakeModel([{ text: "ok" }]));
    expect(await s.say("hi", "Mars/Olympus")).toMatchObject({ reply: "ok" });
  });
});

describe("coach: rule cards and Confirm", () => {
  const proposeLeverage: Step[] = [{ text: "Here's a cap.", tools: [{ name: "propose_rule", input: leverageRule(10, "block") }] }, { text: "Tap Confirm to save it." }];

  it("nothing is saved until Confirm; Confirm saves the stored card once", async () => {
    const s = await setup(new FakeModel(proposeLeverage));
    const turn = await s.say("Block me above 10x leverage");
    const card = turn.cards[0]!;
    // "Block me": the card opens on block (strength from intent), and is still not saved.
    expect(card).toMatchObject({ selected: "block", options: ["remind", "pause", "block"], intent: { outcome: "block" } });
    expect(await s.db.select().from(rules)).toHaveLength(0);

    const res = await post(s.app, `/v1/coach/proposals/${card.id}/confirm`, { outcome: "block", rule: leverageRule(2, "block") }, s.token);
    expect(res.status).toBe(200);
    const saved = await s.db.select().from(rules);
    expect(saved).toHaveLength(1);
    // The STORED card was saved (10x), not the rule the client tried to slip in (2x).
    expect(saved[0]!.rule.if[0]!.value).toBe(10);
    expect(saved[0]!.rule.then).toBe("block");
    expect((await s.db.select().from(ruleChanges))[0]!.kind).toBe("create");

    expect((await post(s.app, `/v1/coach/proposals/${card.id}/confirm`, { outcome: "block" }, s.token)).status).toBe(409);
    expect(await s.db.select().from(rules)).toHaveLength(1);
  });

  it("an outcome above the card's ceiling is refused (market fact can't block)", async () => {
    const mood = { when: ["open"], if: [{ fact: "mood", op: "=", value: "extreme_greed" }], then: "block", traderWords: "greed", why: "" };
    const s = await setup(new FakeModel([{ tools: [{ name: "propose_rule", input: mood }] }, { text: "Card ready." }]));
    const card = (await s.say("block me in extreme greed")).cards[0]!;
    expect(card).toMatchObject({ ceiling: "pause", capped: true });
    expect((await post(s.app, `/v1/coach/proposals/${card.id}/confirm`, { outcome: "block" }, s.token)).status).toBe(400);
    expect(await s.db.select().from(rules)).toHaveLength(0);
  });

  it("another trader's card doesn't exist for you", async () => {
    const s = await setup(new FakeModel(proposeLeverage));
    const card = (await s.say("cap leverage")).cards[0]!;
    const other = await signIn(s.app);
    expect((await post(s.app, `/v1/coach/proposals/${card.id}/confirm`, { outcome: "remind" }, other)).status).toBe(404);
  });

  it("expired cards can't be confirmed; dismissed ones neither", async () => {
    const s = await setup(new FakeModel([...proposeLeverage, ...proposeLeverage]));
    const a = (await s.say("cap")).cards[0]!;
    s.clock.t += 25 * 3_600_000;
    expect((await post(s.app, `/v1/coach/proposals/${a.id}/confirm`, { outcome: "remind" }, s.token)).status).toBe(410);
    const b = (await s.say("cap again")).cards[0]!;
    expect((await post(s.app, `/v1/coach/proposals/${b.id}/dismiss`, {}, s.token)).status).toBe(200);
    expect((await post(s.app, `/v1/coach/proposals/${b.id}/confirm`, { outcome: "remind" }, s.token)).status).toBe(409);
  });

  it("tighten: old -> new on the card, saved as a 'tighten' change", async () => {
    const steps: Step[] = [];
    const s = await setup(new FakeModel(steps));
    const created = (await (await post(s.app, "/v1/rules", { when: ["open", "add"], if: [{ fact: "cooldown_min", op: "<", value: 15 }], then: "pause", traderWords: "wait" }, s.token)).json()) as { rule: { id: string } };
    steps.push({ tools: [{ name: "propose_rule", input: { when: ["open", "add"], if: [{ fact: "cooldown_min", op: "<", value: 30 }], then: "pause", traderWords: "longer", why: "", replacesRuleId: created.rule.id } }] }, { text: "Stricter cooldown ready." });
    const card = (await s.say("make my cooldown 30 minutes")).cards[0]!;
    expect(card).toMatchObject({ kind: "tighten", oldReadback: expect.stringContaining("15 min"), options: ["pause", "block"] });
    expect((await post(s.app, `/v1/coach/proposals/${card.id}/confirm`, { outcome: "pause" }, s.token)).status).toBe(200);
    const [row] = await s.db.select().from(rules);
    expect(row!.rule.if[0]!.value).toBe(30);
    expect((await s.db.select().from(ruleChanges)).map((c) => c.kind)).toEqual(["create", "tighten"]);
  });
});

describe("coach: logs, history, starter", () => {
  it("I can't track that: logged in missing_fact_requests", async () => {
    const s = await setup(new FakeModel([{ text: "Tilt can't track the day of the week yet.", tools: [{ name: "cant_track", input: { wish: "no trading on Fridays" } }] }, { text: "That's logged." }]));
    const turn = await s.say("Stop me trading on Fridays");
    expect(turn.cards).toEqual([]);
    expect(await s.db.select().from(missingFactRequests)).toMatchObject([{ wish: "no trading on Fridays", closestFact: null }]);
    expect(await s.db.select().from(coachProposals)).toHaveLength(0);
  });

  it("honesty guard: an invented number that survives the retry is removed and logged", async () => {
    const s = await setup(new FakeModel([{ text: "You lose 93% of trades." }, { text: "No trades yet. You'd lose 93% anyway." }]));
    const r = await s.say("Explain my record");
    expect(r.reply).toBe("No trades yet.");
    expect(await s.db.select().from(coachGuardLog)).toMatchObject([{ numbers: ["93"], removed: "You'd lose 93% anyway." }]);
  });

  it("history: last 50, oldest first, with card status", async () => {
    const s = await setup(new FakeModel([{ tools: [{ name: "propose_rule", input: leverageRule() }] }, { text: "Card." }]));
    const userId = await s.userId();
    await s.db.insert(coachMessages).values(Array.from({ length: 60 }, (_, i) => ({ userId, role: "user" as const, text: `old ${i}`, createdAt: new Date(Date.parse("2026-12-01T00:00:00Z") + i * 1000) })));
    const card = (await s.say("cap")).cards[0]!;
    await post(s.app, `/v1/coach/proposals/${card.id}/dismiss`, {}, s.token);
    const h = (await (await s.get("/v1/coach/history")).json()) as { messages: { role: string; text: string; cards: CoachCard[] }[] };
    expect(h.messages).toHaveLength(50);
    expect(h.messages.at(-1)).toMatchObject({ role: "coach", cards: [{ id: card.id, status: "dismissed" }] });
    expect(h.messages[0]!.text).toBe("old 12");
  });

  it("starter plan: answers stored as declarations, then rules suggested through the same cards", async () => {
    const model = new FakeModel([{ tools: [{ name: "propose_rule", input: { when: ["open", "add"], if: [{ fact: "risk_pct", op: ">", value: 2 }], then: "pause", traderWords: "2% max", why: "your answer" } }] }, { text: "Starter rule: risk above 2% pauses you." }]);
    const s = await setup(model);
    const res = await post(s.app, "/v1/coach/starter", { answers: { style: "day", max_risk_pct: 2, pause_after_loss_min: 20, hours: "evenings" } }, s.token);
    const turn = (await res.json()) as CoachTurn;
    expect(turn.cards[0]).toMatchObject({ selected: "remind" });
    expect(turn.reply).toBe("Starter rule: risk above 2% pauses you.");
    const decl = await s.db.select().from(userDeclarations);
    expect(Object.fromEntries(decl.map((d) => [d.key, d.value]))).toEqual({ style: "day", max_risk_pct: "2", pause_after_loss_min: "20", hours: "evenings" });
    expect(model.calls[0]!.system[1]!.text).toContain('"starterAnswers":{');
    expect(await s.db.select().from(rules)).toHaveLength(0);
  });

  it("the coach sees the last 30 days of pauses, overrides, rule changes and the stored last loss (nothing older, no tx ids)", async () => {
    const model = new FakeModel([{ text: "ok" }]);
    const s = await setup(model);
    const userId = await s.userId();
    const created = (await (await post(s.app, "/v1/rules", { when: ["open", "add"], if: [{ fact: "cooldown_min", op: "<", value: 15 }], then: "pause", traderWords: "wait after a loss" }, s.token)).json()) as { rule: { id: string } };
    const fired = [{ ruleId: created.rule.id, then: "pause" as const, reason: "time since last losing close is 6 min", traderWords: "wait after a loss" }];
    const at = (msAgo: number) => new Date(s.clock.t - msAgo);
    const rows: (typeof verdicts.$inferInsert)[] = [
      { userId, verdict: "pause", actions: [{ type: "open", asset: "SOL" }], fired, choice: "proceeded", reason: "FOMO, but I have a plan", txSignature: "5SigNotForTheCoach", decidedAt: at(3_600_000) },
      { userId, verdict: "pause", actions: [{ type: "open", asset: "SOL" }], fired, choice: "proceeded", reason: "an old reason", decidedAt: at(40 * 86_400_000) },
      { userId, verdict: "pass", actions: [{ type: "open", asset: "SOL" }], fired: [], choice: "released", decidedAt: at(60_000) },
    ];
    await s.db.insert(verdicts).values(rows);
    await s.db.insert(recordFindings).values({ userId, engineVersion: "v3-minimal", seed: 1, computedAt: at(5 * 60_000), json: DEMO.findings as never, inputs: { lastLosingCloseAt: s.clock.t - 6 * 60_000, previousOpenings: [], lastCloseAt: null } });
    await s.say("How have I been doing?");
    const sent = model.calls[0]!.system[1]!.text;
    const ctx = JSON.parse(sent.slice(sent.indexOf("{"))) as { recentActivity: { pausesAndOverrides: { counts: Record<string, number>; recent: { typedReason: string }[] }; ruleActivity: { change: string }[]; liveState: { lastLosingClose: string; activeCooldowns: { ends: string }[] } } };
    const act = ctx.recentActivity;
    expect(act.pausesAndOverrides.counts).toMatchObject({ paused: 1, tradedAnyway: 1 });
    expect(act.pausesAndOverrides.recent.map((r) => r.typedReason)).toEqual(["FOMO, but I have a plan"]);
    expect(act.ruleActivity.map((r) => r.change)).toEqual(["create"]);
    expect(act.liveState).toMatchObject({ lastLosingClose: "within the last hour", activeCooldowns: [{ ends: "in under an hour" }] });
    expect(sent).not.toContain("5SigNotForTheCoach");
    expect(sent).not.toContain("an old reason");
  });

  it("starter answers are checked (out of range refused, nothing stored)", async () => {
    const s = await setup(new FakeModel([]));
    expect((await post(s.app, "/v1/coach/starter", { answers: { max_risk_pct: 500 } }, s.token)).status).toBe(400);
    expect(await s.db.select().from(userDeclarations)).toHaveLength(0);
  });

  it("needs a session", async () => {
    const s = await setup(new FakeModel([]));
    expect((await post(s.app, "/v1/coach/message", { text: "hi" })).status).toBe(401);
  });
});

describe("demo coach", () => {
  const demo = (app: Awaited<ReturnType<typeof setup>>["app"], text: string, ip = "1.2.3.4") =>
    app.request(DEMO_COACH_PATH, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ text }) });

  it("no sign-in, the made-up trader's record in context, and nothing written to the database", async () => {
    const model = new FakeModel([{ text: "13 of 17 trades (76%) opened within 15 min of a losing close had a severe loss.", tools: [{ name: "cant_track", input: { wish: "lower my leverage when my account is small", closestFact: "leverage" } }, { name: "propose_rule", input: leverageRule() }] }, { text: "Card ready." }]);
    const s = await setup(model);
    const res = await demo(s.app, "Explain my record");
    expect(res.status).toBe(200);
    const body = (await res.json()) as CoachTurn;
    expect(body.reply).toContain("13 of 17");
    expect(body.cards).toHaveLength(1);
    expect(model.calls[0]!.system[1]!.text).toContain('"closedTrades":234');
    for (const t of [coachMessages, coachProposals, coachGuardLog, missingFactRequests, userDeclarations]) expect(await s.db.select().from(t)).toHaveLength(0);
  });

  it(`${DEMO_PER_IP_PER_DAY} calls per IP per day, then resting (other IPs unaffected)`, async () => {
    const s = await setup(new FakeModel(Array.from({ length: DEMO_PER_IP_PER_DAY + 1 }, () => ({ text: "ok" }))));
    for (let i = 0; i < DEMO_PER_IP_PER_DAY; i++) expect(((await (await demo(s.app, "hi")).json()) as CoachTurn).reply).toBe("ok");
    expect(await (await demo(s.app, "hi")).json()).toMatchObject({ reply: COACH_RESTING, resting: true });
    expect(((await (await demo(s.app, "hi", "5.6.7.8")).json()) as CoachTurn).reply).toBe("ok");
  });

  it("global cap per UTC day, reset the next day", () => {
    const allow = dailyCounter(3);
    const day = Date.parse("2026-12-15T10:00:00Z");
    expect([allow(day), allow(day), allow(day), allow(day)]).toEqual([true, true, true, false]);
    expect(allow(day + 86_400_000)).toBe(true);
  });

  it("no key: resting", async () => {
    const s = await setup(undefined);
    expect(await (await demo(s.app, "hi")).json()).toMatchObject({ reply: COACH_RESTING });
  });
});

describe("the real client, on a stub network", () => {
  it("sends model, effort, cached system prefix and strict tools; logs usage without the key", async () => {
    const seen: { url: string; body: Record<string, unknown>; headers: Headers }[] = [];
    const stub = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
      return new Response(
        JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "hello" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 120, output_tokens: 8, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const s = await setup(anthropicModel("sk-test-not-a-real-key", "claude-opus-5-5", { fetch: stub }));
    expect((await s.say("hi")).reply).toBe("hello");

    const req = seen[0]!.body as { model: string; output_config: unknown; system: { cache_control?: unknown }[]; tools: { strict?: boolean }[] };
    expect(req.model).toBe("claude-opus-5-5");
    expect(req.output_config).toEqual({ effort: "medium" });
    expect(req.system[0]!.cache_control).toEqual({ type: "ephemeral" });
    expect(req.system[1]!.cache_control).toBeUndefined();
    expect(req.tools.every((t) => t.strict === true)).toBe(true);

    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.find((l) => l.includes("coach_usage"))).toBe(JSON.stringify({ coach_usage: { model: "claude-opus-5-5", route: "user", input: 120, output: 8, cacheRead: 3000, cacheWrite: 0 } }));
    expect(lines.join("\n")).not.toContain("sk-test");
  });

  it("HTTP errors from the API (401, 429, 529) become resting", async () => {
    for (const status of [401, 429, 529]) {
      const stub = (async () => new Response(JSON.stringify({ type: "error", error: { type: "x", message: "no" } }), { status, headers: { "content-type": "application/json" } })) as typeof fetch;
      vi.spyOn(console, "error").mockImplementation(() => {});
      const s = await setup(anthropicModel("sk-test", "claude-opus-5-5", { fetch: stub }));
      expect(await s.say("hi")).toMatchObject({ reply: COACH_RESTING, resting: true });
    }
  });
});

describe("the key stays on the server", () => {
  const ROOT = fileURLToPath(new URL("../../", import.meta.url));
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      if (["node_modules", ".output", ".wxt", "dist", "dist-demo"].includes(f)) return [];
      return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
    });
  }
  it("no client code (extension, web, core) imports the Anthropic SDK or names the key", () => {
    const client = [...files(join(ROOT, "extension")), ...files(join(ROOT, "web")), ...files(join(ROOT, "../packages/core/src"))];
    expect(client.length).toBeGreaterThan(20);
    for (const f of client) expect(readFileSync(f, "utf8"), f).not.toMatch(/@anthropic-ai|ANTHROPIC_API_KEY/);
  });
});
