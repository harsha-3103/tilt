// Trade replay: one closed trade on an hourly price chart, from 24 h before the entry to 72 h after
// the exit, with the entry, every stop set/move, and the exit (or liquidation) marked; plus what the
// price did after the trader left (afterExit). Hindsight, not a verdict.
// Pure: the server passes in the hourly prices it has stored; nothing here fetches.
// Light on purpose (type-only imports): the popup and the demo page import it for the chart's types.
import type { Episode } from "./record/episodes";

const H = 3_600_000;
/** How much price to show before the entry. */
export const REPLAY_BEFORE_MS = 24 * H;
/** How much price to show after the exit: what happened once the trader left is the point. */
export const REPLAY_AFTER_MS = 72 * H;
export const REPLAY_HINDSIGHT = "Hindsight, not a verdict.";
/** What the chart says instead of an error when there are no prices. */
export const REPLAY_NO_DATA = "No price data for this period";
export const REPLAY_COINGECKO = "Powered by CoinGecko API";
export const REPLAY_SYNTHETIC = "Synthetic prices (demo), not market data.";

export type ReplayEventKind = "entry" | "add" | "reduce" | "exit" | "liquidation" | "stop_set" | "stop_move" | "stop_removed";

export interface ReplayEvent {
  t: number;
  kind: ReplayEventKind;
  /** Execution price (trades) or stop trigger (stops). Null for a removed stop. */
  price: number | null;
  /** A moved stop's previous trigger. */
  from?: number | null;
}

/** What the record stores per closed trade for its replay. */
export interface ReplayTrade {
  id: string;
  asset: string;
  side: "long" | "short";
  openAt: number;
  closeAt: number;
  liquidated: boolean;
  events: ReplayEvent[];
}

export interface PricePoint {
  t: number;
  p: number;
}

export interface ReplayChart {
  tradeId: string;
  asset: string;
  side: "long" | "short";
  from: number;
  to: number;
  openAt: number;
  closeAt: number;
  prices: PricePoint[];
  events: ReplayEvent[];
  /** The stop level as steps over time: each point holds until the next (null = no stop). */
  stopSteps: { t: number; price: number | null }[];
  source: "coingecko" | "synthetic";
  /** "Powered by CoinGecko API", or the synthetic line on the demo. */
  credit: string;
  /** Set when there is nothing to draw: show this line instead of a chart. */
  empty: string | null;
}

const ACTION_KIND: Partial<Record<Episode["actions"][number]["type"], ReplayEventKind>> = {
  open: "entry",
  increase: "add",
  reduce: "reduce",
  close: "exit",
  liquidation: "liquidation",
};

/** The events of a closed episode, oldest first. Only stops (not targets); nothing after the exit. */
export function replayTradeOf(ep: Episode): ReplayTrade | null {
  if (ep.closeAt === null) return null;
  const closeAt = ep.closeAt;
  const events: ReplayEvent[] = [];
  for (const a of ep.actions) {
    const kind = ACTION_KIND[a.type];
    if (kind) events.push({ t: a.t, kind, price: a.price });
  }
  // Jupiter moves a stop by cancelling it and creating a new one in the same transaction: that
  // cancel is part of the move, not a removal.
  const placedAt = new Set(ep.stops.filter((s) => s.kind === "stop" && (s.op === "create" || s.op === "move")).map((s) => s.signature));
  for (const s of ep.stops) {
    if (s.kind !== "stop" || s.t > closeAt) continue;
    if ((s.op === "cancel" || s.op === "cleanup") && placedAt.has(s.signature)) continue;
    if (s.op === "create") events.push({ t: s.t, kind: "stop_set", price: s.trigger });
    else if (s.op === "move") events.push({ t: s.t, kind: "stop_move", price: s.trigger, from: s.prevTrigger });
    // A stop cancelled at the exit itself is just the exit's clean-up: the chart ends the step there anyway.
    else if ((s.op === "cancel" || s.op === "cleanup") && s.t < closeAt) events.push({ t: s.t, kind: "stop_removed", price: null });
  }
  events.sort((a, b) => a.t - b.t);
  return { id: ep.id, asset: ep.asset, side: ep.side, openAt: ep.openAt, closeAt, liquidated: ep.liquidated, events };
}

/** The hours to show: from the hour before (entry − 24 h) to the hour after (exit + 72 h). */
export function replayWindow(trade: Pick<ReplayTrade, "openAt" | "closeAt">): { from: number; to: number } {
  return { from: Math.floor((trade.openAt - REPLAY_BEFORE_MS) / H) * H, to: Math.ceil((trade.closeAt + REPLAY_AFTER_MS) / H) * H };
}

/** Every whole hour in [from, to]. */
export function hoursIn(from: number, to: number): number[] {
  const out: number[] = [];
  for (let t = Math.ceil(from / H) * H; t <= to; t += H) out.push(t);
  return out;
}

/** The chart data. Prices outside the window, or not positive, are dropped. Fewer than 2 = empty. */
export function buildReplay(trade: ReplayTrade, prices: readonly PricePoint[], source: ReplayChart["source"]): ReplayChart {
  const { from, to } = replayWindow(trade);
  const pts = prices.filter((x) => x.t >= from && x.t <= to && Number.isFinite(x.p) && x.p > 0).sort((a, b) => a.t - b.t);
  const stopSteps: ReplayChart["stopSteps"] = [];
  let level: number | null = null;
  for (const e of trade.events) {
    if (e.kind === "stop_set" || e.kind === "stop_move") level = e.price;
    else if (e.kind === "stop_removed") level = null;
    else continue;
    stopSteps.push({ t: e.t, price: level });
  }
  // The stop no longer matters once the trade is closed.
  if (stopSteps.length) stopSteps.push({ t: trade.closeAt, price: null });
  return {
    tradeId: trade.id,
    asset: trade.asset,
    side: trade.side,
    from,
    to,
    openAt: trade.openAt,
    closeAt: trade.closeAt,
    prices: pts,
    events: trade.events,
    stopSteps,
    source,
    credit: source === "coingecko" ? REPLAY_COINGECKO : REPLAY_SYNTHETIC,
    empty: pts.length < 2 ? REPLAY_NO_DATA : null,
  };
}

/** The stop level in force at time t (null = none). Steps hold until the next one. */
export function stopAt(chart: Pick<ReplayChart, "stopSteps">, t: number): number | null {
  let level: number | null = null;
  for (const s of chart.stopSteps) {
    if (s.t > t) break;
    level = s.price;
  }
  return level;
}

/**
 * Where a chart contradicts itself, in words (empty = consistent). A long whose price sat below its
 * active stop (or a short above it) should have been stopped out; an exit beyond the stop is only
 * possible as a liquidation. Real trades can gap past a stop; the demo's MADE-UP trades are only
 * shown when they pass, so a judge never sees a chart that can't be right.
 */
export function replayProblems(chart: ReplayChart): string[] {
  const out: string[] = [];
  const beyond = (p: number, stop: number) => (chart.side === "long" ? p < stop : p > stop);
  const wrongSide = chart.side === "long" ? "below a long's stop" : "above a short's stop";
  for (const p of chart.prices) {
    if (p.t <= chart.openAt || p.t >= chart.closeAt) continue;
    const s = stopAt(chart, p.t);
    if (s !== null && beyond(p.p, s)) {
      out.push(`price ${wrongSide} before the exit`);
      break;
    }
  }
  const exit = chart.events.find((e) => e.kind === "exit");
  const s = exit ? stopAt(chart, exit.t - 1) : null;
  if (exit && exit.price !== null && s !== null && beyond(exit.price, s)) out.push(`exit ${wrongSide} (not a liquidation)`);
  return out;
}

/** Price at time t, straight between the points (null outside them). Points sorted by time. */
export function priceAt(points: readonly PricePoint[], t: number): number | null {
  if (!points.length || t < points[0]!.t || t > points.at(-1)!.t) return null;
  let i = 1;
  while (i < points.length && points[i]!.t < t) i++;
  const a = points[i - 1]!, b = points[Math.min(i, points.length - 1)]!;
  return b.t === a.t ? a.p : a.p + ((b.p - a.p) * (t - a.t)) / (b.t - a.t);
}

/**
 * The move from the exit price to `price`, in %. `change` is the plain price change; `forYou` is the
 * same for the trader's side (+ = the price moved in the trade's favour: up for a long, down for a short).
 */
export function moveSinceExit(side: ReplayChart["side"], exitPrice: number, price: number): { change: number; forYou: number } {
  const change = (price / exitPrice - 1) * 100;
  return { change, forYou: side === "long" ? change : -change };
}

export interface ExitMove {
  t: number;
  hoursAfter: number;
  price: number;
  change: number;
  forYou: number;
}

/** What the price did after the trader exited, from the chart's own prices. Null without an exit price. */
export interface AfterExit {
  exitAt: number;
  exitPrice: number;
  /** Whole hours of price data after the exit (at most 72). */
  hours: number;
  at24h: ExitMove | null;
  at72h: ExitMove | null;
  /** The latest point (≤ 72 h after). */
  last: ExitMove | null;
  /** The best point for the trader's side after the exit (null if it never moved their way). */
  peak: ExitMove | null;
  /** The worst point for the trader's side after the exit (null if it never moved against them). */
  trough: ExitMove | null;
}

export function afterExit(chart: ReplayChart): AfterExit | null {
  const exit = chart.events.find((e) => (e.kind === "exit" || e.kind === "liquidation") && e.price !== null);
  if (!exit || exit.price === null || exit.price <= 0) return null;
  const exitPrice = exit.price;
  const end = chart.closeAt + REPLAY_AFTER_MS;
  // Exits fall between whole hours: the first hourly point past exit + 72 h is kept, only to read the
  // price AT exit + 72 h (straight between the two hours around it).
  const avail = chart.prices.filter((p) => p.t > chart.closeAt && p.t <= end + H);
  const at = (t: number, p: number): ExitMove => ({ t, hoursAfter: (t - chart.closeAt) / H, price: p, ...moveSinceExit(chart.side, exitPrice, p) });
  // The line runs from the exit's own fill to the hourly points after it.
  const line = [{ t: chart.closeAt, p: exitPrice }, ...avail];
  const pointAt = (t: number) => {
    const p = priceAt(line, t);
    return p === null ? null : at(t, p);
  };
  const at72h = pointAt(end);
  const moves = [...avail.filter((p) => p.t <= end).map((p) => at(p.t, p.p)), ...(at72h ? [at72h] : [])];
  const best = moves.reduce<ExitMove | null>((m, x) => (x.forYou > 0 && (!m || x.forYou > m.forYou) ? x : m), null);
  const worst = moves.reduce<ExitMove | null>((m, x) => (x.forYou < 0 && (!m || x.forYou < m.forYou) ? x : m), null);
  return {
    exitAt: chart.closeAt,
    exitPrice,
    hours: avail.length ? Math.min(REPLAY_AFTER_MS / H, Math.floor((avail.at(-1)!.t - chart.closeAt) / H)) : 0,
    at24h: pointAt(chart.closeAt + 24 * H),
    at72h,
    last: at72h ?? moves.at(-1) ?? null,
    peak: best,
    trough: worst,
  };
}

/** The after-exit moves to mark on the chart: the peak, and the trough too when it's bigger (against you). */
export function afterExitMarks(a: AfterExit): { kind: "peak" | "trough"; move: ExitMove }[] {
  const out: { kind: "peak" | "trough"; move: ExitMove }[] = [];
  if (a.peak) out.push({ kind: "peak", move: a.peak });
  if (a.trough && -a.trough.forYou > (a.peak?.forYou ?? 0)) out.push({ kind: "trough", move: a.trough });
  return out;
}

/** "+8.4%", "−3.0%" (a real minus sign), one decimal. */
export const signedPct = (v: number) => `${v >= 0.05 ? "+" : v <= -0.05 ? "\u2212" : ""}${Math.abs(v).toFixed(1)}%`;
const hrs = (h: number) => `${Math.round(h)}h`;

/** What a move after the exit meant for the trader's POSITION (not the raw price direction). */
export type ExitVerdict = "avoided" | "gained" | "flat";

/** forYou < 0: the price went against the position, so leaving saved them. forYou > 0: they'd have gained. */
export const exitVerdict = (forYou: number): ExitVerdict => (Math.abs(forYou) < 0.05 ? "flat" : forYou < 0 ? "avoided" : "gained");

/** Green when leaving avoided a loss; amber (never red: not a mistake, only hindsight) when they'd have gained. */
export const VERDICT_WORDS: Record<ExitVerdict, string> = { avoided: "your exit avoided it", gained: "you'd have gained", flat: "" };

/** "Price −5.6% after you left · your exit avoided it" / "Price +8.4% after you left · you'd have gained". */
export function sinceLeftText(move: Pick<ExitMove, "change" | "forYou">): string {
  const words = VERDICT_WORDS[exitVerdict(move.forYou)];
  return `Price ${signedPct(move.change)} after you left${words ? ` · ${words}` : ""}`;
}

/**
 * A peak/trough label, longest first, so the chart can fall back to a shorter one when there's no room:
 * "Low −8.2% · 42h after exit · avoided" -> "Low −8.2% · avoided" -> "Low −8.2%".
 * High / Low is the PRICE's direction; avoided / missed is what it meant for the position.
 */
export function markLabels(move: ExitMove): string[] {
  const head = `${move.change >= 0 ? "High" : "Low"} ${signedPct(move.change)}`;
  const word = exitVerdict(move.forYou) === "avoided" ? "avoided" : "missed";
  return [`${head} · ${hrs(move.hoursAfter)} after exit · ${word}`, `${head} · ${word}`, head];
}

/** Nothing after the exit to show yet. A trade closed today says the data is on its way. */
export function noAfterExitText(ctx?: { closeAt: number; now: number }): string {
  if (ctx && ctx.now - ctx.closeAt < REPLAY_AFTER_MS && new Date(ctx.closeAt).toDateString() === new Date(ctx.now).toDateString()) {
    return "Closed today \u00b7 the after-exit view fills in over the next 72 h";
  }
  if (ctx && ctx.now - ctx.closeAt < REPLAY_AFTER_MS) return "Closed recently \u00b7 the after-exit view fills in over the next 72 h";
  return "No price data after the exit yet.";
}

/**
 * The one line under the chart: the same words as the "since you left" tag, for the latest point,
 * then how much data it covers and (when there is one) the 24 h figure.
 */
export function afterExitSummary(_side: ReplayChart["side"], a: AfterExit | null, ctx?: { closeAt: number; now: number }): string {
  if (!a || !a.last) return noAfterExitText(ctx);
  const full = !!a.at72h;
  const detail = [full ? "72h" : `${hrs(a.last.hoursAfter)} so far`, a.at24h && a.at24h !== a.last && a.last.hoursAfter > 24 ? `24h: ${signedPct(a.at24h.change)}` : ""].filter(Boolean).join(" · ");
  return `${sinceLeftText(a.last)} (${detail}).`;
}
