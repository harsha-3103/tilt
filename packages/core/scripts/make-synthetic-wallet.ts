// Generates a SYNTHETIC Jupiter Perps history (no real data: every address, signature, price and
// amount is made up by a seeded RNG) for tests that must run everywhere, including CI:
//   test/fixtures/engine/synthetic-wallet.json
//
//   pnpm exec tsx packages/core/scripts/make-synthetic-wallet.ts
//
// With --demo it writes a SECOND synthetic history for the demo page's "Your record" panel:
//   test/fixtures/engine/demo-wallet.json  (another seed, same generator)
// with ONE planted effect: a trade opened within 15 min of a losing close is much more likely to end
// in a severe loss (a big adverse move), so the real engine can find the cooldown pattern. Without
// --demo the output is byte-for-byte what it was: the demo-only code draws no extra random numbers.
//
// The events have the same shape as core's parseTx output (Jupiter's own event fields, micro-USD
// strings), so buildEpisodes, episodeFacts and discovery run on it exactly as on a real wallet.
// Amounts are integers in micro-USD and every payout is collateral + PnL − fees, so each closed
// episode reconciles to the cent, like real ones.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DEMO = process.argv.includes("--demo");
const SEED = DEMO ? 20261214 : 20261212;
/** Demo only: chance that a trade opened within 15 min of a losing close gets a severe-loss move. */
const PLANTED_SEVERE = 0.6;
const H = 3_600_000;
const MIN = 60_000;
const DAY = 86_400_000;
const START = Date.UTC(2026, 5, 1); // 1 Jun 2026 (made up)
const WEEKS = 26;
const WALLET = "SYNTHETICwallet";
const KEEPER = "SYNTHETICkeeper";

// mulberry32: tiny, deterministic.
let s = SEED >>> 0;
const rand = () => {
  s = (s + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (a: number, b: number) => a + (b - a) * rand();
const chance = (p: number) => rand() < p;
const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-12)) * Math.cos(2 * Math.PI * rand());
const micro = (usd: number) => Math.round(usd * 1e6);
const str = (m: number) => String(m);

const POSITIONS = [
  { address: "synthPosSOLlongUSDC", asset: "SOL", side: "long" as const, collateral: "USDC", complete: true },
  { address: "synthPosSOLshortUSDC", asset: "SOL", side: "short" as const, collateral: "USDC", complete: true },
  { address: "synthPosETHlongUSDC", asset: "ETH", side: "long" as const, collateral: "USDC", complete: true },
];
const BASE = { SOL: 150, ETH: 3000 } as Record<string, number>;
/** A made-up hourly price path per asset. */
const path = (asset: string, t: number) => BASE[asset]! * (1 + 0.15 * Math.sin(t / (11 * DAY)) + 0.03 * Math.sin(t / (9 * H)) + 0.01 * Math.sin(t / (47 * MIN)));

let n = 0;
const sig = () => `${(n++).toString(36).padStart(6, "0")}synthSig`;
let slot = 300_000_000;
const txs: unknown[] = [];
const tx = (time: number, feePayer: string, events: unknown[], instructions: unknown[] = []) =>
  txs.push({ signature: sig(), slot: slot++, index: 0, time, failed: false, feePayer, instructions, events, cpiInstructions: 0 });

const rows: Record<string, unknown[]> = {};
const prices: Record<string, { price: number; offMs: number } | null> = {};
const priceAt = (asset: string, t: number) => {
  // ~5% of moments have no candle within ±3 min (exercises the "unknown" path).
  const p = chance(0.05) ? null : { price: Number(path(asset, t).toFixed(4)), offMs: 0 };
  prices[`${asset}:${t}`] = p;
};
const rowFor = (asset: string, t: number) => {
  const hour = Math.floor(t / H) * H;
  const list = (rows[asset] ??= []) as { t: number }[];
  if (list.some((r) => r.t === hour)) return;
  const sigma = between(0.003, 0.012);
  const volPct = Math.round(between(0, 100));
  const z = Number(between(-2, 2).toFixed(3));
  const fg = Math.round(between(5, 95));
  const zone = fg <= 30 ? "extreme_fear" : fg <= 45 ? "fear" : fg <= 55 ? "neutral" : fg <= 70 ? "greed" : "extreme_greed";
  list.push({
    t: hour, p: path(asset, hour), r: 0.001, sigma, warmup: false, volPct, volN: 8640,
    vol: volPct >= 70 ? "high" : volPct <= 30 ? "low" : "normal", volWhy: "synthetic",
    z, p24: path(asset, hour - 24 * H), sigma24: sigma * Math.sqrt(24),
    trend: z > 1 ? "up" : z < -1 ? "down" : "ranging", trendWhy: "synthetic",
    fg, zone, fgDay: Math.floor(hour / DAY) * DAY - DAY,
  });
};

let t = START;
let req = 0;
/** Demo only: when the last close was a loss (net, after fees), ms. */
let lastLossAt = -Infinity;
for (let day = 0; day < WEEKS * 7; day++) {
  const dayStart = START + day * DAY;
  if (chance(0.55)) continue; // no trading today
  t = Math.max(t, dayStart + between(6, 14) * H);
  const session = 1 + Math.floor(rand() * 4);
  for (let k = 0; k < session; k++) {
    const pos = POSITIONS[chance(0.75) ? (chance(0.6) ? 0 : 1) : 2]!;
    const long = pos.side === "long";
    const size = micro(between(50, 400) * (chance(0.1) ? 4 : 1));
    const col = Math.round(size / between(4, 15));
    const open = path(pos.asset, t);
    const openFee = Math.round(size * 0.0006);
    const key = `synthReq${req++}`;
    const ix = [] as unknown[];
    const withStop = chance(0.6);
    let stop = open * (long ? 1 - between(0.01, 0.04) : 1 + between(0.01, 0.04));
    if (withStop)
      ix.push({ name: "instantCreateTpsl", args: { params: { triggerPrice: str(micro(stop)), triggerAboveThreshold: !long, entirePosition: true, sizeUsdDelta: "0" } }, accounts: { position: pos.address, positionRequest: key } });
    priceAt(pos.asset, t);
    priceAt(pos.asset, t - H);
    rowFor(pos.asset, t);
    tx(t, WALLET, [{ name: "InstantIncreasePositionEvent", fields: { positionKey: pos.address, positionSizeUsd: str(size), sizeUsdDelta: str(size), collateralUsdDelta: str(col), price: str(micro(open)), feeUsd: str(openFee) } }], ix);

    let total = size, collateral = col, fees = openFee, inv = size / open;
    let tt = t + Math.round(between(1, 40)) * MIN;
    if (chance(0.2)) {
      // An add, at whatever the price is then (sometimes under water).
      const add = micro(between(30, 200));
      const addCol = Math.round(add / between(3, 10));
      const p = path(pos.asset, tt) * (1 + between(-0.02, 0.02));
      const fee = Math.round(add * 0.0006);
      total += add;
      collateral += addCol;
      fees += fee;
      inv += add / p;
      tx(tt, WALLET, [{ name: "InstantIncreasePositionEvent", fields: { positionKey: pos.address, positionSizeUsd: str(total), sizeUsdDelta: str(add), collateralUsdDelta: str(addCol), price: str(micro(p)), feeUsd: str(fee) } }]);
      tt += Math.round(between(2, 30)) * MIN;
    }
    if (withStop && chance(0.25)) {
      // Move the stop: cancel + re-create in one transaction (Jupiter's move), sometimes wider.
      const to = stop * (long ? 1 - between(-0.01, 0.02) : 1 + between(-0.01, 0.02));
      const key2 = `synthReq${req++}`;
      priceAt(pos.asset, tt);
      tx(tt, WALLET, [], [
        { name: "closePositionRequest2", args: {}, accounts: { position: pos.address, positionRequest: key } },
        { name: "instantCreateTpsl", args: { params: { triggerPrice: str(micro(to)), triggerAboveThreshold: !long, entirePosition: true, sizeUsdDelta: "0" } }, accounts: { position: pos.address, positionRequest: key2 } },
      ]);
      stop = to;
      tt += Math.round(between(2, 30)) * MIN;
    }

    // Close. PnL from the entry (harmonic average, as Jupiter) to a made-up exit move.
    const entry = total / inv;
    let exit = entry * (1 + gauss() * 0.04 + (long ? 0.002 : -0.002));
    if (DEMO && t - lastLossAt <= 15 * MIN && chance(PLANTED_SEVERE)) {
      // The planted effect: right after a loss, the move goes against the trader by 60-90% of the
      // collateral's worth (severe: at least half the collateral lost; sometimes a liquidation).
      const adverse = (collateral / total) * between(0.6, 0.9);
      exit = entry * (long ? 1 - adverse : 1 + adverse);
    }
    const pnl = Math.round(total * (long ? (exit - entry) / entry : (entry - exit) / entry));
    const closeFee = Math.round(total * 0.0006);
    tt += Math.round(between(5, 180)) * MIN;
    if (collateral + pnl - fees - closeFee <= Math.round(collateral * 0.05)) {
      // Liquidated: collateral is gone; the event's loss covers it exactly (fees included).
      const liqFee = Math.round(total * 0.001);
      const loss = collateral - fees - liqFee;
      lastLossAt = tt;
      tx(tt, KEEPER, [{ name: "LiquidateFullPositionEvent", fields: { positionKey: pos.address, positionSizeUsd: "0", sizeUsdDelta: str(total), hasProfit: false, pnlDelta: str(Math.max(0, loss)), transferAmountUsd: "0", price: str(micro(exit)), feeUsd: "0", liquidationFeeUsd: str(liqFee), positionPrice: str(micro(entry)) } }]);
    } else {
      fees += closeFee;
      const paid = collateral + pnl - fees;
      const byKeeper = withStop && chance(0.3);
      if (paid < collateral) lastLossAt = tt; // a net loss after fees
      tx(tt, byKeeper ? KEEPER : WALLET, [{ name: "InstantDecreasePositionEvent", fields: { positionKey: pos.address, positionSizeUsd: "0", sizeUsdDelta: str(total), hasProfit: pnl >= 0, pnlDelta: str(Math.abs(pnl)), transferAmountUsd: str(paid), price: str(micro(exit)), feeUsd: str(closeFee), positionPrice: str(micro(entry)) } }]);
    }
    // Next trade: sometimes straight after (inside the 15-minute window), sometimes later.
    t = tt + (chance(0.3) ? Math.round(between(1, 14)) * MIN : Math.round(between(20, 240)) * MIN);
  }
}

const out = {
  note: DEMO
    ? `SYNTHETIC (demo): generated by packages/core/scripts/make-synthetic-wallet.ts --demo from a seeded RNG. No real wallet, transaction, price or amount. One planted effect: trades opened within 15 min of a losing close get a severe-loss move ${PLANTED_SEVERE * 100}% of the time.`
    : "SYNTHETIC: generated by packages/core/scripts/make-synthetic-wallet.ts from a seeded RNG. No real wallet, transaction, price or amount.",
  seed: SEED,
  label: "Synthetic",
  tz: "UTC",
  priceFrom: { SOL: START },
  historyStart: null,
  input: { txs, meta: { wallet: WALLET, positions: POSITIONS, truncatedBefore: null }, rows, prices },
};
const file = DEMO ? "demo-wallet.json" : "synthetic-wallet.json";
writeFileSync(fileURLToPath(new URL(`../test/fixtures/engine/${file}`, import.meta.url)), JSON.stringify(out));
console.log(`${file}: ${txs.length} transactions`);
