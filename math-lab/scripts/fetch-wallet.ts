// pnpm fetch:wallet <WALLET> [--refresh]: loads a wallet's full Jupiter Perps history into .cache.
import { createHelius, loadWalletHistory } from "../src/data/jupiter";

const wallet = process.argv[2];
if (!wallet) throw new Error("usage: pnpm fetch:wallet <WALLET> [--refresh]");
const h = createHelius();
const hist = await loadWalletHistory(h, wallet, { refresh: process.argv.includes("--refresh"), log: console.log });
const count = new Map<string, number>();
for (const t of hist.txs) for (const i of t.instructions) count.set(i.name, (count.get(i.name) ?? 0) + 1);
const ev = new Map<string, number>();
for (const t of hist.txs) for (const e of t.events) ev.set(e.name, (ev.get(e.name) ?? 0) + 1);
console.log(`${hist.txs.length} transactions (${hist.txs.filter((t) => t.failed).length} failed), complete: ${hist.complete}`);
console.log("instructions:", Object.fromEntries(count));
console.log("events:", Object.fromEntries(ev));
console.log("CPI perps instructions:", hist.txs.reduce((s, t) => s + t.cpiInstructions, 0));
console.log("notes:", hist.notes);
console.log(`Helius calls: ${h.stats.real} real, ${h.stats.cached} cached`);
