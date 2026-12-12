// Math Lab API on http://localhost:5181 (the UI on 5180 proxies /api here).
// Reads only the disk cache: if the cache is empty it says so instead of calling CoinGecko.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { LAMBDA, plainVariance } from "../core/market/ewma";
import { createCoinGecko, type Asset } from "../data/coingecko";
import { loadMarketData } from "../data/market";
import { buildMarketResult, type MarketResult } from "../report/market";
import { readJson } from "../data/cache";
import type { WalletResult } from "../report/wallet";

export const API_PORT = 5181;
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const app = new Hono();

let market: MarketResult | undefined;
let marketError: string | undefined;
let lastCalls = { real: 0, cached: 0 };

async function loadMarket() {
  const cg = createCoinGecko();
  try {
    market = buildMarketResult(await loadMarketData(cg));
    marketError = undefined;
  } catch (e) {
    marketError = String(e);
  }
  lastCalls = { ...cg.stats };
}
await loadMarket();
console.log(`market loaded: ${lastCalls.real} real CoinGecko calls, ${lastCalls.cached} cached`);

const assetOf = (a: string) => market?.assets.find((x) => x.asset === (a.toUpperCase() as Asset));

/** Summary: stats, Today cards, crowding; no hourly rows (those come per asset, downsampled). */
app.get("/api/market", (c) => {
  if (!market) return c.json({ error: marketError ?? "not loaded" }, 503);
  return c.json({
    ...market,
    calls: lastCalls,
    assets: market.assets.map(({ rows, ...a }) => ({ ...a, hours: rows.length })),
  });
});

/** Hourly rows for charts. step=N keeps every Nth hour (always the last one), from = ms. */
app.get("/api/market/:asset/rows", (c) => {
  const a = assetOf(c.req.param("asset"));
  if (!a) return c.json({ error: "unknown asset" }, 404);
  const step = Math.max(1, Number(c.req.query("step") ?? 4));
  const from = Number(c.req.query("from") ?? 0);
  const rows = a.rows.filter((r, i) => r.t >= from && (i % step === 0 || i === a.rows.length - 1));
  return c.json(rows);
});

/** Show-your-work for one hour: every input behind σ, vol_pct, z and their labels. */
app.get("/api/market/:asset/hour/:t", (c) => {
  const a = assetOf(c.req.param("asset"));
  const t = Number(c.req.param("t"));
  if (!a) return c.json({ error: "unknown asset" }, 404);
  const i = a.rows.findIndex((r) => r.t >= t);
  if (i < 0) return c.json({ error: "no such hour" }, 404);
  const row = a.rows[i]!;
  const prev = a.rows[i - 1];
  const from = row.t - 360 * 86_400_000;
  let below = 0;
  let equal = 0;
  let n = 0;
  let minT: number | null = null;
  for (let j = 0; j < i; j++) {
    const r = a.rows[j]!;
    if (r.t < from || r.warmup || r.sigma === null) continue;
    minT ??= r.t;
    n++;
    if (r.sigma < row.sigma!) below++;
    else if (r.sigma === row.sigma) equal++;
  }
  const seg = a.rows.filter((r) => r.t <= row.t && r.r !== null).slice(0, 24);
  return c.json({
    row,
    prev: prev ?? null,
    ewma: {
      lambda: LAMBDA,
      prevSigma: prev?.sigma ?? null,
      r: row.r,
      formula: "σ²ₕ = λ·σ²ₕ₋₁ + (1−λ)·rₕ²",
      check: prev?.sigma != null && row.r != null ? Math.sqrt(LAMBDA * prev.sigma ** 2 + (1 - LAMBDA) * row.r ** 2) : null,
      seedVarianceIfStart: seg.length === 24 ? plainVariance(seg.map((r) => r.r!)) : null,
    },
    percentile: { n, below, equal, referenceFrom: minT, referenceTo: prev?.t ?? null, formula: "100 × (below + 0.5 × equal) ÷ N" },
    trend: {
      formula: "z = ln(Pₕ ÷ Pₕ₋₂₄) ÷ (σₕ₋₂₄ × √24)",
      p: row.p,
      p24: row.p24,
      sigma24: row.sigma24,
      logMove: row.p24 ? Math.log(row.p / row.p24) : null,
      yardstick: row.sigma24 ? row.sigma24 * Math.sqrt(24) : null,
    },
  });
});

/** Re-fetch the live snapshot (costs ~130 calls: 111 derivatives pages, underlyings, global, price). */
app.post("/api/market/refresh-snapshot", async (c) => {
  const cg = createCoinGecko();
  try {
    await loadMarketData(cg, { refreshSnapshot: true });
    await loadMarket();
    return c.json({ ok: true, calls: cg.stats.real });
  } catch (e) {
    return c.json({ ok: false, error: String(e), calls: cg.stats.real }, 500);
  }
});

/**
 * Stage 2 wallets (built by `pnpm stage2`). Public wallets are anonymised: the address is replaced
 * by its label and signatures are shortened, so the page can be shown without pointing at anyone.
 */
app.get("/api/wallets", (c) => {
  const r = readJson<{ builtAt: number; results: WalletResult[] }>("results/wallets.json");
  if (!r) return c.json({ error: "no wallet results yet: run pnpm stage2" }, 503);
  const anon = (w: WalletResult) => {
    if (w.isOwner) return w;
    const short = (s: string) => s.slice(0, 6) + "…";
    const json = JSON.stringify(w).split(w.wallet).join(w.label);
    const out = JSON.parse(json) as WalletResult;
    for (const e of out.episodes) {
      e.position = short(e.position);
      for (const a of e.actions) a.signature = short(a.signature);
      for (const s of e.stops) {
        s.signature = short(s.signature);
        s.requestKey = short(s.requestKey);
      }
    }
    out.history.positions = out.history.positions.map((p) => ({ ...p, address: short(p.address) }));
    return out;
  };
  return c.json({ builtAt: r.builtAt, results: r.results.map(anon) });
});

/** Stage 3 results (built by `pnpm stage3`): the 8-test engine per wallet, and the simulations. */
app.get("/api/discovery", (c) => {
  const r = readJson("results/discovery.json");
  return r ? c.json(r) : c.json({ error: "no discovery results yet: run pnpm stage3" }, 503);
});
app.get("/api/sims", (c) => {
  const r = readJson("results/sims.json");
  return r ? c.json(r) : c.json({ error: "no simulation results yet: run pnpm stage3" }, 503);
});

/** Spec coverage: SPEC-MAP.md rows + live test results. */
let testCache: { at: number; result: unknown } | undefined;
app.get("/api/spec-map", async (c) => {
  const md = readFileSync(`${ROOT}SPEC-MAP.md`, "utf8");
  if (!testCache || c.req.query("rerun")) {
    const result = await new Promise<unknown>((resolve) => {
      execFile("npx", ["vitest", "run", "--reporter=json"], { cwd: ROOT, maxBuffer: 50e6 }, (_e, stdout) => {
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve({ error: "could not run tests" });
        }
      });
    });
    testCache = { at: Date.now(), result };
  }
  return c.json({ markdown: md, tests: testCache.result, testedAt: testCache.at });
});

serve({ fetch: app.fetch, port: API_PORT, hostname: "127.0.0.1" });
console.log(`Math Lab API on http://127.0.0.1:${API_PORT}`);
