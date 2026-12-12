// pnpm check:gt: is GeckoTerminal 1-minute candle history good enough for chase_z on past opens?
// Reports per asset: the chosen pool, how far back 1-minute candles go, and how gappy they are.
import { createCoinGecko, type Asset } from "../src/data/coingecko";
import { MINTS, USDC, minuteCandles, tokenPools, type Candle } from "../src/data/geckoterminal";
import { writeJson } from "../src/data/cache";
import { loadMarketData } from "../src/data/market";
import { buildCloses } from "../src/core/market/series";

const cg = createCoinGecko();

const now = Math.floor(Date.UTC(2026, 11, 12) / 1000); // fixed probe anchor so reruns hit the cache
const report: Record<string, unknown> = {};
const market = await loadMarketData(cg);

for (const asset of ["SOL", "ETH", "BTC"] as Asset[]) {
  const mint = MINTS[asset];
  const pools = await tokenPools(cg, mint);
  const usdcPools = pools.filter((p) => (p.baseMint === mint && p.quoteMint === USDC) || (p.quoteMint === mint && p.baseMint === USDC));
  const pool = [...usdcPools].sort((a, b) => b.reserveUsd - a.reserveUsd)[0];
  console.log(`\n== ${asset} (${mint.slice(0, 6)}…) ${asset === "SOL" ? "" : "PROXY (wrapped token)"}`);
  console.log(`  ${pools.length} pools listed, ${usdcPools.length} against USDC. Top 3 by liquidity:`);
  for (const p of [...usdcPools].sort((a, b) => b.reserveUsd - a.reserveUsd).slice(0, 3))
    console.log(`   ${p.address} ${p.name} on ${p.dex}: reserve $${(p.reserveUsd / 1e6).toFixed(2)}M, 24h vol $${(p.volume24hUsd / 1e6).toFixed(2)}M, created ${p.createdAt}`);
  if (!pool) {
    report[asset] = { error: "no USDC pool" };
    continue;
  }
  const token = pool.baseMint === mint ? "base" : "quote";
  const hourly = new Map(buildCloses(market.hourly[asset].points).closes.map((c) => [c.t, c.p]));
  const probes: { daysAgo: number; candles: number; first: string | null; last: string | null; missingMinutes: number; longestGapMin: number; vsHourly: { n: number; medianBp: number; p95Bp: number } | null }[] = [];
  for (const daysAgo of [1, 7, 30, 90, 180, 270, 365, 540, 720]) {
    const before = now - daysAgo * 86400;
    let c: Candle[] = [];
    try {
      c = await minuteCandles(cg, pool.address, before, token);
    } catch (e) {
      console.log(`   ${daysAgo} d ago: error ${String(e).slice(0, 120)}`);
      probes.push({ daysAgo, candles: 0, first: null, last: null, missingMinutes: -1, longestGapMin: -1, vsHourly: null });
      continue;
    }
    let missing = 0;
    let longest = 0;
    for (let i = 1; i < c.length; i++) {
      const gap = (c[i]!.t - c[i - 1]!.t) / 60_000 - 1;
      missing += gap;
      longest = Math.max(longest, gap);
    }
    // Basis check: the candle that closes exactly on a whole hour vs CoinGecko's hourly close.
    const devs: number[] = [];
    for (const k of c) {
      const end = k.t + 60_000;
      const ref = hourly.get(end);
      if (end % 3_600_000 === 0 && ref) devs.push(Math.abs(Math.log(k.c / ref)) * 1e4);
    }
    devs.sort((a, b) => a - b);
    const q = (x: number) => devs[Math.min(devs.length - 1, Math.floor(x * devs.length))]!;
    const p = {
      vsHourly: devs.length ? { n: devs.length, medianBp: q(0.5), p95Bp: q(0.95) } : null,
      daysAgo,
      candles: c.length,
      first: c[0] ? new Date(c[0].t).toISOString() : null,
      last: c.at(-1) ? new Date(c.at(-1)!.t).toISOString() : null,
      missingMinutes: missing,
      longestGapMin: longest,
    };
    probes.push(p);
    console.log(`   ${String(daysAgo).padStart(3)} d ago: ${p.candles} candles ${p.first?.slice(0, 16)} → ${p.last?.slice(0, 16)}, missing minutes ${missing}, longest gap ${longest} min${p.vsHourly ? `, vs CoinGecko hourly close: median ${p.vsHourly.medianBp.toFixed(1)} bp, p95 ${p.vsHourly.p95Bp.toFixed(1)} bp (n=${p.vsHourly.n})` : ""}`);
  }
  report[asset] = { pool, token, proxy: asset !== "SOL", probes };
}
writeJson("geckoterminal/check.json", report);
console.log(`\nCoinGecko calls: ${cg.stats.real} real, ${cg.stats.cached} cached`);

