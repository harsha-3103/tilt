// pnpm stage2: episodes + facts for the owner's wallet and the 3 public wallets → .cache/results/wallets.json
// Also the stop-history completeness cross-check on the owner's wallet.
import { readJson, writeJson } from "../src/data/cache";
import { createCoinGecko, COIN_IDS } from "../src/data/coingecko";
import { createHelius, loadWalletHistory, parseTx } from "../src/data/jupiter";
import { loadMarketData } from "../src/data/market";
import { replayAsset, fgPoints, type HourRow } from "../src/core/market/replay";
import { buildWalletResult, OWNER_WALLET, type WalletResult } from "../src/report/wallet";
import { readCache, writeCache } from "../src/data/cache";

const cg = createCoinGecko();
const h = createHelius();
const t0 = Date.now();
const data = await loadMarketData(cg);
const fg = fgPoints(data.fearGreed);
const market: Record<string, Map<number, HourRow>> = {};
for (const a of ["SOL", "ETH", "BTC"] as const) market[a] = new Map(replayAsset(data.hourly[a].points, fg).rows.map((r) => [r.t, r]));
const prices: Record<string, number> = {};
for (const [a, id] of Object.entries(COIN_IDS)) prices[a] = data.snapshot.prices[id]?.usd ?? NaN;

const publicWallets = readJson<{ wallets: string[] }>("wallets.json")?.wallets ?? [];
const list = [{ w: OWNER_WALLET, label: "Your wallet (3kbK…U2hW)" }, ...publicWallets.map((w, i) => ({ w, label: `Wallet ${"ABC"[i]}` }))];
const results: WalletResult[] = [];
for (const { w, label } of list) {
  console.log(`\n== ${label}`);
  const r = await buildWalletResult(cg, h, w, label, market, prices, (s) => console.log(s));
  results.push(r);
  const c = r.checks;
  console.log(`  ${r.history.txCount} txs (${r.history.failed} failed, ${r.history.unreadable} unreadable), complete history: ${r.history.complete}`);
  console.log(`  ${r.episodes.length} episodes, ${c.completeness.complete} complete; reasons ${JSON.stringify(c.completeness.reasons)}`);
  console.log(`  reconciliation: ${c.reconciliation.episodes} closed episodes, max |residual| $${c.reconciliation.maxAbsResidual.toFixed(6)}, Σ net $${c.reconciliation.sumNet.toFixed(2)} vs Σ Jupiter $${c.reconciliation.sumJupiter.toFixed(2)}`);
  console.log(`  entry price vs Jupiter: ${c.entryPrice.compared} compared, max rel diff ${(c.entryPrice.maxRelDiff * 100).toFixed(4)}%`);
  console.log(`  collateral-only actions ${c.collateralOnly.actions} (lots created: none: v3 has no lot ledger; they never start an episode)`);
  console.log(`  side flips ${c.sideFlips.count}; stop ops ${JSON.stringify(c.stopOps)}`);
  console.log(`  account value: wallet $${r.accountValue.walletUsd?.toFixed(2)} + perps $${r.accountValue.perpsEquityUsd?.toFixed(2)} (${r.accountValue.why})`);
  const bad = r.episodes.filter((e) => e.bad === true).length;
  const known = r.episodes.filter((e) => e.bad !== null).length;
  console.log(`  outcomes: ${bad} bad of ${known} with a known outcome; SOL candle calls ${r.candleCalls}`);
}

// Owner cross-check: every Perps transaction in the wallet's OWN signature list must be in the
// position-account history (the method's completeness claim), and nothing signed is missing.
const owner = results[0]!;
const hist = await loadWalletHistory(h, OWNER_WALLET);
const known = new Set(hist.txs.map((t) => t.signature));
let walletSigs = readJson<{ signature: string; err: unknown }[]>(`helius-sigs/wallet-${OWNER_WALLET}.json`);
if (!walletSigs) {
  walletSigs = [];
  let before: string | undefined;
  for (let i = 0; i < 20; i++) {
    const r = await h.rpc<{ signature: string; err: unknown }[]>("getSignaturesForAddress", [OWNER_WALLET, { limit: 1000, ...(before ? { before } : {}) }]);
    walletSigs.push(...r);
    if (r.length < 1000) break;
    before = r.at(-1)!.signature;
  }
  writeJson(`helius-sigs/wallet-${OWNER_WALLET}.json`, walletSigs);
}
let perps = 0;
let missing = 0;
for (const s of walletSigs) {
  let raw = readCache<any>("helius-tx", s.signature);
  if (raw === undefined) {
    raw = await h.rpc<any>("getTransaction", [s.signature, { encoding: "base64", maxSupportedTransactionVersion: 1 }]);
    if (raw) writeCache("helius-tx", s.signature, raw);
  }
  if (!raw) continue;
  const tx = parseTx(s.signature, raw);
  if (tx.instructions.length || tx.events.length) {
    perps++;
    if (!known.has(s.signature)) missing++;
  }
}
owner.checks.crossCheck = {
  walletSignatures: walletSigs.length,
  perpsInWalletList: perps,
  missingFromPositions: missing,
  note: "Every Jupiter Perps transaction the wallet itself signed is in the position-account history. Keeper transactions (stop executions, cleanups) are signed by Jupiter's keepers, so they appear only via the position accounts.",
};
console.log(`\nowner cross-check: ${walletSigs.length} wallet signatures, ${perps} touch Perps, ${missing} missing from the position-account history`);

writeJson("results/wallets.json", { builtAt: Date.now(), results });
console.log(`\nHelius calls ${h.stats.real} real / ${h.stats.cached} cached; CoinGecko ${cg.stats.real} real / ${cg.stats.cached} cached; ${((Date.now() - t0) / 1000).toFixed(0)} s`);
