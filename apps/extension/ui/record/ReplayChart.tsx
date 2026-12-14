// One closed trade on an hourly price chart: plain SVG, no chart library (the popup must stay small).
// Price line, entry and exit marked with text (never colour alone), the stop as steps, the time after
// the exit shaded, and a hover readout of the hour under the pointer. The data comes from the server
// (or, on the demo page, the demo's own synthetic prices); this file only draws it.
import { useState } from "react";
import type { ReplayChart as Chart, ReplayEvent } from "@tilt/core/trade-replay";

const W = 320;
const HT = 150;
const PAD = { l: 44, r: 8, t: 10, b: 20 };
const H_MS = 3_600_000;

const money = (v: number) => `$${v.toLocaleString(undefined, { maximumFractionDigits: v < 10 ? 4 : 2 })}`;
const day = (t: number) => new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const LABEL: Record<ReplayEvent["kind"], string> = {
  entry: "Entry",
  add: "Add",
  reduce: "Reduce",
  exit: "Exit",
  liquidation: "Liquidated",
  stop_set: "Stop set",
  stop_move: "Stop moved",
  stop_removed: "Stop removed",
};

export function ReplayChart({ chart, muted = "text-zinc-500" }: { chart: Chart; muted?: string }) {
  const [hover, setHover] = useState<number>();
  if (chart.empty) return <p className={`text-xs ${muted}`}>{chart.empty}</p>;

  const trades = chart.events.filter((e) => !e.kind.startsWith("stop") && e.price !== null);
  const levels = [...chart.prices.map((p) => p.p), ...trades.map((e) => e.price!), ...chart.stopSteps.flatMap((s) => (s.price === null ? [] : [s.price]))];
  let lo = Math.min(...levels);
  let hi = Math.max(...levels);
  const padY = (hi - lo || hi * 0.01) * 0.08;
  lo -= padY;
  hi += padY;
  const x = (t: number) => PAD.l + ((t - chart.from) / (chart.to - chart.from)) * (W - PAD.l - PAD.r);
  const y = (p: number) => PAD.t + (1 - (p - lo) / (hi - lo)) * (HT - PAD.t - PAD.b);

  // The price line, broken where an hour is missing (never drawn across a gap).
  let line = "";
  chart.prices.forEach((p, i) => {
    const gap = i === 0 || p.t - chart.prices[i - 1]!.t > H_MS;
    line += `${gap ? "M" : "L"}${x(p.t).toFixed(1)},${y(p.p).toFixed(1)}`;
  });

  // The stop as steps: each level holds until the next change.
  let stop = "";
  chart.stopSteps.forEach((s, i) => {
    const next = chart.stopSteps[i + 1];
    if (s.price === null || !next) return;
    stop += `M${x(s.t).toFixed(1)},${y(s.price).toFixed(1)}H${x(next.t).toFixed(1)}`;
    if (next.price !== null) stop += `V${y(next.price).toFixed(1)}`;
  });
  const firstStop = chart.stopSteps.find((s) => s.price !== null);

  const near = hover === undefined ? undefined : chart.prices.reduce((a, b) => (Math.abs(b.t - hover) < Math.abs(a.t - hover) ? b : a));
  const entry = trades.find((e) => e.kind === "entry");
  const exit = trades.find((e) => e.kind === "exit" || e.kind === "liquidation");

  return (
    <figure className="m-0">
      <svg
        viewBox={`0 0 ${W} ${HT}`}
        className="w-full select-none"
        role="img"
        aria-label={`${chart.asset} ${chart.side}: hourly price from ${day(chart.from)} to ${day(chart.to)}, entry ${entry ? money(entry.price!) : "unknown"}, ${exit ? `${LABEL[exit.kind].toLowerCase()} ${money(exit.price!)}` : "exit unknown"}`}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          setHover(chart.from + ((px - PAD.l) / (W - PAD.l - PAD.r)) * (chart.to - chart.from));
        }}
        onPointerLeave={() => setHover(undefined)}
      >
        {/* After the exit: what happened once the trade was over. */}
        <rect x={x(chart.closeAt)} y={PAD.t} width={Math.max(0, x(chart.to) - x(chart.closeAt))} height={HT - PAD.t - PAD.b} className="fill-zinc-500/15" />
        <text x={x(chart.to) - 2} y={PAD.t + 9} textAnchor="end" className="fill-zinc-500 text-[8px]">after exit</text>
        {/* Recessive axis labels: top and bottom of the price range, start and end of the window. */}
        <text x={PAD.l - 4} y={PAD.t + 6} textAnchor="end" className="fill-zinc-500 text-[8px]">{money(hi)}</text>
        <text x={PAD.l - 4} y={HT - PAD.b} textAnchor="end" className="fill-zinc-500 text-[8px]">{money(lo)}</text>
        <line x1={PAD.l} x2={W - PAD.r} y1={HT - PAD.b} y2={HT - PAD.b} className="stroke-zinc-500/40" strokeWidth={1} />
        <text x={PAD.l} y={HT - 6} className="fill-zinc-500 text-[8px]">{day(chart.from)}</text>
        <text x={W - PAD.r} y={HT - 6} textAnchor="end" className="fill-zinc-500 text-[8px]">{day(chart.to)}</text>

        <path d={line} fill="none" className="stroke-sky-500" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {stop && <path d={stop} fill="none" className="stroke-red-500" strokeWidth={1.5} strokeDasharray="4 3" />}
        {firstStop && (
          <text x={x(firstStop.t) + 3} y={y(firstStop.price!) + (chart.side === "long" ? 9 : -3)} className="fill-red-500 text-[8px]">stop</text>
        )}

        {trades.map((e, i) => {
          const big = e.kind === "entry" || e.kind === "exit" || e.kind === "liquidation";
          return (
            <g key={i}>
              {e.kind === "liquidation" ? (
                <path d={`M${x(e.t) - 4},${y(e.price!) - 4}l8,8m0,-8l-8,8`} className="stroke-red-500" strokeWidth={2} />
              ) : (
                <circle cx={x(e.t)} cy={y(e.price!)} r={big ? 4 : 2.5} className={`${e.kind === "entry" ? "fill-emerald-500" : "fill-amber-500"} stroke-white dark:stroke-zinc-900`} strokeWidth={1.5} />
              )}
              {big && (
                <text x={x(e.t)} y={y(e.price!) - 7} textAnchor="middle" className="fill-current text-[8px] font-medium">
                  {LABEL[e.kind]}
                </text>
              )}
            </g>
          );
        })}

        {near && (
          <g pointerEvents="none">
            <line x1={x(near.t)} x2={x(near.t)} y1={PAD.t} y2={HT - PAD.b} className="stroke-zinc-400" strokeWidth={1} />
            <circle cx={x(near.t)} cy={y(near.p)} r={3} className="fill-sky-500" />
          </g>
        )}
      </svg>
      <figcaption className={`mt-1 flex justify-between gap-2 text-[11px] ${muted}`}>
        <span>{near ? `${day(near.t)} · ${money(near.p)}` : "Hover for the price at each hour"}</span>
        <span>{chart.credit}</span>
      </figcaption>
      <ul className={`mt-1 text-[11px] ${muted}`}>
        {chart.events.map((e, i) => (
          <li key={i}>
            {day(e.t)} · {LABEL[e.kind]}
            {e.price !== null && ` ${money(e.price)}`}
            {e.kind === "stop_move" && e.from != null && ` (was ${money(e.from)})`}
          </li>
        ))}
      </ul>
    </figure>
  );
}
