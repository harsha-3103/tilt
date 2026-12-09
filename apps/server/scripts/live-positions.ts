// LIVE check (network, uses .env keys): read a wallet's open Jupiter Perps positions + orders from chain,
// today's losses from its trade history, and its computed account value, then print them.
// Not part of `pnpm test`.
//
//   pnpm --filter @tilt/server live:positions [wallet] [time zone]
//
// Default wallet: the test wallet from the fixtures. Prints addresses and numbers, never keys.
import { computeAccountValue, unrealisedPnl } from "../src/services/account";
import { ATTRIBUTION, coinGeckoFromEnv, COIN_IDS } from "../src/services/coingecko";
import { heliusFromEnv } from "../src/services/helius";
import { createPositions } from "../src/services/positions";
import { createToday } from "../src/services/today";
import { loadEnv } from "../src/env";

loadEnv();
const wallet = process.argv[2] ?? "3kbKk6aTFXGVTbctiBjH3ndfMqDFz8yJonKSCGF9U2hW";
const tz = process.argv[3] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
const rpc = heliusFromEnv();
const cg = coinGeckoFromEnv();
const $ = (v: number) => `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

console.log(`wallet ${wallet}, day in ${tz}\n`);
const t0 = Date.now();
const { accounts, open } = await createPositions(rpc).get(wallet);
console.log(`Position accounts on chain: ${accounts.length} (${open.length} open), read in ${Date.now() - t0} ms`);

const raw = await cg.simplePrices(Object.values(COIN_IDS), 0);
const prices: Record<string, number> = {};
for (const [sym, id] of Object.entries(COIN_IDS)) if (raw[id]?.usd !== undefined) prices[sym] = raw[id]!.usd!;

for (const p of open) {
  const price = prices[p.asset];
  console.log(
    `  ${p.asset} ${p.side}  size ${$(p.sizeUsd)}  collateral ${$(p.collateralUsd)}  entry ${$(p.entryPrice)}` +
      `  stop ${p.stopPrice !== undefined ? $(p.stopPrice) : "none"}  target ${p.targetPrice !== undefined ? $(p.targetPrice) : "none"}` +
      (price !== undefined ? `  now ${$(price)}  uPnL ${$(unrealisedPnl(p, price))}` : "") +
      (p.partialOrders.length ? `  partial orders: ${p.partialOrders.map((o) => `${o.kind} ${$(o.triggerPrice)}`).join(", ")}` : ""),
  );
}
for (const a of accounts.filter((a) => a.sizeUsd === 0)) {
  console.log(`  (empty) ${a.asset} ${a.side} account ${a.address}, last change ${new Date(a.updateTime).toISOString()}`);
}

const today = await createToday(rpc).get(wallet, accounts, tz);
console.log(
  today.summary
    ? `\nToday: ${today.summary.lossesToday} losing trade(s)` +
        (today.summary.lastLossAt ? `, last loss ${new Date(today.summary.lastLossAt).toISOString()}` : "")
    : `\nToday: unknown (${today.reason})`,
);

const account = await computeAccountValue(cg, wallet, open, prices);
console.log(account.valueUsd !== undefined ? `Account value: ${$(account.valueUsd)} (${account.note})` : `Account value: unknown (${account.reason})`);
console.log(`\nPrices: ${Object.entries(prices).map(([s, p]) => `${s} ${$(p)}`).join(", ")}. ${ATTRIBUTION}`);
