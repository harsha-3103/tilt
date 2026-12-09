// The toolbar popup: connect / who's signed in / how many rules are active / Demo mode / sign out.
// It holds no state of its own: everything comes from the background ("status").
import { useEffect, useState } from "react";
import { browser } from "wxt/browser";
import { APP_NAME } from "@tilt/core/name";
import { CONNECT_PATH, SERVER_URL } from "@tilt/core/config";
import type { RuntimeMessage, Status } from "../../lib/messages";

const ask = (msg: RuntimeMessage) => browser.runtime.sendMessage(msg) as Promise<Status>;
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

function ago(t: number) {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
}

export function Popup() {
  const [status, setStatus] = useState<Status>();

  useEffect(() => {
    void ask({ type: "status" }).then(setStatus);
    // The first sync after connecting takes a few seconds: keep the numbers current while open.
    const t = setInterval(() => void ask({ type: "status" }).then(setStatus), 2000);
    return () => clearInterval(t);
  }, []);

  if (!status) return <Shell />;

  return (
    <Shell>
      {status.wallet ? (
        <>
          <Row label="Wallet" value={short(status.wallet)} />
          <Row label="Active rules" value={status.activeRules === undefined ? "…" : String(status.activeRules)} />
          <Row label="Synced" value={status.lastSyncAt ? ago(status.lastSyncAt) : "…"} />
          {status.error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">Last sync failed: {status.error}</p>}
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

function Shell({ children }: { children?: React.ReactNode }) {
  return (
    <div className="w-72 bg-white p-4 font-sans text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100">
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
