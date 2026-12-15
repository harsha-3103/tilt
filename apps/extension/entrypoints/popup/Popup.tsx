// The extension's app: the toolbar popup AND Chrome's side panel (same component, `place` differs).
// Header (logo; side panel, "⋯" menu with Demo mode, Sign out), then Status | Coach | Record.
// It holds no state of its own: everything comes from the background ("status").
// Light or dark follows the system. While waiting it shows grey skeleton bars, never "…".
import { useEffect, useState } from "react";
import { browser } from "wxt/browser";
import { CONNECT_PATH, SERVER_URL } from "@tilt/core/config";
import type { RuntimeMessage, Status } from "../../lib/messages";
import { Shell as Frame, type Place } from "../../ui/app/Shell";
import { Button, Skeleton, Tabs, type MenuItem } from "../../ui/kit";
import { Coach } from "./Coach";
import { OPEN_TRADE_KEY, Record } from "./Record";
import { StatusTab } from "./StatusTab";
import { POPUP_POLL_MS } from "../../lib/config";

export { DEMO_STATUS, SYNC_FAILED } from "./StatusTab";

const ask = (msg: RuntimeMessage) => browser.runtime.sendMessage(msg) as Promise<Status>;
const openDemo = () => void browser.tabs.create({ url: browser.runtime.getURL("/demo.html") });

type Tab = "status" | "coach" | "record";
const TABS: { id: Tab; label: string }[] = [
  { id: "status", label: "Status" },
  { id: "coach", label: "Coach" },
  { id: "record", label: "Record" },
];

export function Popup({ place = "popup" }: { place?: Place }) {
  const [status, setStatus] = useState<Status>();
  const [tab, setTab] = useState<Tab>("status");
  /** "Customise with the coach": open the Coach tab on the starter-plan questions. */
  const [customise, setCustomise] = useState(false);
  const refresh = () => void ask({ type: "status" }).then(setStatus);
  /** Side panel only: a trade the popup's "Watch replay" handed over (Record tab opens and plays it). */
  const [openTrade, setOpenTrade] = useState<string>();
  useEffect(() => {
    const session = browser.storage?.session;
    if (place !== "sidepanel" || !session) return;
    const take = (v: unknown) => {
      const id = (v as { id?: string } | undefined)?.id;
      if (!id) return;
      setOpenTrade(id);
      setTab("record");
      void session.remove(OPEN_TRADE_KEY);
    };
    void session.get(OPEN_TRADE_KEY).then((r) => take(r[OPEN_TRADE_KEY]));
    // Already open: the popup's handover arrives as a storage change.
    const onChange = (c: Record<string, { newValue?: unknown }>, area: string) => area === "session" && OPEN_TRADE_KEY in c && take(c[OPEN_TRADE_KEY]!.newValue);
    browser.storage.onChanged.addListener(onChange);
    return () => browser.storage.onChanged.removeListener(onChange);
  }, [place]);

  useEffect(() => {
    refresh();
    // The first sync after connecting takes a few seconds: keep the numbers current while open.
    const t = setInterval(refresh, POPUP_POLL_MS);
    return () => clearInterval(t);
  }, []);

  // The "⋯" menu: Demo mode lives here, and the demo page.
  const menu: MenuItem[] = status
    ? [
        {
          kind: "switch",
          label: "Demo mode",
          hint: "Made-up account and rules; nothing about you is sent.",
          checked: status.demo,
          onChange: (demo) => void ask({ type: "set-demo", demo }).then(setStatus),
        },
        { kind: "action", label: "Open the demo page", hint: "Try every scenario, no wallet needed.", onSelect: openDemo },
      ]
    : [];

  if (!status)
    return (
      <Frame place={place}>
        <div aria-busy="true" aria-label="Loading" className="flex flex-col gap-3">
          <Skeleton className="h-9" />
          <Skeleton className="h-20" />
          <Skeleton className="h-24" />
          <Skeleton className="h-14" />
        </div>
      </Frame>
    );

  if (!status.wallet)
    return (
      <Frame place={place} menu={menu}>
        <div className="flex flex-col items-start gap-1 py-2">
          <p className="text-xl font-semibold tracking-tight">Catch the risky trade before your wallet signs.</p>
          <p className="text-body text-muted">Connect once: sign a free message, no transaction. Then trade on jup.ag as usual.</p>
        </div>
        <div className="mt-4 flex flex-col gap-2">
          <Button kind="primary" block onClick={() => void browser.tabs.create({ url: `${SERVER_URL}${CONNECT_PATH}/` })}>
            Connect wallet
          </Button>
          <Button kind="secondary" block onClick={openDemo}>
            Try the demo
          </Button>
        </div>
      </Frame>
    );

  return (
    <Frame place={place} menu={menu} onSignOut={() => void ask({ type: "sign-out" }).then(setStatus)}>
      <Tabs items={TABS} value={tab} onChange={setTab} label="Sections" className="mb-4" />
      <div key={tab} className="tilt-enter">
        {tab === "coach" ? (
          <Coach openStarter={customise} />
        ) : tab === "record" ? (
          <Record onAskCoach={() => setTab("coach")} openTrade={openTrade} />
        ) : (
          <StatusTab
            status={status}
            onOpenCoach={() => setTab("coach")}
            onCustomise={() => {
              setCustomise(true);
              setTab("coach");
            }}
            onSaved={refresh}
          />
        )}
      </div>
    </Frame>
  );
}
