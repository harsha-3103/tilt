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
//     brighter dashed ghost line, a live tag in words that follow what the move meant for the
//     position ("Price −5.6% after you left · your exit avoided it" in green; "Price +8.4% ... you'd have
//     gained" in amber, never red), and the biggest moves after the exit marked ("Low −8.2% · 42h after
//     exit · avoided"). Labels sit on the side away from the line with a thin leader, at least 6 px from it
//     and from each other; a long label is shortened when there is no room;
//   - a crosshair on hover, with the price on the right axis and the time on the bottom axis.
// Playback (ui/record/playback.ts): plays once when it first comes into view and stays on the final
// frame. 1x / 2x restart it at that speed; clicking the chart while it plays switches to 2x.
// prefers-reduced-motion: the final frame, no animation.
import { Credit } from "../CoinGeckoCredit";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { afterExit, afterExitMarks, afterExitSummary, exitVerdict, markLabels, moveSinceExit, priceAt, REPLAY_AFTER_MS, REPLAY_HINDSIGHT, signedPct, stopAt, VERDICT_WORDS, type ReplayChart as Chart, type ReplayEvent } from "@tilt/core/trade-replay";
import { chartClicked, initialPlayback, SPEEDS, startAt, tick, type Playback } from "./playback";

/**
 * The drawing's size in REAL pixels: the SVG's viewBox is the width it's shown at (measured), so text
 * and tags stay 11-12 px whatever the container (popup, side panel, demo page). Only the plot stretches.
 */
const DEFAULT_W = 360;
function layout(width: number) {
  const W = Math.max(260, Math.round(width));
  const HT = Math.min(340, Math.max(220, Math.round(W * 0.6)));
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
    // After the exit, "good" (green) = the exit avoided a move against the position; "warn" (amber, never
    // red) = the move would have helped it. Hindsight, not a mistake.
    warn: "fill-amber-600 dark:fill-amber-400",
    warnText: "text-amber-700 dark:text-amber-400",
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
function spreadTags<T extends { y: number; h: number }>(tags: T[], { BOTTOM, PAD }: Layout): (T & { ty: number })[] {
  const sorted = [...tags].sort((a, b) => a.y - b.y).map((t) => ({ ...t, ty: t.y }));
  const gap = (a: { h: number }, b: { h: number }) => (a.h + b.h) / 2 + 1;
  for (let i = 1; i < sorted.length; i++) sorted[i]!.ty = Math.max(sorted[i]!.ty, sorted[i - 1]!.ty + gap(sorted[i - 1]!, sorted[i]!));
  const last = sorted.at(-1);
  const over = last ? last.ty + last.h / 2 - (BOTTOM + 2) : 0;
  if (over > 0) for (const t of sorted) t.ty -= over;
  for (let i = 0; i < sorted.length; i++) {
    const min = i === 0 ? PAD.t - 6 : sorted[i - 1]!.ty + gap(sorted[i - 1]!, sorted[i]!);
    sorted[i]!.ty = Math.max(sorted[i]!.ty, min);
  }
  return sorted;
}

// ---------- label placement: nothing on the plot may touch the price line or another label ----------
interface Rect { x: number; y: number; w: number; h: number }
type Pt = [number, number];
/** Least space, px, between a label and the price line (or another label). */
const LABEL_GAP = 6;
const LABEL_H = 14;

/** Does the segment a->b cross the box? (Liang-Barsky clipping.) */
function segmentHits(a: Pt, b: Pt, x0: number, y0: number, x1: number, y1: number): boolean {
  let t0 = 0, t1 = 1;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  for (const [p, q] of [[-dx, a[0] - x0], [dx, x1 - a[0]], [-dy, a[1] - y0], [dy, y1 - a[1]]] as const) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
  }
  return true;
}
/** Is the box (grown by the gap) touched by the line? */
export function touchesLine(r: Rect, line: Pt[]): boolean {
  const x0 = r.x - LABEL_GAP, y0 = r.y - LABEL_GAP, x1 = r.x + r.w + LABEL_GAP, y1 = r.y + r.h + LABEL_GAP;
  for (let i = 1; i < line.length; i++) if (segmentHits(line[i - 1]!, line[i]!, x0, y0, x1, y1)) return true;
  return false;
}
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w + LABEL_GAP && a.x + a.w + LABEL_GAP > b.x && a.y < b.y + b.h + LABEL_GAP && a.y + a.h + LABEL_GAP > b.y;
const clear = (r: Rect, line: Pt[], others: Rect[]) => !touchesLine(r, line) && !others.some((o) => overlaps(r, o));

/**
 * A label for the point `at`: on the side away from the line (`prefer`), as near as there is room,
 * with a leader line back to the point. A text that doesn't fit anywhere is replaced by the next, shorter
 * one in `variants`; only if even the shortest has no room is it put at the nearest spot.
 */
export function placeLabel(variants: string[], at: Pt, prefer: "above" | "below", line: Pt[], others: Rect[], box: { l: number; r: number; t: number; b: number }) {
  const other = prefer === "above" ? "below" : "above";
  for (const text of variants) {
    const w = textW(text, FS) + 6;
    for (const dist of [10, 18, 28, 40]) {
      for (const side of [prefer, other]) {
        for (const shift of [0, -(w / 2 + 6), w / 2 + 6]) {
          const cx = Math.min(Math.max(at[0] + shift, box.l + w / 2), box.r - w / 2);
          const rect = { x: cx - w / 2, y: side === "above" ? at[1] - dist - LABEL_H : at[1] + dist, w, h: LABEL_H };
          if (rect.y < box.t || rect.y + rect.h > box.b || rect.x < box.l - 0.5 || rect.x + rect.w > box.r + 0.5) continue;
          if (clear(rect, line, others)) return { text, rect, side };
        }
      }
    }
  }
  const text = variants.at(-1)!;
  const w = textW(text, FS) + 6;
  const cx = Math.min(Math.max(at[0], box.l + w / 2), box.r - w / 2);
  const rect = { x: cx - w / 2, y: Math.min(Math.max(prefer === "above" ? at[1] - 10 - LABEL_H : at[1] + 10, box.t), box.b - LABEL_H), w, h: LABEL_H };
  return { text, rect, side: prefer };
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
    // Room above and below the line (about 14% of the plot height each) for the labels to sit in.
    const padY = (hi0 - lo0 || hi0 * 0.01) * 0.2;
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

    // The price line in pixels (the whole path, ghost included): labels are placed against it once, so they
    // never jump while playing.
    const line: Pt[] = series.map((p) => [x(p.t), y(p.p)]);
    const box = { l: PAD.l + 2, r: RIGHT - 2, t: PAD.t, b: BOTTOM - 2 };
    const taken: Rect[] = [];

    // The "since you left" tag: two lines if there's room, else one short line. Sized for its widest wording
    // so it doesn't resize while the number changes.
    const exitX = x(chart.closeAt);
    let chip: { rect: Rect; two: boolean } | null = null;
    if (after) {
      const sizes = [
        { two: true, w: Math.max(textW("Price \u221200.0% after you left", FS_CHIP), textW(VERDICT_WORDS.avoided, FS)) + 16, h: 34 },
        { two: false, w: textW("\u221200.0% \u00b7 avoided", FS_CHIP) + 14, h: 20 },
      ];
      const spots = (w: number, h: number) => {
        const xs = [RIGHT - w - 2, exitX + 6, (exitX + RIGHT - w) / 2];
        const ys = [PAD.t + 2, BOTTOM - h - 2, PAD.t + (BOTTOM - PAD.t - h) / 3, PAD.t + (2 * (BOTTOM - PAD.t - h)) / 3];
        return ys.flatMap((yy) => xs.map((xx) => ({ x: xx, y: yy, w, h }))).filter((r) => r.x >= exitX + 2 && r.x + r.w <= RIGHT);
      };
      for (const sz of sizes) {
        const ok = spots(sz.w, sz.h).find((r) => clear(r, line, []));
        if (ok) { chip = { rect: ok, two: sz.two }; break; }
      }
      if (!chip) {
        // No clear spot at all: the one the line crosses least (the chip has an opaque background).
        const sz = sizes[1]!;
        const crossings = (r: Rect) => line.filter((p) => p[0] > r.x && p[0] < r.x + r.w && p[1] > r.y && p[1] < r.y + r.h).length;
        const best = [...spots(sz.w, sz.h)].sort((a, b) => crossings(a) - crossings(b))[0] ?? { x: RIGHT - sz.w - 2, y: PAD.t + 2, w: sz.w, h: sz.h };
        chip = { rect: best, two: false };
      }
      taken.push(chip.rect);
    }

    // The peak / trough after the exit: on the side away from the line, a leader line to its point,
    // shorter text when the long one doesn't fit.
    const marks = after
      ? afterExitMarks(after).map(({ kind, move }) => {
          const pt: Pt = [x(move.t), y(move.price)];
          // Above a high, below a low.
          const prefer = move.change >= 0 ? "above" : "below";
          const placed = placeLabel(markLabels(move), pt, prefer, line, taken, box);
          taken.push(placed.rect);
          return { kind, move, pt, ...placed };
        })
      : [];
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
      chip,
      after,
      marks,
      summary: afterExitSummary(chart.side, after, { closeAt: chart.closeAt, now: Date.now() }),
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
  // change = what the PRICE did (shown); forYou = what it meant for the position (decides the colour and words).
  const left = afterExitNow && exit && headP !== null ? moveSinceExit(chart.side, exit.price!, headP) : null;

  // Price-axis tags. None may overlap: Entry and Exit that are close become one tag; the stop always keeps
  // its own tag (also after the exit, at the level it had); the current-price tag yields first (it is
  // dropped when it would sit on another tag); what is left is spread apart.
  type Tag = { key: string; y: number; lines: string[]; fill: string; a: number; h: number };
  const oneLine = TAG_H, twoLines = 2 * TAG_H - 4;
  const tags: Tag[] = [];
  const stopTagAt = stopNow ?? stopAt(chart, Math.min(tp, chart.closeAt - 1));
  const entryTag = entry && shown(entry.t) > 0 ? { y: y(entry.price!), text: `Entry ${num(entry.price!)}`, a: shown(entry.t) } : null;
  const exitTag = exit && shown(exit.t) > 0 ? { y: y(exit.price!), text: `${exit.kind === "liquidation" ? "Liq." : "Exit"} ${num(exit.price!)}`, a: shown(exit.t) } : null;
  if (entryTag && exitTag && Math.abs(entryTag.y - exitTag.y) < TAG_H) {
    // Same price on screen: "Entry = Exit" over the one number, or both numbers when they differ a little.
    const same = num(entry!.price!) === num(exit!.price!);
    const lines = same ? [`Entry = ${exit!.kind === "liquidation" ? "Liq." : "Exit"}`, num(entry!.price!)] : [entryTag.text, exitTag.text];
    tags.push({ key: "entry-exit", y: (entryTag.y + exitTag.y) / 2, lines, fill: c.tag, a: Math.min(entryTag.a, exitTag.a), h: twoLines });
  } else {
    if (entryTag) tags.push({ key: "entry", y: entryTag.y, lines: [entryTag.text], fill: c.tag, a: entryTag.a, h: oneLine });
    if (exitTag) tags.push({ key: "exit", y: exitTag.y, lines: [exitTag.text], fill: c.tag, a: exitTag.a, h: oneLine });
  }
  if (stopTagAt !== null) tags.push({ key: "stop", y: y(stopTagAt), lines: [`Stop ${num(stopTagAt)}`], fill: "fill-red-500", a: 1, h: oneLine });
  if (progress > 0 && headP !== null) {
    const hy = y(headP);
    if (!tags.some((t) => Math.abs(t.y - hy) < (t.h + oneLine) / 2)) tags.push({ key: "head", y: hy, lines: [num(headP)], fill: afterExitNow ? c.tagGhost : c.tagHead, a: 1, h: oneLine });
  }
  const placedTags = spreadTags(tags, L);

  // The crosshair: where the pointer is, read back as a price (right axis) and a time (bottom axis).
  const cross = hover && hover.x >= PAD.l && hover.x <= RIGHT && hover.y >= PAD.t && hover.y <= BOTTOM ? { ...hover, t: timeAt((hover.x - PAD.l) / PLOT_W), p: geo.priceOfY(hover.y) } : null;

  const exitLabel = exit?.kind === "liquidation" ? "Liquidated here" : "You exited here";
  const bandW = x(chart.closeAt) - x(chart.openAt);
  const dur = duration(chart.closeAt - chart.openAt);
  const bandText = [`Your trade · ${dur}${zoomed ? " · zoomed in" : ""}`, `Trade · ${dur}${zoomed ? " (zoomed)" : ""}`, zoomed ? "Trade (zoomed)" : "Trade"].find((l) => textW(l, FS) * 1.08 < bandW - 6) ?? ""; // a little room before "You exited here"

  const verdict = after?.last ? exitVerdict(after.last.forYou) : "flat";
  const summaryTone = verdict === "avoided" ? c.upText : verdict === "gained" ? c.warnText : c.strong;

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
          const hidden = placedTags.some((t) => Math.abs(t.ty - gy) < t.h / 2 + 6) || (cross !== null && Math.abs(cross.y - gy) < TAG_H - 2);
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
        {/* After the exit the stop line has ended, but its tag stays: a faint dotted run to the axis */}
        {stopNow === null && stopTagAt !== null && exit && tp >= chart.closeAt && <line x1={x(chart.closeAt)} x2={RIGHT} y1={y(stopTagAt)} y2={y(stopTagAt)} className="stroke-red-500" strokeWidth={0.75} strokeDasharray="1 3" opacity={0.5} />}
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

        {/* The biggest moves after the exit: label on the side away from the line, thin leader to the point */}
        {geo.marks.map(({ kind, move, pt, rect, text }) => {
          const a = shown(move.t);
          if (a === 0) return null;
          const good = exitVerdict(move.forYou) === "avoided";
          const tone = good ? c.up : c.warn;
          // The leader runs to the label's near edge (top edge for a label below the point, bottom edge above it).
          const above = rect.y + rect.h / 2 < pt[1];
          const ex = Math.min(Math.max(pt[0], rect.x + 2), rect.x + rect.w - 2);
          const ey = above ? rect.y + rect.h : rect.y;
          return (
            <g key={kind} opacity={a} data-testid={`mark-${kind}`}>
              <line x1={pt[0]} y1={pt[1]} x2={ex} y2={ey} className={good ? "stroke-emerald-600 dark:stroke-emerald-400" : "stroke-amber-600 dark:stroke-amber-400"} strokeWidth={0.75} opacity={0.7} />
              <circle cx={pt[0]} cy={pt[1]} r={2.2} className={tone} />
              <text x={rect.x + rect.w / 2} y={rect.y + rect.h - 3.5} textAnchor="middle" paintOrder="stroke" strokeWidth={2.5} strokeLinejoin="round" className={`${tone} ${c.halo} text-[11px] font-medium`}>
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

        {/* "Price −5.6% after you left · your exit avoided it": green if leaving avoided a move against the
            position, amber (never red) if it would have helped; where the line is not */}
        {left !== null && chip && (() => {
          const v = exitVerdict(left.forYou);
          const r = chip.rect;
          const tone = v === "avoided" ? "fill-emerald-500/15 stroke-emerald-500/60" : v === "gained" ? "fill-amber-500/15 stroke-amber-500/60" : "fill-zinc-500/10 stroke-zinc-500/40";
          const ink = v === "avoided" ? c.up : v === "gained" ? c.warn : c.axis;
          const pct = signedPct(left.change);
          return (
            <g opacity={shown(chart.closeAt)} data-testid="since-you-left-chip" data-verdict={v}>
              <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={4} className={c.surface} />
              <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={4} strokeWidth={0.75} className={tone} />
              {chip.two ? (
                <>
                  <text x={r.x + r.w / 2} y={r.y + 14} textAnchor="middle" className={`${ink} text-[12px] font-semibold`} style={{ fontVariantNumeric: "tabular-nums" }} data-testid="since-you-left">
                    {`Price ${pct} after you left`}
                  </text>
                  <text x={r.x + r.w / 2} y={r.y + 27} textAnchor="middle" className={`${ink} text-[11px]`} data-testid="since-you-left-why">
                    {VERDICT_WORDS[v]}
                  </text>
                </>
              ) : (
                <text x={r.x + r.w / 2} y={r.y + 14} textAnchor="middle" className={`${ink} text-[12px] font-semibold`} style={{ fontVariantNumeric: "tabular-nums" }} data-testid="since-you-left">
                  {v === "flat" ? pct : `${pct} \u00b7 ${v === "avoided" ? "avoided" : "missed"}`}
                </text>
              )}
            </g>
          );
        })()}

        {/* Price-axis tags */}
        {placedTags.map((t) => (
          <g key={t.key} opacity={t.a} data-testid={`tag-${t.key}`}>
            <rect x={RIGHT + 1} y={t.ty - t.h / 2} width={PAD.r - 2} height={t.h} rx={2} className={t.fill} />
            {t.lines.map((line, i) => (
              <text key={i} x={RIGHT + 5} y={t.lines.length === 1 ? t.ty + 4 : t.ty + (i === 0 ? -3 : 9)} className="fill-white text-[11px] font-medium" style={{ fontVariantNumeric: "tabular-nums" }}>
                {line}
              </text>
            ))}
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
        <span className="truncate text-[10px] opacity-80"><Credit text={chart.credit} /></span>
      </div>
      <p className={`mt-1.5 text-[11px] leading-snug ${summaryTone}`} data-testid="after-exit-summary">
        {geo.summary}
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
