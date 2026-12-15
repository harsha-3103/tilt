// The demo page: the REAL checker (decide → the same cards as on jup.ag) on a made-up trader.
// The hosted /demo page (the extension has no demo of its own since 16 Dec). Nothing is signed or
// sent; the network calls are GET /v1/weather (public market weather, with a bundled snapshot when
// the server can't be reached) and the demo coach (POST /demo-api/coach, made-up trader only).
// Built for a judge with 10 seconds: one line, one button ("Try a revenge trade"), then three steps.
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { APP_NAME } from "@tilt/core/name";
import { FACTS } from "@tilt/core/catalog";
import { backtestRule, findingBadge, OBSERVATION_ONLY_NOTE, readback, type Findings, type PastTrade, type ReplayChart as Chart, type Rule, type VerdictKind } from "@tilt/core";
import { pauseRuleIds, releases, type Decision } from "../../lib/decide";
import { cardReceipt, firedViews } from "../../lib/fired";
import { PassBook } from "../../lib/pass";
import { DEMO_ACCOUNT_USD, DEMO_ALL_RULES, SCENARIO_CATEGORIES, SCENARIOS, runScenario, runTicket, type DemoMarket, type Scenario, type ScenarioCategory, type ScenarioId, type Ticket } from "../../lib/demo-page/scenarios";
import FINDINGS from "@tilt/core/demo/findings.json";
import SNAPSHOT from "@tilt/core/demo/snapshot.json";
import HISTORY from "@tilt/core/demo/history.json";
import { BacktestView } from "../record/BacktestView";
import { ReplayChart } from "../record/ReplayChart";
import { Credit } from "../CoinGeckoCredit";
import { Card, CardPlace, EXIT_NOTE, OUTCOME, type CardSpec, type FiredView } from "../cards";
import { Wordmark } from "../brand";
import { DEMO_UNLOCKED_TEXT } from "../../lib/labels";
import type { DoorwayContext } from "../../lib/messages";
import { DemoCoach } from "./DemoCoach";
import { DemoNewTrader } from "./DemoNewTrader";
import { buttonClass, TONE } from "../kit";
import { CONDITION_CLASS } from "../ConditionsText";
import { moodMeaning, trendMeaning, volatilityMeaning } from "../../lib/conditions";
import { DEMO_TICKET_LEVERAGE, DEMO_TICKET_MAX_SIZE_USD, DEMO_WEATHER_TIMEOUT_MS } from "../../lib/config";
import { BADGE_PILL, FINDING_BADGE } from "../record/badges";

export const DEMO_HERO = `${APP_NAME} stops the risky trade before your wallet signs`;
export const DEMO_HERO_BUTTON = "Try a revenge trade";
export const DEMO_BANNER = "Demo: nothing is signed or sent";
/** The guided strip: each step scrolls to its section. */
export const DEMO_STEPS = [
  { id: "try", label: "Try a trade" },
  { id: "record", label: "See your record" },
  { id: "coach", label: "Ask the coach" },
] as const;
const WALLET_LINE = "Demo: this would now go to your wallet.";
/** The scenario the hero button runs: a 10x long 5 minutes after a loss. */
const HERO_SCENARIO: ScenarioId = "a";
/** One small symbol per scenario, so the grid scans at a glance. */
const ICON: Record<ScenarioId, string> = { a: "↻", b: "%", c: "⊘", d: "⇤", e: "+", f: "✕", g: "⇥", h: "③", i: "×3", j: "↗", k: "≋" };

const fmtDate = (t: number) => new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const money = (v: number) => `$${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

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
  // The result panel sits below the scenarios: after each run, bring it into view and highlight it,
  // so a judge sees the outcome without scrolling (the card pops up in the corner as well).
  const resultRef = useRef<HTMLElement>(null);
  const [flash, setFlash] = useState(0);
  useEffect(() => {
    if (!flash) return;
    resultRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    const t = setTimeout(() => setFlash(0), 1600);
    return () => clearTimeout(t);
  }, [flash]);

  useEffect(() => {
    void loadMarket(weatherUrl).then(setMarket);
  }, [weatherUrl]);

  /** `stay`: don't scroll to the result (the hero button: the card in the corner already shows it). */
  function show(label: string, decide: () => { decision: Decision; ctx: Pick<DoorwayContext, "rules" | "receipts">; simulated?: boolean }, exit?: boolean, stay = false) {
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
      } else if (decision.kind === "pause") {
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
        setCard({ kind: "remind", items, receipt: receipt(items) });
      }
      // Nothing fired: no rule card, so a short line says what would happen.
      else if (exit && releases(decision.kind)) setCard({ kind: "toast", text: EXIT_NOTE, tone: "ok" });
      else setCard({ kind: "toast", text: `${OUTCOME[decision.kind].label}. ${WALLET_LINE}`, tone: decision.kind === "pass" ? "ok" : "info" });
      if (!stay) setFlash(Date.now());
    };
    go();
  }
  const runScenarioCard = (s: Scenario, stay = false) => show(s.title, () => runScenario(s, market!, passes.current, Date.now()), s.exit, stay);
  const hero = SCENARIOS.find((s) => s.id === HERO_SCENARIO)!;

  return (
    <CardPlace.Provider value="demo">
      <div
        className="min-h-screen bg-canvas font-sans text-sm text-muted antialiased"
      >
        <div role="note" className="sticky top-0 z-20 bg-amber-300 px-4 py-1.5 text-center text-xs font-semibold text-zinc-900">
          {DEMO_BANNER}
        </div>
        <main className="mx-auto flex max-w-5xl flex-col gap-16 px-4 pb-20 pt-8 sm:px-6">
          <header className="flex flex-col gap-6">
            <Wordmark className="text-base text-ink" />
            <div>
              <h1 className="max-w-3xl text-3xl font-semibold leading-tight tracking-tight text-ink sm:text-4xl">{DEMO_HERO}</h1>
              <p className="mt-3 max-w-2xl text-base text-faint">
                A made-up trader, the same checks as the extension. Click below and watch the trade get paused before a wallet would ever open.
              </p>
              <p className="mt-2 max-w-2xl text-sm text-faint">
                Made-up trader · 234 trades over 26 weeks · SOL perps only. {APP_NAME} works on all three Jupiter Perps markets (SOL, ETH, BTC); this demo history uses SOL.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                disabled={!market}
                onClick={() => runScenarioCard(hero, true)}
                className="rounded-xl bg-accent-600 px-6 py-3 text-base font-semibold text-white shadow-soft hover:bg-accent-700 dark:hover:bg-accent-500 disabled:opacity-50"
              >
                {market ? DEMO_HERO_BUTTON : "Loading market…"}
              </button>
              <span className="text-xs text-faint">{hero.title}</span>
            </div>
            <Steps />
            <MarketStrip market={market} />
          </header>

          <Section id="try" step={1} title="Try a trade" sub={`Pick a real-life moment. Each builds a real Jupiter Perps trade and checks it exactly as ${APP_NAME} does on jup.ag. The badge shows what will happen.`}>
            <Library disabled={!market} onRun={(s) => runScenarioCard(s)} />
            {run && <Result run={run} passReady={passReady} ref={resultRef} highlight={flash > 0} />}
            <TicketPanel disabled={!market} onRun={(t) => show(ticketLabel(t), () => runTicket(t, market!, passes.current, Date.now()))} />
            <RulesPanel rules={DEMO_ALL_RULES} />
          </Section>

          <Section id="record" step={2} title="See your record" sub="What this trader's own history says, computed by the real engine. Observations, not proof.">
            <RecordPanel findings={FINDINGS.findings as unknown as Findings} />
          </Section>

          <Section id="coach" step={3} title="Ask the coach" sub="An AI coach that only uses this trader's numbers. It suggests rules as cards; nothing is saved.">
            <CoachViews coachUrl={coachUrl} />
          </Section>

          <footer className="border-t border-line pt-6 text-xs text-faint">
            {APP_NAME} demo · made-up account of {money(DEMO_ACCOUNT_USD)} · <Credit />
          </footer>
        </main>
        {card && <Card key={card.key} spec={card.spec} onClose={() => setCard(undefined)} />}
      </div>
    </CardPlace.Provider>
  );
}

/** The guided strip: 1) Try a trade → 2) See your record → 3) Ask the coach. */
function Steps() {
  return (
    <nav aria-label="Demo steps">
      <ol className="flex flex-wrap items-center gap-2">
        {DEMO_STEPS.map((s, i) => (
          <li key={s.id} className="flex items-center gap-2">
            <button onClick={() => scrollTo(s.id)} className="flex items-center gap-2 rounded-full border border-line bg-surface py-1.5 pl-1.5 pr-4 text-ink hover:border-line-strong hover:bg-sunken">
              <span className="grid size-6 place-items-center rounded-full bg-sunken text-xs font-semibold text-muted">{i + 1}</span>
              {s.label}
            </button>
            {i < DEMO_STEPS.length - 1 && (
              <span aria-hidden="true" className="hidden text-faint sm:inline">
                →
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** "This trader" (the made-up trader's coach) or "New trader" (the starter pack someone with no rules sees). */
function CoachViews({ coachUrl }: { coachUrl: string }) {
  const [view, setView] = useState<"trader" | "new">("trader");
  const tabs = [
    { id: "trader", label: "This trader" },
    { id: "new", label: "New trader" },
  ] as const;
  return (
    <>
      <div role="tablist" aria-label="Coach view" className="flex w-fit gap-1 rounded-lg bg-surface p-1">
        {tabs.map((x) => (
          <button
            key={x.id}
            role="tab"
            aria-selected={view === x.id}
            onClick={() => setView(x.id)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium ${view === x.id ? "bg-raised text-ink" : "text-faint hover:text-ink"}`}
          >
            {x.label}
          </button>
        ))}
      </div>
      {view === "trader" ? <DemoCoach coachUrl={coachUrl} /> : <DemoNewTrader packUrl={`${coachUrl}/starter-pack`} />}
    </>
  );
}

function Section({ id, step, title, sub, children }: { id: string; step: number; title: string; sub: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-12">
      <div className="mb-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-accent-600 dark:text-accent-400">Step {step}</p>
        <h2 id={`${id}-title`} className="mt-1 text-xl font-semibold text-ink">
          {title}
        </h2>
        <p className="mt-1 text-faint">{sub}</p>
      </div>
      <div className="flex flex-col gap-4">{children}</div>
    </section>
  );
}

/** "Why?": the long explanation stays one click away. */
function Why({ children, label = "Why?" }: { children: ReactNode; label?: string }) {
  return (
    <details className="group mt-2 text-xs">
      <summary className="inline-flex list-none items-center gap-1 rounded text-faint hover:text-ink [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="transition-transform group-open:rotate-90">
          ›
        </span>
        {label}
      </summary>
      <div className="mt-2 text-faint">{children}</div>
    </details>
  );
}

export function OutcomeBadge({ kind }: { kind: VerdictKind }) {
  const o = OUTCOME[kind];
  return <span className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${o.badge}`}>{o.label}</span>;
}

const ticketLabel = (t: Ticket) => `Your trade: ${t.side} ${money(t.sizeUsd)} at ${t.leverage}x${t.stopPrice ? `, stop ${money(t.stopPrice)}` : ", no stop"}`;

/** The scenario library: one shelf at a time (Revenge & tilt, Risk & size, ...), each scenario with its badge. */
function Library({ disabled, onRun }: { disabled: boolean; onRun: (s: Scenario) => void }) {
  const [shelf, setShelf] = useState<ScenarioCategory>(SCENARIO_CATEGORIES[0]);
  const list = SCENARIOS.filter((s) => s.category === shelf);
  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label="Scenario categories" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
        {SCENARIO_CATEGORIES.map((c) => (
          <button
            key={c}
            role="tab"
            aria-selected={shelf === c}
            onClick={() => setShelf(c)}
            className={`shrink-0 whitespace-nowrap rounded-full px-3.5 py-1.5 text-body font-semibold transition duration-150 active:scale-95 motion-reduce:active:scale-100 ${shelf === c ? "bg-ink text-canvas" : "bg-sunken text-muted hover:text-ink"}`}
          >
            {c}
            <span className={`ml-1.5 tabular-nums ${shelf === c ? "opacity-60" : "text-faint"}`}>{SCENARIOS.filter((s) => s.category === c).length}</span>
          </button>
        ))}
      </div>
      <ul key={shelf} className="tilt-enter grid gap-2 sm:grid-cols-2">
        {list.map((s) => (
          <li key={s.id}>
            <ScenarioButton s={s} disabled={disabled} onClick={() => onRun(s)} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function ScenarioButton({ s, onClick, disabled }: { s: Scenario; onClick: () => void; disabled: boolean }) {
  return (
    <button
      disabled={disabled}
      onClick={onClick}
      title={s.setup}
      aria-label={`${s.title}. Expected: ${OUTCOME[s.expected].label}. ${s.setup}`}
      className="flex h-full w-full items-center gap-3 rounded-xl bg-surface p-3.5 text-left shadow-soft ring-1 ring-line transition duration-150 hover:ring-line-strong active:scale-[0.99] disabled:opacity-40 motion-reduce:active:scale-100"
    >
      <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-lg bg-sunken text-base text-muted">
        {ICON[s.id]}
      </span>
      <span className="min-w-0 flex-1 font-medium leading-snug text-ink">{s.title}</span>
      <OutcomeBadge kind={s.expected} />
    </button>
  );
}

function Result({ run, passReady, ref, highlight }: { run: Run; passReady: boolean; ref: Ref<HTMLElement>; highlight: boolean }) {
  const d = run.decision;
  const through = releases(d.kind);
  return (
    <section
      ref={ref}
      aria-live="polite"
      className={`scroll-mb-4 scroll-mt-12 rounded-xl border border-line bg-surface p-4 ring-2 transition-shadow duration-700 ${highlight ? OUTCOME[d.kind].ring : "ring-transparent"}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs text-faint">Last run</p>
          <h3 className="font-medium text-ink">{run.label}</h3>
        </div>
        <OutcomeBadge kind={d.kind} />
      </div>
      {run.simulated && <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">Simulated: no real short transaction yet.</p>}
      {d.kind === "pass" && d.results.some((r) => r.passed) && <p className="mt-2 text-muted">You unlocked it, so it goes ahead this once.</p>}
      {run.exit && through && <p className="mt-2 text-emerald-700 dark:text-emerald-400">{EXIT_NOTE}</p>}
      {through && <p className="mt-2 text-muted">{WALLET_LINE}</p>}
      {d.kind === "pause" && passReady && (
        <button onClick={run.again} className="mt-3 rounded-lg bg-accent-600 px-3 py-2 font-medium text-white hover:bg-accent-700 dark:hover:bg-accent-500">
          Run the trade again
        </button>
      )}
      <Why label="Details">
        <ul className="flex flex-col gap-1">
          {d.results.map((r, i) => (
            <li key={i}>
              {r.action.type.replace("_", " ")} {r.action.asset ?? ""} {r.action.side ?? ""}
              {r.action.sizeUsd !== undefined ? ` ${money(r.action.sizeUsd)}` : ""}
              {r.action.leverage !== undefined ? ` ${r.action.leverage.toFixed(1)}x` : ""}
              {r.action.stopPrice !== undefined ? ` stop ${money(r.action.stopPrice)}` : ""}: {r.passed ? "unlocked" : OUTCOME[r.verdict.verdict].label.toLowerCase()}
              {r.verdict.safety ? ` (${r.verdict.safety})` : ""}
            </li>
          ))}
          {d.txs.map((t, i) => (
            <li key={`tx${i}`}>
              Transaction {i + 1}: {t.class.replace("_", " ")}
              {t.class !== "adds" ? ` (${t.reason})` : ""}
            </li>
          ))}
        </ul>
      </Why>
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
  const input = "mt-1 w-full rounded-lg border border-line-strong bg-canvas px-2 py-1.5 text-ink";
  return (
    <details className="rounded-xl border border-line bg-surface p-4">
      <summary className="font-medium text-ink">Build your own SOL trade</summary>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label className="text-xs text-faint">
          Side
          <select value={side} onChange={(e) => setSide(e.target.value as "long" | "short")} className={input}>
            <option value="long">Long</option>
            <option value="short">Short</option>
          </select>
        </label>
        <label className="text-xs text-faint">
          Size (USD)
          <input inputMode="decimal" value={size} onChange={(e) => setSize(e.target.value)} className={input} />
        </label>
        <label className="text-xs text-faint">
          Leverage
          <input inputMode="decimal" value={lev} onChange={(e) => setLev(e.target.value)} className={input} />
        </label>
        <label className="text-xs text-faint">
          Stop price (optional)
          <input inputMode="decimal" value={stop} onChange={(e) => setStop(e.target.value)} className={input} />
        </label>
      </div>
      {side === "short" && <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">Simulated: no real short transaction yet.</p>}
      <button
        disabled={disabled || !valid}
        onClick={() => onRun({ side, sizeUsd, leverage, ...(stopPrice !== undefined ? { stopPrice } : {}) })}
        className={buttonClass("primary", "md", "mt-3")}
      >
        Check this trade
      </button>
      {!valid && <p className="mt-1 text-xs text-faint">Size above 0, leverage {DEMO_TICKET_LEVERAGE.min} to {DEMO_TICKET_LEVERAGE.max}, stop above 0 (or empty).</p>}
    </details>
  );
}

/** Market weather as one slim live strip: SOL / ETH / BTC with price, volatility, trend and mood. */
function MarketStrip({ market }: { market?: DemoMarket }) {
  return (
    <div data-testid="market-strip" className="flex flex-col gap-2 rounded-xl border border-line bg-surface px-4 py-2.5 text-xs sm:flex-row sm:items-center sm:gap-5">
      <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap font-medium text-faint">
        <span aria-hidden="true" className={`size-1.5 rounded-full ${market?.from === "live" ? TONE.pass.dot : TONE.neutral.dot}`} />
        {market ? (market.from === "live" ? "Live market" : "Saved market") : "Market…"}
      </span>
      {market && (
        <ul className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:gap-5">
          {Object.entries(market.assets).map(([a, w]) => (
            <li key={a} className="text-faint">
              <span className="font-semibold text-ink">{a}</span> <span className="tabular-nums text-ink">{money(w.price)}</span>
              <span className="text-faint"> · </span>
              <span title="volatility" className={w.volatility ? CONDITION_CLASS[volatilityMeaning(w.volatility)] : ""}>{w.volatility ?? "?"} vol</span>
              <span className="text-faint"> · </span>
              <span title="trend" className={w.trend ? CONDITION_CLASS[trendMeaning(w.trend)] : ""}>{w.trend ?? "no trend"}</span>
              <span className="text-faint"> · </span>
              <span title="mood (Fear & Greed)" className={w.mood ? CONDITION_CLASS[moodMeaning(w.mood)] : ""}>{w.mood?.replace(/_/g, " ") ?? "?"}</span>
            </li>
          ))}
        </ul>
      )}
      <span className="shrink-0 whitespace-nowrap text-faint sm:ml-auto" title={market ? (market.from === "live" ? `Hour of ${fmtDate(market.at)}` : `Saved ${fmtDate(market.at)}${SNAPSHOT.source === "synthetic" ? " (synthetic prices)" : ""}`) : undefined}>
        <Credit />
      </span>
    </div>
  );
}

const OP_WORDS: Record<string, string> = { "<": "is under", "<=": "is at most", ">": "is over", ">=": "is at least", "=": "is", "!=": "is not" };

function RulesPanel({ rules }: { rules: Rule[] }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <h3 className="font-medium text-ink">This trader's {rules.length} rules</h3>
      <ul className="mt-3 flex flex-col divide-y divide-line">
        {rules.map((r) => (
          <li key={r.id} className="py-3 first:pt-0 last:pb-0">
            <div className="flex items-start justify-between gap-3">
              <p className="text-ink">{readback(r)}</p>
              <OutcomeBadge kind={r.then} />
            </div>
            <Why>
              <p>
                <b className="text-muted">WHEN</b> {r.when.join(" or ").replaceAll("_", " ")} · <b className="text-muted">IF</b>{" "}
                {r.if.map((c) => `${FACTS[c.fact].label} ${OP_WORDS[c.op] ?? c.op} ${String(c.value)}`).join(" and ")} · <b className="text-muted">THEN</b> {r.then}
              </p>
              {/* Code's backtest on the demo trader's own (synthetic) past trades. */}
              <BacktestView backtest={backtestRule(r, HISTORY.trades as PastTrade[], { marketSource: "synthetic" })} muted="text-faint" />
            </Why>
          </li>
        ))}
      </ul>
    </div>
  );
}

function RecordPanel({ findings }: { findings: Findings }) {
  return (
    <>
      <div className="rounded-xl border border-line bg-surface p-4">
        <p className="text-muted">
          <span className="font-semibold text-ink">{findings.record.closedWithOutcome}</span> closed trades,{" "}
          <span className="font-semibold text-ink">{findings.record.severeLoss}</span> ended in a severe loss.
        </p>
        <Why>
          A made-up history (no real wallet). A severe loss means: {findings.outcomeDefinition}. Every number here comes from the same engine that reads a real trader's record.
        </Why>
        <ul className="mt-4 grid gap-2 sm:grid-cols-2">
          {findings.tests.map((t) => (
            <li key={t.id} className="rounded-lg bg-sunken/60 p-3 text-xs">
              <div className="flex justify-between gap-2">
                <span className="font-medium text-ink">{sentence(t.name)}</span>
                <span className={`${BADGE_PILL} ${FINDING_BADGE[findingBadge(t)].dark}`} title={findingBadge(t) === "observation only" ? OBSERVATION_ONLY_NOTE : undefined}>
                  {findingBadge(t)}
                </span>
              </div>
              <p className="mt-1 tabular-nums text-faint">
                Severe loss in {t.severe_loss_in} of {t.n_in}, vs {t.severe_loss_out} of {t.n_out} otherwise
              </p>
              <Why>{t.sentence}</Why>
            </li>
          ))}
        </ul>
      </div>
      <Replays charts={(HISTORY.replays as Chart[]).filter((c) => HISTORY.panel.includes(c.tradeId))} />
    </>
  );
}

const tradeDate = (t: number) => new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** "Replay" on a few of the demo trader's trades, drawn on the demo's own synthetic prices (never real ones). */
function Replays({ charts }: { charts: Chart[] }) {
  const [open, setOpen] = useState<string>();
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <h3 className="font-medium text-ink">Replay a trade</h3>
      <p className="mt-1 text-xs text-faint">Watch the price around the entry and what happened after the exit.</p>
      <ul className="mt-3 flex flex-col gap-2">
        {charts.map((c) => (
          <li key={c.tradeId} className="rounded-lg bg-sunken/60 p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink">
                {c.asset} <span className="capitalize">{c.side}</span>, {tradeDate(c.openAt)}
              </span>
              <button
                onClick={() => setOpen(open === c.tradeId ? undefined : c.tradeId)}
                aria-expanded={open === c.tradeId}
                className="rounded-md border border-line-strong px-2.5 py-1 text-ink hover:bg-raised"
              >
                {open === c.tradeId ? "Hide" : "Replay"}
              </button>
            </div>
            {open === c.tradeId && (
              <div className="mt-3 text-ink">
                <ReplayChart chart={c} tone="dark" />
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
