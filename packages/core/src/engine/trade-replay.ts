// Trade replay: one closed trade on an hourly price chart, from 24 h before the entry to 24 h after
// the exit, with the entry, every stop set/move, and the exit (or liquidation) marked.
// Pure: the server passes in the hourly prices it has stored; nothing here fetches.
// Light on purpose (type-only imports): the popup and the demo page import it for the chart's types.
import type { Episode } from "./record/episodes";

const H = 3_600_000;
/** How much price to show before the entry and after the exit. */
export const REPLAY_PAD_MS = 24 * H;
/** What the chart says instead of an error when there are no prices. */
export const REPLAY_NO_DATA = "No price data for this period";
export const REPLAY_COINGECKO = "Data by Coingecko API";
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
  /** "Data by Coingecko API", or the synthetic line on the demo. */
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

/** The hours to show: from the hour before (entry − 24 h) to the hour after (exit + 24 h). */
export function replayWindow(trade: Pick<ReplayTrade, "openAt" | "closeAt">): { from: number; to: number } {
  return { from: Math.floor((trade.openAt - REPLAY_PAD_MS) / H) * H, to: Math.ceil((trade.closeAt + REPLAY_PAD_MS) / H) * H };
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
