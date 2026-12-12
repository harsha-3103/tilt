// Live data: CoinGecko wrapper, snapshot job, positions, today's losses, account value, GET /v1/context.
// No network: CoinGecko and Helius are fake `fetch` functions; chain data comes from core's real fixtures.
import { readFileSync } from "node:fs";
import bs58 from "bs58";
import { describe, expect, it } from "vitest";
import { POSITION_TAG } from "@tilt/core";
import { marketSnapshots } from "../src/db/schema";
import {
  createSnapshotJob,
  fundingPercentile,
  hourlyVolatilityPct,
  IDLE_AFTER_MS,
  priceAt,
  runUpPct,
} from "../src/jobs/marketSnapshot";
import { freshMarket, type LiveServices } from "../src/routes/context";
import { APPROX_NOTE, createAccount, unrealisedPnl } from "../src/services/account";
import { ATTRIBUTION, createCoinGecko, type Underlying } from "../src/services/coingecko";
import { createHelius } from "../src/services/helius";
import { createPositions } from "../src/services/positions";
import { createToday, startOfDay } from "../src/services/today";
import { maxLeverage, post, signIn, testApp, type Clock } from "./helpers";

const MIN = 60_000;
const KEY = "cg-test-key-123";
const FIXTURES = new URL("../../../packages/core/test/fixtures/", import.meta.url);
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

// ---------- fake CoinGecko ----------

/** SOL sits at $100 on the chart for 24 h, then simple/price says $105: a spike in the last minutes. */
function fakeCoinGeckoFetch(clock: Clock) {
  const hits: string[] = [];
  const chart = (price: number) => {
    const pts: [number, number][] = [];
    for (let t = clock.t - 24 * 60 * MIN; t <= clock.t - 3 * MIN; t += 5 * MIN) pts.push([t, price]);
    return pts;
  };
  const rows: Underlying[] = Array.from({ length: 260 }, (_, i) => ({
    id: `coin-${i}`,
    symbol: `C${i}`,
    funding_rate: (i - 130) / 10_000,
    open_interest: 1e6,
    open_interest_change_percentage_24h: 0,
  }));
  rows[0] = { id: "solana", symbol: "sol", funding_rate: 0.05, open_interest: 3e9, open_interest_change_percentage_24h: -2.05 }; // highest
  rows[1] = { id: "bitcoin", symbol: "btc", funding_rate: -0.05, open_interest: 3e10, open_interest_change_percentage_24h: 1.5 }; // lowest

  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    expect((init?.headers as Record<string, string>)["x-cg-pro-api-key"]).toBe(KEY); // key only ever in the header
    const url = new URL(String(input));
    const path = url.pathname.replace("/api/v3", "");
    hits.push(path);
    if (path === "/simple/price") {
      const at = Math.floor(clock.t / 1000);
      return json({ solana: { usd: 105, last_updated_at: at }, ethereum: { usd: 2000, last_updated_at: at }, bitcoin: { usd: 50_000, last_updated_at: at } });
    }
    const m = path.match(/^\/coins\/(\w+)\/market_chart$/);
    if (m) return json({ prices: chart({ solana: 100, ethereum: 2000, bitcoin: 50_000 }[m[1]!]!) });
    if (path === "/derivatives/underlyings") {
      const page = Number(url.searchParams.get("page"));
      return json(page === 1 ? rows.slice(0, 250) : rows.slice(250));
    }
    if (path === "/search/trending") return json({ coins: [{ item: { id: "bitcoin", symbol: "btc" } }, { item: { id: "solana", symbol: "sol" } }] });
    if (path === "/global/fear_and_greed_chart") return json({ fear_and_greed: [[clock.t - 24 * 60 * MIN, 14, "extreme_fear"]] });
    if (path.startsWith("/onchain/wallets/")) return json({ data: { attributes: { total_value_usd: "14.5" } } });
    return json({ error: "not found" }, 404);
  };
  return { fetch: fetch as typeof globalThis.fetch, hits };
}

const noSleep = async () => {};
const cgFor = (clock: Clock, fetch: typeof globalThis.fetch) => createCoinGecko({ apiKey: KEY, fetch, now: () => clock.t, sleep: noSleep });

// ---------- fake Helius (serves real fixtures) ----------

const loadJson = (rel: string) => JSON.parse(readFileSync(new URL(rel, FIXTURES), "utf8"));
const accountsFixture = (file: string) => (loadJson(`accounts/${file}`).accounts as { address: string; base64: string }[]);
const txFixture = (file: string) => loadJson(file) as { signature: string; tx: { blockTime: number } };

interface ChainData {
  positions: { address: string; base64: string }[];
  requests: { address: string; base64: string }[];
  /** Pages of getSignaturesForAddress results, newest first, per address. */
  sigPages?: Record<string, { signature: string; blockTime: number; err: unknown }[][]>;
  txs?: Record<string, unknown>;
}

const positionTagB58 = bs58.encode(Buffer.from(POSITION_TAG, "hex"));

function fakeHeliusFetch(chain: ChainData) {
  const calls: string[] = [];
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    const { method, params } = JSON.parse(String(init!.body)) as { method: string; params: any[] };
    calls.push(method);
    if (method === "getProgramAccounts") {
      const tag = params[1].filters[0].memcmp.bytes as string;
      const list = tag === positionTagB58 ? chain.positions : chain.requests;
      return json({ jsonrpc: "2.0", id: 1, result: list.map((a) => ({ pubkey: a.address, account: { data: [a.base64, "base64"] } })) });
    }
    if (method === "getSignaturesForAddress") {
      const pages = chain.sigPages?.[params[0]] ?? [[]];
      const before = params[1].before as string | undefined;
      const idx = before ? pages.findIndex((p) => p.some((s) => s.signature === before)) + 1 : 0;
      return json({ jsonrpc: "2.0", id: 1, result: pages[idx] ?? [] });
    }
    if (method === "getTransaction") return json({ jsonrpc: "2.0", id: 1, result: chain.txs?.[params[0]] ?? null });
    return json({ jsonrpc: "2.0", id: 1, error: { message: `unexpected ${method}` } });
  };
  return { fetch: fetch as typeof globalThis.fetch, calls };
}

const BTC_WITH_STOP = accountsFixture("position-with-stop.json");
const chainWithBtcStop: ChainData = { positions: BTC_WITH_STOP.slice(0, 1), requests: BTC_WITH_STOP.slice(1) };

// =====================================================================

describe("CoinGecko wrapper", () => {
  it("retries 429 and 5xx, then succeeds", async () => {
    const clock = { t: 0 };
    let n = 0;
    const cg = cgFor(clock, (async () => (++n < 3 ? json({}, n === 1 ? 429 : 503) : json({ ok: 1 }))) as typeof fetch);
    expect(await cg.get("/ping", 1000)).toEqual({ ok: 1 });
    expect(cg.calls()).toBe(3);
  });

  it("does not retry a 4xx that's our fault, and never puts the key in the error", async () => {
    const clock = { t: 0 };
    const cg = cgFor(clock, (async () => json({ error: `bad key ${KEY}` }, 401)) as typeof fetch);
    const err = await cg.get("/ping", 1000).catch((e: Error) => e);
    expect(String(err)).toContain("401");
    expect(String(err)).not.toContain(KEY);
    expect(cg.calls()).toBe(1);
  });

  it("serves from cache within the TTL and shares one request between parallel callers", async () => {
    const clock = { t: 0 };
    let n = 0;
    const cg = cgFor(clock, (async () => json({ n: ++n })) as typeof fetch);
    const [a, b] = await Promise.all([cg.get("/x", 1000), cg.get("/x", 1000)]);
    expect(a).toEqual({ n: 1 });
    expect(b).toEqual({ n: 1 });
    clock.t = 999;
    expect(await cg.get("/x", 1000)).toEqual({ n: 1 });
    clock.t = 1000;
    expect(await cg.get("/x", 1000)).toEqual({ n: 2 });
  });
});

describe("snapshot calculations", () => {
  const flat = (from: number, to: number, price: number | ((t: number) => number)) => {
    const pts: [number, number][] = [];
    for (let t = from; t <= to; t += 5 * MIN) pts.push([t, typeof price === "number" ? price : price(t)]);
    return pts;
  };
  const T = Date.parse("2026-12-09T12:00:00Z");

  it("priceAt: the last point at or before t, only if close enough", () => {
    const chart = flat(T - 60 * MIN, T - 30 * MIN, 100);
    expect(priceAt(chart, T - 30 * MIN)).toBe(100);
    expect(priceAt(chart, T - 21 * MIN)).toBe(100); // 9 min after the last point: fine
    expect(priceAt(chart, T)).toBeUndefined(); // 30 min gap: too old to stand in for "then"
    expect(priceAt(chart, T - 61 * MIN)).toBeUndefined(); // before the chart starts
  });

  it("run-up uses the 1-minute price as NOW, so a spike in the last minutes counts", () => {
    // Chart: $100 all along, last point 4 minutes ago. simple/price now: $105.
    const chart = flat(T - 5 * 60 * MIN, T - 4 * MIN, 100);
    expect(runUpPct({ price: 105, at: T }, chart, 1)).toBeCloseTo(5, 10);
    expect(runUpPct({ price: 105, at: T }, chart, 4)).toBeCloseTo(5, 10);
    // Had we used the chart's last point as "now", the move would read 0%.
  });

  it("run-up is undefined when the chart has no price near the start of the window", () => {
    const chart = flat(T - 30 * MIN, T, 100);
    expect(runUpPct({ price: 105, at: T }, chart, 4)).toBeUndefined();
  });

  it("volatility: std-dev of hourly % returns over 24 h", () => {
    // Price alternates +1% / -1% each hour (100 <-> 101).
    const chart = flat(T - 25 * 60 * MIN, T, (t) => (Math.floor((T - t) / (60 * MIN)) % 2 === 0 ? 100 : 101));
    const v = hourlyVolatilityPct(chart, T)!;
    expect(v).toBeGreaterThan(0.95);
    expect(v).toBeLessThan(1.05);
    expect(hourlyVolatilityPct(flat(T - 60 * MIN, T, 100), T)).toBeUndefined(); // only 1 h of data
  });

  it("funding crowding: unit-free rank among all coins", () => {
    const rows = [0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08, 0.09, 0.1].map((f, i) => ({
      id: `c${i}`, symbol: "", funding_rate: f, open_interest: 0, open_interest_change_percentage_24h: 0,
    }));
    expect(fundingPercentile(rows, "c9")).toBe(95); // top of 10
    expect(fundingPercentile(rows, "c0")).toBe(5);
    // Scaling every rate (percent vs fraction, 8 h vs 1 h) doesn't change the rank:
    const scaled = rows.map((r) => ({ ...r, funding_rate: r.funding_rate * 100 }));
    expect(fundingPercentile(scaled, "c9")).toBe(95);
    expect(fundingPercentile(rows, "missing")).toBeUndefined();
    expect(fundingPercentile(rows.slice(0, 5), "c0")).toBeUndefined(); // too few coins to rank
  });
});

describe("snapshot job: tiers and sleeping", () => {
  async function setup() {
    const t = await testApp();
    const cgFake = fakeCoinGeckoFetch(t.clock);
    const job = createSnapshotJob({ db: t.db, cg: cgFor(t.clock, cgFake.fetch), now: () => t.clock.t, log: () => {} });
    const count = (p: string) => cgFake.hits.filter((h) => h.startsWith(p)).length;
    return { ...t, job, hits: cgFake.hits, count };
  }

  it("first refresh fetches every part and stores one row with all the numbers", async () => {
    const { job, db, count } = await setup();
    job.touch();
    await job.refresh();
    expect(count("/simple/price")).toBe(1);
    expect(count("/coins/")).toBe(3); // one chart per coin
    expect(count("/derivatives/underlyings")).toBe(2); // 260 coins = 2 pages of 250
    expect(count("/search/trending")).toBe(1);
    expect(count("/global/fear_and_greed_chart")).toBe(1);

    const rows = await db.select().from(marketSnapshots);
    expect(rows).toHaveLength(1);
    const { prices, market } = rows[0]!;
    expect(prices).toEqual({ SOL: 105, ETH: 2000, BTC: 50_000 });
    expect(market.assets.SOL!.runUp1hPct).toBeCloseTo(5, 10); // the spike, via simple/price
    expect(market.assets.SOL!.fundingCrowdingPct).toBeCloseTo(((259 + 0.5) / 260) * 100, 6);
    expect(market.assets.BTC!.fundingCrowdingPct).toBeCloseTo((0.5 / 260) * 100, 6);
    expect(market.assets.SOL!.oiChange24hPct).toBe(-2.05);
    expect(market.assets.SOL!.trendingRank).toBe(2);
    expect(market.assets.ETH!.trendingRank).toBeUndefined();
    expect(market.trending).toEqual(["BTC", "SOL"]);
    expect(market.fearGreed).toMatchObject({ value: 14, label: "extreme_fear" });
  });

  it("then: prices every minute, charts + derivatives every 5, trending every 15, fear & greed every 60", async () => {
    const { job, clock, count } = await setup();
    job.touch();
    await job.refresh();
    const tickAt = async (minutes: number) => {
      clock.t += minutes * MIN;
      job.touch(); // keep the app "in use"
      await job.tick();
    };
    await tickAt(1);
    expect([count("/simple/price"), count("/coins/"), count("/search/trending")]).toEqual([2, 3, 1]);
    for (let i = 0; i < 4; i++) await tickAt(1); // t = 5 min
    expect([count("/simple/price"), count("/coins/"), count("/derivatives/underlyings")]).toEqual([6, 6, 4]);
    for (let i = 0; i < 10; i++) await tickAt(1); // t = 15 min
    expect(count("/search/trending")).toBe(2);
    expect(count("/global/fear_and_greed_chart")).toBe(1);
    for (let i = 0; i < 45; i++) await tickAt(1); // t = 60 min
    expect(count("/global/fear_and_greed_chart")).toBe(2);
    expect(count("/simple/price")).toBe(61);
  });

  it("sleeps after 10 minutes without a /v1/context call, and a call wakes it with a refresh", async () => {
    const { job, clock, count } = await setup();
    job.touch();
    await job.refresh();
    clock.t += IDLE_AFTER_MS;
    expect(await job.tick()).toBe("asleep");
    clock.t += 30 * MIN;
    expect(await job.tick()).toBe("asleep");
    expect(count("/simple/price")).toBe(1); // nothing fetched while asleep

    const wake = job.touch();
    expect(wake).toBeInstanceOf(Promise); // was asleep: refresh right away
    await wake;
    expect(count("/simple/price")).toBe(2);
    expect(job.touch()).toBeUndefined(); // awake now: no extra refresh
  });

  it("a part that fails keeps its last value; the rest still refresh", async () => {
    const t = await testApp();
    const cgFake = fakeCoinGeckoFetch(t.clock);
    let trendingDown = false;
    const fetch = (async (u: string | URL | Request, i?: RequestInit) =>
      trendingDown && String(u).includes("/search/trending") ? json({}, 500) : cgFake.fetch(u, i)) as typeof globalThis.fetch;
    const logs: string[] = [];
    const job = createSnapshotJob({ db: t.db, cg: cgFor(t.clock, fetch), now: () => t.clock.t, log: (m) => logs.push(m) });
    job.touch();
    await job.refresh();
    trendingDown = true;
    t.clock.t += 15 * MIN;
    job.touch();
    await job.tick();
    const latest = (await job.latest())!;
    expect(latest.market.trending).toEqual(["BTC", "SOL"]); // the old list, kept
    expect(latest.fetchedAt.trending).toBe(t.clock.t - 15 * MIN); // with its old time, so /v1/context can judge it
    expect(latest.fetchedAt.prices).toBe(t.clock.t);
    expect(logs.some((l) => l.startsWith("trending failed"))).toBe(true);
  });
});

describe("freshMarket: stale parts are dropped, not served", () => {
  const T = 1_000_000_000;
  const row = {
    prices: { SOL: 105 },
    market: { assets: { SOL: { runUp1hPct: 5, volatilityPct: 1, fundingCrowdingPct: 90, trendingRank: 2 } }, trending: ["SOL"] },
    fetchedAt: { prices: T, charts: T, derivatives: T, trending: T, fearGreed: T },
  };

  it("all fresh: everything passes through", () => {
    const r = freshMarket(row, T + MIN);
    expect(r.prices).toEqual({ SOL: 105 });
    expect(r.market!.assets.SOL).toEqual({ runUp1hPct: 5, volatilityPct: 1, fundingCrowdingPct: 90, trendingRank: 2 });
    expect(r.stale).toEqual([]);
  });

  it("prices 4 min old: no prices and no run-up (its 'now' is stale), the rest stays", () => {
    const r = freshMarket({ ...row, fetchedAt: { ...row.fetchedAt, prices: T - 3 * MIN } }, T + MIN);
    expect(r.prices).toBeUndefined();
    expect(r.market!.assets.SOL).toEqual({ volatilityPct: 1, fundingCrowdingPct: 90, trendingRank: 2 });
    expect(r.stale).toEqual(["prices: 4 min old"]);
  });

  it("no snapshot at all", () => {
    expect(freshMarket(undefined, T)).toEqual({ stale: ["no market snapshot yet"] });
  });
});

describe("positions from chain", () => {
  it("decodes the open position + its stop, and caches 15 s", async () => {
    const helius = fakeHeliusFetch(chainWithBtcStop);
    const clock = { t: 0 };
    const positions = createPositions(createHelius({ apiKey: "h", fetch: helius.fetch, sleep: noSleep }), () => clock.t);
    const got = await positions.get("anyWallet");
    expect(got.open).toHaveLength(1);
    expect(got.open[0]).toMatchObject({ asset: "BTC", side: "long", sizeUsd: 254.712941, stopPrice: 44579 });
    expect(helius.calls).toEqual(["getProgramAccounts", "getProgramAccounts"]);
    clock.t = 14_999;
    await positions.get("anyWallet");
    expect(helius.calls).toHaveLength(2);
    clock.t = 15_000;
    await positions.get("anyWallet");
    expect(helius.calls).toHaveLength(4);
  });

  it("a wallet with only an empty position account has no open positions", async () => {
    const helius = fakeHeliusFetch({ positions: accountsFixture("wallet-positions.json"), requests: [] });
    const got = await createPositions(createHelius({ apiKey: "h", fetch: helius.fetch, sleep: noSleep })).get("w");
    expect(got.accounts).toHaveLength(1);
    expect(got.open).toEqual([]);
  });
});

describe("today's losses from chain history", () => {
  const SOL_LONG = "2R5yXLkPLbHCkRcMVXLLRs9eXYoXFCeSUFgaeKK2ir5Q";
  const [open1, close1, open2, close2] = ["open-5GE3cfAi.json", "close-9W5ggXPE.json", "open-2D41JoPR.json", "close-txyuCfoF.json"].map(txFixture);
  const sig = (f: { signature: string; tx: { blockTime: number } }) => ({ signature: f.signature, blockTime: f.tx.blockTime, err: null });
  const txs = Object.fromEntries([open1, close1, open2, close2].map((f) => [f!.signature, f!.tx]));
  const walletAccount = accountsFixture("wallet-positions.json");
  const at8Dec = (hhmm: string) => Date.parse(`2026-12-08T${hhmm}:00Z`);

  async function run(sigPages: ChainData["sigPages"], now: number, tz = "UTC") {
    const helius = fakeHeliusFetch({ positions: walletAccount, requests: [], sigPages, txs });
    const rpc = createHelius({ apiKey: "h", fetch: helius.fetch, sleep: noSleep });
    const { accounts } = await createPositions(rpc).get("w");
    return { answer: await createToday(rpc, () => now).get("w", accounts, tz), calls: helius.calls };
  }

  it("two real losing trades on 8 Dec (UTC): both count, last loss = the second close", async () => {
    const { answer } = await run({ [SOL_LONG]: [[sig(close2!), sig(open2!), sig(close1!), sig(open1!)]] }, at8Dec("12:00"));
    expect(answer).toEqual({
      summary: { lossesToday: 2, lastLossAt: close2!.tx.blockTime * 1000, realisedUsd: expect.any(Number) },
      lastCloseAt: close2!.tx.blockTime * 1000,
    });
    expect(answer.summary!.realisedUsd!).toBeLessThan(0); // two losses, nothing else closed today
  });

  it("the trader's own day: in New York it's still 7 Dec at 01:50 UTC on the 8th, so they're yesterday's", async () => {
    // 8 Dec 04:00 UTC = 7 Dec 23:00 in New York: the trades (8 Dec ~02:00 UTC = 7 Dec ~21:00 NY) ARE today there.
    const ny = await run({ [SOL_LONG]: [[sig(close2!), sig(open2!), sig(close1!), sig(open1!)]] }, at8Dec("04:00"), "America/New_York");
    expect(ny.answer.summary?.lossesToday).toBe(2);
    // 8 Dec 20:00 UTC = 9 Dec 01:30 in Kolkata: those trades were on Kolkata's 8 Dec, i.e. yesterday.
    const ist = await run({ [SOL_LONG]: [[sig(close2!), sig(open2!), sig(close1!), sig(open1!)]] }, at8Dec("20:00"), "Asia/Kolkata");
    expect(ist.answer).toEqual({ summary: { lossesToday: 0, realisedUsd: 0 } });
  });

  it("a trade that opened before the page we read: reads the next page to find its deposit", async () => {
    // Page 1 = 100 signatures: today's three + 97 older failed ones (skipped without a fetch). Page 2 = the open.
    const filler = Array.from({ length: 97 }, (_, i) => ({ signature: `failed${i}`, blockTime: at8Dec("00:00") / 1000 - 3600, err: { x: 1 } }));
    const { answer, calls } = await run({ [SOL_LONG]: [[sig(close2!), sig(open2!), sig(close1!), ...filler], [sig(open1!)]] }, at8Dec("12:00"));
    expect(answer.summary?.lossesToday).toBe(2);
    expect(calls.filter((c) => c === "getSignaturesForAddress")).toHaveLength(2);
    expect(calls.filter((c) => c === "getTransaction")).toHaveLength(4); // failed txs never fetched
  });

  it("history ends before the trade's open: unknown, with the reason (never a guess)", async () => {
    const { answer } = await run({ [SOL_LONG]: [[sig(close1!)]] }, at8Dec("12:00"));
    expect(answer.summary).toBeUndefined();
    expect(answer.reason).toMatch(/couldn't value the SOL trade.*no older history/);
  });

  it("an RPC failure becomes a reason, not a crash", async () => {
    const rpc = createHelius({ apiKey: "h", fetch: (async () => json({}, 500)) as typeof fetch, sleep: noSleep });
    const touchedToday = { address: SOL_LONG, updateTime: at8Dec("11:00") } as Parameters<ReturnType<typeof createToday>["get"]>[1][number];
    const answer = await createToday(rpc, () => at8Dec("12:00")).get("w", [touchedToday], "UTC");
    expect(answer.reason).toMatch(/trade history unavailable/);
  });

  it("startOfDay handles offsets and daylight saving", () => {
    const t = Date.parse("2026-12-09T03:00:00Z");
    expect(new Date(startOfDay(t, "UTC")).toISOString()).toBe("2026-12-09T00:00:00.000Z");
    expect(new Date(startOfDay(t, "Asia/Kolkata")).toISOString()).toBe("2026-12-08T18:30:00.000Z");
    expect(new Date(startOfDay(t, "America/New_York")).toISOString()).toBe("2026-12-08T05:00:00.000Z"); // EST
    expect(new Date(startOfDay(Date.parse("2026-07-09T12:00:00Z"), "America/New_York")).toISOString()).toBe("2026-07-09T04:00:00.000Z"); // EDT
  });
});

describe("account value", () => {
  it("unrealised PnL: long gains above entry, short gains below", () => {
    expect(unrealisedPnl({ side: "long", sizeUsd: 1000, entryPrice: 100 }, 110)).toBeCloseTo(100);
    expect(unrealisedPnl({ side: "short", sizeUsd: 1000, entryPrice: 100 }, 110)).toBeCloseTo(-100);
  });
});

// ---------- GET /v1/context end to end ----------

function liveFor(chain: ChainData) {
  return (db: Parameters<typeof createAccount>[0], clock: Clock): LiveServices => {
    const cgFake = fakeCoinGeckoFetch(clock);
    const cg = cgFor(clock, cgFake.fetch);
    const rpc = createHelius({ apiKey: "h", fetch: fakeHeliusFetch(chain).fetch, sleep: noSleep });
    return {
      job: createSnapshotJob({ db, cg, now: () => clock.t, log: () => {} }),
      positions: createPositions(rpc, () => clock.t),
      today: createToday(rpc, () => clock.t),
      account: createAccount(db, cg),
    };
  };
}

const getCtx = (app: { request: (p: string, i?: RequestInit) => Response | Promise<Response> }, token: string, q = "") =>
  app.request(`/v1/context${q}`, { headers: { authorization: `Bearer ${token}` } });

describe("GET /v1/context", () => {
  it("one call: FactContext + active rules + notes + attribution", async () => {
    const { app } = await testApp(liveFor(chainWithBtcStop));
    const token = await signIn(app);
    await post(app, "/v1/rules", maxLeverage(), token);

    const res = await getCtx(app, token, "?tz=Asia/Kolkata");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.attribution).toBe(ATTRIBUTION);
    expect(body.timeZone).toBe("Asia/Kolkata");

    const ctx = body.context;
    expect(ctx.now).toBe(Date.parse("2026-12-09T15:00:00Z"));
    expect(ctx.prices).toEqual({ SOL: 105, ETH: 2000, BTC: 50_000 });
    expect(ctx.positions).toEqual([
      { asset: "BTC", side: "long", sizeUsd: 254.712941, entryPrice: 44579.598302, collateralUsd: expect.any(Number), stopPrice: 44579 },
    ]);
    const pos = ctx.positions[0];
    const equity = pos.collateralUsd + pos.sizeUsd * ((50_000 - pos.entryPrice) / pos.entryPrice);
    expect(ctx.accountValueUsd).toBeCloseTo(14.5 + equity, 6);
    expect(ctx.today).toEqual({ lossesToday: 0, realisedUsd: 0 }); // the position account wasn't touched today
    expect(ctx.market.assets.SOL.runUp1hPct).toBeCloseTo(5, 10);
    expect(ctx.market.trending).toEqual(["BTC", "SOL"]);

    expect(body.rules).toHaveLength(1);
    expect(body.rules[0].if[0]).toMatchObject({ fact: "leverage", value: 5 });
    expect(body.notes.accountValue).toBe(APPROX_NOTE); // the UI says "about"
    expect(body.notes.market).toBeUndefined();
  });

  it("the trader's manual account value overrides the computed one; null clears it", async () => {
    const { app } = await testApp(liveFor(chainWithBtcStop));
    const token = await signIn(app);
    const put = (v: unknown) =>
      app.request("/v1/account", { method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ manualAccountValueUsd: v }) });

    expect((await put(-5)).status).toBe(400);
    expect((await put(2500)).status).toBe(200);
    let body = (await (await getCtx(app, token)).json()) as any;
    expect(body.context.accountValueUsd).toBe(2500);
    expect(body.notes.accountValue).toBe("set by you");

    await put(null);
    body = (await (await getCtx(app, token)).json()) as any;
    expect(body.context.accountValueUsd).not.toBe(2500);
  });

  it("chain unreadable: no positions, no account value, no today, each with a reason; market still there", async () => {
    const { app } = await testApp((db, clock) => ({
      ...liveFor(chainWithBtcStop)(db, clock),
      positions: { get: async () => { throw new Error("rpc down"); } },
    }));
    const token = await signIn(app);
    const body = (await (await getCtx(app, token)).json()) as any;
    expect(body.context.positions).toBeUndefined();
    expect(body.context.accountValueUsd).toBeUndefined();
    expect(body.context.today).toBeUndefined();
    expect(body.notes.positions).toMatch(/rpc down/);
    expect(body.notes.accountValue).toMatch(/positions unavailable/);
    expect(body.notes.today).toMatch(/positions unavailable/);
    expect(body.context.prices.SOL).toBe(105);
  });

  it("refuses an unknown time zone and requires a session", async () => {
    const { app } = await testApp(liveFor(chainWithBtcStop));
    const token = await signIn(app);
    expect((await getCtx(app, token, "?tz=Mars/Olympus")).status).toBe(400);
    expect((await app.request("/v1/context")).status).toBe(401);
  });
});
