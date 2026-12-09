// Everything that travels between the three parts of the extension, in one file:
//
//   doorway (page, MAIN world)  <-- window.postMessage -->  bridge (ISOLATED world)
//   bridge                      <-- chrome.runtime     -->  background
//
// window.postMessage is visible to jup.ag's own scripts too, so nothing sent this way is secret,
// and anything the page could fake (positions, proceed reasons) is only demo data for now.
import { APP_NAME } from "@tilt/core/name";
import type { FactPosition, MarketSnapshot, Rule, TodaySummary } from "@tilt/core";

/** Where the extension runs. Kept narrow on purpose. */
export const JUP_MATCHES = ["*://jup.ag/*", "*://*.jup.ag/*"];

/** Tags so each side ignores the page's own postMessage traffic. */
const TAG = APP_NAME.toLowerCase();
export const FROM_DOORWAY = `${TAG}:doorway`;
export const FROM_BRIDGE = `${TAG}:bridge`;

/** Everything the doorway needs to judge a trade, pushed in by the background. */
export interface DoorwayContext {
  /** True while the background serves made-up demo numbers instead of server data. */
  demo: boolean;
  accountValueUsd?: number;
  prices?: Record<string, number>;
  today?: TodaySummary;
  market?: MarketSnapshot;
  /** Open positions. Absent = unknown. */
  positions?: FactPosition[];
  rules: Rule[];
  /** When the background built this, ms since epoch. */
  sentAt: number;
}

/** Page -> bridge. */
export type DoorwayMessage =
  | { source: typeof FROM_DOORWAY; type: "hello" }
  // TEMPORARY (until the server watches the chain): positions the doorway updated after a signed trade.
  | { source: typeof FROM_DOORWAY; type: "positions"; positions: FactPosition[] }
  | { source: typeof FROM_DOORWAY; type: "proceed"; ruleIds: string[]; reason: string };

/** Bridge -> page. */
export interface BridgeMessage {
  source: typeof FROM_BRIDGE;
  type: "context";
  context: DoorwayContext;
}

/** Bridge <-> background (chrome.runtime messages). */
export type RuntimeMessage =
  | { type: "get-context" }
  | { type: "context"; context: DoorwayContext }
  | { type: "positions"; positions: FactPosition[] }
  | { type: "proceed"; ruleIds: string[]; reason: string; url: string };
