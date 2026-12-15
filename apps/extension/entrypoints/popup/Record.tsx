// The popup's Record tab: each active rule with its backtest on the trader's past trades, and the
// latest closed trades with a Replay chart. Everything is computed by our server from the stored
// record (no AI); calls go popup -> background (adds the token) -> server.
// Fail open: any trouble shows a calm line, never an error page.
import { useEffect, useState } from "react";
import { browser } from "wxt/browser";
import type { Backtest } from "@tilt/core";
import type { ReplayChart as Chart } from "@tilt/core/trade-replay";
import type { CoachAnswer, RecordCall, RuntimeMessage } from "../../lib/messages";
import { BacktestView } from "../../ui/record/BacktestView";
import { ReplayChart } from "../../ui/record/ReplayChart";
import { Skeleton } from "../../ui/Skeleton";

/** No active rules yet: where to get some (the Status tab says the same). */
export const NO_RULES = "No rules yet: ask the coach or try the starter plan.";

async function ask<T>(call: RecordCall): Promise<T> {
  const r = (await browser.runtime.sendMessage({ type: "record", call } satisfies RuntimeMessage)) as CoachAnswer;
  if (!r?.ok) throw new Error(r?.error ?? "no answer");
  return r.data as T;
}

interface RuleRow {
  id: string;
  readback: string;
  backtest: Backtest | null;
}
interface TradeRow {
  id: string;
  asset: string;
  side: "long" | "short";
  openAt: number;
  closeAt: number;
  severeLoss: boolean | null;
  liquidated: boolean;
  netPnl: number | null;
}

const when = (t: number) => new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const pnl = (v: number | null) => (v === null ? "" : `${v < 0 ? "−" : "+"}$${Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const UNREACHABLE = "Couldn't load your record right now. Your rules still protect you.";
const HEADING = "mb-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400";
const BOX = "rounded-xl border border-zinc-200 p-3 dark:border-zinc-800";

export function Record({ onAskCoach }: { onAskCoach?: () => void }) {
  const [rules, setRules] = useState<{ note: string | null; rules: RuleRow[] }>();
  const [trades, setTrades] = useState<{ note: string | null; trades: TradeRow[] }>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setError(undefined);
    ask<{ note: string | null; rules: RuleRow[] }>({ kind: "rules" }).then(setRules, () => setError(UNREACHABLE));
    ask<{ note: string | null; trades: TradeRow[] }>({ kind: "trades" }).then(setTrades, () => setError(UNREACHABLE));
  }, [attempt]);

  if (error)
    return (
      <div role="alert" className={`${BOX} text-sm`}>
        <p>{error}</p>
        <button onClick={() => setAttempt((a) => a + 1)} className="mt-2 rounded-md border border-zinc-300 px-2.5 py-1 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800">
          Try again
        </button>
      </div>
    );
  return (
    <div role="tabpanel" aria-label="Record" className="flex max-h-[520px] flex-col gap-4 overflow-y-auto pr-1 text-sm">
      <section>
        <p className={HEADING}>Your rules</p>
        {!rules && <Skeleton className="h-16" />}
        {rules?.rules.length === 0 && (
          <div className={`${BOX} border-dashed text-xs text-zinc-600 dark:text-zinc-400`}>
            <p>{NO_RULES}</p>
            {onAskCoach && (
              <button onClick={onAskCoach} className="mt-2 font-medium text-accent-600 hover:underline dark:text-accent-400">
                Open coach
              </button>
            )}
          </div>
        )}
        <div className="flex flex-col gap-2">
          {rules?.rules.map((r) => (
            <div key={r.id} className={BOX}>
              <p className="font-medium">{r.readback}</p>
              {r.backtest ? <BacktestView backtest={r.backtest} /> : rules.note && <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{rules.note}</p>}
            </div>
          ))}
        </div>
      </section>
      <section>
        <p className={HEADING}>Your trades</p>
        {!trades && (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
          </div>
        )}
        {trades?.note && <p className={`${BOX} border-dashed text-xs text-zinc-600 dark:text-zinc-400`}>{trades.note}</p>}
        {trades && !trades.note && trades.trades.length === 0 && <p className={`${BOX} border-dashed text-xs text-zinc-600 dark:text-zinc-400`}>No closed trades yet.</p>}
        <div className="flex flex-col gap-2">
          {trades?.trades.map((t) => <TradeItem key={t.id} t={t} />)}
        </div>
      </section>
    </div>
  );
}

function TradeItem({ t }: { t: TradeRow }) {
  const [chart, setChart] = useState<Chart | "loading" | "none">();
  const open = chart !== undefined;
  function toggle() {
    if (open) return setChart(undefined);
    setChart("loading");
    // Fail open: any failure becomes the "no price data" line.
    ask<Chart>({ kind: "replay", id: t.id }).then(setChart, () => setChart("none"));
  }
  return (
    <div className={`${BOX} text-xs`}>
      <div className="flex items-center justify-between gap-2">
        <span>
          <span className="font-medium">
            {t.asset} <span className="capitalize">{t.side}</span>
          </span>{" "}
          · {when(t.openAt)} ·{" "}
          <span className={`tabular-nums ${t.liquidated || (t.netPnl ?? 0) < 0 ? "text-red-600 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400"}`}>{t.liquidated ? "liquidated" : pnl(t.netPnl)}</span>
          {t.severeLoss && !t.liquidated && <span className="text-zinc-500 dark:text-zinc-400"> · severe loss</span>}
        </span>
        <button onClick={toggle} aria-expanded={open} className="shrink-0 rounded-md border border-zinc-300 px-2.5 py-1 font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800">
          {open ? "Hide" : "Replay"}
        </button>
      </div>
      {chart === "loading" && <Skeleton className="mt-2 h-32" />}
      {chart === "none" && <p className="mt-2 text-zinc-500 dark:text-zinc-400">No price data for this period.</p>}
      {chart && typeof chart === "object" && (
        <div className="mt-2">
          <ReplayChart chart={chart} />
        </div>
      )}
    </div>
  );
}
