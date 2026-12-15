// Rule backtests, the trade list and trade replays over HTTP, on the real app + in-memory Postgres
// (PGlite) with the real migrations. CoinGecko is a counting fake: no test touches the network.
// The trader's stored trades are the SYNTHETIC demo wallet's (no real wallet, price or amount).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { engine, recordTrades, REPLAY_COINGECKO, REPLAY_NO_DATA, replayWindow, type CoachTurn, type ReplayChart, type RecordTrade } from "@tilt/core";
import { DEMO_PAGE_RULES } from "@tilt/core/demo-rules";
import DEMO from "@tilt/core/demo/findings.json";
import { contextOf, type WalletInput } from "../../../packages/core/test/helpers/engine";
import { coachProposals, priceHours, recordFindings, rules, users, verdicts } from "../src/db/schema";
import { sparkOf, SPARK_POINTS } from "../src/services/spark";
import { describeAction } from "../src/services/activity";
import { createPriceHours, fetchWindows } from "../src/services/priceHours";
import type { CoinGecko } from "../src/services/coingecko";
import type { LiveServices } from "../src/routes/context";
import { movePct, NO_TRADES_YET } from "../src/routes/record";
import { DEMO_COACH_PATH } from "../src/routes/demo-coach";
import { PRICE_HOURS_MIN_RANGE_MS } from "../src/config";
import { FakeModel } from "./coach-fake";
import { post, signIn, testApp } from "./helpers";
import type { Db } from "../src/db/client";

const H = 3_600_000;
const W = JSON.parse(readFileSync(new URL("../../../packages/core/test/fixtures/engine/demo-wallet.json", import.meta.url), "utf8")) as WalletInput;
const eps = engine.buildEpisodes(W.input.txs, W.input.meta);
const ctx = contextOf(W);
const facts = Object.fromEntries(eps.map((e) => [e.id, engine.episodeFacts(e, eps, ctx)]));
const TRADES: RecordTrade[] = recordTrades(eps, facts);
const cooldown = DEMO_PAGE_RULES.find((r) => r.id === "demo-cooldown")!;
const risk = DEMO_PAGE_RULES.find((r) => r.id === "demo-risk-5pct")!;

/** A CoinGecko stand-in: hourly points a few seconds after each hour, like the real API. Counts calls. */
function fakeCg(opts: { fail?: boolean } = {}) {
  const calls: { from: number; to: number }[] = [];
  const cg = {
    rangeHourly: async (_id: string, fromSec: number, toSec: number) => {
      calls.push({ from: fromSec * 1000, to: toSec * 1000 });
      if (opts.fail) throw new Error("CoinGecko 503");
      const prices: [number, number][] = [];
      for (let t = Math.ceil((fromSec * 1000) / H) * H; t <= toSec * 1000; t += H) prices.push([t + 23_000, 100 + (t / H) % 7]);
      return { prices };
    },
  } as unknown as CoinGecko;
  return { cg, calls };
}

async function setup(opts: { fail?: boolean; withPrices?: boolean; trades?: RecordTrade[] | null; model?: FakeModel } = { withPrices: true }) {
  const fake = fakeCg(opts);
  let ph: ReturnType<typeof createPriceHours> | undefined;
  const live = opts.withPrices === false ? undefined : (db: Db, clock: { t: number }) => {
    ph = createPriceHours(db, fake.cg, () => clock.t, () => {});
    return { priceHours: ph } as unknown as LiveServices;
  };
  const t = await testApp(live, { coach: { model: opts.model } });
  const token = await signIn(t.app);
  const userId = (await t.db.select().from(users))[0]!.id;
  const get = async <T>(path: string) => {
    const res = await t.app.request(path, { headers: { authorization: `Bearer ${token}` } });
    return { status: res.status, body: (await res.json()) as T };
  };
  if (opts.trades !== null)
    await t.db.insert(recordFindings).values({
      userId, engineVersion: "v3-minimal", seed: 1, computedAt: new Date(t.clock.t - H), json: DEMO.findings as never,
      inputs: { lastLosingCloseAt: null, previousOpenings: [], lastCloseAt: null }, trades: opts.trades ?? TRADES,
    });
  return { ...t, token, userId, get, calls: fake.calls };
}

describe("GET /v1/record/rules: each active rule with its backtest", () => {
  it("the cooldown rule on the demo trader: would have fired on 17, 13 severe (the record's T1)", async () => {
    const s = await setup();
    await s.db.insert(rules).values([cooldown, risk].map((r) => ({ id: r.id, userId: s.userId, rule: r })));
    const { body } = await s.get<{ note: string | null; rules: { id: string; backtest: { ok: boolean; fired?: unknown; lines: string[] } }[] }>("/v1/record/rules");
    const cd = body.rules.find((r) => r.id === "demo-cooldown")!;
    expect(cd.backtest).toMatchObject({ ok: true, fired: { n: 17, severe: 13 } });
    expect(cd.backtest.lines[0]).toMatch(/^Would have fired on 17 of your \d+ past trades\.$/);
    expect(body.rules.find((r) => r.id === "demo-risk-5pct")!.backtest).toMatchObject({ ok: false });
    expect(body.note).toBeNull();
  });

  it("no stored trades yet: a calm note, no backtest, never an error", async () => {
    const s = await setup({ trades: null, withPrices: true });
    await s.db.insert(rules).values({ id: cooldown.id, userId: s.userId, rule: cooldown });
    const { status, body } = await s.get<{ note: string; rules: { backtest: null }[] }>("/v1/record/rules");
    expect(status).toBe(200);
    expect(body).toEqual({ note: NO_TRADES_YET, rules: [{ id: cooldown.id, status: "active", rule: cooldown, readback: expect.any(String), backtest: null }] });
  });
});

describe("GET /v1/record/trades", () => {
  it("the latest closed trades, newest first, at most 30", async () => {
    const s = await setup();
    const { body } = await s.get<{ trades: { id: string; closeAt: number }[] }>("/v1/record/trades");
    expect(body.trades).toHaveLength(30);
    expect(body.trades.map((t) => t.closeAt)).toEqual([...body.trades.map((t) => t.closeAt)].sort((a, b) => b - a));
    expect(Object.keys(body.trades[0]!).sort()).toEqual(["asset", "closeAt", "id", "liquidated", "movePct", "netPnl", "openAt", "severeLoss", "side"]);
  });
});

describe("GET /v1/record/trades/:id/replay", () => {
  const trade = TRADES.find((t) => t.asset === "SOL" && t.events.some((e) => e.kind === "stop_move"))!;
  const path = `/v1/record/trades/${encodeURIComponent(trade.id)}/replay`;

  it("hourly prices from 24 h before entry to 72 h after exit, events, stop steps, CoinGecko credit", async () => {
    const s = await setup();
    const { status, body } = await s.get<ReplayChart>(path);
    expect(status).toBe(200);
    const w = replayWindow(trade);
    expect(body).toMatchObject({ tradeId: trade.id, asset: "SOL", from: w.from, to: w.to, source: "coingecko", credit: REPLAY_COINGECKO, empty: null });
    expect(body.prices.length).toBe((w.to - w.from) / H + 1);
    expect(body.prices.every((p) => p.t % H === 0)).toBe(true);
    expect(body.events.map((e) => e.kind)).toEqual(trade.events.map((e) => e.kind));
    expect(body.stopSteps.at(-1)).toEqual({ t: trade.closeAt, price: null });
  });

  it("stores the hours once: a second replay makes no CoinGecko call", async () => {
    const s = await setup();
    await s.get(path);
    const after1 = s.calls.length;
    expect(after1).toBe(1);
    expect((await s.db.select().from(priceHours)).length).toBe((replayWindow(trade).to - replayWindow(trade).from) / H + 1);
    const again = await s.get<ReplayChart>(path);
    expect(s.calls.length).toBe(after1);
    expect(again.body.prices.length).toBeGreaterThan(0);
  });

  it("hours already stored are never refetched; only the missing ones are", async () => {
    const s = await setup();
    const w = replayWindow(trade);
    // Everything but the last 3 hours is already stored.
    const stored = [];
    for (let t = w.from; t <= w.to - 3 * H; t += H) stored.push({ asset: "SOL", hourAt: t, price: 50 });
    await s.db.insert(priceHours).values(stored);
    const { body } = await s.get<ReplayChart>(path);
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]!.from).toBeGreaterThan(w.to - 3 * H - PRICE_HOURS_MIN_RANGE_MS - H); // asks around the gap only
    expect(body.prices.filter((p) => p.p === 50)).toHaveLength(stored.length); // stored values kept as they were
  });

  it("CoinGecko down: 'No price data for this period', 200, nothing stored", async () => {
    const s = await setup({ fail: true });
    const { status, body } = await s.get<ReplayChart>(path);
    expect(status).toBe(200);
    expect(body.empty).toBe(REPLAY_NO_DATA);
    expect(await s.db.select().from(priceHours)).toHaveLength(0);
  });

  it("no price service at all: the same calm line", async () => {
    const s = await setup({ withPrices: false });
    expect((await s.get<ReplayChart>(path)).body.empty).toBe(REPLAY_NO_DATA);
  });

  it("a trade that isn't in your record: 404", async () => {
    const s = await setup();
    expect((await s.get("/v1/record/trades/nope/replay")).status).toBe(404);
  });

  it("fetch windows are at least 2 days (CoinGecko's hourly range) and never span past its limit", () => {
    const ws = fetchWindows([0, H, 200 * 24 * H]);
    expect(ws).toHaveLength(2);
    for (const w of ws) expect(w.to - w.from).toBeGreaterThanOrEqual(PRICE_HOURS_MIN_RANGE_MS);
  });
});

describe("coach cards carry the backtest, added by code", () => {
  const cooldownProposal = { when: ["open", "add"], if: [{ fact: "cooldown_min", op: "<", value: 15 }], then: "pause", traderWords: "Wait after a loss.", why: "Your cooldown pattern." };

  it("signed in: computed at proposal time and stored with the card", async () => {
    const s = await setup({ withPrices: true, model: new FakeModel([{ text: "Here.", tools: [{ name: "propose_rule", input: cooldownProposal }] }, { text: "Tap Confirm." }]) });
    const turn = (await (await post(s.app, "/v1/coach/message", { text: "cooldown rule" }, s.token)).json()) as CoachTurn;
    expect(turn.cards[0]!.backtest).toMatchObject({ ok: true, fired: { n: 17, severe: 13 } });
    const [stored] = await s.db.select().from(coachProposals);
    expect(stored!.card.backtest).toEqual(turn.cards[0]!.backtest);
  });

  it("demo coach: on the demo trader's own trades, same counts", async () => {
    const t = await testApp(undefined, { coach: { model: new FakeModel([{ text: "Here.", tools: [{ name: "propose_rule", input: cooldownProposal }] }, { text: "Tap Confirm." }]) } });
    const turn = (await (await post(t.app, DEMO_COACH_PATH, { text: "cooldown rule" })).json()) as CoachTurn;
    expect(turn.cards[0]!.backtest).toMatchObject({ ok: true, fired: { n: 17, severe: 13 } });
  });
});

describe("GET /v1/record/activity: what Tilt did (read-only counts from stored verdicts)", () => {
  const fired = (ruleId: string, then: "remind" | "pause" | "block") => ({ ruleId, then, reason: "r", traderWords: "" });
  it("today's counts in the trader's time zone, the last warning in plain words, fires per rule over 30 days", async () => {
    const s = await setup();
    const t = s.clock.t;
    const dayStart = (await import("../src/services/today")).startOfDay(t, "Asia/Kolkata");
    await s.db.insert(verdicts).values([
      { userId: s.userId, verdict: "pass", actions: [{ type: "open", asset: "SOL", side: "long" }], fired: [], choice: "released", decidedAt: new Date(dayStart + 60_000) },
      { userId: s.userId, verdict: "block", actions: [{ type: "move_stop", asset: "SOL" }], fired: [fired("r1", "block")], choice: "cancelled", decidedAt: new Date(dayStart + 120_000) },
      { userId: s.userId, verdict: "remind", actions: [{ type: "open", asset: "ETH", side: "short" }], fired: [fired("r2", "remind")], choice: "released", decidedAt: new Date(dayStart - 3_600_000) },
      { userId: s.userId, verdict: "pause", actions: [{ type: "open", asset: "BTC" }], fired: [fired("r2", "pause")], choice: "cancelled", decidedAt: new Date(t - 40 * 24 * H) },
    ] as never);
    const { status, body } = await s.get<{ today: unknown; last: unknown; fired: Record<string, number> }>("/v1/record/activity?tz=Asia%2FKolkata");
    expect(status).toBe(200);
    expect(body.today).toEqual({ checked: 2, remind: 0, pause: 0, block: 1 });
    expect(body.last).toEqual({ verdict: "block", what: "a stop move on SOL", at: dayStart + 120_000 });
    expect(body.fired).toEqual({ r1: 1, r2: 1 }); // the 40-day-old pause is outside the 30 days
  });

  it("no verdicts: zeros and no last action; a bad time zone is refused", async () => {
    const s = await setup();
    expect((await s.get("/v1/record/activity?tz=UTC")).body).toEqual({ today: { checked: 0, remind: 0, pause: 0, block: 0 }, last: null, fired: {} });
    expect((await s.get("/v1/record/activity?tz=Not%2FAZone")).status).toBe(400);
  });
});

describe("trade sparklines: from stored price hours only", () => {
  it("no stored hours: no spark and no CoinGecko call", async () => {
    const s = await setup();
    const { body } = await s.get<{ trades: { spark?: unknown }[] }>("/v1/record/trades");
    expect(body.trades.every((t) => t.spark === undefined)).toBe(true);
    expect(s.calls).toHaveLength(0);
  });

  it("after a replay stored the hours: the trade gets a spark (entry -> exit -> after), still no extra fetch", async () => {
    const s = await setup();
    const { body: list } = await s.get<{ trades: { id: string; closeAt: number }[] }>("/v1/record/trades");
    const old = list.trades.find((t) => t.closeAt + 80 * H < s.clock.t)!;
    await s.get(`/v1/record/trades/${encodeURIComponent(old.id)}/replay`);
    const fetches = s.calls.length;
    const { body } = await s.get<{ trades: { id: string; spark?: { points: unknown[]; sinceExitPct: number | null } }[] }>("/v1/record/trades");
    const spark = body.trades.find((t) => t.id === old.id)!.spark!;
    expect(spark.points.length).toBeGreaterThan(2);
    expect(spark.points.length).toBeLessThanOrEqual(SPARK_POINTS + 1);
    expect(typeof spark.sinceExitPct).toBe("number");
    expect(s.calls.length).toBe(fetches);
  });
});

describe("sparkOf (pure)", () => {
  it("null when the stored hours miss the entry or the exit", () => {
    expect(sparkOf([{ t: 10 * H, p: 1 }], 10 * H, 20 * H)).toBeNull();
  });
  it("since-exit % is the move from the exit hour to the last hour after it", () => {
    const series = Array.from({ length: 30 }, (_, i) => ({ t: i * H, p: i < 10 ? 100 : 110 }));
    const s = sparkOf(series, 2 * H, 9 * H)!;
    expect(s.sinceExitPct).toBe(10);
  });
});

describe("describeAction (pure)", () => {
  it("plain words", () => {
    expect(describeAction({ type: "open", asset: "SOL", side: "long" })).toBe("a new SOL long");
    expect(describeAction({ type: "add", asset: "ETH" })).toBe("adding to ETH");
    expect(describeAction(undefined)).toBe("a trade");
  });
});

describe("movePct (pure): the price move entry -> exit, in the trade's direction", () => {
  it("long up = positive, short up = negative, no prices = null", () => {
    const ev = (a: number, b: number) => [{ t: 1, kind: "entry", price: a }, { t: 2, kind: "exit", price: b }] as never;
    expect(movePct({ side: "long", events: ev(100, 103) })).toBe(3);
    expect(movePct({ side: "short", events: ev(100, 103) })).toBe(-3);
    expect(movePct({ side: "long", events: [] })).toBeNull();
  });
});
