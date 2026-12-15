// One closed trade, replayed on an hourly price chart, drawn like a trading app's line chart. Plain
// SVG + requestAnimationFrame: no chart library (the popup must stay small). The numbers come from the
// server (or the demo's own synthetic prices) and from core's afterExit(); this file only draws them.
//
// What it shows:
//   - price axis on the right, time axis at the bottom, faint horizontal gridlines;
//   - one 1.5 px price line with a light gradient under it, up to the exit;
//   - drawn in real pixels (the viewBox is the measured width), so labels stay 11-12 px at any size;
//   - Entry and Exit as horizontal price lines with tags on the price axis; the stop as a dashed red
//     line with its own tag, gliding to its new level when it's moved;
//   - during the trade, the area between the entry line and the price: green in profit, red losing;
//   - the trade's period as a faint band ("zoomed in" when a short trade was stretched to be visible);
//   - AFTER THE EXIT (the point of the chart): a "You exited here" divider, then the price as a
//     brighter dashed ghost line, a live "+8.4% since you left" tag (for the trader's side), and the
//     biggest move after the exit marked ("Peak +12.1% · 18h after exit"; the trough too when bigger);
//   - a crosshair on hover, with the price on the right axis and the time on the bottom axis.
// Playback (ui/record/playback.ts): plays once when it first comes into view and stays on the final
// frame. 1x / 2x restart it at that speed; clicking the chart while it plays switches to 2x.
// prefers-reduced-motion: the final frame, no animation.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { afterExit, afterExitMarks, afterExitSummary, moveSinceExit, priceAt, REPLAY_AFTER_MS, REPLAY_HINDSIGHT, signedPct, type ReplayChart as Chart, type ReplayEvent } from "@tilt/core/trade-replay";
import { chartClicked, initialPlayback, SPEEDS, startAt, tick, type Playback } from "./playback";

/**
 * The drawing's size in REAL pixels: the SVG's viewBox is the width it's shown at (measured), so text
 * and tags stay 11-12 px whatever the container (popup, side panel, demo page). Only the plot stretches.
 */
const DEFAULT_W = 360;
function layout(width: number) {
  const W = Math.max(260, Math.round(width));
  const HT = Math.min(320, Math.max(200, Math.round(W * 0.55)));
  const PAD = { l: 4, r: 82, t: 30, b: 24 };
  const PLOT_W = W - PAD.l - PAD.r;
  return { W, HT, PAD, PLOT_W, BOTTOM: HT - PAD.b, RIGHT: PAD.l + PLOT_W };
}
type Layout = ReturnType<typeof layout>;
const H_MS = 3_600_000;
/** Markers fade in, and a moved stop glides, over this share of the playback. */
const EASE_U = 0.04;
/** Share of the width (and of the playback) given to a short trade, so its entry, stop and exit can be seen. */
const TRADE_SHARE = 0.3;
/** Samples of the time <-> width map. */
const WARP_N = 600;
/** Price-axis tags: height in px (they never overlap). */
const TAG_H = 16;
/** Time-axis labels at least this far apart, px. */
const TICK_GAP = 64;
/** Label sizes, px: axis and tags 11, the "since you left" chip 12. */
const FS = 11;
const FS_CHIP = 12;

const easeOut = (x: number) => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3;
/** Tags: 164.68, or 0.1234 under 10 (no $, as on a trading chart's axis). */
const num = (v: number) => (v < 10 ? v.toFixed(4) : v.toFixed(2));
const money = (v: number) => `$${v.toLocaleString(undefined, { maximumFractionDigits: v < 10 ? 4 : 2 })}`;
const day = (t: number) => new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const duration = (ms: number) => (ms < 90 * 60_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : ms < 48 * H_MS ? `${Math.round(ms / H_MS)} h` : `${Math.round(ms / (24 * H_MS))} days`);
/** Rough text width in viewBox units (system UI font), to keep labels inside the plot. */
const textW = (s: string, size: number) => s.length * size * 0.52;
const LABEL: Record<ReplayEvent["kind"], string> = {
  entry: "Entry",
  add: "Add",
  reduce: "Reduce",
  exit: "Exit",
  liquidation: "Liquidated",
  stop_set: "Stop",
  stop_move: "Stop moved",
  stop_removed: "Stop removed",
};

/** One palette from the design tokens. Light/dark, and the always-dark demo (.tilt-dark), come from the
 * `dark:` variant; "dark" stays as a name so callers keep working. */
const AUTO = {
    line: "stroke-sky-600 dark:stroke-sky-400",
    lineColor: "text-sky-500 dark:text-sky-400",
    ghost: "stroke-sky-400 dark:stroke-sky-300",
    head: "fill-sky-600 dark:fill-sky-400",
    ghostHead: "fill-sky-400 dark:fill-sky-300",
    hollow: "fill-surface stroke-sky-600 dark:stroke-sky-400",
    /** The chart's background: behind labels and the live tag, so they stay readable over a line. */
    surface: "fill-surface",
    halo: "stroke-surface",
    grid: "stroke-line",
    axis: "fill-faint",
    level: "stroke-zinc-400 dark:stroke-zinc-500",
    band: "fill-zinc-500/[0.06] dark:fill-zinc-400/[0.05]",
    tag: "fill-zinc-700 dark:fill-zinc-600",
    tagHead: "fill-sky-600 dark:fill-sky-500",
    tagGhost: "fill-sky-500 dark:fill-sky-400",
    text: "text-faint",
    strong: "text-ink",
    button: "border-line text-muted hover:bg-sunken",
    on: "border-ink bg-ink text-surface",
    up: "fill-emerald-600 dark:fill-emerald-400",
    down: "fill-red-600 dark:fill-red-400",
    upText: "text-emerald-700 dark:text-emerald-400",
    downText: "text-red-700 dark:text-red-400",
} as const;
const TONES = { auto: AUTO, dark: AUTO };

const motionQuery = () => (typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null);

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => motionQuery()?.matches ?? false);
  useEffect(() => {
    const q = motionQuery();
    if (!q) return;
    const on = () => setReduced(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return reduced;
}

/** 4 to 6 round price levels covering [lo, hi]. */
function priceTicks(lo: number, hi: number): { values: number[]; decimals: number } {
  const range = hi - lo || Math.abs(hi) * 0.01 || 1;
  const mag = 10 ** Math.floor(Math.log10(range / 5));
  const steps = [1, 2, 2.5, 5, 10, 20].map((m) => m * mag);
  const count = (s: number) => Math.floor(hi / s) - Math.ceil(lo / s) + 1;
  const step = steps.filter((s) => count(s) >= 4 && count(s) <= 6).sort((a, b) => Math.abs(count(a) - 5) - Math.abs(count(b) - 5))[0] ?? steps[2]!;
  const values: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) values.push(Number(v.toFixed(10)));
  let decimals = 0; // as many as the step needs: 2.5 -> 1, 0.25 -> 2
  while (decimals < 6 && Math.abs(step * 10 ** decimals - Math.round(step * 10 ** decimals)) > 1e-6) decimals++;
  return { values, decimals };
}

/** Rank of a time as an axis tick: local midnight first, then 12 h, 6 h, 3 h, whole hours, half hours, quarters. */
function tickRank(t: number): number {
  const d = new Date(t);
  const h = d.getHours(), m = d.getMinutes();
  if (m === 0 && h === 0) return 0;
  if (m === 0) return h % 12 === 0 ? 1 : h % 6 === 0 ? 2 : h % 3 === 0 ? 3 : 4;
  return m === 30 ? 5 : 6;
}

/** Spread price-axis tags so none overlaps: keep their order, push apart, keep inside the plot. */
function spreadTags<T extends { y: number }>(tags: T[], { BOTTOM, PAD }: Layout): (T & { ty: number })[] {
  const sorted = [...tags].sort((a, b) => a.y - b.y).map((t) => ({ ...t, ty: t.y }));
  for (let i = 1; i < sorted.length; i++) sorted[i]!.ty = Math.max(sorted[i]!.ty, sorted[i - 1]!.ty + TAG_H + 1);
  const over = (sorted.at(-1)?.ty ?? 0) - (BOTTOM - TAG_H / 2);
  if (over > 0) for (const t of sorted) t.ty -= over;
  for (let i = 0; i < sorted.length; i++) sorted[i]!.ty = Math.max(sorted[i]!.ty, PAD.t - 6 + i * (TAG_H + 1));
  return sorted;
}

export function ReplayChart({ chart, tone = "auto", autoPlay = true }: { chart: Chart; tone?: keyof typeof TONES; autoPlay?: boolean }) {
  const c = TONES[tone];
  const reduced = useReducedMotion();
  const [pb, setPb] = useState<Playback>(() => initialPlayback(reduced || !autoPlay));
  const [hover, setHover] = useState<{ x: number; y: number }>();
  const figure = useRef<HTMLElement>(null);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  // The shown width, so one SVG unit is one pixel (fixed-size text). Tests and old browsers: 360.
  const [width, setWidth] = useState(DEFAULT_W);
  useEffect(() => {
    const el = figure.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(([e]) => e && e.contentRect.width > 0 && setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const L = useMemo(() => layout(width), [width]);
  const { W, HT, PAD, PLOT_W, BOTTOM, RIGHT } = L;

  // Reduced motion: the final frame, and it stays there.
  useEffect(() => {
    if (reduced) setPb((p) => ({ ...p, progress: 1, playing: false }));
  }, [reduced]);

  // Auto-play once, the first time the chart is on screen.
  useEffect(() => {
    if (!autoPlay || reduced || chart.empty) return;
    const first = (p: Playback) => (p.progress === 0 && !p.playing ? startAt(1, false) : p);
    const el = figure.current;
    if (!el || typeof IntersectionObserver !== "function") {
      setPb(first);
      return;
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setPb(first);
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [autoPlay, reduced, chart.empty]);

  // One requestAnimationFrame loop while playing; tick() stops it at the end (no loop).
  useEffect(() => {
    if (!pb.playing) return;
    let raf = 0;
    let last: number | undefined;
    const frame = (now: number) => {
      const dt = last === undefined ? 0 : Math.min(now - last, 100); // a background tab mustn't jump ahead
      last = now;
      setPb((p) => tick(p, dt));
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [pb.playing]);

  // Everything that doesn't move: scales, the time map, ticks, what happened after the exit.
  const geo = useMemo(() => {
    const trades = chart.events.filter((e) => !e.kind.startsWith("stop") && e.price !== null);
    const entry = trades.find((e) => e.kind === "entry") ?? null;
    const exit = trades.find((e) => e.kind === "exit" || e.kind === "liquidation") ?? null;
    // The line passes through the trade's own fills (real prices at those moments) as well as the hours.
    const series = [...chart.prices, ...trades.map((e) => ({ t: e.t, p: e.price! }))].sort((a, b) => a.t - b.t);
    // Ends 72 h after the exit (where afterExit reads its last number), or where the data ends if sooner.
    const end = Math.min(chart.to, chart.closeAt + REPLAY_AFTER_MS, Math.max(chart.closeAt, series.at(-1)?.t ?? chart.closeAt));
    const levels = [...series.map((p) => p.p), ...chart.stopSteps.flatMap((s) => (s.price === null ? [] : [s.price]))];
    const lo0 = Math.min(...levels), hi0 = Math.max(...levels);
    const padY = (hi0 - lo0 || hi0 * 0.01) * 0.1;
    const lo = lo0 - padY, hi = hi0 + padY;
    const y = (p: number) => PAD.t + (1 - (p - lo) / (hi - lo)) * (BOTTOM - PAD.t);
    const priceOfY = (py: number) => lo + (1 - (py - PAD.t) / (BOTTOM - PAD.t)) * (hi - lo);

    // Time -> width (and playback): a short trade inside a 4-day window would be a few pixels wide, so its
    // period is stretched to TRADE_SHARE of the width with smooth edges ("zoomed in"). Long trades stay linear.
    const span = end - chart.from;
    const inTrade = Math.max(chart.closeAt - chart.openAt, span / WARP_N);
    // The ramps inside the band average half the boost, so the fully stretched part is 80% of the trade.
    const boost = Math.max(1, (TRADE_SHARE / (1 - TRADE_SHARE)) * ((span - inTrade) / (inTrade * 0.8)));
    // The stretch rises and falls smoothly INSIDE the trade's own period, so the hours around it (whose
    // price is only known hourly) stay at the normal scale.
    const ramp = inTrade * 0.2;
    const smooth = (z: number) => (z <= 0 ? 0 : z >= 1 ? 1 : z * z * (3 - 2 * z));
    const density = (t: number) => 1 + (boost - 1) * smooth((t - chart.openAt) / ramp) * (1 - smooth((t - chart.closeAt + ramp) / ramp));
    // Samples: even over the window, plus dense inside the trade (where the stretch changes fast).
    const ts = [...new Set([
      ...Array.from({ length: WARP_N + 1 }, (_, k) => chart.from + (span * k) / WARP_N),
      ...Array.from({ length: WARP_N / 3 + 1 }, (_, k) => chart.openAt + ((chart.closeAt - chart.openAt) * k) / (WARP_N / 3)),
    ])].filter((t) => t >= chart.from && t <= end).sort((a, b) => a - b);
    const n = ts.length - 1;
    const us: number[] = [0];
    for (let k = 1; k <= n; k++) us.push(us[k - 1]! + ((density(ts[k - 1]!) + density(ts[k]!)) / 2) * (ts[k]! - ts[k - 1]!));
    const total = us[n]!;
    for (let k = 0; k <= n; k++) us[k] = us[k]! / total;
    const look = (from: number[], to: number[], v: number) => {
      if (v <= from[0]!) return to[0]!;
      if (v >= from[n]!) return to[n]!;
      let a = 0, b = n;
      while (b - a > 1) {
        const mid = (a + b) >> 1;
        if (from[mid]! <= v) a = mid;
        else b = mid;
      }
      return to[a]! + ((to[b]! - to[a]!) * (v - from[a]!)) / (from[b]! - from[a]! || 1);
    };
    const timeAt = (u: number) => look(us, ts, u);
    const progressAt = (t: number) => look(ts, us, t);
    const x = (t: number) => PAD.l + progressAt(t) * PLOT_W;

    // Time ticks: the roundest times first (midnights, then 12 h, 6 h...), never closer than TICK_GAP.
    const cands: number[] = [];
    for (let t = Math.ceil(chart.from / (15 * 60_000)) * 15 * 60_000; t <= end; t += 15 * 60_000) cands.push(t);
    const timeTicks: { t: number; x: number; label: string }[] = [];
    // Half and quarter hours only when the trade itself is that short.
    const finest = chart.closeAt - chart.openAt < H_MS ? 6 : chart.closeAt - chart.openAt < 2 * H_MS ? 5 : 4;
    for (const t of cands.filter((t) => tickRank(t) <= finest).sort((a, b) => tickRank(a) - tickRank(b) || a - b)) {
      const tx = x(t);
      if (tx < PAD.l + 24 || tx > RIGHT - 24 || timeTicks.some((k) => Math.abs(k.x - tx) < TICK_GAP)) continue;
      const d = new Date(t);
      const label = tickRank(t) === 0 ? d.toLocaleDateString(undefined, { day: "numeric", month: "short" }) : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
      timeTicks.push({ t, x: tx, label });
    }

    const after = afterExit(chart);

    // Where the "since you left" chip goes: of four spots in the after-exit area, the one the price line
    // crosses least (decided once, so it never jumps while playing).
    const chipW = textW("\u221200.0% since you left", FS_CHIP) + 14;
    const spots = [
      { x: RIGHT - chipW - 2, y: PAD.t + 2 },
      { x: RIGHT - chipW - 2, y: BOTTOM - 22 },
      { x: x(chart.closeAt) + 4, y: PAD.t + 2 },
      { x: x(chart.closeAt) + 4, y: BOTTOM - 22 },
    ].filter((b) => b.x >= x(chart.closeAt) + 2 && b.x + chipW <= RIGHT);
    const crossings = (b: { x: number; y: number }) => series.filter((p) => { const px = x(p.t), py = y(p.p); return px > b.x - 4 && px < b.x + chipW + 4 && py > b.y - 4 && py < b.y + 22; }).length;
    const chip = [...spots].sort((a, b) => crossings(a) - crossings(b))[0] ?? { x: RIGHT - chipW - 2, y: PAD.t + 2 };
    return {
      trades,
      entry,
      exit,
      series,
      end,
      y,
      priceOfY,
      x,
      timeAt,
      progressAt,
      timeTicks,
      ticks: priceTicks(lo, hi),
      zoomed: boost > 1.05,
      chip: { ...chip, w: chipW },
      after,
      marks: after ? afterExitMarks(after) : [],
      summary: afterExitSummary(chart.side, after),
    };
  }, [chart, L]);

  if (chart.empty) return <p className={`text-xs ${c.text}`}>{chart.empty}</p>;

  const { x, y, series, entry, exit, after, timeAt, progressAt, zoomed, chip } = geo;
  const progress = pb.progress;
  const tp = timeAt(progress);
  /** 0..1, eased: how far into its fade-in (or glide) something at chart time t is. */
  const shown = (t: number) => (tp < t ? 0 : progress >= 1 ? 1 : easeOut((progress - progressAt(t)) / EASE_U));

  /** The price line's points between two times. */
  const points = (from: number, to: number) => {
    const pts = series.filter((p) => p.t > from && p.t < to);
    const a = priceAt(series, from), b = priceAt(series, to);
    if (a !== null) pts.unshift({ t: from, p: a });
    if (b !== null && to > from) pts.push({ t: to, p: b });
    return pts;
  };
  /** A path through the points; a gap where an hour is missing. */
  const path = (pts: { t: number; p: number }[]) => {
    let d = "";
    let prev: number | undefined;
    for (const p of pts) {
      d += `${prev === undefined || p.t - prev > H_MS * 1.5 ? "M" : "L"}${x(p.t).toFixed(1)},${y(p.p).toFixed(1)}`;
      prev = p.t;
    }
    return d;
  };
  const solidPts = points(chart.from, Math.min(tp, chart.closeAt));
  const solid = path(solidPts);
  const area = solidPts.length > 1 ? `${solid}L${x(solidPts.at(-1)!.t).toFixed(1)},${BOTTOM}L${x(solidPts[0]!.t).toFixed(1)},${BOTTOM}Z` : "";
  const ghost = tp > chart.closeAt ? path(points(chart.closeAt, tp)) : "";

  // In the trade: the area between the entry line and the price, split at the entry line (green / red).
  const yEntry = entry ? y(entry.price!) : null;
  let pnl = "";
  if (entry && yEntry !== null && tp > chart.openAt) {
    const pts = points(chart.openAt, Math.min(tp, chart.closeAt));
    if (pts.length > 1) pnl = `${path(pts)}L${x(pts.at(-1)!.t).toFixed(1)},${yEntry.toFixed(1)}L${x(pts[0]!.t).toFixed(1)},${yEntry.toFixed(1)}Z`;
  }
  const profitAbove = chart.side === "long";

  // The stop: a dashed step line up to the playhead (or the exit). A move glides to the new level.
  const steps = chart.stopSteps;
  let stop = "";
  let stopNow: number | null = null;
  const stopEnd = Math.min(tp, chart.closeAt);
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]!, next = steps[i + 1];
    if (s.price === null || s.t > stopEnd) continue;
    const prevLevel = i > 0 ? steps[i - 1]!.price : null;
    const level = prevLevel === null ? s.price : prevLevel + (s.price - prevLevel) * shown(s.t);
    const segEnd = Math.min(next?.t ?? chart.closeAt, stopEnd);
    stop += prevLevel === null ? `M${x(s.t).toFixed(1)},${y(level).toFixed(1)}` : `M${x(s.t).toFixed(1)},${y(prevLevel).toFixed(1)}V${y(level).toFixed(1)}`;
    stop += `H${Math.max(x(segEnd), x(s.t) + 0.5).toFixed(1)}`;
    if (tp < (next?.t ?? chart.closeAt)) stopNow = level;
  }

  const headP = priceAt(series, tp);
  const afterExitNow = tp > chart.closeAt;
  const left = afterExitNow && exit && headP !== null ? moveSinceExit(chart.side, exit.price!, headP).forYou : null;

  // Price-axis tags (spread so none overlaps); gridline labels hide behind them.
  type Tag = { key: string; y: number; text: string; fill: string; a: number };
  const tags: Tag[] = [];
  if (entry && shown(entry.t) > 0) tags.push({ key: "entry", y: y(entry.price!), text: `Entry ${num(entry.price!)}`, fill: c.tag, a: shown(entry.t) });
  if (stopNow !== null) tags.push({ key: "stop", y: y(stopNow), text: `Stop ${num(stopNow)}`, fill: "fill-red-500", a: 1 });
  if (exit && shown(exit.t) > 0) tags.push({ key: "exit", y: y(exit.price!), text: `${exit.kind === "liquidation" ? "Liq." : "Exit"} ${num(exit.price!)}`, fill: c.tag, a: shown(exit.t) });
  if (progress > 0 && headP !== null) tags.push({ key: "head", y: y(headP), text: num(headP), fill: afterExitNow ? c.tagGhost : c.tagHead, a: 1 });
  const placedTags = spreadTags(tags, L);

  // The crosshair: where the pointer is, read back as a price (right axis) and a time (bottom axis).
  const cross = hover && hover.x >= PAD.l && hover.x <= RIGHT && hover.y >= PAD.t && hover.y <= BOTTOM ? { ...hover, t: timeAt((hover.x - PAD.l) / PLOT_W), p: geo.priceOfY(hover.y) } : null;

  const exitLabel = exit?.kind === "liquidation" ? "Liquidated here" : "You exited here";
  const bandW = x(chart.closeAt) - x(chart.openAt);
  const dur = duration(chart.closeAt - chart.openAt);
  const bandText = [`Your trade · ${dur}${zoomed ? " · zoomed in" : ""}`, `Trade · ${dur}${zoomed ? " (zoomed)" : ""}`, zoomed ? "Trade (zoomed)" : "Trade"].find((l) => textW(l, FS) * 1.08 < bandW - 6) ?? ""; // a little room before "You exited here"
  const leftText = left === null ? "" : `${signedPct(left)} since you left`;

  return (
    <figure ref={figure} className="m-0" data-progress={progress.toFixed(3)} data-playing={pb.playing}>
      <svg
        viewBox={`0 0 ${W} ${HT}`}
        className="block w-full cursor-crosshair touch-none select-none"
        role="img"
        aria-label={`${chart.asset} ${chart.side}: hourly price from ${day(chart.from)} to ${day(geo.end)}.${entry ? ` Entry ${money(entry.price!)}` : ""}${exit ? `, ${LABEL[exit.kind].toLowerCase()} ${money(exit.price!)}` : ""}. ${geo.summary}`}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setHover({ x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * HT });
        }}
        onPointerLeave={() => setHover(undefined)}
        onClick={() => setPb(chartClicked)}
        data-testid="replay-plot"
      >
        <defs>
          <linearGradient id={`fill${uid}`} x1="0" y1="0" x2="0" y2="1" className={c.lineColor}>
            <stop offset="0" stopColor="currentColor" stopOpacity={0.1} />
            <stop offset="1" stopColor="currentColor" stopOpacity={0} />
          </linearGradient>
          {yEntry !== null && (
            <>
              <clipPath id={`above${uid}`}>
                <rect x={PAD.l} y={0} width={PLOT_W} height={Math.max(0, yEntry)} />
              </clipPath>
              <clipPath id={`below${uid}`}>
                <rect x={PAD.l} y={yEntry} width={PLOT_W} height={Math.max(0, HT - yEntry)} />
              </clipPath>
            </>
          )}
        </defs>

        {/* Grid and price axis */}
        {geo.ticks.values.map((v) => {
          const gy = y(v);
          if (gy < PAD.t - 4 || gy > BOTTOM) return null;
          const hidden = placedTags.some((t) => Math.abs(t.ty - gy) < TAG_H - 2) || (cross !== null && Math.abs(cross.y - gy) < TAG_H - 2);
          return (
            <g key={v}>
              <line x1={PAD.l} x2={RIGHT} y1={gy} y2={gy} className={c.grid} strokeWidth={0.75} />
              {!hidden && (
                <text x={RIGHT + 6} y={gy + 4} className={`${c.axis} text-[11px]`} style={{ fontVariantNumeric: "tabular-nums" }}>
                  ${v.toLocaleString(undefined, { minimumFractionDigits: geo.ticks.decimals, maximumFractionDigits: geo.ticks.decimals })}
                </text>
              )}
            </g>
          );
        })}
        {/* Time axis */}
        <line x1={PAD.l} x2={RIGHT} y1={BOTTOM} y2={BOTTOM} className={c.grid} strokeWidth={0.75} />
        {geo.timeTicks.map((k) =>
          cross && Math.abs(cross.x - k.x) < 50 ? null : (
            <text key={k.t} x={k.x} y={BOTTOM + 16} textAnchor="middle" className={`${c.axis} text-[11px]`}>
              {k.label}
            </text>
          ),
        )}

        {/* The trade's own period */}
        {tp >= chart.openAt && (
          <g opacity={shown(chart.openAt)}>
            <rect x={x(chart.openAt)} y={PAD.t - 20} width={Math.max(1, bandW)} height={BOTTOM - PAD.t + 20} className={c.band} />
            <text x={x(chart.openAt) + 3} y={PAD.t - 8} className={`${c.axis} text-[11px]`}>
              {bandText}
            </text>
          </g>
        )}

        {/* Line, fill, profit / loss, entry and stop */}
        {area && <path d={area} fill={`url(#fill${uid})`} />}
        {pnl && (
          <>
            <path d={pnl} clipPath={`url(#${profitAbove ? "above" : "below"}${uid})`} className="fill-emerald-500/12" />
            <path d={pnl} clipPath={`url(#${profitAbove ? "below" : "above"}${uid})`} className="fill-red-500/12" />
          </>
        )}
        {entry && yEntry !== null && shown(entry.t) > 0 && <line x1={x(entry.t)} x2={RIGHT} y1={yEntry} y2={yEntry} className={c.level} strokeWidth={0.75} opacity={0.8 * shown(entry.t)} />}
        {stop && <path d={stop} fill="none" className="stroke-red-500" strokeWidth={1.1} strokeDasharray="4 3" />}
        <path d={solid} fill="none" className={c.line} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />

        {/* After the exit */}
        {exit && afterExitNow && (
          <g opacity={shown(exit.t)}>
            <line x1={x(exit.t)} x2={x(exit.t)} y1={PAD.t - 20} y2={BOTTOM} className={c.level} strokeWidth={0.75} strokeDasharray="2 2" />
            <text x={x(exit.t) + 3} y={PAD.t - 8} className={`${c.axis} text-[11px] font-semibold`}>
              {exitLabel}
            </text>
            <line x1={x(exit.t)} x2={RIGHT} y1={y(exit.price!)} y2={y(exit.price!)} className={c.level} strokeWidth={0.75} strokeDasharray="1 2" />
          </g>
        )}
        {ghost && <path d={ghost} fill="none" className={c.ghost} strokeWidth={1.5} strokeDasharray="4 3" strokeLinejoin="round" />}

        {/* Fills on the line */}
        {geo.trades.map((e, i) => {
          const a = shown(e.t);
          if (a === 0) return null;
          const big = e.kind === "entry" || e.kind === "exit" || e.kind === "liquidation";
          return <circle key={i} cx={x(e.t)} cy={y(e.price!)} r={big ? 2.6 : 1.8} opacity={a} className={e.kind === "entry" ? c.head : c.hollow} strokeWidth={1.2} />;
        })}

        {/* The biggest move after the exit (and the trough when it's bigger against you) */}
        {geo.marks.map(({ kind, move }) => {
          const a = shown(move.t);
          if (a === 0) return null;
          const mx = x(move.t), my = y(move.price);
          const text = `${kind === "peak" ? "Peak" : "Trough"} ${signedPct(move.forYou)} · ${Math.round(move.hoursAfter)}h after exit`;
          const w = textW(text, FS);
          const tx = Math.min(Math.max(mx, PAD.l + w / 2 + 2), RIGHT - w / 2 - 2);
          // Away from the line (above a high, below a low), unless that lands on the "since you left" chip.
          const onChip = (ty: number) => left !== null && ty > chip.y - 1 && ty - 11 < chip.y + 19 && tx + w / 2 > chip.x - 2 && tx - w / 2 < chip.x + chip.w + 2;
          const away = (kind === "peak") === (chart.side === "long") ? my - 7 : my + 15;
          const other = away < my ? my + 15 : my - 7;
          const clamp = (v: number) => Math.min(Math.max(v, PAD.t + 10), BOTTOM - 3);
          const ty = !onChip(clamp(away)) ? clamp(away) : !onChip(clamp(other)) ? clamp(other) : clamp(away);
          return (
            <g key={kind} opacity={a} data-testid={`mark-${kind}`}>
              <circle cx={mx} cy={my} r={2.2} className={kind === "peak" ? c.up : c.down} />
              <text x={tx} y={ty} textAnchor="middle" paintOrder="stroke" strokeWidth={2.5} strokeLinejoin="round" className={`${kind === "peak" ? c.up : c.down} ${c.halo} text-[11px] font-medium`}>
                {text}
              </text>
            </g>
          );
        })}

        {/* The head of the line: a small glowing dot */}
        {progress > 0 && headP !== null && (
          <g>
            <circle cx={x(tp)} cy={y(headP)} r={5.5} opacity={pb.playing ? 0.25 : 0.15} className={afterExitNow ? c.ghostHead : c.head} />
            <circle cx={x(tp)} cy={y(headP)} r={2.2} className={afterExitNow ? c.ghostHead : c.head} />
          </g>
        )}

        {/* "+8.4% since you left": live, for the trader's side, on an opaque chip where the line least crosses */}
        {left !== null && (
          <g opacity={shown(chart.closeAt)}>
            <rect x={chip.x} y={chip.y} width={chip.w} height={19} rx={4} className={c.surface} />
            <rect x={chip.x} y={chip.y} width={chip.w} height={19} rx={4} strokeWidth={0.75} className={left >= 0 ? "fill-emerald-500/15 stroke-emerald-500/60" : "fill-red-500/15 stroke-red-500/60"} />
            <text x={chip.x + chip.w / 2} y={chip.y + 13.4} textAnchor="middle" className={`${left >= 0 ? c.up : c.down} text-[12px] font-semibold`} style={{ fontVariantNumeric: "tabular-nums" }} data-testid="since-you-left">
              {leftText}
            </text>
          </g>
        )}

        {/* Price-axis tags */}
        {placedTags.map((t) => (
          <g key={t.key} opacity={t.a} data-testid={`tag-${t.key}`}>
            <rect x={RIGHT + 1} y={t.ty - TAG_H / 2} width={PAD.r - 2} height={TAG_H} rx={2} className={t.fill} />
            <text x={RIGHT + 5} y={t.ty + 4} className="fill-white text-[11px] font-medium" style={{ fontVariantNumeric: "tabular-nums" }}>
              {t.text}
            </text>
          </g>
        ))}

        {/* Crosshair */}
        {cross && (
          <g pointerEvents="none">
            <line x1={cross.x} x2={cross.x} y1={PAD.t - 20} y2={BOTTOM} className={c.level} strokeWidth={0.6} strokeDasharray="3 3" />
            <line x1={PAD.l} x2={RIGHT} y1={cross.y} y2={cross.y} className={c.level} strokeWidth={0.6} strokeDasharray="3 3" />
            <rect x={RIGHT + 1} y={cross.y - TAG_H / 2} width={PAD.r - 2} height={TAG_H} rx={2} className={c.tag} />
            <text x={RIGHT + 4} y={cross.y + 4} className="fill-white text-[11px]" style={{ fontVariantNumeric: "tabular-nums" }}>
              {num(cross.p)}
            </text>
            <rect x={Math.min(Math.max(cross.x, PAD.l + 46), RIGHT - 46) - 46} y={BOTTOM + 3} width={92} height={TAG_H} rx={3} className={c.tag} />
            <text x={Math.min(Math.max(cross.x, PAD.l + 46), RIGHT - 46)} y={BOTTOM + 3 + TAG_H / 2 + 4} textAnchor="middle" className="fill-white text-[11px]">
              {day(cross.t)}
            </text>
          </g>
        )}
      </svg>

      <div className={`mt-1.5 flex items-center justify-between gap-2 ${c.text}`}>
        <div className="flex" role="radiogroup" aria-label="Replay speed">
          {SPEEDS.map((s) => (
            <button
              key={s}
              role="radio"
              aria-checked={pb.speed === s}
              onClick={() => setPb(startAt(s, reduced))}
              className={`border px-2 py-0.5 text-[11px] font-medium first:rounded-l-md last:rounded-r-md ${pb.speed === s ? c.on : c.button}`}
            >
              {s}x
            </button>
          ))}
        </div>
        <span className="truncate text-[10px] opacity-80">{chart.credit}</span>
      </div>
      <p className={`mt-1.5 text-[11px] leading-snug ${c.strong}`} data-testid="after-exit-summary">
        {geo.summary}
        {chart.side === "short" && after?.at72h && (
          <span className={`ml-1 font-medium ${after.at72h.forYou >= 0 ? c.upText : c.downText}`}>({signedPct(after.at72h.forYou)} for your short at 72h)</span>
        )}
      </p>
      <p className={`text-[10px] ${c.text}`}>{REPLAY_HINDSIGHT}</p>
      <details className={`mt-1 text-[11px] ${c.text}`}>
        <summary className="cursor-pointer">Events</summary>
        <ul className="mt-1">
          {chart.events.map((e, i) => (
            <li key={i}>
              {day(e.t)} · {LABEL[e.kind]}
              {e.price !== null && ` ${money(e.price)}`}
              {e.kind === "stop_move" && e.from != null && ` (was ${money(e.from)})`}
            </li>
          ))}
        </ul>
      </details>
    </figure>
  );
}
