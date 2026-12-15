// The toolbar popup: connect / who's signed in / how many rules are active / market-data freshness /
// the facts it checks (by category) / Demo mode / sign out.
// It holds no state of its own: everything comes from the background ("status").
import { useEffect, useState } from "react";
import { browser } from "wxt/browser";
import { APP_NAME } from "@tilt/core/name";
import { CONNECT_PATH, SERVER_URL } from "@tilt/core/config";
// Subpaths, not "@tilt/core": the index would pull the whole engine into the popup (~590 kB).
import { factsByCategory } from "@tilt/core/catalog";
import { freshnessNow, type AssetFreshness } from "@tilt/core/freshness";
import type { RuntimeMessage, Status } from "../../lib/messages";
import { COINGECKO_CREDIT } from "../../ui/cards";
import { Coach } from "./Coach";
import { Record } from "./Record";
import { POPUP_POLL_MS } from "../../lib/config";

/** The Status tab in Demo mode, in place of "Active rules" and "Synced". */
export const DEMO_STATUS = "Demo mode: using made-up data, not synced";

const ask = (msg: RuntimeMessage) => browser.runtime.sendMessage(msg) as Promise<Status>;
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

function ago(t: number) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

const ASSETS = ["SOL", "ETH", "BTC"];
const MARK = { usable: { icon: "✓", text: "usable", cls: "text-emerald-600 dark:text-emerald-400" }, stale: { icon: "⚠", text: "stale", cls: "text-amber-600 dark:text-amber-400" }, unavailable: { icon: "✗", text: "unavailable", cls: "text-red-600 dark:text-red-400" } } as const;
/** The facts the coach offers (older overlapping ones left out), grouped by category. */
const FACT_GROUPS = factsByCategory((f) => !f.legacy);

export function Popup() {
  const [status, setStatus] = useState<Status>();
  const [tab, setTab] = useState<Tab>("status");

  useEffect(() => {
    void ask({ type: "status" }).then(setStatus);
    // The first sync after connecting takes a few seconds: keep the numbers current while open.
    const t = setInterval(() => void ask({ type: "status" }).then(setStatus), POPUP_POLL_MS);
    return () => clearInterval(t);
  }, []);

  if (!status) return <Shell />;

  // The coach needs a session (its history and rules are the trader's own).
  if (status.wallet && tab !== "status")
    return (
      <Shell wide>
        <Tabs tab={tab} setTab={setTab} />
        {tab === "coach" ? <Coach /> : <Record />}
      </Shell>
    );

  return (
    <Shell>
      {status.wallet && <Tabs tab={tab} setTab={setTab} />}
      {status.wallet ? (
        <>
          <Row label="Wallet" value={short(status.wallet)} />
          {status.demo ? (
            // Demo mode doesn't sync (made-up account and rules): say so instead of an endless "…".
            <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">{DEMO_STATUS}</p>
          ) : (
            <>
              <Row label="Active rules" value={status.activeRules === undefined ? "…" : String(status.activeRules)} />
              <Row label="Synced" value={status.lastSyncAt ? ago(status.lastSyncAt) : "…"} />
              {status.error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">Last sync failed: {status.error}</p>}
            </>
          )}
          <Freshness freshness={status.freshness} prices={status.prices} />
          <Facts />
          <button
            onClick={() => void ask({ type: "sign-out" }).then(setStatus)}
            className="mt-3 w-full rounded-lg border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
          >
            Sign out
          </button>
        </>
      ) : (
        <button
          onClick={() => void browser.tabs.create({ url: `${SERVER_URL}${CONNECT_PATH}/` })}
          className="w-full rounded-lg bg-zinc-900 px-3 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
        >
          Connect wallet
        </button>
      )}

      <button
        onClick={() => void browser.tabs.create({ url: browser.runtime.getURL("/demo.html") })}
        className="mt-3 w-full rounded-lg bg-amber-300 px-3 py-2 text-sm font-medium text-zinc-900 hover:bg-amber-200"
      >
        Try the demo
      </button>

      <label className="mt-4 flex items-center justify-between border-t border-zinc-200 pt-3 text-sm dark:border-zinc-800">
        <span>
          Demo mode
          <span className="block text-xs text-zinc-500">Made-up account and rules, nothing sent to the server.</span>
        </span>
        <input
          type="checkbox"
          checked={status.demo}
          onChange={(e) => void ask({ type: "set-demo", demo: e.target.checked }).then(setStatus)}
          className="size-4 accent-amber-500"
        />
      </label>
    </Shell>
  );
}

type Tab = "status" | "coach" | "record";

function Tabs({ tab, setTab }: { tab: Tab; setTab: (t: Tab) => void }) {
  const cls = (on: boolean) => `flex-1 rounded-md px-2 py-1 text-xs font-medium ${on ? "bg-white shadow-sm dark:bg-zinc-700" : "text-zinc-500"}`;
  return (
    <div className="mb-3 flex gap-1 rounded-lg bg-zinc-100 p-1 dark:bg-zinc-800">
      <button className={cls(tab === "status")} onClick={() => setTab("status")}>
        Status
      </button>
      <button className={cls(tab === "coach")} onClick={() => setTab("coach")}>
        Coach
      </button>
      <button className={cls(tab === "record")} onClick={() => setTab("record")}>
        Record
      </button>
    </div>
  );
}

function Shell({ children, wide }: { children?: React.ReactNode; wide?: boolean }) {
  return (
    <div className={`${wide ? "w-96" : "w-72"} bg-white p-4 font-sans text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100`}>
      <p className="mb-3 text-sm font-semibold">{APP_NAME}</p>
      {children}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between py-0.5 text-sm">
      <span className="text-zinc-500">{label}</span>
      <span className="font-medium tabular-nums">{value}</span>
    </div>
  );
}

/** Per asset: last updated, source, and usable ✓ / stale ⚠ / unavailable ✗ (the server's staleness limits). */
/** Demo mode passes `prices` (public /v1/weather): each row then shows the asset's latest price too. */
function Freshness({ freshness, prices }: { freshness?: Record<string, AssetFreshness>; prices?: Record<string, number> }) {
  return (
    <div className="mt-3 border-t border-zinc-200 pt-2 dark:border-zinc-800">
      <p className="mb-1 text-xs font-semibold text-zinc-500">Market data</p>
      {ASSETS.map((a) => {
        const f = freshness?.[a] ? freshnessNow(freshness[a], Date.now()) : undefined;
        const m = MARK[f?.status ?? "unavailable"];
        return (
          <div key={a} className="py-0.5 text-sm" title={f?.reason ?? (f ? "" : "no answer from the server yet")}>
            {prices?.[a] !== undefined ? (
              // Demo mode: the price (the latest stored hour's close) up front, its age underneath.
              <>
                <div className="flex items-baseline justify-between gap-2">
                  <span>
                    <span className="font-medium">{a}</span>
                    <span className="ml-1.5 tabular-nums">${prices[a].toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
                  </span>
                  <span className={`text-xs font-medium ${m.cls}`}>
                    {m.icon} {m.text}
                  </span>
                </div>
                <p className="text-xs text-zinc-500">
                  hourly close · {f?.updatedAt ? ago(f.updatedAt) : "never"} · {f?.source ?? "CoinGecko"}
                </p>
              </>
            ) : (
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-medium">{a}</span>
                <span className="text-xs text-zinc-500">
                  {f?.updatedAt ? ago(f.updatedAt) : "never"} · {f?.source ?? "CoinGecko"}
                </span>
                <span className={`text-xs font-medium ${m.cls}`}>
                  {m.icon} {m.text}
                </span>
              </div>
            )}
            {f?.reason && f.status !== "usable" && <p className="text-xs text-zinc-500">{f.reason}</p>}
          </div>
        );
      })}
      <p className="mt-1 text-[11px] text-zinc-400">{COINGECKO_CREDIT}</p>
    </div>
  );
}

/** What the checks can look at, grouped by category. */
function Facts() {
  return (
    <details className="mt-3 border-t border-zinc-200 pt-2 text-sm dark:border-zinc-800">
      <summary className="cursor-pointer text-xs font-semibold text-zinc-500">What it checks</summary>
      {FACT_GROUPS.map((g) => (
        <div key={g.category} className="mt-1.5">
          <p className="text-xs font-medium">{g.category}</p>
          <p className="text-xs text-zinc-500">{g.facts.map((f) => f.label).join(" · ")}</p>
        </div>
      ))}
    </details>
  );
}
