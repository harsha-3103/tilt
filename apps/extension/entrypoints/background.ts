// Background service worker. For now it serves DEMO context (lib/demo.ts); later it will
// sync from the server every 60 s. It hands context to each jup.ag tab when the tab asks,
// and pushes a fresh copy to all jup.ag tabs every minute.
import { defineBackground } from "wxt/utils/define-background";
import { browser } from "wxt/browser";
import { APP_NAME, type FactPosition } from "@tilt/core";
import { demoContext } from "../lib/demo";
import { JUP_MATCHES, type RuntimeMessage } from "../lib/messages";

const ALARM = "push-context";

// storage.session survives the worker going to sleep, and clears when the browser restarts
// or the extension is reloaded: exactly the life we want for demo data.
interface DemoState {
  startedAt: number;
  positions: FactPosition[];
}
async function loadState(): Promise<DemoState> {
  const { demo } = (await browser.storage.session.get("demo")) as { demo?: DemoState };
  if (demo) return demo;
  const fresh: DemoState = { startedAt: Date.now(), positions: [] }; // demo: no open positions at start
  await browser.storage.session.set({ demo: fresh });
  return fresh;
}

async function currentContext() {
  const s = await loadState();
  return demoContext(s.positions, s.startedAt, Date.now());
}

async function pushToAllTabs() {
  const context = await currentContext();
  const msg: RuntimeMessage = { type: "context", context };
  for (const tab of await browser.tabs.query({ url: JUP_MATCHES })) {
    if (tab.id !== undefined) browser.tabs.sendMessage(tab.id, msg).catch(() => {}); // tab without our bridge yet
  }
}

export default defineBackground(() => {
  browser.alarms.create(ALARM, { periodInMinutes: 1 });
  browser.alarms.onAlarm.addListener((a) => {
    if (a.name === ALARM) void pushToAllTabs();
  });

  browser.runtime.onMessage.addListener((raw, sender, sendResponse) => {
    const msg = raw as RuntimeMessage;
    switch (msg.type) {
      case "get-context":
        currentContext().then(sendResponse);
        return true; // keeps the channel open for the async answer
      case "positions":
        // TEMPORARY: the doorway tells us what changed after a signed trade. The server replaces this.
        loadState()
          .then((s) => browser.storage.session.set({ demo: { ...s, positions: msg.positions } }))
          .then(pushToAllTabs);
        return false;
      case "proceed":
        // Later: sent to the server so the coach can see the reasons. For now, the worker console.
        console.log(`[${APP_NAME}] proceed on ${msg.url}`, msg.ruleIds, JSON.stringify(msg.reason));
        return false;
      default:
        return false;
    }
  });
});
