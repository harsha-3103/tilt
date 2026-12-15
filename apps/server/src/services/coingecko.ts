// CoinGecko Pro API. The ONLY file that reads COINGECKO_API_KEY.
// - Caching: each URL is kept for its own TTL, and identical calls in flight share one request.
// - Retry: 429 / 5xx / network errors are retried with backoff (Retry-After respected). 4xx are not.
// - The key travels only in a header and is scrubbed from every error message.
// - Anything shown to clients carries ATTRIBUTION. Data is shown, never used to train models.
import { required } from "../env";
import { MAX_CACHE_ENTRIES, UNDERLYINGS_PER_PAGE } from "../config";
export { MAX_CACHE_ENTRIES, UNDERLYINGS_PER_PAGE };

export const ATTRIBUTION = "Powered by CoinGecko API";
export const withAttribution = <T extends object>(data: T) => ({ ...data, attribution: ATTRIBUTION });

const BASE = "https://pro-api.coingecko.com/api/v3";

/** Our assets -> CoinGecko coin ids. Add a line here when markets.ts gets a new market. */
export const COIN_IDS: Record<string, string> = { SOL: "solana", ETH: "ethereum", BTC: "bitcoin" };

export interface CoinGeckoOptions {
  apiKey: string;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Attempts per call, including the first. */
  attempts?: number;
}

export class CoinGeckoError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}


export function createCoinGecko(opts: CoinGeckoOptions) {
  const { apiKey } = opts;
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const attempts = opts.attempts ?? 3;
  const scrub = (s: string) => s.split(apiKey).join("***");

  const cache = new Map<string, { at: number; value: unknown }>();
  const inFlight = new Map<string, Promise<unknown>>();
  let calls = 0;
  /** How long CoinGecko asked us to wait after a 429. */
  let retryAfter = 2000;

  async function fetchOnce(path: string): Promise<unknown> {
    let lastError: Error = new Error("no attempt made");
    for (let i = 0; i < attempts; i++) {
      if (i > 0) await sleep(lastError instanceof CoinGeckoError && lastError.status === 429 ? retryAfter : 500 * 2 ** (i - 1));
      calls++;
      try {
        const res = await doFetch(BASE + path, { headers: { "x-cg-pro-api-key": apiKey, accept: "application/json" } });
        if (res.ok) return await res.json();
        const body = scrub((await res.text().catch(() => "")).slice(0, 200));
        lastError = new CoinGeckoError(`CoinGecko ${path.split("?")[0]} -> ${res.status} ${body}`, res.status);
        retryAfter = Math.min(Number(res.headers.get("retry-after") ?? 2) * 1000 || 2000, 30_000);
        if (res.status !== 429 && res.status < 500) throw lastError; // our mistake: retrying won't help
      } catch (e) {
        if (e instanceof CoinGeckoError && e.status !== 429 && e.status < 500) throw e;
        lastError = e instanceof CoinGeckoError ? e : new CoinGeckoError(scrub(`CoinGecko ${path.split("?")[0]}: ${String(e)}`), 0);
      }
    }
    throw lastError;
  }

  /** GET a path, served from cache if younger than ttlMs. */
  async function get<T>(path: string, ttlMs: number): Promise<T> {
    const hit = cache.get(path);
    if (hit && now() - hit.at < ttlMs) return hit.value as T;
    const pending = inFlight.get(path);
    if (pending) return pending as Promise<T>;
    const p = fetchOnce(path)
      .then((value) => {
        cache.delete(path); // re-insert at the end: the Map's order is then oldest-written first
        cache.set(path, { at: now(), value });
        // History paths change every hour (new time range): without a bound the cache would only grow.
        while (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
        return value;
      })
      .finally(() => inFlight.delete(path));
    inFlight.set(path, p);
    return p as Promise<T>;
  }

  return {
    get,
    /** HTTP calls made so far (retries included): the job logs it to watch the monthly budget. */
    calls: () => calls,

    /** USD price + when CoinGecko last updated it, per coin id. */
    simplePrices: (ids: string[], ttlMs: number) =>
      get<Record<string, { usd?: number; last_updated_at?: number }>>(
        `/simple/price?ids=${ids.join(",")}&vs_currencies=usd&include_last_updated_at=true`,
        ttlMs,
      ),

    /** Last 24 h of prices at 5-minute steps: [ms, usd][]. */
    marketChartDay: (id: string, ttlMs: number) =>
      get<{ prices: [number, number][] }>(`/coins/${id}/market_chart?vs_currency=usd&days=1`, ttlMs),

    /** One page of derivatives underlyings (one row per coin, aggregated across exchanges). */
    underlyings: (page: number, ttlMs: number) =>
      get<Underlying[]>(`/derivatives/underlyings?per_page=${UNDERLYINGS_PER_PAGE}&page=${page}`, ttlMs),

    trending: (ttlMs: number) => get<{ coins: { item: { id: string; symbol: string } }[] }>("/search/trending", ttlMs),

    fearGreed: (ttlMs: number) =>
      get<{ fear_and_greed: [number, number, string][] }>("/global/fear_and_greed_chart?days=1", ttlMs),

    /** Hourly prices between two times (seconds). CoinGecko gives hourly steps for ranges of 2-90 days. */
    rangeHourly: (id: string, fromSec: number, toSec: number, ttlMs: number) =>
      get<{ prices: [number, number][] }>(`/coins/${id}/market_chart/range?vs_currency=usd&from=${fromSec}&to=${toSec}`, ttlMs),

    /** The whole daily Fear & Greed history: [ms, value, label][]. */
    fearGreedAll: (ttlMs: number) =>
      get<{ fear_and_greed: [number, number, string][] }>("/global/fear_and_greed_chart?days=max", ttlMs),

    /** Up to 1000 one-minute candles of a Solana pool ending before `beforeSec`, priced in USD (GeckoTerminal). */
    minuteCandles: (pool: string, beforeSec: number, ttlMs: number) =>
      get<{ data: { attributes: { ohlcv_list: [number, number, number, number, number, number][] } } }>(
        `/onchain/networks/solana/pools/${pool}/ohlcv/minute?aggregate=1&limit=1000&currency=usd&token=base&before_timestamp=${beforeSec}`,
        ttlMs,
      ),

    /** USD price per Solana token mint (CoinGecko onchain). Unknown mints are simply missing. */
    tokenPrices: (mints: string[], ttlMs: number) =>
      get<{ data: { attributes: { token_prices: Record<string, string | null> } } }>(
        `/onchain/simple/networks/solana/token_price/${mints.map(encodeURIComponent).join(",")}`,
        ttlMs,
      ),

    /** Token balances of a Solana wallet, valued in USD. */
    walletBalances: (wallet: string, ttlMs: number) =>
      get<{ data: { attributes: { total_value_usd: string | number } } }>(
        `/onchain/wallets/${encodeURIComponent(wallet)}/balances?networks=solana`,
        ttlMs,
      ),
  };
}


export interface Underlying {
  id: string;
  symbol: string;
  funding_rate: number | null;
  open_interest: number | null;
  open_interest_change_percentage_24h: number | null;
}

export type CoinGecko = ReturnType<typeof createCoinGecko>;

/** The real client, keyed from the environment. */
export const coinGeckoFromEnv = () => createCoinGecko({ apiKey: required("COINGECKO_API_KEY") });
