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
import { ruleListView } from "../../lib/rule-list";
import { BacktestView } from "../../ui/record/BacktestView";
import { ReplayChart } from "../../ui/record/ReplayChart";
import { Sparkline, sinceLeft, type SparkData } from "../../ui/record/Sparkline";
import { Button, Empty, ErrorState, ExpandRow, Pill, RedundantBadge, Skeleton, STRENGTH, TONE, Tabs } from "../../ui/kit";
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
  /** Newer servers list disabled rules too. Absent (older server) = active. */
  status?: "active" | "disabled";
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
        {sub === "rules" ? (
          <Rules data={rules} fired={fired} onAskCoach={onAskCoach} onChanged={() => ask<{ note: string | null; rules: RuleRow[] }>({ kind: "rules" }).then(setRules, () => setError(UNREACHABLE))} />
        ) : (
          <Trades data={trades} openTrade={openTrade} />
        )}
      </div>
    </div>
  );
}

// ---- My rules ----

/** Characters of reason the server needs to turn a rule off or delete it (apps/server/src/routes/rules.ts). */
export const RULE_REASON_CHARS = 10;

/** The hover text (and screen-reader label) for the "3× · 30 d" label. */
export const firedTip = (n: number | undefined) => (n ? `Fired ${n} ${n === 1 ? "time" : "times"} in the last 30 days` : "Did not fire in the last 30 days");

function Rules({ data, fired, onAskCoach, onChanged }: { data?: { note: string | null; rules: RuleRow[] }; fired?: Activity["fired"]; onAskCoach?: () => void; onChanged?: () => void }) {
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
  const active = data.rules.filter((r) => r.status !== "disabled");
  const off = data.rules.length - active.length;
  const counts = ORDER.map((o) => [o, active.filter((r) => r.rule?.then === o).length] as const).filter(([, n]) => n > 0);
  const view = ruleListView(data.rules);
  return (
    <>
      <p className="mb-2 text-xs text-muted">
        <span className="font-semibold text-ink">
          {active.length} {active.length === 1 ? "rule" : "rules"}
        </span>
        {counts.map(([o, n]) => ` · ${n} ${o}`).join("")}
        {off ? ` · ${off} off` : ""}
      </p>
      {view.ladders.length > 0 && (
        <ul className="mb-2 flex flex-col gap-0.5 text-xs text-muted" aria-label="Rule ladders">
          {view.ladders.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
      {data.rules.some((r) => r.rule?.starter) && <RemoveStarter onChanged={onChanged} />}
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
                  {r.status === "disabled" ? (
                    <Pill tone="neutral" className="w-[58px] justify-center">
                      Off
                    </Pill>
                  ) : r.rule ? (
                    <Pill tone={STRENGTH[r.rule.then].tone} className="w-[58px] justify-center">
                      {STRENGTH[r.rule.then].label}
                    </Pill>
                  ) : null}
                  {view.number.has(r.id) && <span className="w-5 shrink-0 text-[11px] tabular-nums text-faint">#{view.number.get(r.id)}</span>}
                  <span className={`min-w-0 flex-1 truncate text-body font-semibold ${r.status === "disabled" ? "text-faint line-through" : "text-ink"}`}>{r.rule ? ruleTitle(r.rule) : r.readback}</span>
                  {view.coveredBy.has(r.id) && (
                    <span className="shrink-0" title="Another rule already covers this one: it never changes the outcome">
                      <RedundantBadge label={`covered by #${view.coveredBy.get(r.id)}`} />
                    </span>
                  )}
                  {fired !== undefined && (
                    <span className="shrink-0 text-[11px] tabular-nums text-faint" title={firedTip(n)} aria-label={firedTip(n)}>
                      {n ? `${n}× · 30 d` : "quiet"}
                    </span>
                  )}
                </span>
              }
              detail={
                <>
                  <p className="text-body text-muted">{r.readback}</p>
                  {/* The only place the trader's own words are shown back (never on a card). */}
                  {r.rule?.traderWords && (
                    <div data-testid="why-i-set-this" className="mt-2">
                      <p className="text-xs font-semibold text-faint">Why I set this</p>
                      <p className="mt-0.5 italic text-muted">“{r.rule.traderWords}”</p>
                    </div>
                  )}
                  {r.backtest ? <BacktestView backtest={r.backtest} /> : data.note && <p className="mt-1 text-xs text-faint">{data.note}</p>}
                  <RuleActions row={r} onChanged={onChanged} />
                </>
              }
            />
          );
        })}
      </ul>
    </>
  );
}

/** "Remove all starter rules": one click, then a confirm. Only rules saved from the starter pack go; the rest stay. */
export function RemoveStarter({ onChanged }: { onChanged?: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function remove() {
    setBusy(true);
    setError(undefined);
    try {
      await ask({ kind: "rule-starter-remove" });
      setAsking(false);
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't reach the server. Nothing changed.");
    } finally {
      setBusy(false);
    }
  }
  if (!asking)
    return (
      <div className="mb-2">
        <Button size="sm" kind="quiet" onClick={() => setAsking(true)}>
          Remove all starter rules
        </Button>
      </div>
    );
  return (
    <div role="alertdialog" aria-label="Remove all starter rules?" className="mb-2 rounded-lg border border-line bg-sunken p-2.5">
      <p className="text-xs font-semibold text-ink">Delete every rule you added from the starter pack? Rules you made yourself stay.</p>
      <div className="mt-2 flex gap-1.5">
        <Button size="sm" kind="secondary" busy={busy} onClick={() => void remove()}>
          Remove them
        </Button>
        <Button size="sm" kind="quiet" onClick={() => setAsking(false)}>
          Keep them
        </Button>
      </div>
      {error && <p className="mt-1 text-xs font-semibold text-muted">{error}</p>}
    </div>
  );
}

/**
 * Disable (reversible) / Turn back on / Delete (for good) for one rule. Disable and Delete open a
 * small confirm step that needs a reason: turning a rule off is the loosening the coach watches for,
 * so it's logged with the trader's own words.
 */
export function RuleActions({ row, onChanged }: { row: RuleRow; onChanged?: () => void }) {
  const [mode, setMode] = useState<"disable" | "delete">();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const disabled = row.status === "disabled";
  const ready = reason.trim().length >= RULE_REASON_CHARS;

  async function run(call: RecordCall) {
    setBusy(true);
    setError(undefined);
    try {
      await ask(call);
      setMode(undefined);
      setReason("");
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't reach the server. Nothing changed.");
    } finally {
      setBusy(false);
    }
  }

  if (!mode)
    return (
      <div className="mt-2.5 flex gap-1.5">
        {disabled ? (
          <Button size="sm" kind="secondary" busy={busy} onClick={() => void run({ kind: "rule-enable", id: row.id })}>
            Turn back on
          </Button>
        ) : (
          <Button size="sm" kind="secondary" onClick={() => setMode("disable")}>
            Disable
          </Button>
        )}
        <Button size="sm" kind="quiet" onClick={() => setMode("delete")}>
          Delete
        </Button>
        {error && <p className="text-xs font-semibold text-muted">{error}</p>}
      </div>
    );

  return (
    <div role="alertdialog" aria-label={mode === "delete" ? "Delete this rule?" : "Disable this rule?"} className="mt-2.5 rounded-lg border border-line bg-sunken p-2.5">
      <p className="text-xs font-semibold text-ink">
        {mode === "delete" ? "Delete this rule for good? It stops checking your trades right away." : "Turn this rule off? You can turn it back on later."}
      </p>
      <label className="mt-2 block text-xs text-muted">
        Why? (at least {RULE_REASON_CHARS} characters, kept in your rule history)
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} className="mt-1 w-full rounded-md border border-line bg-surface p-1.5 text-xs text-ink" />
      </label>
      {error && <p className="mt-1 text-xs font-semibold text-muted">{error}</p>}
      <div className="mt-2 flex justify-end gap-1.5">
        <Button size="sm" kind="quiet" disabled={busy} onClick={() => (setMode(undefined), setReason(""), setError(undefined))}>
          Cancel
        </Button>
        <Button
          size="sm"
          kind="primary"
          busy={busy}
          disabled={!ready}
          onClick={() => void run(mode === "delete" ? { kind: "rule-delete", id: row.id, reason: reason.trim() } : { kind: "rule-disable", id: row.id, reason: reason.trim() })}
        >
          {mode === "delete" ? "Delete rule" : "Disable rule"}
        </Button>
      </div>
    </div>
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
