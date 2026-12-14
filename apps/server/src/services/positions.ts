// The trader's Jupiter Perps positions and their stop / target orders, read from chain.
// Two Helius calls per wallet (all Position accounts, all PositionRequest accounts, both filtered by
// owner), decoded by core. Cached 15 s: a trader clicking around jup.ag shouldn't cost a call per click.
import bs58 from "bs58";
import {
  attachOrders,
  decodePosition,
  decodeTriggerOrder,
  PERPS_PROGRAM,
  POSITION_REQUEST_TAG,
  POSITION_TAG,
  type FactPosition,
  type OnchainPosition,
  type PositionWithOrders,
  type TriggerOrder,
} from "@tilt/core";
import type { Rpc } from "./helius";
import { POSITIONS_TTL_MS } from "../config";
export { POSITIONS_TTL_MS };


/** Both account types start with an 8-byte tag, then the owner's 32-byte address. */
const filters = (tagHex: string, owner: string) => [
  { memcmp: { offset: 0, bytes: bs58.encode(Buffer.from(tagHex, "hex")) } },
  { memcmp: { offset: 8, bytes: owner } },
];

type GpaResult = { pubkey: string; account: { data: [string, string] } }[];

export interface WalletPositions {
  /** Every Position account the wallet has, open or empty (history reads them too). */
  accounts: OnchainPosition[];
  /** Open positions (size > 0) with their stop / target. */
  open: PositionWithOrders[];
  fetchedAt: number;
}

export function createPositions(rpc: Rpc, now: () => number = Date.now) {
  const cache = new Map<string, { value: Promise<WalletPositions>; at: number }>();

  async function load(wallet: string): Promise<WalletPositions> {
    const at = now();
    const [positions, requests] = await Promise.all([
      rpc<GpaResult>("getProgramAccounts", [PERPS_PROGRAM, { encoding: "base64", filters: filters(POSITION_TAG, wallet) }]),
      rpc<GpaResult>("getProgramAccounts", [PERPS_PROGRAM, { encoding: "base64", filters: filters(POSITION_REQUEST_TAG, wallet) }]),
    ]);
    const bytes = (a: GpaResult[number]) => Buffer.from(a.account.data[0], "base64");
    const accounts = positions.map((a) => decodePosition(a.pubkey, bytes(a)));
    const orders = requests.map((a) => decodeTriggerOrder(a.pubkey, bytes(a))).filter((o): o is TriggerOrder => !!o);
    return { accounts, open: attachOrders(accounts, orders), fetchedAt: at };
  }

  return {
    /** Cached per wallet for 15 s. A failed load isn't cached: the next call tries again. */
    get(wallet: string): Promise<WalletPositions> {
      const hit = cache.get(wallet);
      if (hit && now() - hit.at < POSITIONS_TTL_MS) return hit.value;
      const value = load(wallet);
      cache.set(wallet, { value, at: now() });
      value.catch(() => cache.delete(wallet));
      return value;
    },
  };
}

export type Positions = ReturnType<typeof createPositions>;

/** The shape facts need (core's FactPosition). */
export const toFactPosition = (p: PositionWithOrders): FactPosition => ({
  asset: p.asset,
  side: p.side,
  sizeUsd: p.sizeUsd,
  entryPrice: p.entryPrice,
  collateralUsd: p.collateralUsd,
  ...(p.stopPrice !== undefined ? { stopPrice: p.stopPrice } : {}),
  ...(p.targetPrice !== undefined ? { targetPrice: p.targetPrice } : {}),
});
