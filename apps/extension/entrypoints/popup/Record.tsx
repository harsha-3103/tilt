// The Record tab, in two sub-tabs:
//   My rules   "6 rules · 2 block · 3 pause · 1 remind", then one compact row per rule (strength pill,
//              short title, how often it fired in the last 30 days); a row opens to its meaning + backtest.
//   My trades  one row per closed trade (asset/side, date, result, sparkline + "since you left"); a row
//              opens to a static chart and its key events. "Watch replay" plays it inline in the side
//              panel; in the popup it opens the side panel on that trade.
// Everything is computed by our server from the stored record (no AI); calls go popup -> background
// (adds the token) -> server. Fail open: any trouble shows a calm line, never an error page.
import { useEffect, useState } from "react";
import { browser } from "wxt/browser";
import type { Backtest, Outcome, Rule } from "@tilt/core";
import type { ReplayChart as Chart } from "@tilt/core/trade-replay";
import type { Activity, CoachAnswer, RecordCall, RuntimeMessage } from "../../lib/messages";
import { ruleTitle } from "../../lib/rule-title";
import { BacktestView } from "../../ui/record/BacktestView";
import { ReplayChart } from "../../ui/record/ReplayChart";
import { Sparkline, sinceLeft, type SparkData } from "../../ui/record/Sparkline";
import { Button, Empty, ErrorState, ExpandRow, Pill, Skeleton, STRENGTH, TONE, Tabs } from "../../ui/kit";
import { openSidePanel, usePlace, useWindowId } from "../../ui/app/Shell";

/** No active rules yet: where to get some (the Status tab says the same). */
export const NO_RULES = "No rules yet: ask the coach or try the starter plan.";
export const UNREACHABLE = "Couldn't load your record right now. Your rules still protect you.";
/** The side panel opens on this trade (set by the popup's "Watch replay"). */
export const OPEN_TRADE_KEY = "openTrade";

async function ask<T>(call: RecordCall): Promise<T> {
  const r = (await browser.runtime.sendMessage({ type: "record", call } satisfies RuntimeMessage)) as CoachAnswer;
  if (!r?.ok) throw new Error(r?.error ?? "no answer");
  return r.data as T;
}

interface RuleRow {
  id: string;
  /** Newer servers send the rule itself (strength + short title). */
  rule?: Rule;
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
  movePct?: number | null;
  spark?: SparkData;
}

const day = (t: number) => new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const pnl = (v: number | null) => (v === null ? "" : `${v < 0 ? "−" : "+"}$${Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const pct = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v)}%`;
const ORDER: Outcome[] = ["block", "pause", "remind"];

type Sub = "rules" | "trades";
const SUBS = [
  { id: "rules", label: "My rules" },
  { id: "trades", label: "My trades" },
] as const;

export function Record({ onAskCoach, openTrade }: { onAskCoach?: () => void; openTrade?: string }) {
  const [sub, setSub] = useState<Sub>(openTrade ? "trades" : "rules");
  const [rules, setRules] = useState<{ note: string | null; rules: RuleRow[] }>();
  const [trades, setTrades] = useState<{ note: string | null; trades: TradeRow[] }>();
  const [fired, setFired] = useState<Activity["fired"]>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setError(undefined);
    ask<{ note: string | null; rules: RuleRow[] }>({ kind: "rules" }).then(setRules, () => setError(UNREACHABLE));
    ask<{ note: string | null; trades: TradeRow[] }>({ kind: "trades" }).then(setTrades, () => setError(UNREACHABLE));
    // The fire counts are extra: without them the rows just leave the count out.
    ask<Activity>({ kind: "activity" }).then((a) => setFired(a?.fired ?? {}), () => setFired({}));
  }, [attempt]);
  useEffect(() => {
    if (openTrade) setSub("trades");
  }, [openTrade]);

  if (error) return <ErrorState text={error} onRetry={() => setAttempt((a) => a + 1)} />;
  return (
    <div role="tabpanel" aria-label="Record" className="flex flex-col gap-3">
      <Tabs items={SUBS} value={sub} onChange={setSub} label="Record" size="sm" />
      <div key={sub} className="tilt-enter">
        {sub === "rules" ? <Rules data={rules} fired={fired} onAskCoach={onAskCoach} /> : <Trades data={trades} openTrade={openTrade} />}
      </div>
    </div>
  );
}

// ---- My rules ----

function Rules({ data, fired, onAskCoach }: { data?: { note: string | null; rules: RuleRow[] }; fired?: Activity["fired"]; onAskCoach?: () => void }) {
  const [open, setOpen] = useState<string>();
  if (!data)
    return (
      <div className="flex flex-col gap-2" aria-busy="true">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-11" />
        <Skeleton className="h-11" />
        <Skeleton className="h-11" />
      </div>
    );
  if (!data.rules.length)
    return (
      <Empty
        title="No rules yet"
        action={
          onAskCoach && (
            <Button size="sm" kind="primary" onClick={onAskCoach}>
              Open coach
            </Button>
          )
        }
      >
        {NO_RULES}
      </Empty>
    );
  const counts = ORDER.map((o) => [o, data.rules.filter((r) => r.rule?.then === o).length] as const).filter(([, n]) => n > 0);
  return (
    <>
      <p className="mb-2 text-xs text-muted">
        <span className="font-semibold text-ink">
          {data.rules.length} {data.rules.length === 1 ? "rule" : "rules"}
        </span>
        {counts.map(([o, n]) => ` · ${n} ${o}`).join("")}
      </p>
      <ul className="-mx-1 flex flex-col">
        {data.rules.map((r) => {
          const n = fired?.[r.id];
          return (
            <ExpandRow
              key={r.id}
              open={open === r.id}
              onToggle={() => setOpen(open === r.id ? undefined : r.id)}
              head={
                <span className="flex items-center gap-2.5">
                  {r.rule ? (
                    <Pill tone={STRENGTH[r.rule.then].tone} className="w-[58px] justify-center">
                      {STRENGTH[r.rule.then].label}
                    </Pill>
                  ) : null}
                  <span className="min-w-0 flex-1 truncate text-body font-semibold text-ink">{r.rule ? ruleTitle(r.rule) : r.readback}</span>
                  {fired !== undefined && (
                    <span className="shrink-0 text-[11px] tabular-nums text-faint" title="Times it fired in the last 30 days">
                      {n ? `${n}× · 30 d` : "quiet"}
                    </span>
                  )}
                </span>
              }
              detail={
                <>
                  <p className="text-body text-muted">{r.readback}</p>
                  {r.backtest ? <BacktestView backtest={r.backtest} /> : data.note && <p className="mt-1 text-xs text-faint">{data.note}</p>}
                </>
              }
            />
          );
        })}
      </ul>
    </>
  );
}

// ---- My trades ----

function Trades({ data, openTrade }: { data?: { note: string | null; trades: TradeRow[] }; openTrade?: string }) {
  const [open, setOpen] = useState<string | undefined>(openTrade);
  useEffect(() => setOpen(openTrade), [openTrade]);
  if (!data)
    return (
      <div className="flex flex-col gap-2" aria-busy="true">
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
      </div>
    );
  if (data.note) return <Empty title="Your record is on its way">{data.note}</Empty>;
  if (!data.trades.length) return <Empty title="No closed trades yet.">Trades appear here after you close them on Jupiter.</Empty>;
  return (
    <ul className="-mx-1 flex flex-col">
      {data.trades.map((t) => (
        <ExpandRow
          key={t.id}
          open={open === t.id}
          onToggle={() => setOpen(open === t.id ? undefined : t.id)}
          head={<TradeHead t={t} />}
          detail={open === t.id ? <TradeDetail t={t} autoPlay={t.id === openTrade} /> : null}
        />
      ))}
    </ul>
  );
}

function TradeHead({ t }: { t: TradeRow }) {
  const loss = t.liquidated || (t.netPnl ?? 0) < 0;
  const left = t.spark ? sinceLeft(t.spark.sinceExitPct, t.side) : null;
  return (
    <span className="flex items-center gap-3">
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-body font-semibold text-ink">
          {t.asset} <span className="font-normal capitalize text-muted">{t.side}</span>
          {t.liquidated ? <Pill tone="block">liquidated</Pill> : t.severeLoss ? <Pill tone="pause">severe loss</Pill> : null}
        </span>
        <span className="block text-[11px] text-faint">{day(t.closeAt)}</span>
        {left && <span className={`block text-[11px] ${left.tone === "neutral" ? "text-faint" : TONE[left.tone].text}`}>{left.text}</span>}
      </span>
      {t.spark && (
        <span className="flex shrink-0 flex-col items-center gap-0.5">
          <Sparkline spark={t.spark} />
        </span>
      )}
      <span className={`shrink-0 whitespace-nowrap text-right text-body font-semibold tabular-nums ${loss ? TONE.block.text : TONE.pass.text}`}>
        {/* "−0.2% · −$0.01": the result as % and as dollars, on one line */}
        {[t.movePct != null ? pct(t.movePct) : "", pnl(t.netPnl)].filter(Boolean).join(" · ")}
      </span>
    </span>
  );
}

/** Opened row: the chart (static until "Watch replay"), then the play button. */
function TradeDetail({ t, autoPlay }: { t: TradeRow; autoPlay: boolean }) {
  const place = usePlace();
  const windowId = useWindowId();
  const [chart, setChart] = useState<Chart | "none">();
  const [playing, setPlaying] = useState(autoPlay);
  useEffect(() => {
    // Fail open: any failure becomes the "no price data" line.
    ask<Chart>({ kind: "replay", id: t.id }).then(setChart, () => setChart("none"));
  }, [t.id]);
  if (!chart) return <Skeleton className="h-40" />;
  if (chart === "none") return <p className="text-xs text-faint">No price data for this period.</p>;
  const watch = () => {
    if (place === "sidepanel") return setPlaying(true);
    // The popup is too small for the replay: hand the trade to the side panel, which opens on it.
    void browser.storage?.session?.set({ [OPEN_TRADE_KEY]: { id: t.id, at: Date.now() } });
    openSidePanel(windowId);
  };
  return (
    <div className="flex flex-col gap-2">
      <ReplayChart key={playing ? "play" : "still"} chart={chart} autoPlay={playing} />
      {!playing && !chart.empty && (
        <div className="flex justify-end">
          <Button size="sm" kind="primary" onClick={watch}>
            Watch replay
          </Button>
        </div>
      )}
    </div>
  );
}
