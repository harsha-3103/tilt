// Builds the demo page's bundled data (packages/core/demo/). Run: pnpm --filter @tilt/extension demo:data
//
//   txs.json       REAL Jupiter transactions (from packages/core/test/fixtures), serialized to the exact
//                  bytes a wallet would be asked to sign, plus where the Perps instruction's data sits,
//                  so the demo can change amounts/prices in place and the real decoder still runs.
//   findings.json  The demo trader's record: the real engine (buildFindings) on the SYNTHETIC demo
//                  wallet (fixtures/engine/demo-wallet.json, from make-synthetic-wallet.ts --demo: one
//                  planted cooldown effect). Never real wallet data. A test checks it matches a fresh run.
//   history.json   The demo trader's past trades (facts at each open, for rule backtests) and 3 trade
//                  replays drawn on the demo's own SYNTHETIC price path. A test checks it matches a fresh run.
//   snapshot.json  Market weather for when /v1/weather can't be reached. Taken from the live server
//                  (DEMO_SNAPSHOT_URL) if given, else from the synthetic fixture's last replayed hour.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import bs58 from "bs58";
import { buildFindings, engine } from "@tilt/core";
import { loadFixture, toBytes } from "../../../packages/core/test/helpers/fixtures";
import { contextOf, type WalletInput } from "../../../packages/core/test/helpers/engine";
import { demoHistory } from "../lib/demo-page/history";

const OUT = new URL("../../../packages/core/demo/", import.meta.url);
mkdirSync(OUT, { recursive: true });
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

// ---- real transactions ----
const PERPS = "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu";
const FILES = { open: "open-2D41JoPR.json", setStop: "set-stop-5HDYvnif.json", moveStop: "move-stop-2H2N4sZy.json", close: "close-9W5ggXPE.json" } as const;

function patchable(file: string, ixName: string) {
  const fx = loadFixture(file);
  const bytes = toBytes(fx);
  const m = fx.tx.transaction.message;
  const ix = (m.instructions as { programIdIndex: number; data: string }[]).filter((i) => m.accountKeys[i.programIdIndex] === PERPS).at(-1)!;
  const data = bs58.decode(ix.data);
  // The instruction's data appears exactly once in the serialized bytes: that's where we patch.
  const at: number[] = [];
  for (let i = 0; i + data.length <= bytes.length; i++) if (data.every((b, j) => bytes[i + j] === b)) at.push(i);
  if (at.length !== 1) throw new Error(`${file}: instruction data found ${at.length} times`);
  return { source: file, signature: fx.signature, instruction: ixName, bytes: b64(bytes), dataOffset: at[0]! };
}

const txs = {
  open: patchable(FILES.open, "instantIncreasePosition"),
  setStop: patchable(FILES.setStop, "instantCreateTpsl"),
  moveStop: patchable(FILES.moveStop, "instantCreateTpsl"),
  close: patchable(FILES.close, "instantDecreasePosition2"),
};
writeFileSync(new URL("txs.json", OUT), JSON.stringify(txs, null, 2) + "\n");

// ---- the demo trader's record (synthetic) ----
const W = JSON.parse(readFileSync(new URL("../../../packages/core/test/fixtures/engine/demo-wallet.json", import.meta.url), "utf8")) as WalletInput & { seed: number; note: string };
export const DEMO_SEED = 20261213;
const eps = engine.buildEpisodes(W.input.txs, W.input.meta);
const ctx = contextOf(W);
const facts = Object.fromEntries(eps.map((e) => [e.id, engine.episodeFacts(e, eps, ctx)]));
const times = W.input.txs.map((t) => t.time);
const last = Math.max(...times);
const findings = buildFindings({
  episodes: eps,
  facts,
  now: last,
  seed: DEMO_SEED,
  timeZone: W.tz,
  history: { transactions: W.input.txs.length, truncated: false, from: Math.min(...times), to: last },
});
writeFileSync(new URL("findings.json", OUT), JSON.stringify({ note: W.note, findings }, null, 2) + "\n");

// ---- the demo trader's past trades (rule backtests) + 3 replays on the demo's OWN synthetic prices ----
const history = demoHistory(eps, facts, `${W.note} Replay prices are the same made-up price path, never real prices.`, last);
writeFileSync(new URL("history.json", OUT), JSON.stringify(history) + "\n");

// ---- market snapshot (used only when /v1/weather can't be reached) ----
async function snapshot() {
  const url = process.env.DEMO_SNAPSHOT_URL;
  if (url) {
    const r = await fetch(`${url.replace(/\/$/, "")}/v1/weather`);
    if (r.ok) return { source: "server", ...((await r.json()) as object) };
    console.warn(`snapshot: ${url} answered ${r.status}; using the synthetic fixture`);
  }
  // Fallback: the synthetic fixture's last replayed SOL hour (made-up prices, labelled as such).
  const rows = W.input.rows.SOL!;
  const row = rows[rows.length - 1]!;
  return {
    source: "synthetic",
    at: row.t,
    assets: { SOL: { price: row.p, hourAt: row.t, volatility: row.vol === "unknown" ? null : row.vol, trend: row.trend === "unknown" ? null : row.trend, mood: row.zone, sigma: row.warmup ? null : row.sigma } },
  };
}
writeFileSync(new URL("snapshot.json", OUT), JSON.stringify(await snapshot(), null, 2) + "\n");
console.log("demo data written to", OUT.pathname);
