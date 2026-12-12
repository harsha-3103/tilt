// GeckoTerminal onchain data through the CoinGecko Pro API (/onchain/...). Cached like everything else.
// Spec: v2.4.1 addendum Q7 / v3-minimal T3: historical intraday prices come from 1-minute pool candles.
import type { CoinGecko } from "./coingecko";

/** Jupiter Perps custody mints (packages/core markets.ts): the tokens Jupiter itself prices. */
export const MINTS = {
  SOL: "So11111111111111111111111111111111111111112",
  ETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", // Wormhole WETH
  BTC: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", // Wormhole WBTC
} as const;
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export interface PoolInfo {
  address: string;
  name: string;
  dex: string;
  reserveUsd: number;
  volume24hUsd: number;
  baseMint: string;
  quoteMint: string;
  createdAt: string | null;
}

interface PoolsResponse {
  data: {
    attributes: { address: string; name: string; reserve_in_usd: string; volume_usd: { h24: string }; pool_created_at: string | null };
    relationships: { base_token: { data: { id: string } }; quote_token: { data: { id: string } }; dex: { data: { id: string } } };
  }[];
}

const mintOf = (id: string) => id.replace(/^solana_/, "");

/** Top pools for a token (first page), as CoinGecko lists them. */
export async function tokenPools(cg: CoinGecko, mint: string): Promise<PoolInfo[]> {
  const r = await cg.get<PoolsResponse>(`/onchain/networks/solana/tokens/${mint}/pools?page=1`);
  return r.data.map((p) => ({
    address: p.attributes.address,
    name: p.attributes.name,
    dex: p.relationships.dex.data.id,
    reserveUsd: Number(p.attributes.reserve_in_usd),
    volume24hUsd: Number(p.attributes.volume_usd.h24),
    baseMint: mintOf(p.relationships.base_token.data.id),
    quoteMint: mintOf(p.relationships.quote_token.data.id),
    createdAt: p.attributes.pool_created_at,
  }));
}

export interface Candle {
  /** Minute start, ms. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

/**
 * Up to 1000 one-minute candles ending before `beforeSec`, priced in USD for `token` (base/quote).
 * Returned oldest first.
 */
export async function minuteCandles(cg: CoinGecko, pool: string, beforeSec: number, token: "base" | "quote" = "base"): Promise<Candle[]> {
  const r = await cg.get<{ data: { attributes: { ohlcv_list: [number, number, number, number, number, number][] } } }>(
    `/onchain/networks/solana/pools/${pool}/ohlcv/minute?aggregate=1&limit=1000&currency=usd&token=${token}&before_timestamp=${beforeSec}`,
  );
  return r.data.attributes.ohlcv_list.map(([t, o, h, l, c, v]) => ({ t: t * 1000, o, h, l, c, v })).sort((a, b) => a.t - b.t);
}

/**
 * Price at time t from 1-minute candles: the candle whose minute contains t, else the nearest candle
 * within ±3 minutes (its close if before t, its open if after). Null when none is that close.
 * Spec v3 T3: "null if no candle within ±3 min".
 */
export function priceAtMinute(candles: Candle[], t: number, tolMs = 3 * 60_000): { price: number; candleT: number; offMs: number } | null {
  let best: { price: number; candleT: number; offMs: number } | null = null;
  for (const c of candles) {
    if (t >= c.t && t < c.t + 60_000) return { price: c.c, candleT: c.t, offMs: 0 };
    const off = t < c.t ? c.t - t : t - (c.t + 60_000);
    if (off <= tolMs && (!best || off < best.offMs)) best = { price: t < c.t ? c.o : c.c, candleT: c.t, offMs: off };
  }
  return best;
}
