// Account value = tokens in the wallet (CoinGecko onchain balances) + equity in open Perps positions.
// Perps equity per position = collateral + unrealised PnL at the current CoinGecko price.
//
// APPROXIMATE, on purpose and on the record: it EXCLUDES borrow fees accrued since the position
// opened and the fee to close. Both would lower the number a little. /v1/context says so in its
// notes, so the UI can show "about $X".
//
// The trader can set a manual value (PUT /v1/account); it overrides everything above.
import { eq } from "drizzle-orm";
import type { PositionWithOrders } from "@tilt/core";
import type { Db } from "../db/client";
import { users } from "../db/schema";
import type { CoinGecko } from "./coingecko";
import { WALLET_BALANCES_TTL_MS } from "../config";
export { WALLET_BALANCES_TTL_MS };

export const APPROX_NOTE = "about: excludes borrow fees and closing fees on open positions";

export type AccountValue =
  | { valueUsd: number; source: "manual"; note: string }
  | { valueUsd: number; source: "computed"; walletUsd: number; perpsEquityUsd: number; note: string }
  | { valueUsd?: undefined; reason: string };

/** Unrealised PnL in USD. Long gains when price rises above entry; short when it falls. */
export function unrealisedPnl(p: Pick<PositionWithOrders, "side" | "sizeUsd" | "entryPrice">, price: number): number {
  const move = (price - p.entryPrice) / p.entryPrice;
  return p.sizeUsd * (p.side === "long" ? move : -move);
}

/**
 * The computed value (no manual override). `positions` undefined = we couldn't read them;
 * `prices` = USD per symbol. Any missing input = no value, with the reason.
 */
export async function computeAccountValue(
  cg: CoinGecko,
  wallet: string,
  positions: PositionWithOrders[] | undefined,
  prices: Record<string, number> | undefined,
): Promise<AccountValue> {
  if (!positions) return { reason: "positions unavailable, so perps equity is unknown (you can set the value by hand)" };
  let perpsEquityUsd = 0;
  for (const p of positions) {
    const price = prices?.[p.asset];
    if (price === undefined) return { reason: `no current ${p.asset} price, so that position's PnL is unknown` };
    perpsEquityUsd += p.collateralUsd + unrealisedPnl(p, price);
  }

  let walletUsd: number;
  try {
    const raw = await cg.walletBalances(wallet, WALLET_BALANCES_TTL_MS);
    walletUsd = Number(raw.data.attributes.total_value_usd);
    if (!Number.isFinite(walletUsd)) throw new Error("no total_value_usd");
  } catch (e) {
    return { reason: `wallet balances unavailable: ${String(e).slice(0, 120)}` };
  }
  return { valueUsd: walletUsd + perpsEquityUsd, source: "computed", walletUsd, perpsEquityUsd, note: APPROX_NOTE };
}

export function createAccount(db: Db, cg: CoinGecko) {
  async function manualValue(userId: string): Promise<number | null> {
    const [u] = await db.select({ v: users.manualAccountValueUsd }).from(users).where(eq(users.id, userId)).limit(1);
    return u?.v ?? null;
  }

  return {
    manualValue,

    async setManualValue(userId: string, valueUsd: number | null): Promise<void> {
      await db.update(users).set({ manualAccountValueUsd: valueUsd }).where(eq(users.id, userId));
    },

    /** The trader's manual value if set, otherwise the computed one. */
    async value(
      userId: string,
      wallet: string,
      positions: PositionWithOrders[] | undefined,
      prices: Record<string, number> | undefined,
    ): Promise<AccountValue> {
      const manual = await manualValue(userId);
      if (manual !== null) return { valueUsd: manual, source: "manual", note: "set by you" };
      return computeAccountValue(cg, wallet, positions, prices);
    },
  };
}

export type Account = ReturnType<typeof createAccount>;
