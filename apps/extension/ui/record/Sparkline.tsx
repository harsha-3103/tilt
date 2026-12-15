// A trade's tiny static line: entry -> exit (solid), then up to 72 h after you left (dotted), with a
// dot at the entry and the exit. Built from stored hourly prices only (the server's `spark`).
import type { PricePoint } from "@tilt/core";

export interface SparkData {
  points: PricePoint[];
  openAt: number;
  closeAt: number;
  sinceExitPct: number | null;
}

const W = 84;
const H = 26;
const PAD = 2.5;

export function Sparkline({ spark, className = "" }: { spark: SparkData; className?: string }) {
  const pts = spark.points;
  const t0 = pts[0]!.t;
  const t1 = pts.at(-1)!.t;
  const lo = Math.min(...pts.map((p) => p.p));
  const hi = Math.max(...pts.map((p) => p.p));
  const x = (t: number) => PAD + ((t - t0) / Math.max(1, t1 - t0)) * (W - 2 * PAD);
  const y = (p: number) => H - PAD - ((p - lo) / Math.max(1e-9, hi - lo)) * (H - 2 * PAD);
  const line = (list: PricePoint[]) => list.map((p) => `${x(p.t).toFixed(1)},${y(p.p).toFixed(1)}`).join(" ");
  const during = pts.filter((p) => p.t <= spark.closeAt + 30 * 60_000);
  const after = pts.filter((p) => p.t >= (during.at(-1)?.t ?? spark.closeAt));
  const at = (t: number) => pts.reduce((best, p) => (Math.abs(p.t - t) < Math.abs(best.t - t) ? p : best), pts[0]!);
  const entry = at(spark.openAt);
  const exit = at(spark.closeAt);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true" className={`shrink-0 overflow-visible ${className}`}>
      <polyline points={line(during)} fill="none" className="stroke-ink" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" />
      {after.length > 1 && <polyline points={line(after)} fill="none" className="stroke-faint" strokeWidth="1.2" strokeDasharray="2 2" strokeLinejoin="round" />}
      <circle cx={x(entry.t)} cy={y(entry.p)} r="2" className="fill-sky-500" />
      <circle cx={x(exit.t)} cy={y(exit.p)} r="2" className="fill-ink" />
    </svg>
  );
}

/** "+4.2% since you left" (price move after the exit, not your P&L). */
export const sinceLeft = (pct: number | null) => (pct === null ? null : `${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.abs(pct)}% since you left`);
