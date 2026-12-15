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
const pnl = (v: number | null) => (v === null ? "" : `${v < 0 ? "−" : "+"}$${Math.abs(v).toLocaleString(undefined, { maximumFractionDigits: 2 })}`);
const UNREACHABLE = "Couldn't load your record right now. Your rules still protect you.";

export function Record() {
  const [rules, setRules] = useState<{ note: string | null; rules: RuleRow[] }>();
  const [trades, setTrades] = useState<{ note: string | null; trades: TradeRow[] }>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    ask<{ note: string | null; rules: RuleRow[] }>({ kind: "rules" }).then(setRules, () => setError(UNREACHABLE));
    ask<{ note: string | null; trades: TradeRow[] }>({ kind: "trades" }).then(setTrades, () => setError(UNREACHABLE));
  }, []);

  if (error) return <p className="text-xs text-zinc-500">{error}</p>;
  return (
    <div className="flex max-h-[520px] flex-col gap-3 overflow-y-auto pr-1 text-sm">
      <section>
        <p className="mb-1 text-xs font-semibold text-zinc-500">Your rules</p>
        {!rules && <p className="text-xs text-zinc-500">Loading…</p>}
        {rules?.rules.length === 0 && <p className="text-xs text-zinc-500">No active rules yet. Ask the coach for one.</p>}
        {rules?.rules.map((r) => (
          <div key={r.id} className="mb-2 rounded-lg border border-zinc-200 p-2 dark:border-zinc-800">
            <p>{r.readback}</p>
            {r.backtest ? <BacktestView backtest={r.backtest} /> : rules.note && <p className="mt-1 text-xs text-zinc-500">{rules.note}</p>}
          </div>
        ))}
      </section>
      <section>
        <p className="mb-1 text-xs font-semibold text-zinc-500">Your trades</p>
        {!trades && <p className="text-xs text-zinc-500">Loading…</p>}
        {trades?.note && <p className="text-xs text-zinc-500">{trades.note}</p>}
        {trades?.trades.map((t) => <TradeItem key={t.id} t={t} />)}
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
    <div className="mb-2 rounded-lg border border-zinc-200 p-2 text-xs dark:border-zinc-800">
      <div className="flex items-center justify-between gap-2">
        <span>
          {t.asset} {t.side} · {when(t.openAt)} · {t.liquidated ? "liquidated" : pnl(t.netPnl)}
          {t.severeLoss && !t.liquidated && <span className="text-zinc-500"> · severe loss</span>}
        </span>
        <button onClick={toggle} className="rounded-md border border-zinc-300 px-2 py-0.5 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800">
          {open ? "Hide" : "Replay"}
        </button>
      </div>
      {chart === "loading" && <p className="mt-1 text-zinc-500">Loading…</p>}
      {chart === "none" && <p className="mt-1 text-zinc-500">No price data for this period</p>}
      {chart && typeof chart === "object" && (
        <div className="mt-2">
          <ReplayChart chart={chart} />
        </div>
      )}
    </div>
  );
}
