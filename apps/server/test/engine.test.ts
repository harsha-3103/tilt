// The v3-minimal engine on the server: weather job (Layer 1), engine inputs + findings in /v1/context,
// the record job (Layer 3) end to end on a synthetic wallet history (no real data), day-start values, and
// fail-open behaviour. In-memory Postgres; CoinGecko and Helius are fakes. Nothing touches the network.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildFindings, engine, recordTrades } from "@tilt/core";
import { marketSnapshots, marketWeather, recordFindings, sessions } from "../src/db/schema";
import type { Db } from "../src/db/client";
import { createWeatherJob, HISTORY_DAYS, mergeWindow, weatherInput, WEATHER_MAX_AGE_MS } from "../src/jobs/marketWeather";
import { nearestPoint } from "../src/jobs/marketSnapshot";
import { createRecordJob, RECORD_MIN_GAP_MS, RECORD_SEED, recordInputs } from "../src/jobs/record";
import { snapshotPriceNear, type LiveServices } from "../src/routes/context";
import { createCoinGecko } from "../src/services/coingecko";
import { createDayStart, localDay } from "../src/services/dayStart";
import type { PricePoints } from "../src/services/pricePoints";
import { capNewest, createWalletHistory, type WalletHistory } from "../src/services/walletHistory";
import { signIn, testApp, testWallet, type Clock } from "./helpers";

const MIN = 60_000;
const H = 3_600_000;
const DAY = 86_400_000;
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

// ---------- fakes ----------

/** Deterministic hourly prices for any range (a gentle wave), and a daily Fear & Greed series. */
function fakeHistoryCg(clock: Clock) {
  const hits: string[] = [];
  const price = (t: number, base: number) => base * (1 + 0.05 * Math.sin(t / (37 * H)) + 0.01 * Math.sin(t / (3 * H)));
  const fetch = async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/api/v3", "");
    hits.push(path);
    const m = path.match(/^\/coins\/(\w+)\/market_chart\/range$/);
    if (m) {
      const base = { solana: 150, ethereum: 3000, bitcoin: 90_000 }[m[1]!]!;
      const from = Number(url.searchParams.get("from")) * 1000;
      const to = Number(url.searchParams.get("to")) * 1000;
      const pts: [number, number][] = [];
      for (let t = Math.ceil(from / H) * H; t <= to; t += H) pts.push([t, price(t, base)]);
      return json({ prices: pts });
    }
    if (path === "/global/fear_and_greed_chart") {
      const days: [number, number, string][] = [];
      for (let d = Math.floor((clock.t - 800 * DAY) / DAY) * DAY; d <= clock.t - DAY; d += DAY) days.push([d, 20, "Extreme Fear"]);
      return json({ fear_and_greed: days });
    }
    return new Response("{}", { status: 404 });
  };
  return { cg: createCoinGecko({ apiKey: "k", fetch: fetch as typeof globalThis.fetch, now: () => clock.t, sleep: async () => {} }), hits };
}

interface WalletFixture {
  label: string;
  input: { txs: engine.InTx[]; meta: engine.HistoryMeta; rows: Record<string, engine.HourRow[]>; prices: Record<string, engine.PriceAt | null> };
}
// SYNTHETIC history (no real data): packages/core/scripts/make-synthetic-wallet.ts.
const SYNTH = JSON.parse(readFileSync(new URL("../../../packages/core/test/fixtures/engine/synthetic-wallet.json", import.meta.url), "utf8")) as WalletFixture;
const SYNTH_EPISODES = engine.buildEpisodes(SYNTH.input.txs, SYNTH.input.meta);

const historyOf = (w: WalletFixture): WalletHistory => ({
  load: async () => ({
    txs: w.input.txs,
    meta: w.input.meta,
    history: { transactions: w.input.txs.length, truncated: false, from: w.input.txs[0]!.time, to: w.input.txs.at(-1)!.time },
    notes: [],
  }),
});
const pricesOf = (w: WalletFixture): PricePoints => ({ lookup: async () => (asset, t) => w.input.prices[`${asset}:${t}`] ?? null });
const weatherOf = (w: WalletFixture) =>
  ({
    refresh: async () => {},
    rows: () => Object.fromEntries(Object.entries(w.input.rows).map(([a, rows]) => [a, new Map(rows.map((r) => [r.t, r]))])),
    latest: async () => ({}),
  }) as unknown as ReturnType<typeof createWeatherJob>;

// ---------- pure pieces ----------

describe("pure helpers", () => {
  it("mergeWindow: history before the window stays, the window is replaced, order is by time", () => {
    const merged = mergeWindow([[1, 10], [2, 20], [3, 30]], [[3, 31], [4, 40]], 3);
    expect(merged).toEqual([[1, 10], [2, 20], [3, 31], [4, 40]]);
  });
  it("capNewest keeps the newest N across accounts (deduplicated) and says where history was cut", () => {
    const sigs = [5, 1, 4, 2, 3, 4].map((slot) => ({ signature: `s${slot}`, slot, blockTime: slot * 100 }));
    expect(capNewest(sigs, 10)).toEqual({ kept: [1, 2, 3, 4, 5].map((slot) => ({ signature: `s${slot}`, slot, blockTime: slot * 100 })), truncatedBefore: null });
    const capped = capNewest(sigs, 3);
    expect(capped.kept.map((s) => s.slot)).toEqual([3, 4, 5]);
    expect(capped.truncatedBefore).toBe(300_000);
  });
  it("price an hour ago: the 1-min snapshot nearest the target within ±3 min; else none", () => {
    const T = 1_000 * MIN;
    const rows = [
      { prices: { SOL: 100 }, fetchedAt: { prices: T - 4 * MIN } },
      { prices: { SOL: 101 }, fetchedAt: { prices: T + 2 * MIN } },
      { prices: { SOL: 102 }, fetchedAt: { prices: T - 1 * MIN } },
    ];
    expect(snapshotPriceNear(rows, T)).toEqual({ SOL: { price: 102, at: T - MIN } });
    expect(snapshotPriceNear(rows.slice(0, 1), T)).toEqual({});
  });
  it("nearestPoint (the 5-min chart fallback): either side, within tolerance only", () => {
    const chart: [number, number][] = [[0, 1], [5 * MIN, 2], [10 * MIN, 3]];
    expect(nearestPoint(chart, 6 * MIN, 3 * MIN)).toEqual([5 * MIN, 2]);
    expect(nearestPoint(chart, 13.5 * MIN, 3 * MIN)).toBeUndefined();
  });
  it("localDay uses the trader's zone", () => {
    const t = Date.parse("2026-12-12T20:00:00Z");
    expect(localDay(t, "UTC")).toBe("2026-12-12");
    expect(localDay(t, "Asia/Kolkata")).toBe("2026-12-13");
  });
  it("record inputs: last LOSING close, the last 19 opening sizes oldest first, newest close", () => {
    const eps = SYNTH_EPISODES;
    const r = recordInputs(eps);
    const losing = eps.filter((e) => e.netPnl !== null && e.netPnl < 0 && e.closeAt !== null);
    expect(r.lastLosingCloseAt).toBe(Math.max(...losing.map((e) => e.closeAt!)));
    expect(r.previousOpenings).toEqual([...eps].sort((a, b) => a.openAt - b.openAt).map((e) => e.openingNotional).slice(-19));
  });
});

// ---------- weather job ----------

describe("weather job (Layer 1)", () => {
  it("first run loads 720 days (8 windows per asset + Fear & Greed), stores the latest hour; same hour = no calls; next hour = 4 calls", async () => {
    const { db, clock } = await testApp();
    const fake = fakeHistoryCg(clock);
    const job = createWeatherJob({ db, cg: fake.cg, now: () => clock.t, log: () => {} });
    await job.refresh();
    expect(fake.hits.filter((p) => p.endsWith("/range"))).toHaveLength(24);
    expect(fake.hits.filter((p) => p.includes("fear"))).toHaveLength(1);
    const stored = await db.select().from(marketWeather);
    expect(stored.map((r) => r.asset).sort()).toEqual(["BTC", "ETH", "SOL"]);
    const sol = stored.find((r) => r.asset === "SOL")!;
    expect(sol.hourAt.getTime()).toBe(Math.floor(clock.t / H) * H);
    expect(sol.row.zone).toBe("extreme_fear");
    expect(sol.row.sigma).toBeGreaterThan(0);
    expect(job.rows().SOL!.size).toBeGreaterThan(HISTORY_DAYS * 24 - 48);

    const before = fake.hits.length;
    await job.refresh();
    expect(fake.hits.length).toBe(before);
    clock.t += H;
    await job.refresh();
    expect(fake.hits.length - before).toBe(4);
  });

  it("matches a direct engine replay of the same prices (the job adds no maths of its own)", async () => {
    const { db, clock } = await testApp();
    const fake = fakeHistoryCg(clock);
    const job = createWeatherJob({ db, cg: fake.cg, now: () => clock.t, log: () => {}, symbols: ["SOL"] });
    await job.refresh();
    const hour = Math.floor(clock.t / H) * H;
    const pts: [number, number][] = [];
    for (let k = 0; k < 8; k++) {
      const to = hour - k * 90 * DAY;
      const r = (await fake.cg.rangeHourly("solana", (to - 90 * DAY) / 1000, to / 1000, 1e9)).prices;
      pts.push(...r);
    }
    const fg = engine.fgPoints((await fake.cg.fearGreedAll(1e9)).fear_and_greed);
    const direct = engine.replayAsset(pts.sort((a, b) => a[0] - b[0]), fg).rows.at(-1)!;
    const [stored] = await db.select().from(marketWeather);
    expect(stored!.row).toEqual(JSON.parse(JSON.stringify(direct)));
    expect(weatherInput(direct)).toEqual({ volatility: direct.vol === "unknown" ? null : direct.vol, trend: direct.trend === "unknown" ? null : direct.trend, mood: "extreme_fear", sigma: direct.warmup ? null : direct.sigma, hourAt: direct.t });
  });
});

// ---------- record job ----------

describe("record job (Layer 3)", () => {
  async function setup() {
    const t = await testApp();
    const record = createRecordJob({ db: t.db, history: historyOf(SYNTH), weather: weatherOf(SYNTH), prices: pricesOf(SYNTH), now: () => t.clock.t, log: () => {} });
    return { ...t, record };
  }

  it("stores findings identical to core's buildFindings on the same inputs, with version, seed and time", async () => {
    const { db, record, clock, app } = await setup();
    const token = await signIn(app);
    const [s] = await db.select().from(sessions);
    expect(token).toBeTruthy();
    const f = await record.run(s!.userId, SYNTH.input.meta.wallet, "Asia/Kolkata");
    const eps = engine.buildEpisodes(SYNTH.input.txs, SYNTH.input.meta);
    expect(eps).toHaveLength(SYNTH_EPISODES.length);
    const w = weatherOf(SYNTH).rows();
    const facts = Object.fromEntries(eps.map((e) => [e.id, engine.episodeFacts(e, eps, { market: w, priceAt: (a, t) => SYNTH.input.prices[`${a}:${t}`] ?? null, priceFrom: { SOL: Date.UTC(2026, 4, 1) }, tz: "Asia/Kolkata", historyStart: null })]));
    const direct = buildFindings({ episodes: eps, facts, now: clock.t, seed: RECORD_SEED, timeZone: "Asia/Kolkata", history: f.history });
    expect(f).toEqual(direct);
    const [row] = await db.select().from(recordFindings);
    expect(row).toMatchObject({ engineVersion: "v3-minimal", seed: RECORD_SEED });
    expect(row!.computedAt.getTime()).toBe(clock.t);
    expect(row!.json).toEqual(JSON.parse(JSON.stringify(direct)));
    expect(row!.inputs).toEqual(recordInputs(eps));
    // Per closed trade, for the rule backtest and the replay: the same episodes and facts as the findings.
    expect(row!.trades).toEqual(JSON.parse(JSON.stringify(recordTrades(eps, facts))));
  });

  // Several PGlite databases in one test: past vitest's 5 s default when the whole suite runs in parallel.
  it("due: no record → run; then not within the gap; after it only on a new sign-in or a newer close", async () => {
    const { db, record, clock, app } = await setup();
    const wallet = testWallet();
    await signIn(app, wallet);
    const [s] = await db.select().from(sessions);
    const user = s!.userId;
    expect(await record.due(user, null)).toBe("no record yet");
    await record.start(user, "w", "UTC", "test");
    expect(await record.due(user, null)).toBeNull(); // just ran
    clock.t += RECORD_MIN_GAP_MS + MIN;
    expect(await record.due(user, null)).toBeNull(); // nothing new
    const [row] = await db.select().from(recordFindings);
    expect(await record.due(user, (row!.inputs.lastCloseAt ?? 0) + 1)).toBe("a trade closed since the last record");
    await new Promise((r) => setTimeout(r, 5)); // created_at is the database clock: make "after" unambiguous
    await signIn(app, wallet); // the same trader signs in again, after the record
    expect(await record.due(user, null)).toBe("signed in since the last record");
  }, 20_000);

  it("a failing run is logged, not thrown, and still respects the gap", async () => {
    const { db, clock, app } = await testApp();
    const logs: string[] = [];
    const broken: WalletHistory = { load: async () => { throw new Error("helius down"); } };
    const record = createRecordJob({ db, history: broken, weather: weatherOf(SYNTH), prices: pricesOf(SYNTH), now: () => clock.t, log: (m) => logs.push(m) });
    await signIn(app);
    const [s] = await db.select().from(sessions);
    await record.start(s!.userId, "w", "UTC", "test");
    expect(logs.some((l) => l.includes("helius down"))).toBe(true);
    expect(await record.due(s!.userId, null)).toBeNull();
  });
});

describe("wallet history: Helius reads and the perps_txs cache", () => {
  it("an empty wallet: 24 accounts read, nothing to fetch, full history", async () => {
    const { db } = await testApp();
    const calls: string[] = [];
    const rpc = (async (method: string) => {
      calls.push(method);
      return method === "getSignaturesForAddress" ? [] : null;
    }) as Parameters<typeof createWalletHistory>[1];
    const h = await createWalletHistory(db, rpc).load(testWallet().address);
    expect(calls.filter((m) => m === "getSignaturesForAddress")).toHaveLength(24);
    expect(h.history).toEqual({ transactions: 0, truncated: false, from: null, to: null });
    expect(h.meta.positions.every((p) => p.complete)).toBe(true);
  });
});

// ---------- /v1/context ----------

function stubLive(db: Db, clock: Clock, extra: Partial<LiveServices>): LiveServices {
  return {
    // A fresh 1-minute price now: price-an-hour-ago is only looked up for assets priced now.
    job: { touch: () => undefined, latest: async () => ({ prices: { SOL: 100 }, market: { assets: { SOL: {} } }, fetchedAt: { prices: clock.t } }), chartPriceNear: () => undefined } as unknown as LiveServices["job"],
    positions: { get: async () => ({ open: [], accounts: [] }) } as unknown as LiveServices["positions"],
    today: { get: async () => ({ summary: { lossesToday: 1, lastLossAt: clock.t - 10 * MIN, realisedUsd: -30 }, lastCloseAt: clock.t - 10 * MIN }) } as unknown as LiveServices["today"],
    account: { value: async () => ({ valueUsd: 1000, source: "manual", note: "set by you" }) } as unknown as LiveServices["account"],
    ...extra,
  };
}
const getCtx = (app: Awaited<ReturnType<typeof testApp>>["app"], token: string) => app.request("/v1/context?tz=Asia/Kolkata", { headers: { authorization: `Bearer ${token}` } });

describe("GET /v1/context: engine inputs and findings (additive)", () => {
  it("ships weather, price an hour ago, last losing close, day start; then the stored record", async () => {
    let record: ReturnType<typeof createRecordJob> | undefined;
    const { app, db, clock } = await testApp((db, clock) => {
      const weather = createWeatherJob({ db, cg: fakeHistoryCg(clock).cg, now: () => clock.t, log: () => {} });
      record = createRecordJob({ db, history: historyOf(SYNTH), weather: weatherOf(SYNTH), prices: pricesOf(SYNTH), now: () => clock.t, log: () => {} });
      return stubLive(db, clock, { weather, record, dayStart: createDayStart(db, () => clock.t) });
    });
    // An hour ago, the 1-min snapshot said SOL 98.
    await db.insert(marketSnapshots).values({ takenAt: new Date(clock.t - 61 * MIN), prices: { SOL: 98 }, market: { assets: {} }, fetchedAt: { prices: clock.t - 61 * MIN } });
    await db.insert(marketSnapshots).values({ takenAt: new Date(clock.t), prices: { SOL: 100 }, market: { assets: {} }, fetchedAt: { prices: clock.t } });
    const token = await signIn(app);

    // Weather computed by the job (normally after a snapshot refresh).
    const weatherJob = createWeatherJob({ db, cg: fakeHistoryCg(clock).cg, now: () => clock.t, log: () => {} });
    await weatherJob.refresh();

    const body = (await (await getCtx(app, token)).json()) as any;
    const e = body.context.engine;
    expect(e.weather.SOL).toMatchObject({ mood: "extreme_fear", hourAt: Math.floor(clock.t / H) * H });
    expect(e.price60mAgo.SOL).toEqual({ price: 98, at: clock.t - 61 * MIN, source: "1m" });
    expect(e.lastLosingCloseAt).toBe(clock.t - 10 * MIN); // from today: no record yet
    expect(e.dayStart).toEqual({ accountValueUsd: 1000, firstSeenAt: clock.t });
    expect(body.findings).toBeNull();
    expect(body.notes.engine).toContain("record refreshing in the background (no record yet)");
    // The old fields are all still there, unchanged in shape.
    expect(body.context.today).toEqual({ lossesToday: 1, lastLossAt: clock.t - 10 * MIN, realisedUsd: -30 });
    expect(Array.isArray(body.rules)).toBe(true);

    // The background run finishes; the next call ships the record and its inputs.
    const [s] = await db.select().from(sessions);
    await record!.start(s!.userId, "w", "UTC", "wait for the background run"); // joins the run in flight
    const next = (await (await getCtx(app, token)).json()) as any;
    expect(next.findings).toMatchObject({ engineVersion: "v3-minimal", seed: RECORD_SEED });
    expect(next.findings.json.tests).toHaveLength(8);
    expect(next.context.engine.previousOpenings.length).toBeGreaterThan(0);

    // A later account value the same day doesn't move the day start.
    expect(next.context.engine.dayStart.firstSeenAt).toBe(e.dayStart.firstSeenAt);
  });

  it("weather older than 3 h is left out with a reason", async () => {
    const { app, db, clock } = await testApp((db, clock) => stubLive(db, clock, { weather: createWeatherJob({ db, cg: fakeHistoryCg(clock).cg, now: () => clock.t, log: () => {} }) }));
    const old = { t: clock.t - WEATHER_MAX_AGE_MS - H } as engine.HourRow;
    await db.insert(marketWeather).values({ asset: "SOL", hourAt: new Date(old.t), row: old, computedAt: new Date(old.t) });
    const body = (await (await getCtx(app, await signIn(app))).json()) as any;
    expect(body.context.engine?.weather).toBeUndefined();
    expect(body.notes.engine.some((n: string) => /SOL weather is 4 h old/.test(n))).toBe(true);
  });

  it("fail open: an engine service that throws → 200, no engine block, a reason; the old context intact", async () => {
    const broken = { latest: async () => { throw new Error("db hiccup"); } } as unknown as ReturnType<typeof createWeatherJob>;
    const { app } = await testApp((db, clock) => stubLive(db, clock, { weather: broken }));
    const res = await getCtx(app, await signIn(app));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.context.engine).toBeUndefined();
    expect(body.notes.engine).toMatch(/engine inputs unavailable: Error: db hiccup/);
    expect(body.context.accountValueUsd).toBe(1000);
    expect(body.findings).toBeNull();
  });

  it("without engine services (an older deploy shape) the answer is the old one plus findings: null", async () => {
    const { app } = await testApp((db, clock) => stubLive(db, clock, {}));
    const body = (await (await getCtx(app, await signIn(app))).json()) as any;
    expect(body.findings).toBeNull();
    expect(Object.keys(body.context.engine ?? {})).not.toContain("weather");
  });
});

describe("data freshness per asset (popup)", () => {
  const T = Date.parse("2026-12-13T10:00:00Z");
  const row = (pricesAt: number | undefined, prices: Record<string, number>) => ({ prices, market: { assets: {} }, fetchedAt: pricesAt === undefined ? {} : { prices: pricesAt } });
  const wx = (t: number) => ({ t } as engine.HourRow);

  it("usable at exactly the limits; stale one ms past either; unavailable with no data", async () => {
    const { assetFreshness } = await import("../src/routes/context");
    const f = assetFreshness(row(T - 3 * MIN, { SOL: 100, ETH: 3000 }), { SOL: wx(T - 3 * H), BTC: wx(T - 3 * H - 1) }, T, ["SOL", "ETH", "BTC"]);
    expect(f.SOL).toMatchObject({ status: "usable", source: "CoinGecko", updatedAt: T - 3 * MIN });
    expect(f.ETH).toMatchObject({ status: "stale", reason: "no weather yet" });
    expect(f.BTC).toMatchObject({ status: "stale", reason: "no price yet; weather 3 h old (limit 3 h)" });
    const late = assetFreshness(row(T - 3 * MIN - 1, { SOL: 100 }), { SOL: wx(T - H) }, T, ["SOL"]);
    expect(late.SOL).toMatchObject({ status: "stale", reason: "price 3 min old (limit 3 min)" });
    expect(assetFreshness(undefined, undefined, T, ["SOL"]).SOL).toMatchObject({ status: "unavailable" });
    expect(assetFreshness(undefined, undefined, T, ["SOL"]).SOL!.updatedAt).toBeUndefined();
  });

  it("/v1/context ships it for SOL, ETH and BTC (additive)", async () => {
    const { app } = await testApp((db, clock) => stubLive(db, clock, {}));
    const body = (await (await getCtx(app, await signIn(app))).json()) as any;
    expect(Object.keys(body.freshness)).toEqual(["SOL", "ETH", "BTC"]);
    expect(body.freshness.SOL).toMatchObject({ source: "CoinGecko", status: "stale" }); // price fresh, no weather service
    expect(body.freshness.ETH.status).toBe("unavailable");
  });
});
