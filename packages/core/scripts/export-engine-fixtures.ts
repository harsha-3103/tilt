// Exports parity fixtures for packages/core/test/engine-parity.test.ts by running the MATH LAB's own
// code (imported read-only from math-lab/) on the data the lab already cached. No network: fetch is
// disabled before anything runs, so a cache miss fails loudly instead of spending API credits.
//
//   pnpm exec tsx packages/core/scripts/export-engine-fixtures.ts
//
// Writes (ALL git-ignored: they hold real, pseudonymised trading history or data derived from it):
//   test/fixtures/engine/wallets.json.gz   the 4 wallets' parsed transactions (every address and
//                                          signature → a stable pseudonym; amounts and times are real),
//                                          the market rows and SOL prices the lab used, and the lab's
//                                          episodes, facts and discovery on that input.
//   test/fixtures/engine/sim-null.json     the lab's null simulation calibrated on Wallet A, 200 histories.
//   test/fixtures/engine/local/*           720 days of CoinGecko hourly prices + the lab's replay of
//                                          them, and the raw-tx parse check.
// engine-parity.test.ts uses them when present and skips otherwise; engine-synthetic.test.ts runs the
// same comparisons everywhere on a synthetic wallet (scripts/make-synthetic-wallet.ts).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

globalThis.fetch = (() => {
  throw new Error("network disabled while exporting fixtures (cache miss?)");
}) as typeof fetch;

// ---- lab code, read-only ----
import { readJson, CACHE_DIR } from "../../../math-lab/src/data/cache";
import { createCoinGecko } from "../../../math-lab/src/data/coingecko";
import { loadMarketData } from "../../../math-lab/src/data/market";
import { createHelius, loadWalletHistory, parseTx as labParseTx } from "../../../math-lab/src/data/jupiter";
import { replayAsset as labReplay, fgPoints as labFgPoints, type HourRow } from "../../../math-lab/src/core/market/replay";
import { buildEpisodes as labBuildEpisodes, type InTx, type HistoryMeta } from "../../../math-lab/src/core/episodes/episodes";
import { episodeFacts as labEpisodeFacts, type PriceAt } from "../../../math-lab/src/core/facts/episode-facts";
import { runDiscovery as labRunDiscovery, rowsOf as labRowsOf } from "../../../math-lab/src/core/discovery/engine";
import { templateOf as labTemplateOf, calibrateNull as labCalibrateNull, nullHistory as labNullHistory, runNull as labRunNull } from "../../../math-lab/src/core/discovery/sim";
import { SOL_CANDLES_FROM, type WalletResult } from "../../../math-lab/src/report/wallet";
// ---- the port, for the raw-tx parse check only ----
import { parseTx as coreParseTx } from "../src/adapters/jupiter/parse-tx";
import { CUSTODIES, JLP_POOL, PERPS_PROGRAM } from "../src/adapters/jupiter/markets";

const OUT = fileURLToPath(new URL("../test/fixtures/engine/", import.meta.url));
mkdirSync(`${OUT}local`, { recursive: true });
const H = 3_600_000;
export const SEED = 7;
export const SIM = { histories: 200, seed: 100_000 };

// ---------- anonymisation ----------
const KEEP = new Set<string>([PERPS_PROGRAM, JLP_POOL, ...CUSTODIES.flatMap((c) => [c.custody, c.mint])]);
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,88}$/;
const pseudo = new Map<string, string>();
/** Stable pseudonym; the first 4 characters vary (episode ids use a signature's first 4). */
const anon = (s: string) => {
  let p = pseudo.get(s);
  if (!p) {
    p = `${pseudo.size.toString(36).padStart(5, "0")}anon`;
    pseudo.set(s, p);
  }
  return p;
};
const scrub = (v: unknown): unknown => {
  if (typeof v === "string") return B58.test(v) && /[A-Za-z]/.test(v) && !KEEP.has(v) ? anon(v) : v;
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x)]));
  return v;
};

// ---------- market (lab) ----------
const cg = createCoinGecko();
const data = await loadMarketData(cg);
const fg = labFgPoints(data.fearGreed);
const market: Record<string, Map<number, HourRow>> = {};
const replayOut: Record<string, HourRow[]> = {};
for (const a of ["SOL", "ETH", "BTC"] as const) {
  replayOut[a] = labReplay(data.hourly[a].points, fg).rows;
  market[a] = new Map(replayOut[a].map((r) => [r.t, r]));
}
writeFileSync(
  `${OUT}local/market.json.gz`,
  gzipSync(JSON.stringify({ attribution: "Powered by CoinGecko API", inputs: { hourly: Object.fromEntries((["SOL", "ETH", "BTC"] as const).map((a) => [a, data.hourly[a].points])), fearGreed: data.fearGreed }, expected: replayOut })),
);

// ---------- wallets (lab) ----------
const results = readJson<{ results: WalletResult[] }>("results/wallets.json")!.results;
const h = createHelius();
const wallets = [];
for (const w of results) {
  // The lab's own loader, cache only (fetch is disabled): the same parsed history Stage 2 used.
  const hist = await loadWalletHistory(h, w.wallet);
  if (!hist.complete) throw new Error(`${w.label}: cached history incomplete`);
  const txs: InTx[] = hist.txs;
  const metaReal: HistoryMeta = { wallet: w.wallet, positions: hist.positions, truncatedBefore: hist.truncatedBefore };
  const inputTxs = scrub(txs) as InTx[];
  const meta = scrub(metaReal) as HistoryMeta;
  const eps = labBuildEpisodes(inputTxs, meta);

  // Prices the lab used (SOL 1-min candles), keyed by the exact times episodeFacts asks for.
  const prices: Record<string, PriceAt | null> = {};
  const realFacts = w.facts;
  for (const e of w.episodes) {
    const f = realFacts[e.id]!;
    prices[`${e.asset}:${e.openAt}`] = f.chase.pNow;
    prices[`${e.asset}:${e.openAt - H}`] = f.chase.p60;
    for (const d of f.stopWideningDetail) prices[`${e.asset}:${d.t}`] = d.mark === null ? null : { price: d.mark, offMs: 0 };
  }
  const priceAt = (asset: string, t: number) => prices[`${asset}:${t}`] ?? null;
  // Only the market rows these episodes touch (the hour of each open).
  const rows: Record<string, HourRow[]> = {};
  for (const e of eps) {
    const r = market[e.asset]?.get(Math.floor(e.openAt / H) * H);
    if (r) (rows[e.asset] ??= []).some((x) => x.t === r.t) || rows[e.asset]!.push(r);
  }
  const ctx = { market, priceAt, priceFrom: { SOL: SOL_CANDLES_FROM }, tz: w.tz, historyStart: hist.truncatedBefore };
  const facts = Object.fromEntries(eps.map((e) => [e.id, labEpisodeFacts(e, eps, ctx)]));
  const discovery = labRunDiscovery(eps, facts, { seed: SEED, descriptiveOnly: new Set(["T4", "T5"]) });
  const label = w.isOwner ? "Owner" : w.label;
  wallets.push({ label, tz: w.tz, priceFrom: { SOL: SOL_CANDLES_FROM }, historyStart: hist.truncatedBefore, input: { txs: inputTxs, meta, rows, prices }, expected: { episodes: eps, facts, discovery } });
  console.log(`${label}: ${inputTxs.length} txs → ${eps.length} episodes; lab discovery labels ${discovery.tests.map((t) => t.coach.label).join(", ")}`);
}
writeFileSync(`${OUT}wallets.json.gz`, gzipSync(JSON.stringify({ note: "Anonymised: every address and signature is a pseudonym. Market rows and SOL prices: Data by CoinGecko.", seed: SEED, wallets })));

// ---------- null simulation (lab), small fixed-seed run ----------
const A = wallets.find((w) => w.label === "Wallet A")!;
const tpl = labTemplateOf(labRowsOf(A.expected.episodes, A.expected.facts));
const par = labCalibrateNull(tpl);
const nullRun = labRunNull(SIM.histories, (r) => labNullHistory(tpl, par, r), SIM.seed);
writeFileSync(`${OUT}sim-null.json`, JSON.stringify({ ...SIM, nullPar: par, result: nullRun }, null, 1));
console.log(`null sim (${SIM.histories} histories): any pattern ${(nullRun.anyPatternRate * 100).toFixed(1)}%`);

// ---------- raw-tx parse check: core parseTx vs lab parseTx on every cached transaction ----------
let checked = 0;
const diffs: string[] = [];
for (const f of readdirSync(`${CACHE_DIR}helius-tx`)) {
  const c = JSON.parse(readFileSync(`${CACHE_DIR}helius-tx/${f}`, "utf8")) as { request: string; response: never };
  const sig = c.request;
  if (!c.response) continue;
  const lab = labParseTx(sig, c.response) as InTx & { events: { missing?: string[] }[] };
  const core = coreParseTx(sig, c.response);
  // The lab also records which trailing fields an old event lacked; the episode builder never reads it.
  const labCmp = { ...lab, events: lab.events.map(({ missing: _m, ...e }) => e) };
  checked++;
  if (JSON.stringify(labCmp) !== JSON.stringify(core)) diffs.push(sig.slice(0, 10));
}
writeFileSync(`${OUT}local/parse-parity.json`, JSON.stringify({ checked, different: diffs.length, examples: diffs.slice(0, 10) }, null, 1));
console.log(`parse check: ${checked} cached transactions, ${diffs.length} differ`);
console.log(`calls: CoinGecko ${cg.stats.real} real / ${cg.stats.cached} cached; Helius ${h.stats.real} real / ${h.stats.cached} cached (real must be 0)`);
if (!existsSync(`${OUT}wallets.json.gz`)) process.exit(1);
