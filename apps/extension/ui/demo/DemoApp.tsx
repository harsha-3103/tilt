// The demo page: the REAL checker (decide → the same cards as on jup.ag) on a made-up trader.
// Used twice: inside the extension (demo.html) and as the hosted /demo page. Nothing is signed or
// sent; the network calls are GET /v1/weather (public market weather, with a bundled snapshot when
// the server can't be reached) and the demo coach (POST /demo-api/coach, made-up trader only).
import { useEffect, useRef, useState, type Ref } from "react";
import { APP_NAME } from "@tilt/core/name";
import { FACTS } from "@tilt/core/catalog";
import { backtestRule, findingBadge, OBSERVATION_ONLY_NOTE, readback, type Findings, type PastTrade, type ReplayChart as Chart, type Rule } from "@tilt/core";
import { pauseRuleIds, releases, type Decision } from "../../lib/decide";
import { cardReceipt, firedViews } from "../../lib/fired";
import { PassBook } from "../../lib/pass";
import { DEMO_PAGE_RULES } from "@tilt/core/demo-rules";
import { DEMO_ACCOUNT_USD, SCENARIOS, runScenario, runTicket, type DemoMarket, type Scenario, type Ticket } from "../../lib/demo-page/scenarios";
import FINDINGS from "@tilt/core/demo/findings.json";
import SNAPSHOT from "@tilt/core/demo/snapshot.json";
import HISTORY from "@tilt/core/demo/history.json";
import { BacktestView } from "../record/BacktestView";
import { ReplayChart } from "../record/ReplayChart";
import { Card, CardPlace, COINGECKO_CREDIT, EXIT_NOTE, OUTCOME, type CardSpec, type FiredView } from "../cards";
import { DEMO_UNLOCKED_TEXT } from "../../lib/labels";
import type { DoorwayContext } from "../../lib/messages";
import { DemoCoach } from "./DemoCoach";
import { DEMO_TICKET_LEVERAGE, DEMO_TICKET_MAX_SIZE_USD, DEMO_WEATHER_TIMEOUT_MS } from "../../lib/config";

const WALLET_LINE = "Demo: this would now go to your wallet.";
const fmtDate = (t: number) => new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const money = (v: number) => `$${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

/** The bundled snapshot, used when /v1/weather can't be reached. */
export const snapshotMarket = (): DemoMarket => ({ from: "snapshot", at: SNAPSHOT.at, assets: SNAPSHOT.assets as DemoMarket["assets"] });

/** GET /v1/weather, else the snapshot. Never throws. */
export async function loadMarket(weatherUrl: string): Promise<DemoMarket> {
  try {
    const r = await fetch(weatherUrl, { signal: AbortSignal.timeout(DEMO_WEATHER_TIMEOUT_MS) });
    if (!r.ok) throw new Error(String(r.status));
    const body = (await r.json()) as { at: number; assets: DemoMarket["assets"] };
    if (!body.assets?.SOL?.price) throw new Error("no SOL weather yet");
    return { from: "live", at: body.at, assets: body.assets };
  } catch {
    return snapshotMarket();
  }
}

interface Run {
  label: string;
  decision: Decision;
  rules: Rule[];
  exit?: boolean;
  simulated?: boolean;
  /** Runs the same trade again (after Proceed unlocked it). */
  again: () => void;
}

export function DemoApp({ weatherUrl, coachUrl }: { weatherUrl: string; coachUrl: string }) {
  const [market, setMarket] = useState<DemoMarket>();
  const [run, setRun] = useState<Run>();
  const [card, setCardState] = useState<{ spec: CardSpec; key: number }>();
  const cardKey = useRef(0);
  // A new key per card, so a new card starts fresh (and typing in one never remounts it).
  const setCard = (spec: CardSpec | undefined) => setCardState(spec ? { spec, key: ++cardKey.current } : undefined);
  const [passReady, setPassReady] = useState(false);
  const passes = useRef(new PassBook());
  const lastClick = useRef({ x: window.innerWidth / 2, y: 200 });
  // The result panel sits below the buttons: after each run, bring it into view and highlight it,
  // so a judge sees the outcome without scrolling (the card pops up over the page as well).
  const resultRef = useRef<HTMLElement>(null);
  const [flash, setFlash] = useState(0);
  useEffect(() => {
    if (!flash) return;
    resultRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    const t = setTimeout(() => setFlash(0), 1600);
    return () => clearTimeout(t);
  }, [flash]);

  useEffect(() => {
    void loadMarket(weatherUrl).then(setMarket);
  }, [weatherUrl]);

  function show(label: string, decide: () => { decision: Decision; ctx: Pick<DoorwayContext, "rules" | "receipts">; simulated?: boolean }, exit?: boolean) {
    const go = () => {
      const { decision, ctx, simulated } = decide();
      const again = () => go();
      setRun({ label, decision, rules: ctx.rules, exit, simulated, again });
      setPassReady(false);
      const views = (o: "remind" | "pause" | "block") => firedViews(decision.results, o, ctx.rules);
      // Same lookup as the doorway: the card's one receipt line from the (demo) trader's record.
      const receipt = (items: FiredView[]) => cardReceipt(items, ctx.rules, ctx.receipts);
      if (decision.kind === "block") {
        const items = views("block");
        setCard({ kind: "block", items, receipt: receipt(items) });
      }
      else if (decision.kind === "pause") {
        const paused = decision.results.filter((r) => r.verdict.verdict === "pause" && !r.passed);
        const items = views("pause");
        setCard({
          kind: "pause",
          items,
          receipt: receipt(items),
          onProceed: () => {
            // Same as the doorway: one pass per paused action, then the trader tries again.
            passes.current.grant(paused.map((r) => ({ action: r.action, ruleIds: pauseRuleIds(r.verdict) })), Date.now());
            setCard({ kind: "toast", text: DEMO_UNLOCKED_TEXT, tone: "ok" });
            setPassReady(true);
          },
          onCancel: () => undefined,
        });
      } else if (decision.kind === "remind") {
        const items = views("remind");
        setCard({ kind: "remind", at: lastClick.current, items, receipt: receipt(items) });
      }
      // Nothing fired: no rule card, so a short pop-up says what would happen.
      else if (exit && releases(decision.kind)) setCard({ kind: "toast", text: EXIT_NOTE, tone: "ok" });
      else setCard({ kind: "toast", text: `${OUTCOME[decision.kind].label}. ${WALLET_LINE}`, tone: decision.kind === "pass" ? "ok" : "info" });
      setFlash(Date.now());
    };
    go();
  }

  return (
    <CardPlace.Provider value="demo">
      <div
        className="min-h-screen bg-zinc-950 font-sans text-sm text-zinc-200"
        onPointerDownCapture={(e) => (lastClick.current = { x: e.clientX, y: e.clientY })}
      >
        <div className="sticky top-0 z-10 bg-amber-300 px-4 py-3 text-center text-base font-semibold text-zinc-900">Demo: nothing is signed or sent.</div>
        <main className="mx-auto grid max-w-6xl gap-4 p-4 lg:grid-cols-[1fr_380px]">
          <div className="flex flex-col gap-4">
            <header>
              <h1 className="text-2xl font-semibold text-zinc-100">{APP_NAME}: try it on a made-up trader</h1>
              <p className="mt-1 text-zinc-400">
                Each button builds a Jupiter Perps trade and runs it through the same checker the extension runs on jup.ag, before the wallet would
                sign. Account: {money(DEMO_ACCOUNT_USD)}, SOL perps.
              </p>
            </header>
            <MarketPanel market={market} />
            <section className="rounded-xl bg-zinc-900 p-4">
              <h2 className="mb-3 font-semibold text-zinc-100">Scenarios</h2>
              <div className="grid gap-2 sm:grid-cols-2">
                {SCENARIOS.map((s) => (
                  <ScenarioButton key={s.id} s={s} disabled={!market} onClick={() => show(s.title, () => runScenario(s, market!, passes.current, Date.now()), s.exit)} />
                ))}
              </div>
            </section>
            <TicketPanel disabled={!market} onRun={(t) => show(ticketLabel(t), () => runTicket(t, market!, passes.current, Date.now()))} />
            {run && <Result run={run} passReady={passReady} ref={resultRef} highlight={flash > 0} />}
          </div>
          <aside className="flex flex-col gap-4">
            <RulesPanel rules={DEMO_PAGE_RULES} />
            <RecordPanel findings={FINDINGS.findings as unknown as Findings} />
            <DemoCoach coachUrl={coachUrl} />
          </aside>
        </main>
        {card && <Card key={card.key} spec={card.spec} onClose={() => setCard(undefined)} />}
      </div>
    </CardPlace.Provider>
  );
}

const ticketLabel = (t: Ticket) => `Custom: ${t.side} ${money(t.sizeUsd)} at ${t.leverage}x${t.stopPrice ? `, stop ${money(t.stopPrice)}` : ", no stop"}`;

function ScenarioButton({ s, onClick, disabled }: { s: Scenario; onClick: () => void; disabled: boolean }) {
  return (
    <button disabled={disabled} onClick={onClick} className="rounded-lg bg-zinc-800 p-3 text-left hover:bg-zinc-700 disabled:opacity-40">
      <div className="font-medium text-zinc-100">
        {s.id}) {s.title}
      </div>
      <div className="mt-1 text-xs text-zinc-400">{s.setup}</div>
    </button>
  );
}

function Result({ run, passReady, ref, highlight }: { run: Run; passReady: boolean; ref: Ref<HTMLElement>; highlight: boolean }) {
  const d = run.decision;
  const through = releases(d.kind);
  const tone = d.kind === "block" ? "text-red-400" : d.kind === "pause" ? "text-amber-300" : d.kind === "remind" ? "text-sky-300" : "text-emerald-400";
  return (
    <section ref={ref} className={`scroll-mb-4 rounded-xl bg-zinc-900 p-4 ring-2 transition-shadow duration-700 ${highlight ? "ring-amber-300" : "ring-transparent"}`}>
      <h2 className="font-semibold text-zinc-100">{run.label}</h2>
      {run.simulated && <p className="mt-1 text-xs text-amber-300">simulated (no real short transaction yet)</p>}
      <p className={`mt-2 text-base font-semibold ${tone}`}>{OUTCOME[d.kind].label}{d.kind === "pass" && d.results.some((r) => r.passed) ? " (you unlocked it)" : ""}</p>
      {run.exit && through && <p className="mt-1 text-emerald-400">{EXIT_NOTE}</p>}
      {through && <p className="mt-1 font-medium text-zinc-100">{WALLET_LINE}</p>}
      {d.kind === "pause" && passReady && (
        <button onClick={run.again} className="mt-3 rounded-lg bg-amber-300 px-3 py-2 font-medium text-zinc-900">
          Run the trade again
        </button>
      )}
      <ul className="mt-3 flex flex-col gap-1 text-xs text-zinc-400">
        {d.results.map((r, i) => (
          <li key={i}>
            {r.action.type} {r.action.asset ?? ""} {r.action.side ?? ""}
            {r.action.sizeUsd !== undefined ? ` ${money(r.action.sizeUsd)}` : ""}
            {r.action.leverage !== undefined ? ` ${r.action.leverage.toFixed(1)}x` : ""}
            {r.action.stopPrice !== undefined ? ` stop ${money(r.action.stopPrice)}` : ""}: {r.passed ? "unlocked" : OUTCOME[r.verdict.verdict].label.toLowerCase()}
            {r.verdict.safety ? ` (${r.verdict.safety})` : ""}
          </li>
        ))}
        {d.txs.map((t, i) => (
          <li key={`tx${i}`}>
            transaction {i + 1}: {t.class}
            {t.class !== "adds" ? ` (${t.reason})` : ""}
          </li>
        ))}
      </ul>
    </section>
  );
}

function TicketPanel({ onRun, disabled }: { onRun: (t: Ticket) => void; disabled: boolean }) {
  const [side, setSide] = useState<"long" | "short">("long");
  const [size, setSize] = useState("500");
  const [lev, setLev] = useState("5");
  const [stop, setStop] = useState("");
  const sizeUsd = Number(size);
  const leverage = Number(lev);
  const stopPrice = stop.trim() === "" ? undefined : Number(stop);
  const valid = sizeUsd > 0 && sizeUsd <= DEMO_TICKET_MAX_SIZE_USD && leverage >= DEMO_TICKET_LEVERAGE.min && leverage <= DEMO_TICKET_LEVERAGE.max && (stopPrice === undefined || stopPrice > 0);
  const input = "w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-zinc-100";
  return (
    <section className="rounded-xl bg-zinc-900 p-4">
      <h2 className="mb-3 font-semibold text-zinc-100">Your own ticket (SOL)</h2>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label className="text-xs text-zinc-400">
          Side
          <select value={side} onChange={(e) => setSide(e.target.value as "long" | "short")} className={input}>
            <option value="long">long</option>
            <option value="short">short</option>
          </select>
        </label>
        <label className="text-xs text-zinc-400">
          Size (USD)
          <input inputMode="decimal" value={size} onChange={(e) => setSize(e.target.value)} className={input} />
        </label>
        <label className="text-xs text-zinc-400">
          Leverage
          <input inputMode="decimal" value={lev} onChange={(e) => setLev(e.target.value)} className={input} />
        </label>
        <label className="text-xs text-zinc-400">
          Stop price (optional)
          <input inputMode="decimal" value={stop} onChange={(e) => setStop(e.target.value)} className={input} />
        </label>
      </div>
      {side === "short" && <p className="mt-2 text-xs text-amber-300">simulated (no real short transaction yet)</p>}
      <button
        disabled={disabled || !valid}
        onClick={() => onRun({ side, sizeUsd, leverage, ...(stopPrice !== undefined ? { stopPrice } : {}) })}
        className="mt-3 rounded-lg bg-zinc-100 px-3 py-2 font-medium text-zinc-900 disabled:opacity-40"
      >
        Run through the checker
      </button>
      {!valid && <p className="mt-1 text-xs text-zinc-500">Size above 0, leverage {DEMO_TICKET_LEVERAGE.min} to {DEMO_TICKET_LEVERAGE.max}, stop above 0 (or empty).</p>}
    </section>
  );
}

function MarketPanel({ market }: { market?: DemoMarket }) {
  if (!market) return <section className="rounded-xl bg-zinc-900 p-4 text-zinc-400">Loading market weather…</section>;
  return (
    <section className="rounded-xl bg-zinc-900 p-4">
      <h2 className="font-semibold text-zinc-100">Market weather</h2>
      <p className="mt-1 text-xs text-zinc-400">
        {market.from === "live"
          ? `Live from the ${APP_NAME} server, hour of ${fmtDate(market.at)}.`
          : `saved snapshot from ${fmtDate(market.at)}${SNAPSHOT.source === "synthetic" ? " (synthetic prices)" : ""}`}
      </p>
      <table className="mt-2 w-full text-left text-xs">
        <thead className="text-zinc-500">
          <tr>
            <th className="py-1">Asset</th>
            <th>Price</th>
            <th>Volatility</th>
            <th>Trend</th>
            <th>Mood</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(market.assets).map(([a, w]) => (
            <tr key={a} className="border-t border-zinc-800">
              <td className="py-1 font-medium text-zinc-100">{a}</td>
              <td>{money(w.price)}</td>
              <td>{w.volatility ?? "unknown"}</td>
              <td>{w.trend ?? "unknown"}</td>
              <td>{w.mood?.replace("_", " ") ?? "unknown"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-[11px] text-zinc-500">{COINGECKO_CREDIT}</p>
    </section>
  );
}

const OP_WORDS: Record<string, string> = { "<": "is under", "<=": "is at most", ">": "is over", ">=": "is at least", "=": "is", "!=": "is not" };

function RulesPanel({ rules }: { rules: Rule[] }) {
  return (
    <section className="rounded-xl bg-zinc-900 p-4">
      <h2 className="mb-2 font-semibold text-zinc-100">Rules active</h2>
      <ul className="flex flex-col gap-3">
        {rules.map((r) => (
          <li key={r.id} className="rounded-lg bg-zinc-800 p-3 text-xs">
            <div className="text-sm text-zinc-100">{readback(r)}</div>
            <div className="mt-1 text-zinc-400">
              <b className="text-zinc-300">WHEN</b> {r.when.join(" or ").replaceAll("_", " ")} · <b className="text-zinc-300">IF</b>{" "}
              {r.if.map((c) => `${FACTS[c.fact].label} ${OP_WORDS[c.op] ?? c.op} ${String(c.value)}`).join(" and ")} · <b className="text-zinc-300">THEN</b> {r.then}
            </div>
            {/* Code's backtest on the demo trader's own (synthetic) past trades. */}
            <BacktestView backtest={backtestRule(r, HISTORY.trades as PastTrade[], { marketSource: "synthetic" })} muted="text-zinc-400" />
          </li>
        ))}
      </ul>
    </section>
  );
}

function RecordPanel({ findings }: { findings: Findings }) {
  return (
    <section className="rounded-xl bg-zinc-900 p-4">
      <h2 className="font-semibold text-zinc-100">Your record</h2>
      <p className="mt-1 text-xs text-zinc-400">
        A synthetic trader (made-up history, no real wallet): {findings.record.closedWithOutcome} closed trades, {findings.record.severeLoss} with a
        severe-loss outcome ({findings.outcomeDefinition}). Computed by the real engine.
      </p>
      <ul className="mt-3 flex flex-col gap-2">
        {findings.tests.map((t) => (
          <li key={t.id} className="rounded-lg bg-zinc-800 p-3 text-xs">
            <div className="flex justify-between gap-2">
              <span className="font-medium text-zinc-100">{t.name}</span>
              {findingBadge(t) === "observation only" ? (
                <span className="text-zinc-400" title={OBSERVATION_ONLY_NOTE}>observation only</span>
              ) : (
                <span className="text-zinc-400">{findingBadge(t)}</span>
              )}
            </div>
            <div className="mt-1 text-zinc-400">
              {t.severe_loss_in} of {t.n_in} trades vs {t.severe_loss_out} of {t.n_out} otherwise
            </div>
            <div className="mt-1 text-zinc-300">{t.sentence}</div>
          </li>
        ))}
      </ul>
      <Replays charts={(HISTORY.replays as Chart[]).filter((c) => HISTORY.panel.includes(c.tradeId))} />
    </section>
  );
}

const tradeDate = (t: number) => new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** "Replay" on a few of the demo trader's trades, drawn on the demo's own synthetic prices (never real ones). */
function Replays({ charts }: { charts: Chart[] }) {
  const [open, setOpen] = useState<string>();
  return (
    <div className="mt-4">
      <h3 className="text-xs font-semibold text-zinc-100">Replay a trade</h3>
      <ul className="mt-2 flex flex-col gap-2">
        {charts.map((c) => (
          <li key={c.tradeId} className="rounded-lg bg-zinc-800 p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-100">
                {c.asset} {c.side}, {tradeDate(c.openAt)}
              </span>
              <button onClick={() => setOpen(open === c.tradeId ? undefined : c.tradeId)} className="rounded-md border border-zinc-600 px-2 py-0.5 text-zinc-200 hover:bg-zinc-700">
                {open === c.tradeId ? "Hide" : "Replay"}
              </button>
            </div>
            {open === c.tradeId && (
              <div className="mt-2 text-zinc-200">
                <ReplayChart chart={c} tone="dark" />
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
