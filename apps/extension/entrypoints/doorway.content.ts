// The doorway (MAIN world, jup.ag only, before the page's own scripts run).
// Every wallet sign request passes through here:
//   decide() in a few ms -> release (call the wallet) or reject at once with 4001 and show a card.
// It NEVER holds a request waiting for the trader: Jupiter rejects requests held ~33 s as stale.
import { defineContentScript } from "wxt/utils/define-content-script";
import { APP_NAME, type Action, type FactPosition } from "@tilt/core";
import { decide, pauseRuleIds, releases, type ActionResult, type Decision } from "../lib/decide";
import { FROM_BRIDGE, FROM_DOORWAY, JUP_MATCHES, type BridgeMessage, type DoorwayContext, type DoorwayMessage } from "../lib/messages";
import { localDay } from "../lib/exit-note";
import { cardReceipt, firedViews } from "../lib/fired";
import { unlockedText } from "../lib/labels";
import { uncheckedNote } from "../lib/unchecked";
import { rememberReason } from "../lib/reason-quality";
import { PassBook } from "../lib/pass";
import { applySigned } from "../lib/positions";
import { verdictReport, worthReporting, type Choice } from "../lib/verdict-report";
import { installWalletHooks, log } from "../lib/wallet-hooks";
import { EXIT_NOTE, REFRESH_TEXT, REFRESH_TOAST_MS, type FiredView } from "../ui/cards";
import { hideCard, showCard } from "../ui/mount";

export default defineContentScript({
  matches: JUP_MATCHES,
  runAt: "document_start",
  world: "MAIN",
  main() {
    const w = window as unknown as { __tiltDoorway?: boolean };
    if (w.__tiltDoorway) return;
    w.__tiltDoorway = true;

    let ctx: DoorwayContext | undefined; // cached; refreshed by the background every 60 s
    // The extension was reloaded under this tab (the bridge told us). Rules still work from cache; the trader is asked to refresh.
    let stale = false;
    const refreshToast = { kind: "toast", text: REFRESH_TEXT, ms: REFRESH_TOAST_MS } as const;
    const passes = new PassBook();
    const post = (msg: DoorwayMessage) => window.postMessage(msg, location.origin);

    // ---- context from the background, via the bridge ----
    window.addEventListener("message", (ev) => {
      if (ev.source !== window) return;
      const msg = ev.data as BridgeMessage | undefined;
      if (msg?.source !== FROM_BRIDGE) return;
      if (msg.type === "context") ctx = msg.context;
      // The bridge says the note hasn't been shown today (it keeps that in extension storage).
      else if (msg.type === "exit-note-show") showCard({ kind: "toast", text: EXIT_NOTE, tone: "ok" });
      else if (msg.type === "stale") {
        stale = true;
        showCard(refreshToast);
      }
    });
    // Ask at most once per page load and day; the bridge makes the real once-a-day decision.
    let askedDay = "";
    const maybeExitNote = () => {
      const day = localDay();
      if (day === askedDay) return;
      askedDay = day;
      post({ source: FROM_DOORWAY, type: "exit-note", day });
    };
    post({ source: FROM_DOORWAY, type: "hello" });

    // ---- verdict reports (the background POSTs them to /v1/verdicts) ----
    const report = (d: Decision, decidedAt: number, choice: Choice, reason?: string) => {
      if (worthReporting(d)) post({ source: FROM_DOORWAY, type: "verdict", report: verdictReport(d, choice, decidedAt, reason, uncheckedNote(d, ctx)?.skipped) });
    };
    // A Slow down card waiting for the trader. If they never answer it (a new request replaces
    // the card, or they leave the page), it's recorded as cancelled: the trade didn't happen.
    let pendingPause: { d: Decision; at: number } | undefined;
    const settlePause = (choice: Choice, reason?: string) => {
      if (pendingPause) report(pendingPause.d, pendingPause.at, choice, reason);
      pendingPause = undefined;
    };
    window.addEventListener("pagehide", () => settlePause("cancelled"));

    // ---- the decision, on every sign request ----
    installWalletHooks(async (via, txs, run) => {
      const t0 = performance.now();
      const now = Date.now();
      post({ source: FROM_DOORWAY, type: "ping" }); // not awaited: the bridge answers "stale" if the extension is gone
      const d = decide(txs as Parameters<typeof decide>[0], ctx, passes, now);
      const ms = performance.now() - t0;
      log(`${via}: ${d.kind} in ${ms.toFixed(1)} ms`, summary(d), d.error ?? "");
      // Why the transaction was allowed through or capped (risk-reducing, mixed, unknown, undecodable).
      for (const t of d.txs) if (t.class !== "adds" && t.class !== "no_perps") log(`tx ${t.class}: ${t.reason}`);
      for (const r of d.results) for (const why of r.passRefused ?? []) log(`pass refused: ${why}`);
      settlePause("cancelled"); // a new request while a Paused card was open: that one was dropped

      if (!releases(d.kind)) {
        if (d.kind === "block") report(d, now, "cancelled"); // a block has no way through
        else pendingPause = { d, at: now };
        showVerdictCard(d);
        throw rejection();
      }
      // "released" = handed to the wallet. The trader may still reject it in Phantom.
      report(d, now, "released");
      // Never silent: a trade let through without every rule checked says so (lib/unchecked.ts).
      const unchecked = uncheckedNote(d, ctx);
      if (unchecked) log(`not fully checked: ${unchecked.text}`, unchecked.skipped);
      if (d.kind === "remind") {
        const items = fired(d.results, "remind");
        showCard({ kind: "remind", items, receipt: receipt(items), note: unchecked?.text });
      }
      else if (unchecked) showCard({ kind: "toast", text: unchecked.text });
      // Never silent: a stale tab says so again on the next trade, so the trader can't miss it.
      else if (stale) showCard(refreshToast);
      // An exit or a tighter stop: a small friendly note, never a card, and only once a day.
      else if (d.kind === "pass" && d.txs.length > 0 && d.txs.every((t) => t.class === "reduces_only")) maybeExitNote();

      const result = await run(); // throws if the trader rejects in the wallet: then nothing changed
      trackPositions(d.results.map((r) => r.action));
      return result;
    });

    function showVerdictCard(d: Decision) {
      if (d.kind === "block") {
        const items = fired(d.results, "block");
        showCard({ kind: "block", items, receipt: receipt(items) });
        return;
      }
      // Pause: Proceed grants one pass per paused action, then the trader clicks Jupiter again.
      // The card shows only rules not acknowledged yet; the new pass waives ALL of this
      // action's pause rules (the earlier ones were already acknowledged on the previous card).
      const paused = d.results.filter((r) => r.verdict.verdict === "pause" && !r.passed);
      const items = fired(d.results, "pause");
      showCard({
        kind: "pause",
        items,
        receipt: receipt(items),
        recentReasons: ctx?.recentReasons ?? [],
        onProceed: (reason) => {
          // Remember it here too, so a second Paused card before the background's push already knows it.
          if (ctx) ctx = { ...ctx, recentReasons: rememberReason(ctx.recentReasons ?? [], reason) };
          passes.grant(
            paused.map((r) => ({ action: r.action, ruleIds: pauseRuleIds(r.verdict) })),
            Date.now(),
          );
          settlePause("proceeded", reason);
          hideCard();
          showCard({ kind: "toast", text: unlockedText(paused.map((r) => r.action)), tone: "ok" });
        },
        onCancel: () => settlePause("cancelled"),
      });
    }

    /** The rules behind this card, with their sentence and the trader's own words. */
    function fired(results: ActionResult[], outcome: "remind" | "pause" | "block"): FiredView[] {
      return firedViews(results, outcome, ctx?.rules ?? []);
    }

    /** One line from the trader's record, from receipts the background already cached. Display only. */
    function receipt(items: FiredView[]): string | undefined {
      return cardReceipt(items, ctx?.rules ?? [], ctx?.receipts);
    }

    // Keep cached positions in step with a signed trade right away, so a quick follow-up (set a
    // stop, then move it) is judged against the new position. The background uses these until the
    // server's next refresh has caught up with the chain, then the server's positions win.
    function trackPositions(actions: Action[]) {
      if (!ctx || actions.length === 0) return;
      const positions: FactPosition[] = applySigned(ctx.positions ?? [], actions, ctx.prices);
      ctx = { ...ctx, positions };
      post({ source: FROM_DOORWAY, type: "positions", positions });
      log("positions now", positions);
    }

    log(`doorway loaded on ${location.hostname}`);
  },
});

/** Same shape wallets use when the user clicks Reject, so jup.ag handles it as a normal cancel. */
function rejection(): Error {
  const e = new Error("User rejected the request.") as Error & { code: number };
  e.code = 4001;
  return e;
}

function summary(d: Decision) {
  return d.results.map((r) => ({
    type: r.action.type,
    asset: r.action.asset,
    side: r.action.side,
    sizeUsd: r.action.sizeUsd,
    leverage: r.action.leverage,
    stop: r.action.stopPrice,
    verdict: r.passed ? "pass (one-time pass)" : r.verdict.verdict,
    skipped: r.verdict.skipped.map((s) => s.reason),
  }));
}
