// GET /v1/weather: public, read-only, stored rows only, cached, rate-limited; and the hosted /demo.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { engine } from "@tilt/core";
import type { LiveServices } from "../src/routes/context";
import { WEATHER_CACHE_MS, WEATHER_RATE_MAX, publicWeather, rateLimiter } from "../src/routes/weather";
import { testApp } from "./helpers";

const H = 3_600_000;
const row = (t: number, p: number) => ({ t, p, vol: "high", trend: "up", zone: "greed", warmup: false, sigma: 0.01 }) as unknown as engine.HourRow;

/** Only a weather job: /v1/weather must need nothing else (no chain, no CoinGecko, no session). */
function fakeWeather(rows: Record<string, engine.HourRow>) {
  const calls = { latest: 0, refresh: 0 };
  const weather = {
    latest: async () => (calls.latest++, rows),
    refresh: async () => void calls.refresh++,
    rows: () => ({}),
  };
  return { calls, live: () => ({ weather }) as unknown as LiveServices };
}
const get = (app: Awaited<ReturnType<typeof testApp>>["app"], ip = "1.2.3.4") => app.request("/v1/weather", { headers: { "x-forwarded-for": ip } });

describe("GET /v1/weather (public)", () => {
  it("no session needed; only weather + freshness, no user data", async () => {
    const t = Date.parse("2026-12-09T15:00:00Z"); // testApp's clock
    const g = fakeWeather({ SOL: row(t - H, 120), ETH: row(t - 4 * H, 3000) });
    const { app } = await testApp(g.live);
    const res = await get(app);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(Object.keys(body).sort()).toEqual(["assets", "at", "attribution", "freshness"]);
    expect(body.assets.SOL).toEqual({ price: 120, hourAt: t - H, volatility: "high", trend: "up", mood: "greed", sigma: 0.01 });
    expect(body.freshness.SOL.status).toBe("usable");
    expect(body.freshness.ETH.status).toBe("stale"); // 4 h > the 3 h limit /v1/context uses
    expect(body.freshness.BTC.status).toBe("unavailable");
    expect(JSON.stringify(body)).not.toMatch(/wallet|token|position/i);
  });

  it("reads stored rows only (never refreshes = never calls CoinGecko); one read per 60 s", async () => {
    const f = fakeWeather({ SOL: row(Date.parse("2026-12-09T14:00:00Z"), 120) });
    const { app, clock } = await testApp(f.live);
    await get(app);
    await get(app);
    expect(f.calls).toEqual({ latest: 1, refresh: 0 });
    clock.t += WEATHER_CACHE_MS;
    await get(app);
    expect(f.calls).toEqual({ latest: 2, refresh: 0 });
  });

  it("rate-limited per IP", async () => {
    const f = fakeWeather({});
    const { app } = await testApp(f.live);
    for (let i = 0; i < WEATHER_RATE_MAX; i++) expect((await get(app, "9.9.9.9")).status).toBe(200);
    const res = await get(app, "9.9.9.9");
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect((await get(app, "8.8.8.8")).status).toBe(200); // another IP is unaffected
  });

  it("limiter: a new window resets the count", () => {
    const allow = rateLimiter(2, 1000);
    expect([allow("a", 0), allow("a", 1), allow("a", 2), allow("a", 1000)]).toEqual([true, true, false, true]);
  });

  it("no weather job: 503, still no session needed", async () => {
    const { app } = await testApp();
    expect((await get(app)).status).toBe(503);
  });

  it("publicWeather: empty store → at 0, every asset unavailable", () => {
    const w = publicWeather({}, 0);
    expect(w.at).toBe(0);
    expect(Object.values(w.freshness).map((f) => f.status)).toEqual(["unavailable", "unavailable", "unavailable"]);
  });
});

describe("hosted /demo", () => {
  it("serves the built demo page; unknown paths get index.html", async () => {
    const dir = mkdtempSync(join(tmpdir(), "demo-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>demo</title>");
    const { app } = await testApp(undefined, { demoDir: dir });
    expect((await app.request("/demo")).status).toBe(302);
    expect(await (await app.request("/demo/")).text()).toContain("<title>demo</title>");
    expect(await (await app.request("/demo/anything")).text()).toContain("<title>demo</title>");
  });
});
