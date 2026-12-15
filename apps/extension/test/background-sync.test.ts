// The background's sync against an OLDER server: one that has /v1/context but none of the newer
// endpoints (/v1/record/*: 404). The new extension must still sync rules, the sync time and market
// data, whatever the Record tab gets. Also: a reloaded extension (empty cache) syncs without waiting
// for the alarm, and a failed FIRST sync shows its reason instead of "…" forever.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_RULES } from "@tilt/core";
import type { AssetFreshness } from "@tilt/core/freshness";
import type { CoachAnswer, RuntimeMessage, Status } from "../lib/messages";
import { SERVER_URL } from "@tilt/core/config";

// ---- a fake chrome: in-memory storage, alarms, message listeners ----
type Listener = (msg: unknown, sender: unknown, reply: (r: unknown) => void) => boolean | void;
const fake = vi.hoisted(() => {
  const area = () => {
    let data: Record<string, unknown> = {};
    return {
      get: async (k: string | string[] | null) => (k === null ? { ...data } : Object.fromEntries([k].flat().filter((x) => x in data).map((x) => [x, data[x]]))),
      set: async (v: Record<string, unknown>) => void (data = { ...data, ...v }),
      remove: async (k: string | string[]) => [k].flat().forEach((x) => delete data[x]),
      clear: () => void (data = {}),
    };
  };
  const state = {
    local: area(),
    session: area(),
    alarms: new Map<string, { name: string }>(),
    alarmListeners: [] as ((a: { name: string }) => void)[],
    messageListeners: [] as Listener[],
  };
  const browser = {
    storage: { local: state.local, session: state.session },
    alarms: {
      get: async (n: string) => state.alarms.get(n),
      create: async (n: string) => void state.alarms.set(n, { name: n }),
      onAlarm: { addListener: (f: (a: { name: string }) => void) => state.alarmListeners.push(f) },
    },
    runtime: {
      onMessage: { addListener: (f: Listener) => state.messageListeners.push(f) },
      onMessageExternal: { addListener: () => {} },
    },
    tabs: { query: async () => [], sendMessage: async () => {} },
  };
  return { state, browser };
});
vi.mock("wxt/browser", () => ({ browser: fake.browser }));
vi.mock("wxt/utils/define-background", () => ({ defineBackground: (main: () => void) => ({ main }) }));

/** Sends a runtime message the way the popup does, and waits for the answer. */
function ask<T>(msg: RuntimeMessage): Promise<T> {
  return new Promise((resolve) => {
    for (const l of fake.state.messageListeners) l(msg, {}, (r) => resolve(r as T));
  });
}
const settle = () => new Promise((r) => setTimeout(r, 20));

// ---- an OLD server: /v1/context like main's, no /v1/record/* ----
const NOW = Date.now();
const fresh: AssetFreshness = {
  updatedAt: NOW - 30_000,
  source: "CoinGecko",
  status: "usable",
  parts: { price: { at: NOW - 30_000, limitMs: 300_000, ok: true }, weather: { at: NOW - 600_000, limitMs: 7_200_000, ok: true } },
} as AssetFreshness;
const CONTEXT_BODY = {
  context: { now: NOW, positions: [], prices: { SOL: 150 } },
  rules: DEMO_RULES,
  attribution: "Data by Coingecko API",
  freshness: { SOL: fresh, ETH: fresh, BTC: fresh },
  findings: null,
};
let contextAnswer: () => Response;
/** GET /v1/weather (public): absent on the server = 404, like any unknown route. */
let weatherAnswer: (() => Response) | undefined;
const WEATHER_BODY = {
  at: NOW - 600_000,
  assets: { SOL: { price: 151.25, hourAt: NOW - 600_000 }, ETH: { price: 3010.5, hourAt: NOW - 600_000 }, BTC: { price: 97000, hourAt: NOW - 600_000 } },
  freshness: { SOL: fresh, ETH: fresh, BTC: fresh },
  attribution: "Data by Coingecko API",
};
const calls: string[] = [];
const oldServer = vi.fn(async (url: string) => {
  const path = url.replace(SERVER_URL, "");
  calls.push(path.split("?")[0]!);
  if (path.startsWith("/v1/context")) return contextAnswer();
  if (path === "/v1/weather" && weatherAnswer) return weatherAnswer();
  // Hono's default for a route it doesn't have: plain-text 404.
  return new Response("404 Not Found", { status: 404 });
});

async function startWorker() {
  vi.resetModules();
  fake.state.messageListeners.length = 0;
  fake.state.alarmListeners.length = 0;
  const bg = (await import("../entrypoints/background")).default as unknown as { main: () => void };
  bg.main();
  await settle();
}

beforeEach(async () => {
  fake.state.local.clear();
  fake.state.session.clear();
  fake.state.alarms.clear();
  calls.length = 0;
  contextAnswer = () => new Response(JSON.stringify(CONTEXT_BODY), { status: 200, headers: { "content-type": "application/json" } });
  weatherAnswer = () => new Response(JSON.stringify(WEATHER_BODY), { status: 200 });
  vi.stubGlobal("fetch", oldServer);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await fake.state.local.set({ session: { token: "test-session", wallet: "So11111111111111111111111111111111111111112" } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("new extension, old server (no /v1/record/*)", () => {
  it("Status still shows rules, the sync time and market data; the Record tab's 404s change nothing", async () => {
    await startWorker();
    // The Record tab first, as if opened right away: both new endpoints 404.
    const rules = await ask<CoachAnswer>({ type: "record", call: { kind: "rules" } });
    const trades = await ask<CoachAnswer>({ type: "record", call: { kind: "trades" } });
    expect(rules.ok).toBe(false);
    expect(trades.ok).toBe(false);
    // An alarm tick after the 404s: still syncs.
    for (const l of fake.state.alarmListeners) l({ name: "sync-context" });
    await settle();

    const s = await ask<Status>({ type: "status" });
    expect(s.wallet).toBeDefined();
    expect(s.activeRules).toBe(DEMO_RULES.length);
    expect(s.lastSyncAt).toBeGreaterThan(0);
    expect(s.freshness?.SOL?.status).toBe("usable");
    expect(s.error).toBeUndefined();
    // The sync itself never touched the new endpoints.
    expect(calls.filter((c) => c === "/v1/context").length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.startsWith("/v1/record")).sort()).toEqual(["/v1/record/rules", "/v1/record/trades"]);
  });

  it("a (re)started worker syncs at once, without waiting for the alarm or a jup.ag tab", async () => {
    await startWorker();
    expect(calls).toContain("/v1/context");
    expect((await ask<Status>({ type: "status" })).activeRules).toBe(DEMO_RULES.length);
    expect(fake.state.alarms.has("sync-context")).toBe(true);
  });

  it("the popup asking with an empty cache starts a sync (e.g. after the cache was emptied)", async () => {
    await startWorker();
    fake.state.session.clear(); // as a reload would
    const later = Date.now() + 60_000; // past the minimum gap between syncs
    vi.spyOn(Date, "now").mockReturnValue(later);
    calls.length = 0;
    expect((await ask<Status>({ type: "status" })).activeRules).toBeUndefined(); // nothing yet...
    await settle();
    expect(calls).toEqual(["/v1/context"]);
    expect((await ask<Status>({ type: "status" })).activeRules).toBe(DEMO_RULES.length); // ...then synced
  });

  it("a FIRST sync that fails says why (no endless '…'); the next one that works clears it", async () => {
    contextAnswer = () => new Response(JSON.stringify({ error: "database unavailable" }), { status: 503 });
    await startWorker();
    const failed = await ask<Status>({ type: "status" });
    expect(failed.activeRules).toBeUndefined();
    expect(failed.error).toBe("database unavailable");

    contextAnswer = () => new Response(JSON.stringify(CONTEXT_BODY), { status: 200 });
    for (const l of fake.state.alarmListeners) l({ name: "sync-context" });
    await settle();
    const ok = await ask<Status>({ type: "status" });
    expect(ok.activeRules).toBe(DEMO_RULES.length);
    expect(ok.error).toBeUndefined();
  });

  it("a worker restart doesn't push the alarm back (it's only created when missing)", async () => {
    const create = vi.spyOn(fake.browser.alarms, "create");
    await startWorker();
    await startWorker();
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe("Demo mode: the popup's market rows still show live market data", () => {
  beforeEach(async () => {
    await fake.state.local.set({ demoMode: true });
  });

  it("from the public /v1/weather: prices and freshness; nothing synced from /v1/context", async () => {
    await startWorker();
    const s = await ask<Status>({ type: "status" });
    expect(s.demo).toBe(true);
    expect(s.prices).toEqual({ SOL: 151.25, ETH: 3010.5, BTC: 97000 });
    expect(s.freshness?.SOL?.status).toBe("usable");
    expect(calls).not.toContain("/v1/context"); // demo mode never syncs the account
  });

  it("asks /v1/weather at most once a minute, however often the popup polls", async () => {
    await startWorker();
    for (let i = 0; i < 5; i++) await ask<Status>({ type: "status" });
    expect(calls.filter((c) => c === "/v1/weather")).toHaveLength(1);
    vi.spyOn(Date, "now").mockReturnValue(NOW + 61_000);
    await ask<Status>({ type: "status" });
    expect(calls.filter((c) => c === "/v1/weather")).toHaveLength(2);
  });

  it("weather unreachable: no prices, no error thrown (the rows stay as before)", async () => {
    weatherAnswer = undefined; // 404
    await startWorker();
    const s = await ask<Status>({ type: "status" });
    expect(s.prices).toBeUndefined();
    expect(s.freshness).toBeUndefined();
    expect(s.demo).toBe(true);
  });

  it("signed out in demo mode: no market rows on screen, so no request", async () => {
    await fake.state.local.remove("session");
    await startWorker();
    await ask<Status>({ type: "status" });
    expect(calls).not.toContain("/v1/weather");
  });

  it("not in demo mode: no prices field (the signed-in rows are unchanged)", async () => {
    await fake.state.local.set({ demoMode: false });
    await startWorker();
    const s = await ask<Status>({ type: "status" });
    expect(s.prices).toBeUndefined();
    expect(calls).not.toContain("/v1/weather");
  });
});
