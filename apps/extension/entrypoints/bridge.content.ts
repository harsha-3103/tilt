// Bridge (ISOLATED world). The doorway lives in the page and can't reach chrome.runtime;
// the background can't reach the page. The bridge just relays between them.
import { defineContentScript } from "wxt/utils/define-content-script";
import { browser } from "wxt/browser";
import { EXIT_NOTE_KEY, exitNoteDue } from "../lib/exit-note";
import {
  FROM_BRIDGE,
  FROM_DOORWAY,
  JUP_MATCHES,
  type BridgeMessage,
  type DoorwayContext,
  type DoorwayMessage,
  type RuntimeMessage,
} from "../lib/messages";

export default defineContentScript({
  matches: JUP_MATCHES,
  runAt: "document_start",
  main() {
    const toPage = (context: DoorwayContext | undefined) => {
      if (!context) return;
      const msg: BridgeMessage = { source: FROM_BRIDGE, type: "context", context };
      window.postMessage(msg, location.origin);
    };
    const fetchContext = () =>
      browser.runtime
        .sendMessage({ type: "get-context" } satisfies RuntimeMessage)
        .then((c) => toPage(c as DoorwayContext))
        .catch(() => {}); // background restarting: the next push or hello will retry

    // Whichever script loads first, the doorway gets context: we send it now, and again on its hello.
    void fetchContext();

    window.addEventListener("message", (ev) => {
      if (ev.source !== window) return; // only messages from this same page
      const msg = ev.data as DoorwayMessage | undefined;
      if (msg?.source !== FROM_DOORWAY) return;
      switch (msg.type) {
        case "hello":
          void fetchContext();
          break;
        case "positions":
          void browser.runtime.sendMessage({ type: "positions", positions: msg.positions } satisfies RuntimeMessage);
          break;
        case "verdict":
          // The background adds the session token and POSTs it; the page never sees the token.
          void browser.runtime.sendMessage({ type: "verdict", report: msg.report } satisfies RuntimeMessage);
          break;
        case "exit-note":
          // Remember the day BEFORE answering, so two quick closes can't both get the note.
          void browser.storage.local.get(EXIT_NOTE_KEY).then(async (s) => {
            if (typeof msg.day !== "string" || !exitNoteDue(s[EXIT_NOTE_KEY], msg.day)) return;
            await browser.storage.local.set({ [EXIT_NOTE_KEY]: msg.day });
            window.postMessage({ source: FROM_BRIDGE, type: "exit-note-show" } satisfies BridgeMessage, location.origin);
          }).catch(() => {}); // storage unavailable: skip the note, it's only a courtesy
          break;
      }
    });

    // The background's 60 s push.
    browser.runtime.onMessage.addListener((raw) => {
      const msg = raw as RuntimeMessage;
      if (msg.type === "context") toPage(msg.context);
    });
  },
});
