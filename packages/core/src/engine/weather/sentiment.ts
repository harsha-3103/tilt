// Ported verbatim from math-lab/src/core/market/sentiment.ts (v3-minimal); only import paths differ. Parity: packages/core/test/engine-parity.test.ts
// Sentiment: CoinGecko Fear & Greed zones, tagged by publication time.
// Spec: "Axis 3: Sentiment" (zones, timing, staleness) and "Failure modes" (36 h).
// Pure: no I/O.

import { FG_STALE_HOURS, FG_ZONE_TOPS } from "../constants";

export type Zone = "extreme_fear" | "fear" | "neutral" | "greed" | "extreme_greed";

/** Spec: extreme fear 0-30, fear 31-45, neutral 46-55, greed 56-70, extreme greed 71-100. */
export function zoneOf(value: number): Zone {
  if (value <= FG_ZONE_TOPS.extreme_fear) return "extreme_fear";
  if (value <= FG_ZONE_TOPS.fear) return "fear";
  if (value <= FG_ZONE_TOPS.neutral) return "neutral";
  if (value <= FG_ZONE_TOPS.greed) return "greed";
  return "extreme_greed";
}

const DAY = 86_400_000;
const H = 3_600_000;
/** Spec: a day's value (stamped 00:00 UTC) appears at 03:00 UTC the NEXT day. */
export const PUBLISH_DELAY_MS = DAY + 3 * H;
/** Spec "Axis 3: Sentiment" (Staleness): older than 36 hours makes it null. */
export const STALE_MS = FG_STALE_HOURS * H;

export interface FgPoint {
  /** The UTC day's 00:00 stamp, ms. */
  day: number;
  value: number;
}

export interface SentimentAt {
  value: number | null;
  zone: Zone | null;
  /** Which day's value was used, and when it became available. */
  day: number | null;
  publishedAt: number | null;
  ageMs: number | null;
  why: string;
}

/**
 * The value a trader could have seen at time t: the latest day D whose value was published
 * (D + 27 h) at or before t. Never a value published after t (no lookahead).
 *
 * Interpretation (flagged in REPORT.md for approval): "older than 36 hours" is measured from the
 * PUBLICATION time, not the 00:00 stamp. From the stamp, every value would be 27 h old on arrival and
 * go null 9 h later, nulling sentiment for most of every day. From publication, one missed day is
 * tolerated and two are not.
 */
export function sentimentAt(points: FgPoint[], t: number): SentimentAt {
  let best: FgPoint | undefined;
  for (const p of points) {
    if (p.day + PUBLISH_DELAY_MS <= t && (!best || p.day > best.day)) best = p;
  }
  if (!best) return { value: null, zone: null, day: null, publishedAt: null, ageMs: null, why: "no value published by t" };
  const publishedAt = best.day + PUBLISH_DELAY_MS;
  const age = t - publishedAt;
  if (age > STALE_MS) {
    return { value: null, zone: null, day: best.day, publishedAt, ageMs: age, why: `latest published value is ${(age / H).toFixed(1)} h old (> ${FG_STALE_HOURS} h): null` };
  }
  return { value: best.value, zone: zoneOf(best.value), day: best.day, publishedAt, ageMs: age, why: "latest value published by t" };
}
