// Ported verbatim from math-lab/src/core/facts/episode-facts.ts (v3-minimal); only import paths differ. Parity: packages/core/test/engine-parity.test.ts
// T1-T8 and the Layer 2 facts, evaluated at each episode's OPEN using only data from before it.
// Spec: v3-minimal Layer 3 "The fixed family of 8 tests" + Layer 2 (history-safe versions).
// Pure: market rows and a price lookup are passed in.
import type { HourRow } from "../weather/replay";
import type { Episode } from "../record/episodes";
import { chaseZ, cooldownMin, localDayStart, sizeRatio } from "./live";
import { FG_EXTREME_FEAR_MAX, FG_EXTREME_GREED_MIN, PRICE_AGO_MS, PRICE_AGO_TOLERANCE_MS, T1_WINDOW_MIN, T2_MULTIPLE, T3_CHASE, T5_LOSSES, minutesText } from "../constants";

export interface PriceAt {
  price: number;
  /** ms between t and the candle used. */
  offMs: number;
}

export interface FactsContext {
  /** Hourly replay rows per asset (Stage 1), keyed by top-of-hour time. */
  market: Record<string, Map<number, HourRow>>;
  /** Historical 1-min price for an asset, or null (no candle within ±3 min, or no source: ETH/BTC). */
  priceAt: (asset: string, t: number) => PriceAt | null;
  /** Where each asset's 1-min price history starts (absent = no source). */
  priceFrom?: Record<string, number>;
  /** Trader's timezone for "today"; public wallets use UTC (labelled). */
  tz: string;
  /** Loaded history starts here (null = complete back to the first position transaction). */
  historyStart: number | null;
}

export type Tri = boolean | null;

export interface EpisodeFacts {
  episodeId: string;
  cooldownMin: number | null;
  t1: Tri;
  sizeRatio: number | null;
  sizeRef: { n: number; median: number | null };
  t2: Tri;
  chase: { z: number | null; pNow: PriceAt | null; p60: PriceAt | null; sigma: number | null; why: string };
  t3: Tri;
  t4: Tri;
  lossesToday: number | null;
  realisedTodayUsd: number | null;
  t5: Tri;
  vol: string | null;
  volPct: number | null;
  t6: Tri;
  trend: string | null;
  z: number | null;
  t7: Tri;
  fg: number | null;
  t8: Tri;
  /** Layer 2 items that need account value at the time: no historical account value exists. */
  accountValue: null;
  stopWidenedUnderwater: Tri;
  stopWideningDetail: { t: number; from: number; to: number; mark: number | null; underwater: boolean | null }[];
  addedToLoser: Tri;
}

const H = 3_600_000;
/** The T1/T2/T3/T5 thresholds live in ../constants (SPEC Layer 3 test table); re-exported here for existing importers. */
export { T1_WINDOW_MIN, T2_MULTIPLE, T3_CHASE, T5_LOSSES };

/** Market row at time t: the last completed hourly close at or before t. */
export const rowAt = (rows: Map<number, HourRow> | undefined, t: number) => rows?.get(Math.floor(t / H) * H);

export function episodeFacts(ep: Episode, all: Episode[], ctx: FactsContext): EpisodeFacts {
  const t = ep.openAt;
  const before = (x: Episode) => x.closeAt !== null && x.closeAt < t;
  const historyCovers = (from: number) => ctx.historyStart === null || ctx.historyStart <= from;

  // T1 / cooldown: net-losing closes before the open.
  const closedBefore = all.filter(before);
  const losing = closedBefore.filter((x) => x.netPnl !== null && x.netPnl < 0);
  const lastLoss = losing.length ? Math.max(...losing.map((x) => x.closeAt!)) : null;
  const cd = cooldownMin(t, lastLoss);
  const windowStart = t - T1_WINDOW_MIN * 60_000;
  const inWindow = closedBefore.filter((x) => x.closeAt! >= windowStart);
  let t1: Tri;
  if (inWindow.some((x) => x.netPnl !== null && x.netPnl < 0)) t1 = true;
  else if (inWindow.some((x) => x.netPnl === null) || !historyCovers(windowStart)) t1 = null;
  else t1 = false;

  // T2: notional vs the previous ≤ 19 opening notionals (episodes opened before this one).
  const prev = all.filter((x) => x.openAt < t).map((x) => x.openingNotional);
  const sr = sizeRatio(ep.openingNotional, prev);
  const t2: Tri = sr.ratio === null ? null : sr.ratio >= T2_MULTIPLE;

  // T3: chase at open (SOL only historically).
  const rows = ctx.market[ep.asset];
  const row = rowAt(rows, t);
  const sigma = row && !row.warmup ? row.sigma : null;
  const pNow = ctx.priceAt(ep.asset, t);
  const p60 = ctx.priceAt(ep.asset, t - PRICE_AGO_MS);
  const z = chaseZ(ep.side, pNow?.price ?? null, p60?.price ?? null, sigma);
  const chaseWhy =
    z !== null
      ? "computed"
      : ep.asset !== "SOL"
        ? "no historical source for ETH/BTC (spec: null)"
        : ctx.priceFrom?.SOL !== undefined && t - PRICE_AGO_MS < ctx.priceFrom.SOL
          ? "before the 1-min SOL history starts (~May 2026)"
          : !pNow || !p60
            ? `no 1-min candle within ±${minutesText(PRICE_AGO_TOLERANCE_MS)}`
            : "volatility unknown at that hour";
  const t3: Tri = z === null ? null : z > T3_CHASE;

  // T5: net-losing closes earlier the same local day.
  const dayStart = localDayStart(t, ctx.tz);
  let t5: Tri = null;
  let lossesToday: number | null = null;
  let realisedToday: number | null = null;
  if (dayStart !== null) {
    const today = closedBefore.filter((x) => x.closeAt! >= dayStart);
    const known = today.filter((x) => x.netPnl !== null);
    lossesToday = known.filter((x) => x.netPnl! < 0).length;
    const unknown = today.length - known.length;
    realisedToday = unknown ? null : known.reduce((s, x) => s + x.netPnl!, 0);
    if (lossesToday >= T5_LOSSES) t5 = true;
    else if (unknown > 0 || !historyCovers(dayStart)) {
      t5 = null;
      lossesToday = null;
    } else t5 = false;
  }

  // T6-T8: market weather at the last completed hour.
  const vol = row && row.vol !== "unknown" ? row.vol : null;
  const trend = row && row.trend !== "unknown" ? row.trend : null;
  const t6: Tri = vol === null ? null : vol === "high";
  const t7: Tri = trend === null ? null : (ep.side === "long" && trend === "down") || (ep.side === "short" && trend === "up");
  const fg = row?.fg ?? null;
  const t8: Tri = fg === null ? null : fg <= FG_EXTREME_FEAR_MAX || fg >= FG_EXTREME_GREED_MIN;

  // In-position: stop widened while underwater (mark from the same 1-min source; SOL only).
  const detail = ep.stopWidenings.map((w) => {
    const m = ctx.priceAt(ep.asset, w.t);
    const underwater = m === null ? null : ep.side === "long" ? m.price < w.entry : m.price > w.entry;
    return { t: w.t, from: w.from, to: w.to, mark: m?.price ?? null, underwater };
  });
  let swu: Tri;
  if (detail.some((d) => d.underwater === true)) swu = true;
  else if (detail.some((d) => d.underwater === null) || !ep.complete) swu = null;
  else swu = false;

  return {
    episodeId: ep.id,
    cooldownMin: cd,
    t1,
    sizeRatio: sr.ratio,
    sizeRef: { n: sr.n, median: sr.median },
    t2,
    chase: { z, pNow, p60, sigma, why: chaseWhy },
    t3,
    t4: ep.noStopAtOpen,
    lossesToday,
    realisedTodayUsd: realisedToday,
    t5,
    vol,
    volPct: row?.volPct ?? null,
    t6,
    trend,
    z: row?.z ?? null,
    t7,
    fg,
    t8,
    accountValue: null,
    stopWidenedUnderwater: swu,
    stopWideningDetail: detail,
    addedToLoser: ep.addedToLoser,
  };
}
