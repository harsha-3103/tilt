// Ported verbatim from math-lab/src/core/market/crowding.ts (v3-minimal); only import paths differ. Parity: packages/core/test/engine-parity.test.ts
// Crowding, INFO-ONLY: a funding reading shown to the trader, never used in rules, playbook or statistics.
// Spec: v3-minimal Layer 1 ("Crowding is info-only"). Where v3 is silent, v2.4 Axis 4 Step 1 and its
// failure modes still apply (per-venue 8 h normalisation, clip ±0.3%/8h, venues under 1% ignored) and
// addendum Q2 (largest-OI ticker per venue; venue weight = its total OI for the asset).
// Pure: no I/O.

import { DERIV_STALE_MS, minutesText } from "../constants";

/** Predicted-rate venues used for F (keyed by CoinGecko exchange_id), all 8-hour funding. */
export const PREDICTED_VENUES: Record<string, string> = {
  binance_futures: "Binance",
  bybit: "Bybit",
  okex_swap: "OKX",
  bitget_futures: "Bitget",
};
/** Shown separately as a cross-check (1-hour settled rate). */
export const CROSS_CHECK = { exchangeId: "hyperliquid", name: "Hyperliquid", hours: 1 };

export const CLIP_PCT_8H = 0.3;
export const MIN_OI_SHARE = 0.01;
/** v3: at least 3 of the 4 predicted venues, else unknown. */
export const MIN_VENUES = 3;
/** v3: no venue's weight above 40%. */
export const WEIGHT_CAP = 0.4;
/** v2.4 phase-1 levels, used only to word the reading ("high", "negative"). */
export const HIGH_FUNDING = 0.03;
export const NEGATIVE_FUNDING = -0.01;
/** Spec v2.4 "Failure modes" (derivatives 15 min): defined once in ../constants, shared with the server. */
export { DERIV_STALE_MS };

export interface TickerIn {
  exchangeId: string;
  market: string;
  symbol: string;
  /** CoinGecko funding_rate: percent per the venue's own interval. */
  fundingRate: number | null;
  openInterestUsd: number | null;
  /** ms */
  lastTradedAt: number | null;
}

export interface VenueRow {
  venue: string;
  exchangeId: string;
  symbol: string;
  intervalH: number;
  rawRate: number | null;
  rate8h: number | null;
  clipped: boolean;
  oiUsd: number;
  /** Share of OI among the included predicted venues, before the cap. */
  rawShare: number | null;
  /** Weight actually used in the median, after the 40% cap. */
  weight: number | null;
  included: boolean;
  why: string;
}

export type FundingReading = "high" | "normal" | "negative" | "unknown";

export interface CrowdingInfo {
  reading: FundingReading;
  /** OI-weighted (capped) median of the predicted venues, % per 8 h; null when unknown. */
  F: number | null;
  venues: VenueRow[];
  venuesUsed: number;
  crossCheck: VenueRow | null;
  /** Predicted-venue OI ÷ all reported OI for the asset. */
  coverage: number | null;
  predictedOi: number;
  allOi: number;
  /** CoinGecko underlyings ΔOI 24 h (all venues), shown as context. */
  dOI24: number | null;
  label: string;
  why: string;
}

/** % per the venue's interval → % per 8 h, clipped to ±0.3. */
export function to8h(rate: number, intervalH: number): { v: number; clipped: boolean } {
  const v = rate * (8 / intervalH);
  const c = Math.max(-CLIP_PCT_8H, Math.min(CLIP_PCT_8H, v));
  return { v: c, clipped: c !== v };
}

/**
 * Weighted median: values sorted ascending; the first whose cumulative weight reaches half.
 * Landing exactly on half → midpoint of that value and the next.
 */
export function weightedMedian(items: { v: number; w: number }[]): number | null {
  const xs = items.filter((x) => x.w > 0 && Number.isFinite(x.v)).sort((a, b) => a.v - b.v);
  if (!xs.length) return null;
  const total = xs.reduce((s, x) => s + x.w, 0);
  let cum = 0;
  for (let i = 0; i < xs.length; i++) {
    cum += xs[i]!.w;
    if (Math.abs(cum - total / 2) < 1e-9 * total && i + 1 < xs.length) return (xs[i]!.v + xs[i + 1]!.v) / 2;
    if (cum >= total / 2) return xs[i]!.v;
  }
  return xs.at(-1)!.v;
}

/**
 * Caps every weight at `cap` (shares summing to 1) and hands the excess to the uncapped venues in
 * proportion to their own weights, repeating until nothing exceeds the cap.
 * Interpretation (REPORT): this is the usual "capped index weight" rule. Needs n × cap ≥ 1
 * (3 venues × 40% = 120%), which the ≥ 3 venues rule guarantees.
 */
export function capWeights(raw: number[], cap = WEIGHT_CAP): number[] {
  const total = raw.reduce((s, x) => s + x, 0);
  let w = raw.map((x) => x / total);
  const fixed = new Array(w.length).fill(false);
  for (let iter = 0; iter < w.length; iter++) {
    const over = w.findIndex((x, i) => !fixed[i] && x > cap + 1e-12);
    if (over < 0) break;
    w.forEach((x, i) => {
      if (!fixed[i] && x > cap + 1e-12) fixed[i] = true;
    });
    const freeRaw = raw.reduce((s, x, i) => s + (fixed[i] ? 0 : x), 0);
    const left = 1 - cap * fixed.filter(Boolean).length;
    w = raw.map((x, i) => (fixed[i] ? cap : freeRaw > 0 ? (x / freeRaw) * left : 0));
  }
  return w;
}

const readingOf = (F: number): FundingReading => (F > HIGH_FUNDING ? "high" : F < NEGATIVE_FUNDING ? "negative" : "normal");

function venueRow(exchangeId: string, name: string, intervalH: number, tks: TickerIn[], fetchedAt: number): VenueRow {
  const oi = tks.reduce((s, x) => s + (x.openInterestUsd ?? 0), 0);
  const rep = [...tks].sort((a, b) => (b.openInterestUsd ?? 0) - (a.openInterestUsd ?? 0))[0]!;
  const row: VenueRow = { venue: name, exchangeId, symbol: rep.symbol, intervalH, rawRate: rep.fundingRate, rate8h: null, clipped: false, oiUsd: oi, rawShare: null, weight: null, included: false, why: "" };
  if (rep.fundingRate === null || !Number.isFinite(rep.fundingRate)) row.why = "no funding value";
  else if (rep.lastTradedAt !== null && fetchedAt - rep.lastTradedAt > DERIV_STALE_MS) row.why = `stale: last trade > ${minutesText(DERIV_STALE_MS)} before the snapshot`;
  else {
    const c = to8h(rep.fundingRate, intervalH);
    row.rate8h = c.v;
    row.clipped = c.clipped;
    row.included = true;
    row.why = c.clipped ? "included (clipped to ±0.3%/8h)" : "included";
  }
  return row;
}

/** The info line for one asset from one snapshot of its perpetual tickers (all venues). */
export function crowdingInfo(input: { tickers: TickerIn[]; t: number; fetchedAt: number; dOI24: number | null }): CrowdingInfo {
  const byVenue = new Map<string, TickerIn[]>();
  for (const tk of input.tickers) byVenue.set(tk.exchangeId, [...(byVenue.get(tk.exchangeId) ?? []), tk]);
  const allOi = input.tickers.reduce((s, x) => s + (x.openInterestUsd ?? 0), 0);

  const rows: VenueRow[] = [];
  for (const [ex, name] of Object.entries(PREDICTED_VENUES)) {
    const tks = byVenue.get(ex);
    if (tks?.length) rows.push(venueRow(ex, name, 8, tks, input.fetchedAt));
  }
  const hl = byVenue.get(CROSS_CHECK.exchangeId);
  const crossCheck = hl?.length ? venueRow(CROSS_CHECK.exchangeId, CROSS_CHECK.name, CROSS_CHECK.hours, hl, input.fetchedAt) : null;

  const predictedOi = rows.reduce((s, r) => s + r.oiUsd, 0);
  const coverage = allOi > 0 ? predictedOi / allOi : null;
  const usableOi = rows.filter((r) => r.included).reduce((s, r) => s + r.oiUsd, 0);
  for (const r of rows) {
    if (!r.included) continue;
    if (r.oiUsd / usableOi < MIN_OI_SHARE) {
      r.included = false;
      r.why = "under 1% of open-interest share";
    }
  }
  const inc = rows.filter((r) => r.included);
  const incOi = inc.reduce((s, r) => s + r.oiUsd, 0);
  inc.forEach((r) => (r.rawShare = r.oiUsd / incOi));

  const label = `Info only · coverage ${coverage === null ? "unknown" : `${(coverage * 100).toFixed(0)}%`} of reported OI`;
  const base = { venues: rows, venuesUsed: inc.length, crossCheck, coverage, predictedOi, allOi, dOI24: input.dOI24, label };
  if (Math.abs(input.t - input.fetchedAt) > DERIV_STALE_MS) return { ...base, reading: "unknown", F: null, why: `stale derivatives data (> ${minutesText(DERIV_STALE_MS)})` };
  if (inc.length < MIN_VENUES) return { ...base, reading: "unknown", F: null, why: `only ${inc.length} of the 4 predicted-rate venues usable (need ${MIN_VENUES})` };

  const w = capWeights(inc.map((r) => r.oiUsd));
  inc.forEach((r, i) => (r.weight = w[i]!));
  const F = weightedMedian(inc.map((r) => ({ v: r.rate8h!, w: r.weight! })))!;
  const capped = inc.filter((r) => r.rawShare! > WEIGHT_CAP).map((r) => r.venue);
  return {
    ...base,
    reading: readingOf(F),
    F,
    why: `median of ${inc.length} predicted-rate venues${capped.length ? `; ${capped.join(", ")} capped at 40%` : ""}`,
  };
}
