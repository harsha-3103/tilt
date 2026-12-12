// pnpm replay:market: Stage 1 numbers in the terminal (the UI shows the same, with charts).
import { createCoinGecko } from "../src/data/coingecko";
import { loadMarketData } from "../src/data/market";
import { buildMarketResult } from "../src/report/market";

const cg = createCoinGecko();
const t0 = Date.now();
const res = buildMarketResult(await loadMarketData(cg));
const pct = (x: number | undefined) => (x === undefined ? "  -  " : `${(x * 100).toFixed(1)}%`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 16).replace("T", " ");

for (const a of res.assets) {
  console.log(`\n===== ${a.asset} =====`);
  const s = a.series;
  console.log(`points ${s.rawPoints}, duplicates dropped ${s.duplicatesDropped}, misaligned ${s.misaligned}, hours ${a.rows.length}, gaps ${s.gaps.length}${s.gaps.length ? " " + JSON.stringify(s.gaps.slice(0, 5).map((g) => [iso(g.from), g.hours])) : ""}`);
  for (const p of [a.stats.all, a.stats.early, a.stats.warm]) {
    console.log(`-- ${p.label}: ${iso(p.from)} → ${iso(p.to)}`);
    const v = p.vol;
    console.log(`  vol   high ${pct(v.shares.high)} normal ${pct(v.shares.normal)} low ${pct(v.shares.low)} unknown ${pct(v.shares.unknown)} | plain cut-offs: high ${pct(p.volPlain.high)} low ${pct(p.volPlain.low)} | changes/day mean ${v.changes.meanPerDay.toFixed(2)} max ${v.changes.maxPerDay} days>3: ${v.changes.daysOver3} | days ≤3: ${pct(v.changes.shareDaysWithin3)}`);
    const tr = p.trend;
    console.log(`  trend up ${pct(tr.shares.up)} ranging ${pct(tr.shares.ranging)} down ${pct(tr.shares.down)} unknown ${pct(tr.shares.unknown)} | changes/day mean ${tr.changes.meanPerDay.toFixed(2)} max ${tr.changes.maxPerDay} days>3: ${tr.changes.daysOver3} | days ≤3: ${pct(tr.changes.shareDaysWithin3)}`);
    const n = p.trendNoise;
    console.log(`  raw z: >+1 ${pct(n.above1)}  inside ${pct(n.inside)}  <−1 ${pct(n.below1)} (noise 16/68/16) | raw ±1 crossings/day ${n.rawCrossingsPerDay.toFixed(2)} | sd(z) ${n.sdZ.toFixed(2)}`);
    const se = p.sentiment;
    console.log(`  sentiment ${Object.entries(se.shares).map(([k, x]) => `${k} ${pct(x)}`).join(" ")} | changes/day max ${se.changes.maxPerDay}`);
  }
  const td = a.today;
  const L = td.last;
  console.log(`-- Today @ ${iso(td.t)}: σ ${(L.sigma! * 100).toFixed(3)}% pct ${L.volPct?.toFixed(1)} → ${L.vol}; z ${L.z?.toFixed(2)} → ${L.trend}; F&G ${L.fg} ${L.zone}`);
  const c = td.crowding;
  console.log(`  crowding (${c.label}): ${c.reading} F ${c.F?.toFixed(4)} — ${c.why}; Hyperliquid ${c.crossCheck?.rate8h?.toFixed(4)}; ΔOI24 ${c.dOI24?.toFixed(2)}%`);
  for (const v of c.venues) console.log(`    ${v.venue.padEnd(8)} ${v.symbol.padEnd(14)} raw ${v.rawRate} → ${v.rate8h?.toFixed(5)} /8h  OI ${(v.oiUsd / 1e6).toFixed(0)}M share ${pct(v.rawShare ?? undefined)} → weight ${pct(v.weight ?? undefined)} ${v.why}`);
}
console.log(`\nCoinGecko calls this run: ${cg.stats.real} real, ${cg.stats.cached} from cache. Took ${((Date.now() - t0) / 1000).toFixed(1)} s.`);
