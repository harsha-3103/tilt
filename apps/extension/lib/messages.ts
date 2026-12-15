// Everything that travels between the three parts of the extension, in one file:
//
//   doorway (page, MAIN world)  <-- window.postMessage -->  bridge (ISOLATED world)
//   bridge                      <-- chrome.runtime     -->  background
//
//   popup                       <-- chrome.runtime     -->  background
//   Connect page (server)       -- runtime.sendMessage(EXTENSION_ID) -->  background (external)
//
// window.postMessage is visible to jup.ag's own scripts too, so nothing secret ever goes this way:
// the session token stays in the background. The page could fake positions or a verdict report,
// but that only fools its own checks / adds a row to its own trader's log.
import { APP_NAME } from "@tilt/core/name";
import type { AssetFreshness, EngineInputs, FactId, FactPosition, MarketSnapshot, Outcome, Rule, TodaySummary } from "@tilt/core";
import type { StarterAnswers } from "@tilt/core/coach-types";
import type { VerdictReport } from "./verdict-report";
import type { Conditions } from "./conditions";

/** Where the extension runs. Kept narrow on purpose. */
export const JUP_MATCHES = ["*://jup.ag/*", "*://*.jup.ag/*"];

/** Tags so each side ignores the page's own postMessage traffic. */
const TAG = APP_NAME.toLowerCase();
export const FROM_DOORWAY = `${TAG}:doorway`;
export const FROM_BRIDGE = `${TAG}:bridge`;

/** Everything the doorway needs to judge a trade, pushed in by the background. */
export interface DoorwayContext {
  /**
   * ok          rules loaded from the server
   * signed-out  no session: no rules on this computer, nothing is checked (the doorway says so)
   * syncing     signed in, but the first sync hasn't answered yet (the doorway says so)
   */
  state: "ok" | "signed-out" | "syncing";
  accountValueUsd?: number;
  prices?: Record<string, number>;
  /** USD price per token mint (CoinGecko onchain): values collateral paid in a token with no symbol price. */
  tokenPrices?: Record<string, number>;
  today?: TodaySummary;
  market?: MarketSnapshot;
  /** Open positions. Absent = unknown. */
  positions?: FactPosition[];
  /** Server-precomputed inputs for the v3-minimal facts. Absent (older server) = those facts unknown. */
  engine?: EngineInputs;
  rules: Rule[];
  /**
   * One line from the trader's record per fact (cooldown_min → T1, ...), worked out by the background
   * once per sync from the server's findings, so the card only looks it up. Display only. Absent = none.
   */
  receipts?: Partial<Record<FactId, string>>;
  /** The trader's last Proceed reasons on this computer, newest first (lib/reason-quality.ts). */
  recentReasons?: string[];
  /** When the background built this, ms since epoch. */
  sentAt: number;
}

/** Page -> bridge. */
export type DoorwayMessage =
  | { source: typeof FROM_DOORWAY; type: "hello" }
  // Positions the doorway updated after a signed trade: used until the server catches up (lib/sync.ts).
  | { source: typeof FROM_DOORWAY; type: "positions"; positions: FactPosition[] }
  // A decision and what the trader did (released / cancelled / proceeded + reason).
  | { source: typeof FROM_DOORWAY; type: "verdict"; report: VerdictReport }
  // "An exit just went through: may I show the 'never stops an exit' note?" `day` is the trader's local date.
  | { source: typeof FROM_DOORWAY; type: "exit-note"; day: string }
  // Sent on every sign request: "is the extension still alive?" The bridge answers "stale" if not (lib/stale.ts).
  | { source: typeof FROM_DOORWAY; type: "ping" };

/** Bridge -> page. */
export type BridgeMessage =
  | { source: typeof FROM_BRIDGE; type: "context"; context: DoorwayContext }
  // The answer to "exit-note": sent only when the note hasn't been shown today.
  | { source: typeof FROM_BRIDGE; type: "exit-note-show" }
  // The extension was reloaded while this page stayed open: ask the trader to refresh.
  | { source: typeof FROM_BRIDGE; type: "stale" };

/** Bridge <-> background, and popup -> background (chrome.runtime messages). */
export type RuntimeMessage =
  | { type: "get-context" }
  | { type: "context"; context: DoorwayContext }
  | { type: "positions"; positions: FactPosition[] }
  | { type: "verdict"; report: VerdictReport }
  // popup
  | { type: "status" }
  | { type: "sign-out" }
  // popup: the coach (the background adds the token; the AI is only ever called by our server)
  | { type: "coach"; call: CoachCall }
  // popup: the Record tab (backtests, trades, replays: computed by our server from stored data, no AI)
  | { type: "record"; call: RecordCall };

/** Record calls the popup asks the background to make. */
export type RecordCall =
  | { kind: "rules" }
  | { kind: "trades" }
  | { kind: "replay"; id: string }
  | { kind: "activity" }
  // My rules: change a rule (each needs the background to sync right after, so jup.ag follows at once).
  | { kind: "rule-disable"; id: string; reason: string }
  | { kind: "rule-enable"; id: string }
  | { kind: "rule-delete"; id: string; reason: string }
  // Deletes every rule saved from the starter pack (the server logs a fixed reason for each).
  | { kind: "rule-starter-remove" };

/** GET /v1/record/activity: what Tilt did (counts from stored verdicts). */
export interface Activity {
  today: { checked: number; remind: number; pause: number; block: number };
  last: { verdict: "remind" | "pause" | "block"; what: string; at: number } | null;
  /** ruleId -> times fired in the last 30 days. */
  fired: Record<string, number>;
}

/** Coach calls the popup asks the background to make. */
export type CoachCall =
  | { kind: "history" }
  | { kind: "send"; text: string }
  | { kind: "starter"; answers: StarterAnswers }
  | { kind: "confirm"; id: string; outcome: Outcome }
  | { kind: "dismiss"; id: string }
  // the new-trader starter pack: offered only while there are no active rules; "add" sends keys + strengths only
  | { kind: "starter-pack" }
  | { kind: "starter-pack-add"; items: { key: string; outcome: Outcome }[] };

/** The background's answer to a coach call. */
export type CoachAnswer = { ok: true; data: unknown } | { ok: false; error: string };

/** What the popup shows. */
export interface Status {
  /** Signed-in wallet; absent = not signed in. */
  wallet?: string;
  /** Active rules in the last server answer. */
  activeRules?: number;
  lastSyncAt?: number;
  /** The last sync failed: why (server down, ...). */
  error?: string;
  /** Per asset (SOL, ETH, BTC): how fresh the CoinGecko data is, from the last server answer. */
  freshness?: Record<string, AssetFreshness>;
  /** Market conditions per asset (CoinGecko weather) and fear & greed, for the Status tab's one-line summary. */
  conditions?: Conditions;
}

/** Connect page -> background (chrome.runtime.onMessageExternal). */
export interface ExternalMessage {
  type: "session";
  token: string;
}
