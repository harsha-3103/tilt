// One closed trade, replayed on an hourly price chart. Plain SVG + requestAnimationFrame: no chart
// library (the popup must stay small). The data comes from the server, or on the demo page from the
// demo's own synthetic prices; this file only draws it, and never changes a number.
//
// Playback: a playhead moves left to right through the chart's time. Everything is a pure function of
// the playhead time, so playing, pausing and scrubbing always agree:
//   - the price line draws itself up to the playhead (one accent colour until the exit, muted grey after);
//   - entry, stop set/moves and exit fade in as the playhead reaches them (eased);
//   - the stop is a step line whose level glides to its new value when it's moved (eased);
//   - the playhead slows down (smoothly) between entry and exit, so a short trade can be watched;
// Controls: play/pause, scrubber, speed 1x/2x/4x, restart. Auto-plays once when it first comes into view.
// prefers-reduced-motion: shows the final state, no animation (the scrubber still works, instantly).
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReplayChart as Chart, ReplayEvent } from "@tilt/core/trade-replay";

const W = 320;
const HT = 156;
const PAD = { l: 10, r: 10, t: 22, b: 20 };
const H_MS = 3_600_000;
/** One playback at 1x, ms. */
export const PLAY_MS = 6_000;
export const SPEEDS = [1, 2, 4] as const;
/** Markers fade in, and a moved stop glides, over this share of the playback (~180 ms at 1x). */
const EASE_U = 0.03;
/** Share of the playback spent between entry and exit: the playhead slows down where the trade happens. */
const TRADE_SHARE = 0.4;
/** Samples of the playhead's time map (smooth speed changes, then looked up). */
const WARP_N = 600;

const easeOut = (x: number) => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3;
const money = (v: number) => `$${v.toLocaleString(undefined, { maximumFractionDigits: v < 10 ? 4 : 2 })}`;
const day = (t: number) => new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const duration = (ms: number) => (ms < 90 * 60_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : ms < 48 * H_MS ? `${Math.round(ms / H_MS)} h` : `${Math.round(ms / (24 * H_MS))} days`);
const short = (t: number) => new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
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

/** One accent, muted greys. "auto" follows light/dark mode; "dark" is the always-dark demo page. */
const TONES = {
  auto: {
    accent: "stroke-sky-600 dark:stroke-sky-400",
    accentFill: "fill-sky-600 dark:fill-sky-400",
    after: "stroke-zinc-300 dark:stroke-zinc-600",
    stop: "stroke-zinc-500 dark:stroke-zinc-400",
    guide: "stroke-zinc-200 dark:stroke-zinc-800",
    band: "fill-zinc-500/[0.05] dark:fill-zinc-400/[0.04]",
    label: "fill-zinc-500 dark:fill-zinc-400",
    ring: "stroke-white dark:stroke-zinc-900",
    /** Behind labels, so a label stays readable where it crosses a line. */
    halo: "stroke-white dark:stroke-zinc-900",
    text: "text-zinc-500 dark:text-zinc-400",
    button: "border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800",
    on: "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900",
    range: "accent-sky-600 dark:accent-sky-400",
  },
  dark: {
    accent: "stroke-sky-400",
    accentFill: "fill-sky-400",
    after: "stroke-zinc-600",
    stop: "stroke-zinc-400",
    guide: "stroke-zinc-800",
    band: "fill-zinc-400/[0.04]",
    label: "fill-zinc-400",
    ring: "stroke-zinc-900",
    halo: "stroke-zinc-800",
    text: "text-zinc-400",
    button: "border-zinc-700 text-zinc-300 hover:bg-zinc-800",
    on: "bg-zinc-100 text-zinc-900",
    range: "accent-sky-400",
  },
} as const;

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

/** Price at time t, straight between the hourly points (null outside the data). */
function priceAt(prices: Chart["prices"], t: number): number | null {
  if (!prices.length || t < prices[0]!.t || t > prices.at(-1)!.t) return null;
  let i = 1;
  while (i < prices.length && prices[i]!.t < t) i++;
  const a = prices[i - 1]!, b = prices[Math.min(i, prices.length - 1)]!;
  return b.t === a.t ? a.p : a.p + ((b.p - a.p) * (t - a.t)) / (b.t - a.t);
}

export function ReplayChart({ chart, tone = "auto", autoPlay = true }: { chart: Chart; tone?: keyof typeof TONES; autoPlay?: boolean }) {
  const c = TONES[tone];
  const reduced = useReducedMotion();
  const [progress, setProgress] = useState(reduced || !autoPlay ? 1 : 0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const [hover, setHover] = useState<number>();
  const figure = useRef<HTMLElement>(null);
  const pRef = useRef(progress);
  pRef.current = progress;

  // Reduced motion: jump to the end and stay there.
  useEffect(() => {
    if (reduced) {
      setPlaying(false);
      setProgress(1);
    }
  }, [reduced]);

  // Auto-play once, the first time the chart is on screen.
  useEffect(() => {
    if (!autoPlay || reduced || chart.empty) return;
    const el = figure.current;
    if (!el || typeof IntersectionObserver !== "function") return setPlaying(true);
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setPlaying(true);
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [autoPlay, reduced, chart.empty]);

  // The playhead: one requestAnimationFrame loop while playing.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last: number | undefined;
    const tick = (now: number) => {
      const dt = last === undefined ? 0 : Math.min(now - last, 100); // a background tab mustn't jump the playhead
      last = now;
      const next = Math.min(1, pRef.current + (dt * speed) / PLAY_MS);
      setProgress(next);
      if (next >= 1) setPlaying(false);
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed]);

  // Scales from ALL the data, so nothing rescales while it plays.
  const geo = useMemo(() => {
    const trades = chart.events.filter((e) => !e.kind.startsWith("stop") && e.price !== null);
    const levels = [...chart.prices.map((p) => p.p), ...trades.map((e) => e.price!), ...chart.stopSteps.flatMap((s) => (s.price === null ? [] : [s.price]))];
    const lo0 = Math.min(...levels), hi0 = Math.max(...levels);
    const padY = (hi0 - lo0 || hi0 * 0.01) * 0.08;
    const lo = lo0 - padY, hi = hi0 + padY;
    const y = (p: number) => PAD.t + (1 - (p - lo) / (hi - lo)) * (HT - PAD.t - PAD.b);
    // Playback -> chart time, and the x axis with it: when the trade is short next to the 2-day window,
    // its period is stretched to TRADE_SHARE of the width (with smooth edges), so the entry, the stop
    // and the exit can be seen. The stretch is marked on the chart ("zoomed"). Long trades stay linear.
    const span = chart.to - chart.from;
    const inTrade = Math.max(chart.closeAt - chart.openAt, span / WARP_N);
    const boost = Math.max(1, (TRADE_SHARE / (1 - TRADE_SHARE)) * ((span - inTrade) / inTrade));
    const ramp = Math.max(inTrade * 0.25, span / 200);
    const smooth = (z: number) => (z <= 0 ? 0 : z >= 1 ? 1 : z * z * (3 - 2 * z));
    const density = (t: number) => 1 + (boost - 1) * smooth((t - chart.openAt + ramp) / ramp) * (1 - smooth((t - chart.closeAt) / ramp));
    const ts: number[] = [], us: number[] = [0];
    for (let k = 0; k <= WARP_N; k++) ts.push(chart.from + (span * k) / WARP_N);
    for (let k = 1; k <= WARP_N; k++) us.push(us[k - 1]! + ((density(ts[k - 1]!) + density(ts[k]!)) / 2) * (ts[k]! - ts[k - 1]!));
    const total = us[WARP_N]!;
    for (let k = 0; k <= WARP_N; k++) us[k] = us[k]! / total;
    const look = (from: number[], to: number[], v: number) => {
      if (v <= from[0]!) return to[0]!;
      if (v >= from[WARP_N]!) return to[WARP_N]!;
      let lo = 0, hi = WARP_N;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (from[mid]! <= v) lo = mid;
        else hi = mid;
      }
      return to[lo]! + ((to[hi]! - to[lo]!) * (v - from[lo]!)) / (from[hi]! - from[lo]! || 1);
    };
    /** Playback progress (0..1) -> chart time, and back. */
    const timeAt = (u: number) => look(us, ts, u);
    const progressAt = (t: number) => look(ts, us, t);
    const x = (t: number) => PAD.l + progressAt(t) * (W - PAD.l - PAD.r);
    // The line also passes through the trade's own execution prices (real fills at those moments).
    const series = [...chart.prices, ...trades.map((e) => ({ t: e.t, p: e.price! }))].sort((a, b) => a.t - b.t);
    return { trades, x, y, span, timeAt, progressAt, series, zoomed: boost > 1.05 };
  }, [chart]);

  if (chart.empty) return <p className={`text-xs ${c.text}`}>{chart.empty}</p>;

  const { x, y, span, trades, timeAt, progressAt, series, zoomed } = geo;
  const tp = timeAt(progress);
  /** 0..1, eased: how far into its fade-in (or glide) something that happens at chart time t is. */
  const shown = (t: number) => (tp < t ? 0 : easeOut((progress - progressAt(t)) / EASE_U));

  // Price line up to the playhead; accent until the exit, muted after it. Broken where an hour is missing.
  const line = (from: number, to: number) => {
    let d = "";
    let prev: number | undefined;
    const pts = series.filter((p) => p.t >= from && p.t <= to);
    const start = priceAt(series, from);
    if (start !== null && (!pts.length || pts[0]!.t > from)) pts.unshift({ t: from, p: start });
    const end = priceAt(series, to);
    if (end !== null && pts.length && pts.at(-1)!.t < to) pts.push({ t: to, p: end });
    for (const p of pts) {
      d += `${prev === undefined || p.t - prev > H_MS ? "M" : "L"}${x(p.t).toFixed(1)},${y(p.p).toFixed(1)}`;
      prev = p.t;
    }
    return d;
  };
  const before = line(chart.from, Math.min(tp, chart.closeAt));
  const after = tp > chart.closeAt ? line(chart.closeAt, tp) : "";

  // The stop: a step line up to the playhead. When it's moved, the new level glides in (eased); once
  // settled it is a plain step (vertical jump at the move).
  const steps = chart.stopSteps;
  let stop = "";
  const stopEnd = Math.min(tp, chart.closeAt);
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]!, next = steps[i + 1];
    if (s.price === null || s.t > stopEnd) continue;
    const prevLevel = i > 0 ? steps[i - 1]!.price : null;
    const level = prevLevel === null ? s.price : prevLevel + (s.price - prevLevel) * shown(s.t);
    const segEnd = Math.min(next?.t ?? chart.closeAt, stopEnd);
    stop += prevLevel === null ? `M${x(s.t).toFixed(1)},${y(level).toFixed(1)}` : `M${x(s.t).toFixed(1)},${y(prevLevel).toFixed(1)}V${y(level).toFixed(1)}`;
    stop += `H${Math.max(x(segEnd), x(s.t) + 0.5).toFixed(1)}`;
  }

  /** Above the marker when the price came in from below it (or level), else below. */
  const labelAbove = (e: ReplayEvent) => {
    const before = priceAt(series, e.t - 3 * H_MS);
    return before === null || e.price === null || before <= e.price;
  };
  const below = chart.side === "long"; // where the stop's label sits: away from the price

  // Labels, only at events, never on top of each other: entry and exit first, then the last stop label
  // of each burst. One that doesn't fit is left out (the Events list below has them all).
  type Lbl = { key: number; x: number; y: number; text: string; anchor: "middle" | "start" | "end"; a: number };
  const placed: Lbl[] = [];
  const box = (l: Lbl) => {
    const w = l.text.length * 4.3;
    const x0 = l.anchor === "middle" ? l.x - w / 2 : l.anchor === "end" ? l.x - w : l.x;
    return { x0, x1: x0 + w, y0: l.y - 8, y1: l.y + 2 };
  };
  const free = (l: Lbl) => {
    const b = box(l);
    if (b.x0 < 0 || b.x1 > W || b.y0 < 0 || b.y1 > HT - PAD.b + 2) return false;
    return placed.every((o) => {
      const c2 = box(o);
      return b.x1 < c2.x0 - 2 || b.x0 > c2.x1 + 2 || b.y1 < c2.y0 - 1 || b.y0 > c2.y1 + 1;
    });
  };
  // The trade band's own caption is already there: keep other labels off it.
  if (tp >= chart.openAt) placed.push({ key: -1, x: x(chart.openAt) + 3, y: PAD.t - 4, text: `In the trade · ${duration(chart.closeAt - chart.openAt)}${zoomed ? " (zoomed)" : ""}`, anchor: "start", a: 0 });
  const tryPlace = (cands: Lbl[]) => {
    const ok = cands.find(free);
    if (ok) placed.push(ok);
  };
  chart.events.forEach((e, i) => {
    const big = e.kind === "entry" || e.kind === "exit" || e.kind === "liquidation";
    if (!big || e.price === null || shown(e.t) === 0) return;
    const text = `${LABEL[e.kind]} ${money(e.price)}`;
    const cx = x(e.t), cy = y(e.price);
    const up = { key: i, x: cx, y: cy - 8, text, anchor: "middle" as const, a: shown(e.t) };
    const down = { ...up, y: cy + 13 };
    // The entry's label goes on the side away from the stop (a long's stop is below it, a short's above);
    // other labels on the side away from the line coming in.
    const upFirst = e.kind === "entry" ? chart.side === "long" : labelAbove(e);
    tryPlace(upFirst ? [up, down] : [down, up]);
  });
  chart.events.forEach((e, i) => {
    if (!e.kind.startsWith("stop") || e.price === null || shown(e.t) === 0) return;
    const nextStop = chart.events.slice(i + 1).find((n) => n.kind.startsWith("stop") && n.t <= tp);
    if (nextStop && x(nextStop.t) - x(e.t) < 30) return; // a burst of stop changes: label the last one
    const cx = x(e.t) + 3, cy = y(e.price);
    const away = { key: i, x: cx, y: cy + (below ? 10 : -4), text: LABEL[e.kind], anchor: "start" as const, a: shown(e.t) };
    // At the start of the step (away from the price, then toward it), else at the step's right end.
    const segEnd = Math.min(nextStop?.t ?? chart.closeAt, chart.closeAt, tp);
    const right = { ...away, x: x(segEnd) - 2, anchor: "end" as const };
    tryPlace([away, right, { ...away, y: cy + (below ? -4 : 10) }, { ...right, y: cy + (below ? -4 : 10) }]);
  });

  const headP = priceAt(series, tp);
  const readT = hover ?? (progress > 0 && progress < 1 ? tp : undefined);
  const readP = readT === undefined ? null : priceAt(series, readT);
  const exitEv = trades.find((e) => e.kind === "exit" || e.kind === "liquidation");

  const toggle = () => {
    if (reduced) return;
    if (!playing && progress >= 1) setProgress(0);
    setPlaying(!playing);
  };

  return (
    <figure ref={figure} className="m-0">
      <svg
        viewBox={`0 0 ${W} ${HT}`}
        className="w-full touch-none select-none"
        role="img"
        aria-label={`${chart.asset} ${chart.side}: hourly price from ${day(chart.from)} to ${day(chart.to)}. Entry ${trades[0]?.price != null ? money(trades[0].price) : "unknown"}${exitEv ? `, ${LABEL[exitEv.kind].toLowerCase()} ${money(exitEv.price!)}` : ""}.`}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const t = timeAt((((e.clientX - r.left) / r.width) * W - PAD.l) / (W - PAD.l - PAD.r));
          setHover(t >= chart.from && t <= Math.min(tp, chart.to) ? t : undefined);
        }}
        onPointerLeave={() => setHover(undefined)}
      >
        {/* The trade's own period: a faint band; marked "zoomed" when its width was stretched. */}
        {tp >= chart.openAt && (
          <g opacity={shown(chart.openAt)}>
            <rect x={x(chart.openAt)} y={PAD.t - 12} width={Math.max(1, x(chart.closeAt) - x(chart.openAt))} height={HT - PAD.b - PAD.t + 12} className={c.band} />
            <text x={x(chart.openAt) + 3} y={PAD.t - 4} className={`${c.label} text-[7px]`}>
              In the trade · {duration(chart.closeAt - chart.openAt)}
              {zoomed ? " (zoomed)" : ""}
            </text>
          </g>
        )}
        <line x1={PAD.l} x2={W - PAD.r} y1={HT - PAD.b} y2={HT - PAD.b} className={c.guide} strokeWidth={1} />
        {tp >= chart.closeAt && <line x1={x(chart.closeAt)} x2={x(chart.closeAt)} y1={PAD.t} y2={HT - PAD.b} className={c.guide} strokeWidth={1} strokeDasharray="2 3" />}

        {after && <path d={after} fill="none" className={c.after} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />}
        <path d={before} fill="none" className={c.accent} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
        {stop && <path d={stop} fill="none" className={c.stop} strokeWidth={1} strokeDasharray="3 2" />}

        {trades.map((e, i) => {
          const a = shown(e.t);
          if (a === 0) return null;
          const big = e.kind === "entry" || e.kind === "exit" || e.kind === "liquidation";
          const cx = x(e.t), cy = y(e.price!);
          return e.kind === "liquidation" ? (
            <path key={i} opacity={a} d={`M${cx - 3.5},${cy - 3.5}l7,7m0,-7l-7,7`} className={c.accent} strokeWidth={1.75} strokeLinecap="round" />
          ) : (
            <circle key={i} opacity={a} cx={cx} cy={cy} r={(big ? 3.5 : 2.5) * (0.6 + 0.4 * a)} className={`${e.kind === "entry" ? `${c.accentFill} ${c.ring}` : `fill-none ${c.accent}`}`} strokeWidth={1.5} />
          );
        })}
        {placed.filter((l) => l.key >= 0).map((l) => (
          <text key={`l${l.key}`} x={l.x} y={l.y} textAnchor={l.anchor} opacity={l.a} paintOrder="stroke" strokeWidth={3} strokeLinejoin="round" className={`${c.label} ${c.halo} text-[8px]`}>
            {l.text}
          </text>
        ))}

        {progress > 0 && progress < 1 && headP !== null && <circle cx={x(tp)} cy={y(headP)} r={2.5} className={tp > chart.closeAt ? "fill-zinc-400" : c.accentFill} />}
        {hover !== undefined && readP !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={HT - PAD.b} className={c.guide} strokeWidth={1} />}
      </svg>

      <div className={`mt-1 flex items-center gap-1.5 text-[11px] ${c.text}`}>
        <button onClick={toggle} disabled={reduced} aria-label={playing ? "Pause" : "Play"} className={`w-7 rounded-md border py-0.5 disabled:opacity-40 ${c.button}`}>
          {playing ? "❚❚" : "▶"}
        </button>
        <input
          type="range"
          min={0}
          max={1000}
          value={Math.round(progress * 1000)}
          aria-label="Scrub through the trade"
          onChange={(e) => {
            setPlaying(false);
            setProgress(Number(e.target.value) / 1000);
          }}
          className={`h-1 min-w-0 flex-1 ${c.range}`}
        />
        <div className="flex" role="radiogroup" aria-label="Speed">
          {SPEEDS.map((s) => (
            <button key={s} role="radio" aria-checked={speed === s} disabled={reduced} onClick={() => setSpeed(s)} className={`border px-1.5 py-0.5 first:rounded-l-md last:rounded-r-md disabled:opacity-40 ${speed === s ? c.on : c.button}`}>
              {s}x
            </button>
          ))}
        </div>
        <button
          onClick={() => {
            setProgress(reduced ? 1 : 0);
            setPlaying(!reduced);
          }}
          aria-label="Restart"
          className={`rounded-md border px-1.5 py-0.5 ${c.button}`}
        >
          ↺
        </button>
      </div>
      <figcaption className={`mt-1 text-[11px] ${c.text}`}>
        <div className="truncate">{readT !== undefined && readP !== null ? `${day(readT)} · ${money(readP)}` : `${chart.asset} ${chart.side} · ${short(chart.from)} – ${short(chart.to)}`}</div>
        <div className="opacity-80">{chart.credit}</div>
      </figcaption>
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
