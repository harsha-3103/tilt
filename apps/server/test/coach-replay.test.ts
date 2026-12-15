// The coach's show_replay tool: the AI only NAMES a trade; code checks it's allowed and builds the chart.
// FakeModel stands in for the AI (no API calls); CoinGecko is a fake; the trades are the SYNTHETIC demo wallet's.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { engine, recordTrades, replayProblems, REPLAY_SYNTHETIC, type CoachMessage, type CoachTurn } from "@tilt/core";
import { COACH_CHIPS } from "@tilt/core/coach-types";
import DEMO from "@tilt/core/demo/findings.json";
import DEMO_PAST from "@tilt/core/demo/history.json";
import { contextOf, type WalletInput } from "../../../packages/core/test/helpers/engine";
import { coachMessages, recordFindings, users } from "../src/db/schema";
import { DEMO_COACH_PATH, DEMO_REPLAYABLE } from "../src/routes/demo-coach";
import { createPriceHours } from "../src/services/priceHours";
import type { CoinGecko } from "../src/services/coingecko";
import type { LiveServices } from "../src/routes/context";
import { FakeModel, type Step } from "./coach-fake";
import { post, signIn, testApp } from "./helpers";

const W = JSON.parse(readFileSync(new URL("../../../packages/core/test/fixtures/engine/demo-wallet.json", import.meta.url), "utf8")) as WalletInput;
const eps = engine.buildEpisodes(W.input.txs, W.input.meta);
const facts = Object.fromEntries(eps.map((e) => [e.id, engine.episodeFacts(e, eps, contextOf(W))]));
const TRADES = recordTrades(eps, facts);
/** The 13 trades behind the demo's cooldown pattern (T1, severe loss). */
const T1_SEVERE = new Set(eps.filter((e) => facts[e.id]!.t1 === true && e.severeLoss === true).map((e) => e.id));
/** A T1 trade whose synthetic chart contradicts itself (exit below a long's stop): never offered. */
const INCONSISTENT = "SOL-long-2026-11-27T18:00-0000";

const show = (episodeId: string, text = "Here's one of those trades."): Step[] => [{ text, tools: [{ name: "show_replay", input: { episodeId } }] }, { text: "That's the chart." }];

describe("demo coach: show_replay", () => {
  const demo = async (steps: Step[]) => {
    const model = new FakeModel(steps);
    const t = await testApp(undefined, { coach: { model } });
    const turn = (await (await post(t.app, DEMO_COACH_PATH, { text: COACH_CHIPS[1] })).json()) as CoachTurn;
    return { turn, model };
  };

  it("offers the cooldown pattern's trades, clearest first, each one of the 13 and self-consistent", () => {
    const t1 = DEMO_REPLAYABLE.find((g) => g.test === "T1")!;
    expect(t1.trades.length).toBeGreaterThan(0);
    expect(t1.trades.length).toBeLessThanOrEqual(13);
    expect(T1_SEVERE.size).toBe(13);
    for (const x of t1.trades) expect(T1_SEVERE.has(x.episodeId)).toBe(true);
    expect(t1.trades.map((x) => x.episodeId)).not.toContain(INCONSISTENT);
    expect(t1.trades[0]!.episodeId).toBe("SOL-long-2026-06-22T12:52-0000");
  });

  it("asked about the cooldown pattern: attaches a replay of one of the 13, drawn by code on synthetic prices", async () => {
    const id = DEMO_REPLAYABLE.find((g) => g.test === "T1")!.trades[0]!.episodeId;
    const { turn, model } = await demo(show(id));
    expect(turn.replay).toBeDefined();
    expect(T1_SEVERE.has(turn.replay!.tradeId)).toBe(true);
    expect(turn.replay).toMatchObject({ tradeId: id, source: "synthetic", credit: REPLAY_SYNTHETIC, empty: null });
    expect(replayProblems(turn.replay!)).toEqual([]);
    // The model saw the offered trades in CONTEXT, and the tool.
    const req = model.calls[0]!;
    expect(JSON.stringify(req.system)).toContain(id);
    expect(req.tools.map((x) => x.name)).toContain("show_replay");
  });

  // Several PGlite databases in one test: past vitest's 5 s default when the whole suite runs in parallel.
  it("an inconsistent, unknown or made-up id is refused: no chart, and the AI is told why", async () => {
    for (const id of [INCONSISTENT, "nope", "SOL-long-2099-01-01T00:00-0000"]) {
      const { turn, model } = await demo(show(id));
      expect(turn.replay).toBeUndefined();
      const result = JSON.stringify(model.calls[1]!.messages.at(-1));
      expect(result).toContain("Not shown");
    }
  }, 20_000);

  it("one replay per reply", async () => {
    const ids = DEMO_REPLAYABLE.find((g) => g.test === "T1")!.trades.map((x) => x.episodeId);
    const { turn } = await demo([{ text: "Two.", tools: [{ name: "show_replay", input: { episodeId: ids[0] } }, { name: "show_replay", input: { episodeId: ids[1] } }] }, { text: "Done." }]);
    expect(turn.replay!.tradeId).toBe(ids[0]);
  });

  it("the bundled demo charts are all self-consistent", () => {
    for (const c of DEMO_PAST.replays) expect([c.tradeId, replayProblems(c as never)]).toEqual([c.tradeId, []]);
  });
});

describe("signed-in coach: show_replay", () => {
  async function setup(steps: Step[]) {
    let calls = 0;
    const cg = {
      rangeHourly: async (_id: string, fromSec: number, toSec: number) => {
        calls++;
        const prices: [number, number][] = [];
        for (let t = Math.ceil(fromSec / 3600) * 3_600_000; t <= toSec * 1000; t += 3_600_000) prices.push([t + 5_000, 120]);
        return { prices };
      },
    } as unknown as CoinGecko;
    const t = await testApp((db, clock) => ({ priceHours: createPriceHours(db, cg, () => clock.t, () => {}) }) as unknown as LiveServices, { coach: { model: new FakeModel(steps) } });
    const token = await signIn(t.app);
    const userId = (await t.db.select().from(users))[0]!.id;
    await t.db.insert(recordFindings).values({
      userId, engineVersion: "v3-minimal", seed: 1, computedAt: new Date(t.clock.t - 3_600_000), json: DEMO.findings as never,
      inputs: { lastLosingCloseAt: null, previousOpenings: [], lastCloseAt: null }, trades: TRADES,
    });
    const turn = (await (await post(t.app, "/v1/coach/message", { text: "show me a cooldown trade" }, token)).json()) as CoachTurn;
    const history = (await (await t.app.request("/v1/coach/history", { headers: { authorization: `Bearer ${token}` } })).json()) as { messages: CoachMessage[] };
    return { ...t, turn, history, calls: () => calls };
  }

  it("the trader's own trade: chart from stored events + CoinGecko hours, stored with the message, back in the history", async () => {
    const id = DEMO.findings.tests[0]!.example_episode_ids[0]!;
    const s = await setup(show(id));
    expect(s.turn.replay).toMatchObject({ tradeId: id, source: "coingecko", empty: null });
    const [, coach] = await s.db.select().from(coachMessages).orderBy(coachMessages.createdAt);
    expect(coach!.replayId).toBe(id);
    expect(s.history.messages.at(-1)!.replay).toEqual(s.turn.replay);
    expect(s.calls()).toBe(1); // the history rebuilt the chart from stored hours
  });

  it("a trade that isn't the trader's: refused, nothing stored", async () => {
    const s = await setup(show("SOL-long-2099-01-01T00:00-0000"));
    expect(s.turn.replay).toBeUndefined();
    const [, coach] = await s.db.select().from(coachMessages).orderBy(coachMessages.createdAt);
    expect(coach!.replayId).toBeNull();
  });
});
