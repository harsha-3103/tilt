// The backtest under a rule: lines written by code (core's backtestRule), never by the AI.
// Shown on coach cards, the demo page's rules, and the popup's Record tab.
import { Credit } from "../CoinGeckoCredit";
import type { Backtest } from "@tilt/core";

export function BacktestView({ backtest, muted = "text-faint" }: { backtest: Backtest; muted?: string }) {
  return (
    <div className="mt-2 rounded-lg border border-dashed border-line-strong px-2 py-1.5 text-xs">
      <p className={`text-[10px] font-semibold uppercase tracking-wide ${muted}`}>{backtest.label}</p>
      {backtest.lines.map((l, i) => (
        <p key={i} className={i === 0 ? "mt-0.5" : `mt-0.5 ${muted}`}>
          {l}
        </p>
      ))}
      {backtest.ok && backtest.attribution && <p className={`mt-0.5 text-[10px] ${muted}`}><Credit text={backtest.attribution} /></p>}
    </div>
  );
}
