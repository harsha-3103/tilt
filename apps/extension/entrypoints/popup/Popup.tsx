// The extension's app: the toolbar popup AND Chrome's side panel (same component, `place` differs).
// Header (logo; side panel, "⋯" menu with Demo mode, Sign out), then Status | Coach | Record.
// It holds no state of its own: everything comes from the background ("status").
// Light or dark follows the system. While waiting it shows grey skeleton bars, never "…".
import { useEffect, useState } from "react";
import { browser } from "wxt/browser";
import { CONNECT_PATH, SERVER_URL } from "@tilt/core/config";
// Subpaths, not "@tilt/core": the index would pull the whole engine into the popup (~590 kB).
import { factsByCategory } from "@tilt/core/catalog";
import { freshnessNow, type AssetFreshness } from "@tilt/core/freshness";
import type { RuntimeMessage, Status } from "../../lib/messages";
import { COINGECKO_CREDIT } from "../../ui/cards";
import { Shell as Frame, type Place } from "../../ui/app/Shell";
import { addStarterPack, Coach, loadStarterPack } from "./Coach";
import { StarterPack } from "../../ui/coach/StarterPack";
import { TONES } from "../../ui/coach/CoachChat";
import type { CoachCard } from "@tilt/core/coach-types";
import { NO_RULES, Record } from "./Record";
import { Skeleton } from "../../ui/Skeleton";
import { buttonClass, Tabs as KitTabs, type MenuItem } from "../../ui/kit";
import { POPUP_POLL_MS } from "../../lib/config";

/** The Status tab in Demo mode, in place of "Active rules" and "Synced". */
export const DEMO_STATUS = "Demo mode: using made-up data, not synced";
/** A sync failed. Calm: the rules already on this computer keep working. */
export const SYNC_FAILED = "Couldn't sync just now. Your saved rules still protect you; it tries again every minute.";

const ask = (msg: RuntimeMessage) => browser.runtime.sendMessage(msg) as Promise<Status>;
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

function ago(t: number) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

const ASSETS = ["SOL", "ETH", "BTC"];
const MARK = {
  usable: { icon: "✓", text: "usable", cls: "text-emerald-700 dark:text-emerald-400" },
  stale: { icon: "!", text: "stale", cls: "text-amber-700 dark:text-amber-400" },
  unavailable: { icon: "✕", text: "unavailable", cls: "text-red-600 dark:text-red-400" },
} as const;
/** The facts the coach offers (older overlapping ones left out), grouped by category. */
const FACT_GROUPS = factsByCategory((f) => !f.legacy);

/** Shared button looks, so every button in the popup is one of three kinds. */
export const BTN = {
  primary: buttonClass("primary", "md", "w-full"),
  secondary: buttonClass("secondary", "md", "w-full"),
  quiet: buttonClass("quiet", "sm"),
};

export function Popup({ place = "popup" }: { place?: Place }) {
  const [status, setStatus] = useState<Status>();
  const [tab, setTab] = useState<Tab>("status");
  /** "Customise with the coach": open the Coach tab on the starter-plan questions. */
  const [customise, setCustomise] = useState(false);

  useEffect(() => {
    void ask({ type: "status" }).then(setStatus);
    // The first sync after connecting takes a few seconds: keep the numbers current while open.
    const t = setInterval(() => void ask({ type: "status" }).then(setStatus), POPUP_POLL_MS);
    return () => clearInterval(t);
  }, []);

  // The "⋯" menu: Demo mode lives here, and the demo page.
  const menu: MenuItem[] = [
    {
      kind: "switch",
      label: "Demo mode",
      hint: "Made-up account and rules; nothing about you is sent.",
      checked: status?.demo ?? false,
      onChange: (demo) => void ask({ type: "set-demo", demo }).then(setStatus),
    },
    { kind: "action", label: "Open the demo page", hint: "Try every scenario, no wallet needed.", onSelect: openDemo },
  ];
  // Not a component of its own: a new component type each render would remount the tabs (and lose the chat).
  const signOut = () => void ask({ type: "sign-out" }).then(setStatus);

  if (!status)
    return (
      <Frame place={place} menu={status ? menu : []}>
        <div aria-busy="true" aria-label="Loading" className="flex flex-col gap-3">
          <Skeleton className="h-8" />
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-20" />
        </div>
      </Frame>
    );

  if (!status.wallet)
    return (
      <Frame place={place} menu={status ? menu : []}>
        <p className="text-sm font-medium">Catch the risky trade before your wallet signs.</p>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">Connect once: sign a free message, no transaction. Then trade on jup.ag as usual.</p>
        <button onClick={() => void browser.tabs.create({ url: `${SERVER_URL}${CONNECT_PATH}/` })} className={`mt-4 ${BTN.primary}`}>
          Connect wallet
        </button>
        <button onClick={openDemo} className={`mt-2 ${BTN.secondary}`}>
          Try the demo
        </button>
      </Frame>
    );

  return (
    <Frame place={place} menu={menu} onSignOut={signOut}>
      <Tabs tab={tab} setTab={setTab} />
      <div key={tab} className="tilt-enter">
      {tab === "coach" ? (
        <Coach openStarter={customise} />
      ) : tab === "record" ? (
        <Record onAskCoach={() => setTab("coach")} />
      ) : (
        <div role="tabpanel" aria-label="Status">
          <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
            <Row label="Wallet" value={short(status.wallet)} />
            {status.demo ? (
              // Demo mode doesn't sync (made-up account and rules): say so instead of empty rows.
              <p className="mt-1.5 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-400/10 dark:text-amber-300">{DEMO_STATUS}</p>
            ) : (
              <>
                <Row label="Active rules" value={status.activeRules === undefined ? undefined : String(status.activeRules)} />
                <Row label="Synced" value={status.lastSyncAt ? ago(status.lastSyncAt) : undefined} />
                {status.error && (
                  // The technical reason is in the tooltip; the words stay plain.
                  <p role="alert" title={status.error} className="mt-2 rounded-md bg-red-50 px-2 py-1.5 text-xs text-red-700 dark:bg-red-500/10 dark:text-red-300">
                    {SYNC_FAILED}
                  </p>
                )}
                {status.activeRules === 0 && (
                  <StarterPanel
                    onCustomise={() => {
                      setCustomise(true);
                      setTab("coach");
                    }}
                    onSaved={() => void ask({ type: "status" }).then(setStatus)}
                  />
                )}
                {status.activeRules === 0 && (
                  <div className="mt-2 flex items-center justify-between gap-2 rounded-md bg-zinc-50 px-2 py-1.5 text-xs text-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-300">
                    <span>{NO_RULES}</span>
                    <button onClick={() => setTab("coach")} className="shrink-0 font-medium text-accent-600 hover:underline dark:text-accent-400">
                      Open coach
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
          <Freshness freshness={status.freshness} prices={status.prices} />
          <Facts />
        </div>
      )}
      </div>
    </Frame>
  );
}

/** The starter pack on the Status tab (0 active rules). Loads once; failing to load just shows nothing. */
function StarterPanel({ onCustomise, onSaved }: { onCustomise: () => void; onSaved: () => void }) {
  const [cards, setCards] = useState<CoachCard[]>([]);
  useEffect(() => {
    loadStarterPack()
      .then(setCards)
      .catch(() => setCards([]));
  }, []);
  if (!cards.length) return null;
  return (
    <div className="mt-3">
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
    </div>
  );
}

type Tab = "status" | "coach" | "record";
const TABS: { id: Tab; label: string }[] = [
  { id: "status", label: "Status" },
  { id: "coach", label: "Coach" },
  { id: "record", label: "Record" },
];

function Tabs({ tab, setTab }: { tab: Tab; setTab: (t: Tab) => void }) {
  return <KitTabs items={TABS} value={tab} onChange={setTab} label="Sections" className="mb-4" />;
}

const openDemo = () => void browser.tabs.create({ url: browser.runtime.getURL("/demo.html") });

/** `value` undefined = not known yet: a skeleton bar instead of "…". */
function Row({ label, value }: { label: string; value?: string }) {
  return (
    <div className="flex items-center justify-between py-0.5 text-sm">
      <span className="text-zinc-500 dark:text-zinc-400">{label}</span>
      {value === undefined ? <Skeleton className="h-4 w-14" /> : <span className="font-medium tabular-nums">{value}</span>}
    </div>
  );
}

/** Per asset: last updated, source, and usable ✓ / stale ! / unavailable ✕ (the server's staleness limits). */
/** Demo mode passes `prices` (public /v1/weather): each row then shows the asset's latest price too. */
function Freshness({ freshness, prices }: { freshness?: Record<string, AssetFreshness>; prices?: Record<string, number> }) {
  return (
    <section aria-label="Market data" className="mt-4">
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">Market data</p>
      <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {ASSETS.map((a) => {
          const f = freshness?.[a] ? freshnessNow(freshness[a], Date.now()) : undefined;
          const m = MARK[f?.status ?? "unavailable"];
          return (
            <li key={a} className="py-1.5 text-sm" title={f?.reason ?? (f ? "" : "no answer from the server yet")}>
              <div className="flex items-baseline justify-between gap-2">
                <span>
                  <span className="font-medium">{a}</span>
                  {prices?.[a] !== undefined && <span className="ml-1.5 tabular-nums">${prices[a].toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>}
                </span>
                <span className={`text-xs font-medium ${m.cls}`}>
                  <span aria-hidden="true">{m.icon}</span> {m.text}
                </span>
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                {prices?.[a] !== undefined ? "hourly close · " : ""}
                {f?.updatedAt ? ago(f.updatedAt) : "never"} · {f?.source ?? "CoinGecko"}
              </p>
              {f?.reason && f.status !== "usable" && <p className="text-xs text-zinc-500 dark:text-zinc-400">{f.reason}</p>}
            </li>
          );
        })}
      </ul>
      <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">{COINGECKO_CREDIT}</p>
    </section>
  );
}

/** What the checks can look at, grouped by category. */
function Facts() {
  return (
    <details className="mt-3 border-t border-zinc-200 pt-2 text-sm dark:border-zinc-800">
      <summary className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-300">What it checks</summary>
      {FACT_GROUPS.map((g) => (
        <div key={g.category} className="mt-1.5">
          <p className="text-xs font-medium">{g.category}</p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">{g.facts.map((f) => f.label).join(" · ")}</p>
        </div>
      ))}
    </details>
  );
}
