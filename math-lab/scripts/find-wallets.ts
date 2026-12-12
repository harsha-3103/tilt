// pnpm find:wallets: picks active public Jupiter Perps traders from recent program activity.
// Saved to .cache/wallets.json (git-ignored): addresses stay out of the repo; the UI shows Wallet A/B/C.
import { createHelius, parseTx, positionPdas } from "../src/data/jupiter";
import { readJson, writeJson } from "../src/data/cache";
import { PERPS_PROGRAM } from "../../packages/core/src/adapters/jupiter/markets";

const h = createHelius();
const existing = readJson<{ wallets: string[] }>("wallets.json");
if (existing && !process.argv.includes("--refresh")) {
  console.log("already chosen:", existing.wallets.length, "wallets (use --refresh to pick again)");
  process.exit(0);
}

// 1. Recent program transactions, user-signed opens only (keepers sign executions).
const sigs = await h.rpc<{ signature: string; err: unknown }[]>("getSignaturesForAddress", [PERPS_PROGRAM, { limit: 1000 }]);
const traders = new Map<string, number>();
let looked = 0;
for (const s of sigs.filter((x) => !x.err)) {
  if (looked >= 250 || traders.size >= 40) break;
  looked++;
  const raw = await h.rpc<any>("getTransaction", [s.signature, { encoding: "base64", maxSupportedTransactionVersion: 1 }]);
  if (!raw) continue;
  const tx = parseTx(s.signature, raw);
  if (tx.instructions.some((i) => i.name === "instantIncreasePosition")) traders.set(tx.feePayer, (traders.get(tx.feePayer) ?? 0) + 1);
}
console.log(`looked at ${looked} recent transactions, ${traders.size} distinct traders opening positions`);

// 2. Size up each candidate: signatures on its position accounts (first page only, enough to rank).
const scored: { wallet: string; sigs: number; positions: number }[] = [];
for (const w of [...traders.keys()].slice(0, 25)) {
  let total = 0;
  let positions = 0;
  for (const p of positionPdas(w)) {
    const r = await h.rpc<unknown[]>("getSignaturesForAddress", [p.address, { limit: 1000 }]);
    total += r.length;
    if (r.length) positions++;
  }
  scored.push({ wallet: w, sigs: total, positions });
  console.log(`  candidate ${scored.length}: ${total} position signatures over ${positions} position accounts`);
}

// 3. Prefer real histories that the free Helius tier can load whole: 150-2500 transactions,
//    more than one position account (different markets or sides) first.
const pick = scored
  .filter((s) => s.sigs >= 150 && s.sigs <= 2500)
  .sort((a, b) => b.positions - a.positions || b.sigs - a.sigs)
  .slice(0, 3);
writeJson("wallets.json", { chosenAt: Date.now(), wallets: pick.map((p) => p.wallet), stats: pick.map(({ sigs, positions }) => ({ sigs, positions })) });
console.log(`chose ${pick.length}:`, pick.map((p, i) => `Wallet ${"ABC"[i]}: ${p.sigs} signatures, ${p.positions} position accounts`).join("; "));
console.log(`Helius calls: ${h.stats.real}`);
