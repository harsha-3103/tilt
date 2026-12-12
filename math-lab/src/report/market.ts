// Builds the whole Stage 1 result (replay per asset + stats + Today card + crowding) from cached data.
// Used by the replay script and the API server.
import { crowdingInfo, type CrowdingInfo, type TickerIn } from "../core/market/crowding";
import { fgPoints, replayAsset, type HourRow } from "../core/market/replay";
import { sentimentAt, zoneOf, STALE_MS as FG_STALE_MS } from "../core/market/sentiment";
import { ASSETS, COIN_IDS, type Asset } from "../data/coingecko";
import type { MarketData } from "../data/market";
import { periodStats, splitWarm, type PeriodStats } from "./market-stats";

const MIN = 60_000;
const H = 3_600_000;

export interface Freshness {
  source: string;
  at: number | null;
  ageMs: number | null;
  limitMs: number;
  fresh: boolean;
  rule: string;
}

export interface TodayCard {
  t: number;
  price: { usd: number | null; at: number | null };
  last: HourRow;
  /** The previous 24 h of rows (show-your-work for trend and hysteresis). */
  recent: HourRow[];
  freshness: Freshness[];
  sentimentGlobal: { value: number | null; sentiment: string | null; zone: string | null; updatedAt: number | null };
  crowding: CrowdingInfo;
}

export interface AssetResult {
  asset: Asset;
  rows: HourRow[];
  series: ReturnType<typeof replayAsset>["series"];
  windows: MarketData["hourly"][Asset]["windows"];
  stats: { all: PeriodStats; early: PeriodStats; warm: PeriodStats; warmFrom: number };
  today: TodayCard;
}

export interface MarketResult {
  asOf: number;
  snapshotAt: number;
  derivativesTickers: number;
  derivativesPages: number;
  fearGreedDays: number;
  fearGreedFirst: number;
  fearGreedLast: number;
  /** Raw daily values, stamped on the day they describe (for the chart). */
  fgRaw: { day: number; value: number }[];
  assets: AssetResult[];
  attribution: string;
}

const fresh = (source: string, at: number | null, t: number, limitMs: number, rule: string): Freshness => {
  const age = at === null ? null : t - at;
  return { source, at, ageMs: age, limitMs, fresh: age !== null && age <= limitMs, rule };
};

export function tickersFor(data: MarketData, asset: Asset): TickerIn[] {
  return data.snapshot.derivatives
    .filter((d) => d.index_id === asset && d.contract_type === "perpetual")
    .map((d) => ({
      exchangeId: (d as { exchange_id?: string }).exchange_id ?? d.market,
      market: d.market,
      symbol: d.symbol,
      fundingRate: d.funding_rate,
      openInterestUsd: d.open_interest,
      lastTradedAt: d.last_traded_at === null ? null : d.last_traded_at * 1000,
    }));
}

export function buildMarketResult(data: MarketData): MarketResult {
  const fg = fgPoints(data.fearGreed);
  const snap = data.snapshot;
  const assets = ASSETS.map((asset): AssetResult => {
    const h = data.hourly[asset];
    const rep = replayAsset(h.points, fg);
    const rows = rep.rows;
    const { early, warm, warmFrom } = splitWarm(rows);
    const last = rows.at(-1)!;
    // "Today" is judged at the snapshot moment: the instant the cached data describes.
    const t = snap.fetchedAt;
    const priceRow = snap.prices[COIN_IDS[asset]];
    const priceAt = priceRow?.last_updated_at ? priceRow.last_updated_at * 1000 : null;
    const sen = sentimentAt(fg, t);
    const g = snap.global?.fear_and_greed_index;
    const gAt = snap.global?.updated_at ? snap.global.updated_at * 1000 : null;
    const under = snap.underlyings.find((u) => u.id === COIN_IDS[asset]);
    const dOI = under?.open_interest_change_percentage_24h ?? null;
    const tickers = tickersFor(data, asset);
    return {
      asset,
      rows,
      series: rep.series,
      windows: h.windows,
      stats: {
        all: periodStats("whole download (720 d)", rows),
        early: periodStats("first part (baseline still filling)", early),
        warm: periodStats("fully warmed up (full 360-day baseline)", warm),
        warmFrom,
      },
      today: {
        t,
        price: { usd: priceRow?.usd ?? null, at: priceAt },
        last,
        recent: rows.slice(-25),
        freshness: [
          fresh("Latest price (simple/price)", priceAt, t, 3 * MIN, "spec: price 3 min"),
          fresh("Hourly closes (market_chart/range)", last.t, t, H + 15 * MIN, "spec: last completed hour + 15 min"),
          fresh("Derivatives tickers", snap.fetchedAt, t, 15 * MIN, "spec: derivatives 15 min"),
          fresh("Fear & Greed (published value)", sen.publishedAt, t, FG_STALE_MS, "spec: 36 h, measured from publication (see REPORT)"),
        ],
        sentimentGlobal: { value: g?.value ?? null, sentiment: g?.sentiment ?? null, zone: g ? zoneOf(g.value) : null, updatedAt: gAt },
        crowding: crowdingInfo({ tickers, t, fetchedAt: snap.fetchedAt, dOI24: dOI }),
      },
    };
  });
  const fgDays = data.fearGreed.map((x) => x[0]);
  return {
    asOf: data.asOf,
    snapshotAt: snap.fetchedAt,
    derivativesTickers: snap.derivatives.length,
    derivativesPages: snap.derivativesPages,
    fearGreedDays: data.fearGreed.length,
    fearGreedFirst: Math.min(...fgDays),
    fearGreedLast: Math.max(...fgDays),
    fgRaw: fg,
    assets,
    attribution: "Data by CoinGecko",
  };
}
