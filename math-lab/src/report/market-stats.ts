// Replay statistics for Stage 1 (spec Validation plan item 2): bucket shares, label changes per
// axis per day (target ≤ 3), trend ±1 crossing rate vs the 16/68/16 noise baseline.
// Reporting code, not part of the math to port.
import type { HourRow } from "../core/market/replay";

const DAY = 86_400_000;

export interface ChangeStats {
  /** Changes between two known buckets. */
  bucketChanges: number;
  /** Changes into or out of unknown (counted separately: they are data events, not flicker). */
  unknownChanges: number;
  days: number;
  meanPerDay: number;
  maxPerDay: number;
  daysOver3: number;
  /** Share of days with at most 3 changes (the target). */
  shareDaysWithin3: number;
}

export interface AxisStats {
  hours: number;
  shares: Record<string, number>;
  changes: ChangeStats;
}

export function shares(labels: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of labels) out[l] = (out[l] ?? 0) + 1;
  for (const k of Object.keys(out)) out[k] = out[k]! / labels.length;
  return out;
}

export function changesPerDay(ts: number[], labels: string[]): ChangeStats {
  const perDay = new Map<number, number>();
  let bucket = 0;
  let unk = 0;
  for (let i = 0; i < ts.length; i++) {
    const day = Math.floor(ts[i]! / DAY);
    if (!perDay.has(day)) perDay.set(day, 0);
    if (i === 0) continue;
    const a = labels[i - 1];
    const b = labels[i];
    if (a === b) continue;
    if (a === "unknown" || b === "unknown") {
      unk++;
      continue;
    }
    bucket++;
    perDay.set(day, perDay.get(day)! + 1);
  }
  const counts = [...perDay.values()];
  return {
    bucketChanges: bucket,
    unknownChanges: unk,
    days: counts.length,
    meanPerDay: counts.length ? bucket / counts.length : 0,
    maxPerDay: counts.length ? Math.max(...counts) : 0,
    daysOver3: counts.filter((c) => c > 3).length,
    shareDaysWithin3: counts.length ? counts.filter((c) => c <= 3).length / counts.length : 1,
  };
}

const axis = (rows: HourRow[], pick: (r: HourRow) => string): AxisStats => {
  const labels = rows.map(pick);
  return { hours: rows.length, shares: shares(labels), changes: changesPerDay(rows.map((r) => r.t), labels) };
};

export interface TrendNoise {
  /** Hours with a known z. */
  n: number;
  /** Raw (no hysteresis) shares vs the 16/68/16 noise baseline. */
  above1: number;
  below1: number;
  inside: number;
  /** Raw crossings of +1 or −1 per day (the flicker the hysteresis must remove). */
  rawCrossingsPerDay: number;
  /** Sample standard deviation of z: 1.0 if the √24 scaling were exact. */
  sdZ: number;
}

export function trendNoise(rows: HourRow[]): TrendNoise {
  const zs = rows.map((r) => r.z);
  const known = zs.filter((z): z is number => z !== null);
  let crossings = 0;
  for (let i = 1; i < zs.length; i++) {
    const a = zs[i - 1];
    const b = zs[i];
    if (a == null || b == null) continue;
    const side = (z: number) => (z > 1 ? 1 : z < -1 ? -1 : 0);
    if (side(a) !== side(b)) crossings++;
  }
  const mean = known.reduce((s, z) => s + z, 0) / known.length;
  const sd = Math.sqrt(known.reduce((s, z) => s + (z - mean) ** 2, 0) / (known.length - 1));
  const days = rows.length / 24;
  return {
    n: known.length,
    above1: known.filter((z) => z > 1).length / known.length,
    below1: known.filter((z) => z < -1).length / known.length,
    inside: known.filter((z) => z >= -1 && z <= 1).length / known.length,
    rawCrossingsPerDay: crossings / days,
    sdZ: sd,
  };
}

export interface PeriodStats {
  label: string;
  from: number;
  to: number;
  vol: AxisStats;
  trend: AxisStats;
  sentiment: AxisStats;
  trendNoise: TrendNoise;
  /** Plain-cut-off volatility shares (no hysteresis), to show what hysteresis changes. */
  volPlain: Record<string, number>;
}

export function periodStats(label: string, rows: HourRow[]): PeriodStats {
  return {
    label,
    from: rows[0]?.t ?? 0,
    to: rows.at(-1)?.t ?? 0,
    vol: axis(rows, (r) => r.vol),
    trend: axis(rows, (r) => r.trend),
    sentiment: axis(rows, (r) => r.zone ?? "unknown"),
    trendNoise: trendNoise(rows),
    volPlain: shares(rows.map((r) => (r.volPct === null ? "unknown" : r.volPct >= 70 ? "high" : r.volPct <= 30 ? "low" : "normal"))),
  };
}

/**
 * Fully warmed up = the trailing 360-day baseline lies entirely after the first 48 h warm-up, i.e.
 * t ≥ first hour + 48 h + 360 d. Everything before is reported separately.
 */
export function splitWarm(rows: HourRow[]): { early: HourRow[]; warm: HourRow[]; warmFrom: number } {
  const start = rows[0]?.t ?? 0;
  const warmFrom = start + 48 * 3_600_000 + 360 * DAY;
  return { early: rows.filter((r) => r.t < warmFrom), warm: rows.filter((r) => r.t >= warmFrom), warmFrom };
}
