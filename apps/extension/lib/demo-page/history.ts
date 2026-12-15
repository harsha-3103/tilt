// The demo trader's past trades (for rule backtests) and 3 trade replays, built from the SYNTHETIC
// demo wallet (packages/core/test/fixtures/engine/demo-wallet.json). Written to
// packages/core/demo/history.json by scripts/demo-data.ts; a test checks the file matches a fresh run.
//
// Replay prices are the demo's OWN made-up price path, never real prices: a synthetic trade on a real
// chart would be a lie. Labelled "Synthetic prices (demo)" on the chart.
import { afterExit, buildReplay, engine, hoursIn, recordTrades, replayProblems, replayWindow, type PastTrade, type PricePoint, type RecordTrade, type ReplayChart } from "@tilt/core";

const H = 3_600_000;
const MIN = 60_000;
const DAY = 86_400_000;

/**
 * The synthetic wallet's made-up hourly price path, copied from packages/core/scripts/make-synthetic-wallet.ts
 * (`BASE` and `path`). The demo's market rows and every entry price come from this same formula.
 */
const BASE: Record<string, number> = { SOL: 150, ETH: 3000 };
export const syntheticPath = (asset: string, t: number) =>
  BASE[asset]! * (1 + 0.15 * Math.sin(t / (11 * DAY)) + 0.03 * Math.sin(t / (9 * H)) + 0.01 * Math.sin(t / (47 * MIN)));

/**
 * Hourly prices for one demo trade: the path itself up to the entry, then a straight blend toward the
 * made-up exit price (the generator picks exits off the path), held after the exit. So the line meets
 * the trade's own entry and exit, and is still nothing but the demo's synthetic numbers.
 * Nothing after `until`: the made-up world ends where the demo trader's history ends.
 */
export function syntheticSeries(trade: RecordTrade, until: number): PricePoint[] {
  const exit = trade.events.find((e) => e.kind === "exit" || e.kind === "liquidation")?.price ?? null;
  const dExit = exit === null ? 0 : exit / syntheticPath(trade.asset, trade.closeAt) - 1;
  const { from, to } = replayWindow(trade);
  return hoursIn(from, Math.min(to, until)).map((t) => {
    const k = t <= trade.openAt ? 0 : t >= trade.closeAt ? 1 : (t - trade.openAt) / (trade.closeAt - trade.openAt);
    return { t, p: syntheticPath(trade.asset, t) * (1 + k * dExit) };
  });
}

export interface DemoHistory {
  note: string;
  /** The end of the synthetic data (the demo trader's last transaction): replays stop here. */
  dataUntil: number;
  trades: PastTrade[];
  /** Every bundled chart. Each passed replayProblems(): made-up trades are only shown when self-consistent. */
  replays: ReplayChart[];
  /** The record panel's "Replay a trade": a cooldown trade that went badly, a moved stop, a winner. */
  panel: string[];
  /**
   * Trades the demo coach may attach with show_replay, per record test, clearest first. T1 (the planted
   * cooldown pattern): its severe-loss trades, biggest loss of collateral first.
   */
  examples: Record<string, string[]>;
}

/** The trade's chart on the demo's synthetic prices, or null when it would contradict itself. */
function consistentChart(t: RecordTrade, until: number): ReplayChart | null {
  const c = buildReplay(t, syntheticSeries(t, until), "synthetic");
  return c.empty === null && replayProblems(c).length === 0 ? c : null;
}

/**
 * Pick 3 SOL trades that show the chart's parts: a cooldown trade that went badly, a moved stop, a winner.
 * Consistent charts only, and (where there is one) with the full 72 h after the exit, since what happened
 * after the trader left is what the chart is about.
 */
export function pickReplays(trades: RecordTrade[], t1: (id: string) => boolean, until: number): ReplayChart[] {
  const sol = [...trades].filter((t) => t.asset === "SOL").reverse(); // newest first
  /** How far the trade's stop moved, as a share of its price (the moved-stop pick shows the clearest move). */
  const stopMove = (t: RecordTrade) => Math.max(0, ...t.events.filter((e) => e.kind === "stop_move" && e.price && e.from).map((e) => Math.abs(e.price! - e.from!) / e.from!));
  const wants: { want: (t: RecordTrade) => boolean; order?: (t: RecordTrade) => number }[] = [
    { want: (t) => t1(t.id) && t.severeLoss === true },
    { want: (t) => t.events.some((e) => e.kind === "stop_move"), order: (t) => -stopMove(t) },
    { want: (t) => (t.netPnl ?? 0) > 0 && t.events.some((e) => e.kind === "stop_set") },
  ];
  const full = (c: ReplayChart) => afterExit(c)?.at72h != null; // prices reach exit + 72 h
  const out: ReplayChart[] = [];
  for (const { want, order } of wants) {
    let pick: ReplayChart | null = null;
    const ordered = order ? [...sol].sort((a, b) => order(a) - order(b)) : sol; // stable: newest first on ties
    for (const needFull of [true, false]) {
      for (const t of ordered) {
        if (!want(t) || out.some((c) => c.tradeId === t.id)) continue;
        const c = consistentChart(t, until);
        if (c && (!needFull || full(c))) {
          pick = c;
          break;
        }
      }
      if (pick) break;
    }
    if (pick) out.push(pick);
  }
  return out;
}

export function demoHistory(eps: engine.Episode[], facts: Record<string, engine.EpisodeFacts>, note: string, until: number): DemoHistory {
  const all = recordTrades(eps, facts);
  const trades: PastTrade[] = all.map((t) => ({ id: t.id, openAt: t.openAt, asset: t.asset, side: t.side, severeLoss: t.severeLoss, values: t.values }));
  const panel = pickReplays(all, (id) => facts[id]?.t1 === true, until);
  const lossPct = new Map(eps.map((e) => [e.id, e.lossPctCollateral ?? 0]));
  const t1 = all
    .filter((t) => facts[t.id]?.t1 === true && t.severeLoss === true)
    .sort((a, b) => lossPct.get(a.id)! - lossPct.get(b.id)! || b.openAt - a.openAt) // most negative = biggest loss
    .flatMap((t) => consistentChart(t, until) ?? []);
  const replays = [...panel, ...t1.filter((c) => !panel.some((p) => p.tradeId === c.tradeId))];
  return { note, dataUntil: until, trades, replays, panel: panel.map((c) => c.tradeId), examples: { T1: t1.map((c) => c.tradeId) } };
}
