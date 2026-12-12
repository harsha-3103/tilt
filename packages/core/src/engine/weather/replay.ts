// Ported verbatim from math-lab/src/core/market/replay.ts (v3-minimal); only import paths differ. Parity: packages/core/test/engine-parity.test.ts
// The hour-by-hour replay of the volatility, trend and sentiment axes over a downloaded history.
// Spec: "Hysteresis and stability" ("replayed hour by hour, so live and historical labels follow the
// same rule") and Validation plan item 2.
// Pure: no I/O.
import { ewmaSeries, usableSigma, type VolPoint } from "./ewma";
import { replay, trendConfig, volatilityConfig, type TrendBucket, type VolBucket } from "./hysteresis";
import { trailingPercentiles } from "./percentile";
import { sentimentAt, type FgPoint, type Zone } from "./sentiment";
import { buildCloses, type SeriesReport } from "./series";
import { trendSeries } from "./trend";

export interface HourRow {
  t: number;
  p: number;
  r: number | null;
  sigma: number | null;
  warmup: boolean;
  volPct: number | null;
  /** Reference-set size behind volPct. */
  volN: number;
  vol: VolBucket | "unknown";
  volWhy: string;
  z: number | null;
  p24: number | null;
  sigma24: number | null;
  trend: TrendBucket | "unknown";
  trendWhy: string;
  fg: number | null;
  zone: Zone | null;
  fgDay: number | null;
}

export interface AssetReplay {
  series: Omit<SeriesReport, "closes">;
  rows: HourRow[];
}

export interface ReplayOptions {
  volEnterHigh?: number;
  trendEnter?: number;
}

export function replayAsset(points: [number, number][], fg: FgPoint[], opts: ReplayOptions = {}): AssetReplay {
  const s = buildCloses(points);
  const vol: VolPoint[] = ewmaSeries(s.closes);
  const ts = vol.map((v) => v.t);
  const sig = vol.map((v) => usableSigma(v));
  const { pct, n } = trailingPercentiles(ts, sig);
  const volStates = replay(volatilityConfig(opts.volEnterHigh ?? 70), ts, pct);
  const tr = trendSeries(vol);
  const trendStates = replay(trendConfig(opts.trendEnter ?? 1), ts, tr.map((x) => x.z));
  const fgSorted = [...fg].sort((a, b) => a.day - b.day);

  const rows: HourRow[] = vol.map((v, i) => {
    const sen = sentimentAt(fgSorted, v.t);
    return {
      t: v.t,
      p: v.p,
      r: v.r,
      sigma: v.sigma,
      warmup: v.warmup,
      volPct: pct[i]!,
      volN: n[i]!,
      vol: volStates[i]!.state,
      volWhy: volStates[i]!.why,
      z: tr[i]!.z,
      p24: tr[i]!.p24,
      sigma24: tr[i]!.sigma24,
      trend: trendStates[i]!.state,
      trendWhy: trendStates[i]!.why,
      fg: sen.value,
      zone: sen.zone,
      fgDay: sen.day,
    };
  });
  const { closes: _c, ...series } = s;
  return { series, rows };
}

/** Fear & Greed chart rows [ts_ms, value, sentiment] → day points. */
export const fgPoints = (chart: [number, number, string][]): FgPoint[] => chart.map(([day, value]) => ({ day, value }));
