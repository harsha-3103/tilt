// Loads everything Stage 1 needs. Same function for the fetch script and the server: with a warm
// cache it makes zero calls. The "as-of" hour is frozen in .cache/market/asof.json on the first run,
// so every rerun asks for the exact same windows (and hits the cache).
import { readJson, writeJson } from "./cache";
import {
  ASSETS,
  COIN_IDS,
  rangeHourly,
  type Asset,
  type CoinGecko,
  type DerivTicker,
  type Underlying,
} from "./coingecko";

const H = 3_600_000;
const DAY = 86_400_000;
/** Addendum Q1: 720 days, so the last 360 days have a full 360-day baseline. */
export const HISTORY_DAYS = 720;
/** Spec: each hourly request is capped at 90 days. */
export const WINDOW_DAYS = 90;

export interface Snapshot {
  fetchedAt: number;
  derivatives: DerivTicker[];
  derivativesPages: number;
  underlyings: Underlying[];
  global: { fear_and_greed_index?: { value: number; sentiment: string }; updated_at?: number } | null;
  prices: Record<string, { usd?: number; last_updated_at?: number }>;
}

export interface MarketData {
  asOf: number;
  hourly: Record<Asset, { points: [number, number][]; windows: { from: number; to: number; count: number }[] }>;
  fearGreed: [number, number, string][];
  snapshot: Snapshot;
}

function asOfHour(refresh: boolean): number {
  const saved = readJson<{ asOf: number }>("market/asof.json");
  if (saved && !refresh) return saved.asOf;
  const asOf = Math.floor(Date.now() / H) * H; // the last completed hour
  writeJson("market/asof.json", { asOf });
  return asOf;
}

export async function loadMarketData(
  cg: CoinGecko,
  opts: { refreshHistory?: boolean; refreshSnapshot?: boolean; log?: (s: string) => void } = {},
): Promise<MarketData> {
  const log = opts.log ?? (() => {});
  const asOf = asOfHour(!!opts.refreshHistory);
  const hourly = {} as MarketData["hourly"];
  for (const a of ASSETS) {
    const points: [number, number][] = [];
    const windows: MarketData["hourly"][Asset]["windows"] = [];
    for (let k = 0; k < HISTORY_DAYS / WINDOW_DAYS; k++) {
      const to = asOf - k * WINDOW_DAYS * DAY;
      const from = to - WINDOW_DAYS * DAY;
      const res = await rangeHourly(cg, COIN_IDS[a], from / 1000, to / 1000);
      windows.push({ from, to, count: res.prices.length });
      points.push(...res.prices);
      log(`${a} window ${k + 1}/8: ${res.prices.length} points`);
    }
    hourly[a] = { points, windows };
  }

  const fg = await cg.get<{ fear_and_greed: [number, number, string][] }>("/global/fear_and_greed_chart?days=max");
  log(`fear & greed: ${fg.fear_and_greed.length} days`);

  let snapshot = opts.refreshSnapshot ? undefined : readJson<Snapshot>("market/snapshot.json");
  if (!snapshot) {
    const derivatives: DerivTicker[] = [];
    let page = 1;
    for (; page <= 200; page++) {
      const rows = await cg.get<DerivTicker[]>(`/derivatives?per_page=250&page=${page}`, { noCache: true });
      derivatives.push(...rows);
      if (rows.length < 250) break;
    }
    const underlyings: Underlying[] = [];
    for (let p = 1; p <= 20; p++) {
      const rows = await cg.get<Underlying[]>(`/derivatives/underlyings?per_page=250&page=${p}`, { noCache: true });
      underlyings.push(...rows);
      if (rows.length < 250) break;
    }
    const global = await cg.get<{ data: Snapshot["global"] }>("/global", { noCache: true });
    const prices = await cg.get<Snapshot["prices"]>(
      `/simple/price?ids=${Object.values(COIN_IDS).join(",")}&vs_currencies=usd&include_last_updated_at=true`,
      { noCache: true },
    );
    snapshot = { fetchedAt: Date.now(), derivatives, derivativesPages: page, underlyings, global: global.data, prices };
    writeJson("market/snapshot.json", snapshot);
    log(`snapshot: ${derivatives.length} derivative tickers over ${page} pages, ${underlyings.length} underlyings`);
  }

  return { asOf, hourly, fearGreed: fg.fear_and_greed, snapshot };
}
