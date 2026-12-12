// CoinGecko Pro (Analyst) client for the lab. Cached to disk, rate-limited, counts real calls.
// The key travels only in a header and is scrubbed from every error. Data by CoinGecko.
import { secret } from "./env";
import { readCache, writeCache } from "./cache";

const BASE = "https://pro-api.coingecko.com/api/v3";
/** 500 calls/min allowed; we stay well under it. */
const MIN_GAP_MS = 250;

export const ATTRIBUTION = "Data by CoinGecko";
export const COIN_IDS = { SOL: "solana", ETH: "ethereum", BTC: "bitcoin" } as const;
export type Asset = keyof typeof COIN_IDS;
export const ASSETS: Asset[] = ["SOL", "ETH", "BTC"];

export interface CallStats {
  real: number;
  cached: number;
}

export function createCoinGecko() {
  const stats: CallStats = { real: 0, cached: 0 };
  let last = 0;
  let key: string | undefined;

  async function get<T>(path: string, opts: { noCache?: boolean } = {}): Promise<T> {
    if (!opts.noCache) {
      const hit = readCache<T>("coingecko", path);
      if (hit !== undefined) {
        stats.cached++;
        return hit;
      }
    }
    key ??= secret("COINGECKO_API_KEY");
    const scrub = (s: string) => s.split(key!).join("***");
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = last + MIN_GAP_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      stats.real++;
      const res = await fetch(BASE + path, { headers: { "x-cg-pro-api-key": key, accept: "application/json" } });
      if (res.ok) {
        const json = (await res.json()) as T;
        writeCache("coingecko", path, json);
        return json;
      }
      const body = scrub((await res.text().catch(() => "")).slice(0, 200));
      if (res.status !== 429 && res.status < 500) throw new Error(`CoinGecko ${path.split("?")[0]} → ${res.status} ${body}`);
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
    throw new Error(`CoinGecko ${path.split("?")[0]}: gave up after retries`);
  }

  return { get, stats };
}

export type CoinGecko = ReturnType<typeof createCoinGecko>;

// ---------- the endpoints the lab uses ----------

export interface MarketChart {
  prices: [number, number][];
  market_caps: [number, number][];
  total_volumes: [number, number][];
}

/** One ≤90-day window of hourly points (spec: 91 days would switch to daily). */
export const rangeHourly = (cg: CoinGecko, id: string, fromSec: number, toSec: number) =>
  cg.get<MarketChart>(`/coins/${id}/market_chart/range?vs_currency=usd&from=${fromSec}&to=${toSec}`);

export interface DerivTicker {
  market: string;
  symbol: string;
  index_id: string | null;
  coin_id?: string | null;
  price: string;
  contract_type: string;
  funding_rate: number | null;
  open_interest: number | null;
  volume_24h: number | null;
  last_traded_at: number | null;
  expired_at: unknown;
}

export interface Underlying {
  id: string;
  symbol: string;
  open_interest: number | null;
  open_interest_change_percentage_1h: number | null;
  open_interest_change_percentage_24h: number | null;
  funding_rate: number | null;
}
