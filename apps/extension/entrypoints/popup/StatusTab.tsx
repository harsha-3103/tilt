// The Status tab: at a glance, top to bottom:
//   hero        "Protected · 5 rules active" with a ring (0 rules: the starter pack instead)
//   today       checked / reminded / paused / blocked today          (GET /v1/record/activity)
//   last        "Blocked a stop move on SOL · 2 days ago"
//   market      one line ("Extreme fear · BTC volatility high"), opens to SOL / ETH / BTC + credit
//   what it checks
//   footer      wallet chip (copy) · "Synced 10 s ago"
// Everything is read from the background; nothing here decides anything.
import { useEffect, useState, type ReactNode } from "react";
import { browser } from "wxt/browser";
import { factsByCategory } from "@tilt/core/catalog";
import { freshnessNow, type AssetFreshness } from "@tilt/core/freshness";
import { relativeAgo } from "@tilt/core/relative-time";
import type { CoachCard } from "@tilt/core/coach-types";
import type { Activity, CoachAnswer, RuntimeMessage, Status } from "../../lib/messages";
import { assetLine, conditionsLine } from "../../lib/conditions";
import { COINGECKO_CREDIT } from "../../ui/cards";
import { Button, Card, Disclosure, Note, Pill, Skeleton, TONE, VERDICT } from "../../ui/kit";
import { StarterPack } from "../../ui/coach/StarterPack";
import { TONES } from "../../ui/coach/CoachChat";
import { addStarterPack, loadStarterPack } from "./Coach";
import { NO_RULES } from "./Record";

/** Shown in Demo mode, where nothing syncs. */
export const DEMO_STATUS = "Demo mode: using made-up data, not synced";
/** A sync failed. Calm: the rules already on this computer keep working. */
export const SYNC_FAILED = "Couldn't sync just now. Your saved rules still protect you; it tries again every minute.";

const ASSETS = ["SOL", "ETH", "BTC"];
const FACT_GROUPS = factsByCategory((f) => !f.legacy && !f.hidden);
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const MARK = {
  usable: { text: "live", tone: "pass" },
  stale: { text: "stale", tone: "pause" },
  unavailable: { text: "unavailable", tone: "block" },
} as const;

export function ago(t: number, now = Date.now()) {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

async function loadActivity(): Promise<Activity> {
  const r = (await browser.runtime.sendMessage({ type: "record", call: { kind: "activity" } } satisfies RuntimeMessage)) as CoachAnswer;
  const a = r?.ok ? (r.data as Activity | undefined) : undefined;
  // An odd or missing answer (older server) = no strip, never a broken screen.
  if (!a?.today || typeof a.today.checked !== "number") throw new Error("no activity");
  return a;
}

export function StatusTab({ status, onOpenCoach, onCustomise, onSaved }: { status: Status; onOpenCoach: () => void; onCustomise: () => void; onSaved: () => void }) {
  const [activity, setActivity] = useState<Activity | null>();
  useEffect(() => {
    loadActivity().then(setActivity, () => setActivity(null)); // null = couldn't load: the strip hides
  }, [status.demo, status.activeRules]);

  const noRules = !status.demo && status.activeRules === 0;
  return (
    <div role="tabpanel" aria-label="Status" className="flex flex-col gap-3">
      {status.demo && <Note tone="warn">{DEMO_STATUS}</Note>}
      {status.error && !status.demo && (
        // The technical reason is in the tooltip; the words stay plain.
        <Note role="alert" tone="error" title={status.error}>
          {SYNC_FAILED}
        </Note>
      )}

      {noRules ? <Starter onOpenCoach={onOpenCoach} onCustomise={onCustomise} onSaved={onSaved} /> : <Hero rules={status.demo ? undefined : status.activeRules} demo={status.demo} />}

      {activity !== null && <Today activity={activity} />}

      <Disclosure title="Market conditions" summary={status.conditions || status.freshness ? conditionsLine(status.conditions) : <Skeleton className="h-4 w-40" />}>
        <Market status={status} />
      </Disclosure>

      <Disclosure title="What it checks" summary={`${FACT_GROUPS.reduce((n, g) => n + g.facts.length, 0)} things, in ${FACT_GROUPS.length} groups`}>
        <div className="flex flex-col gap-2">
          {FACT_GROUPS.map((g) => (
            <div key={g.category}>
              <p className="text-xs font-semibold text-ink">{g.category}</p>
              <p className="text-xs text-muted">{g.facts.map((f) => f.label).join(" · ")}</p>
            </div>
          ))}
        </div>
      </Disclosure>

      <Footer wallet={status.wallet!} synced={status.demo ? "Demo: not synced" : status.lastSyncAt ? `Synced ${ago(status.lastSyncAt)}` : undefined} />
    </div>
  );
}

/** "Protected · 5 rules active" with a ring in the accent colour. `rules` undefined = not known yet. */
function Hero({ rules, demo }: { rules?: number; demo: boolean }) {
  return (
    <Card className="flex items-center gap-4">
      <Ring />
      <div className="min-w-0">
        <p className="text-xl font-semibold tracking-tight text-ink">{demo ? "Demo protection" : "Protected"}</p>
        {demo ? (
          <p className="text-body text-muted">Made-up rules check jup.ag trades</p>
        ) : rules === undefined ? (
          <div aria-busy="true" className="mt-1 flex flex-col gap-1">
            <span className="sr-only">Checking your rules</span>
            <Skeleton className="h-4 w-32" />
          </div>
        ) : (
          <p className="text-body text-muted">
            <span className="font-semibold tabular-nums text-ink">{rules}</span> {rules === 1 ? "rule" : "rules"} active
          </p>
        )}
      </div>
    </Card>
  );
}

/** A shield inside a soft ring: calm, not a gauge (it doesn't pretend to measure anything). */
function Ring() {
  return (
    <span aria-hidden="true" className="relative grid size-14 shrink-0 place-items-center rounded-full bg-accent-500/10 ring-1 ring-accent-500/25">
      <svg viewBox="0 0 24 24" className="size-7 text-accent-600 dark:text-accent-400">
        <path d="M12 3l7 3v5.5c0 4.3-2.9 8-7 9.5-4.1-1.5-7-5.2-7-9.5V6l7-3z" fill="currentColor" fillOpacity="0.15" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        <path d="M8.8 12.2l2.2 2.2 4.3-4.6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

/** 0 active rules: the starter pack (or, if it can't load, one line and a way to the coach). */
function Starter({ onOpenCoach, onCustomise, onSaved }: { onOpenCoach: () => void; onCustomise: () => void; onSaved: () => void }) {
  const [cards, setCards] = useState<CoachCard[]>([]);
  useEffect(() => {
    loadStarterPack().then(setCards, () => setCards([]));
  }, []);
  return (
    <div className="flex flex-col gap-3">
      {cards.length > 0 && (
        <StarterPack
          cards={cards}
          t={TONES.popup}
          onAdd={async (items) => {
            const r = await addStarterPack(items);
            if (r.ok) onSaved();
            return r;
          }}
          onCustomise={onCustomise}
        />
      )}
      <Card className="flex items-center justify-between gap-3 py-3">
        <span className="text-body text-muted">{NO_RULES}</span>
        <Button size="sm" kind="secondary" onClick={onOpenCoach}>
          Open coach
        </Button>
      </Card>
    </div>
  );
}

/** Today's strip and the last thing Tilt did. `activity` undefined = loading (skeletons, same size). */
function Today({ activity }: { activity?: Activity }) {
  const cells: { label: string; value?: number; tone?: "remind" | "pause" | "block" }[] = [
    { label: "Checked", value: activity?.today.checked },
    { label: "Reminded", value: activity?.today.remind, tone: "remind" },
    { label: "Paused", value: activity?.today.pause, tone: "pause" },
    { label: "Blocked", value: activity?.today.block, tone: "block" },
  ];
  const last = activity?.last;
  const quiet = activity !== undefined && activity.today.checked === 0;
  return (
    <Card pad={false}>
      <p className="px-4 pt-3 text-xs font-semibold text-faint">Today</p>
      {quiet ? (
        // Nothing checked today: one calm line instead of four zeros.
        <p className="px-4 pb-3 pt-1 text-body text-muted">No trades today</p>
      ) : (
        <dl className="grid grid-cols-4 px-2 pb-3 pt-1">
          {cells.map((c) => (
            <div key={c.label} className="flex flex-col items-center gap-0.5 px-1">
              <dd className={`text-xl font-semibold tabular-nums ${c.tone && c.value ? TONE[c.tone].text : "text-ink"}`}>{c.value === undefined ? <Skeleton className="my-1 h-5 w-6" /> : c.value}</dd>
              <dt className="text-[11px] text-faint">{c.label}</dt>
            </div>
          ))}
        </dl>
      )}
      {/* No "last action" row at all if Tilt has never acted: no empty strip. */}
      {(activity === undefined || last) && (
        <div className="flex items-center gap-2 border-t border-line px-4 py-2.5 text-xs text-muted">
          {activity === undefined || !last ? (
            <Skeleton className="h-4 w-48" />
          ) : (
            <>
              <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${TONE[VERDICT[last.verdict].tone].dot}`} />
              <span className="truncate">
                <span className="font-semibold text-ink">{LAST_VERB[last.verdict]}</span> {last.what} · {relativeAgo(last.at, Date.now())}
              </span>
            </>
          )}
        </div>
      )}
    </Card>
  );
}
const LAST_VERB = { remind: "Reminded you about", pause: "Paused", block: "Blocked" } as const;

/** SOL / ETH / BTC: conditions in words, freshness, (demo) price; then the CoinGecko credit. */
function Market({ status }: { status: Status }) {
  return (
    <>
      <ul className="flex flex-col divide-y divide-line">
        {ASSETS.map((a) => {
          const raw: AssetFreshness | undefined = status.freshness?.[a];
          const f = raw ? freshnessNow(raw, Date.now()) : undefined;
          const m = MARK[f?.status ?? "unavailable"];
          const c = status.conditions?.assets[a];
          return (
            <li key={a} className="flex items-start justify-between gap-3 py-2" title={f?.reason ?? (f ? "" : "no answer from the server yet")}>
              <span className="min-w-0">
                <span className="text-body font-semibold text-ink">{a}</span>
                {status.prices?.[a] !== undefined && <span className="ml-1.5 text-body tabular-nums text-muted">${status.prices[a].toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>}
                <span className="block text-xs text-muted">{(c && assetLine(c)) || "no conditions yet"}</span>
                <span className="block text-[11px] text-faint">
                  {f?.updatedAt ? ago(f.updatedAt) : "never"} · {f?.source ?? "CoinGecko"}
                </span>
              </span>
              <Pill tone={m.tone} dot>
                {m.text}
              </Pill>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-[11px] text-faint">{COINGECKO_CREDIT}</p>
    </>
  );
}

/** Wallet chip with copy, and when we last synced. */
function Footer({ wallet, synced }: { wallet: string; synced?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center justify-between gap-2 pt-1 text-xs text-faint">
      <button
        type="button"
        title="Copy wallet address"
        onClick={() => {
          void navigator.clipboard?.writeText(wallet).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
        className="inline-flex items-center gap-1.5 rounded-full bg-sunken px-2.5 py-1 font-mono text-[11px] text-muted transition duration-150 hover:text-ink active:scale-95 motion-reduce:active:scale-100"
      >
        {short(wallet)}
        <CopyIcon done={copied} />
        <span className="sr-only" aria-live="polite">
          {copied ? "Copied" : ""}
        </span>
      </button>
      <span>{synced ?? <Skeleton className="h-3 w-20" />}</span>
    </div>
  );
}

function CopyIcon({ done }: { done: boolean }): ReactNode {
  return done ? (
    <svg viewBox="0 0 16 16" className={`size-3 ${TONE.pass.text}`} aria-hidden="true">
      <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ) : (
    <svg viewBox="0 0 16 16" className="size-3" aria-hidden="true">
      <rect x="5" y="5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M3 10.5V4a1 1 0 0 1 1-1h6.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}
