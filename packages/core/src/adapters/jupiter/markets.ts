// Jupiter Perps markets: the ONE place to add a market.
// Verified on chain 9 Dec 2026: the Perps program owns one pool (JLP) with these six custodies.
// To add a market: read the new custody account (bytes 40..72 = mint) and append a line below.
// A position that doesn't match anything here gets asset "unknown". We never guess.
import { PublicKey } from "@solana/web3.js";
import type { Side } from "../../action";

export const PERPS_PROGRAM = "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu";
export const JLP_POOL = "5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq";

export interface Custody {
  symbol: string;
  custody: string;
  mint: string;
  decimals: number;
  /** Stablecoins are collateral for shorts (and pre-swaps), not tradeable markets. */
  stable: boolean;
}

export const CUSTODIES: Custody[] = [
  { symbol: "SOL", custody: "7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz", mint: "So11111111111111111111111111111111111111112", decimals: 9, stable: false },
  { symbol: "ETH", custody: "AQCGyheWPLeo6Qp9WpYS9m3Qj479t7R636N9ey1rEjEn", mint: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", decimals: 8, stable: false },
  { symbol: "BTC", custody: "5Pv3gM9JrFFH883SWAhvJC9RPYmo8UNxuFtv5bMMALkm", mint: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", decimals: 8, stable: false },
  { symbol: "USDC", custody: "G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, stable: true },
  { symbol: "USDT", custody: "4vkNeXiYEUizLdrpdPS1eC2mccyM4NUPRtERrk6ZETkk", mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", decimals: 6, stable: true },
  { symbol: "JUPUSD", custody: "DdwY1ELc9rRK7xNL3hTXabSFBmVrTPpfsUZSv2Y3LL1U", mint: "JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD", decimals: 6, stable: true },
];

export const custodyByAddress = (addr: string) => CUSTODIES.find((c) => c.custody === addr);

export interface PositionKey {
  asset: string;
  side: Side;
  collateral: Custody;
}

const PROGRAM_KEY = new PublicKey(PERPS_PROGRAM);
const POOL_KEY = new PublicKey(JLP_POOL);
const SEED = new TextEncoder().encode("position");
const SIDE_BYTE: Record<Side, number> = { long: 1, short: 2 }; // matches the IDL's Side enum

// Cache per owner: the doorway sees the same wallet over and over, and each PDA costs a few hashes.
const cache = new Map<string, Map<string, PositionKey>>();

/**
 * Which market and side does this position account belong to?
 * The position address is derived from (owner, pool, custody, collateral custody, side), so we try
 * every combination from CUSTODIES. This works even when the custody account sits in a lookup
 * table we can't read, because the position account itself is always in the message.
 */
export function identifyPosition(owner: string, position: string): PositionKey | undefined {
  let table = cache.get(owner);
  if (!table) {
    table = new Map();
    const ownerKey = new PublicKey(owner);
    for (const market of CUSTODIES.filter((c) => !c.stable)) {
      // Longs post the asset itself as collateral; shorts post a stablecoin.
      const collaterals = [market, ...CUSTODIES.filter((c) => c.stable)];
      for (const collateral of collaterals) {
        for (const side of ["long", "short"] as const) {
          const [pda] = PublicKey.findProgramAddressSync(
            [
              SEED,
              ownerKey.toBytes(),
              POOL_KEY.toBytes(),
              new PublicKey(market.custody).toBytes(),
              new PublicKey(collateral.custody).toBytes(),
              Uint8Array.of(SIDE_BYTE[side]),
            ],
            PROGRAM_KEY,
          );
          table.set(pda.toBase58(), { asset: market.symbol, side, collateral });
        }
      }
    }
    cache.set(owner, table);
  }
  return table.get(position);
}
