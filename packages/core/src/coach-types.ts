// What the coach sends to a chat window (extension popup, demo page). Types only: the coach itself
// runs on the server (apps/server/src/coach), so the AI key and SDK never reach a client bundle.
import type { Outcome, Rule } from "./rules/schema";
import type { Backtest } from "./rules/backtest";
import type { ReplayChart } from "./engine/trade-replay";
import { STARTER_LIMITS } from "./limits";
import { APP_NAME } from "./name";
import type { FindingBadge } from "./engine/findings";

export type { Outcome };

/** A rule as a client sends it: no server-owned id or timestamps. */
export type RuleDraft = Omit<Rule, "id" | "createdAt" | "updatedAt">;

/**
 * One rule the coach proposed, already checked by code: valid against the catalog, capped by the
 * strength policy, and (for a change) proven tighter. Nothing is saved until the trader taps Confirm.
 */
export interface CoachCard {
  id: string;
  /**
   * new      a rule to add
   * tighten  replace an active rule with a stricter one (old -> new on one card)
   * delete   delete an active rule (`replacesRuleId`); Confirm deletes it, logged with the trader's words
   * strength make an active rule STRONGER in place (remind -> pause -> block), same conditions. `options` is just the new level.
   */
  kind: "new" | "tighten" | "delete" | "strength";
  /** For "tighten" and "delete": the rule this replaces or deletes, and its sentence today. */
  replacesRuleId?: string;
  oldReadback?: string;
  /** For "strength": the rule's level today (the card shows "Remind → Block"). */
  from?: Outcome;
  rule: RuleDraft;
  /** Outcomes the trader may pick, weakest first. Never more than `ceiling`. */
  options: Outcome[];
  /**
   * What's selected when the card appears. Set from the trader's own words when they are clear
   * ("never let me" -> block, "slow me down" -> pause, "remind me" -> remind), still capped by the
   * policy; otherwise the weakest option. The trader can change it before Confirm.
   */
  selected: Outcome;
  /** Several delete cards for one request ("which one?"): this card's number, from 1. */
  number?: number;
  /** For "new": active rules that test the same thing on the same actions (the coach offers to replace them). */
  overlaps?: { ruleId: string; readback: string }[];
  /**
   * For "new", per strength: an active rule that already covers this one at that strength (fires
   * wherever it would, at least as strong; rules/redundant.ts). `number` = its place in My rules.
   * The card shows the redundant badge and `reason`, and offers Skip first; Confirm still works.
   */
  coveredBy?: Partial<Record<Outcome, { ruleId: string; number: number; readback: string; /** The one line the card shows (coverReason). Older stored cards lack it: the extension works it out when drawing the card. */ reason?: string }>>;
  /** Why the card opened on `selected`: the trader's words that set it. Absent = the default (weakest). */
  intent?: { outcome: Outcome; words: string };
  /** The strongest outcome the policy allows for these facts. */
  ceiling: Outcome;
  /** The AI asked for more than the ceiling, so the card was capped. */
  capped: boolean;
  /** Plain English per option, written by CODE (readback), never by the AI. */
  readbacks: Partial<Record<Outcome, string>>;
  /** The AI's one-line reason, shown small under the card. */
  why: string;
  /**
   * The rule run over the trader's past trades, added by CODE when the card is proposed (never by
   * the AI). Absent when there is no stored record yet.
   */
  backtest?: Backtest;
  /** In history: what happened to it. Absent on a fresh card (= pending). */
  status?: "pending" | "confirmed" | "dismissed" | "expired";
}

export interface CoachTurn {
  reply: string;
  cards: CoachCard[];
  /** One past trade the coach chose to show (show_replay). The chart is built by code from stored data. */
  replay?: ReplayChart;
  /** Visual blocks the coach chose, filled by code. Shown after the text, in order. */
  blocks?: CoachBlock[];
  /** Coach messages left today (absent in the demo). */
  left?: number;
  /** True when the coach couldn't answer (no key, API down, out of credit, refusal, limit). */
  resting?: boolean;
}

export interface CoachMessage {
  role: "user" | "coach";
  text: string;
  cards: CoachCard[];
  replay?: ReplayChart;
  blocks?: CoachBlock[];
  at: number;
}

/** The fixed "can't answer" line. Never an error page, never a block. */
export const COACH_RESTING = "Coach is resting. Your rules still protect you.";

/** The starter plan: 4 short questions for traders with little history. Stored as declarations. */
export const STARTER_QUESTIONS = [
  { key: "style", question: "How do you usually trade?", kind: "choice", choices: ["scalp", "day", "swing"] },
  { key: "max_risk_pct", question: "The most you want to risk on one trade, as % of your account?", kind: "number", ...STARTER_LIMITS.maxRiskPct },
  { key: "pause_after_loss_min", question: "After a losing trade, how many minutes should you wait before the next one?", kind: "number", ...STARTER_LIMITS.pauseAfterLossMin },
  { key: "hours", question: "When do you trade? (e.g. evenings after work)", kind: "text", maxLength: STARTER_LIMITS.hoursChars },
] as const;
export type StarterKey = (typeof STARTER_QUESTIONS)[number]["key"];
export type StarterAnswers = Partial<Record<StarterKey, string | number>>;

/** The coach's "Ideas" drop-up (popup, side panel, demo): a mix for new and experienced traders. */
export const FIRST_RULES_QUESTION = "What should my first rules be?";
/** First in the list on purpose: the coach reads the record and suggests rules from it. */
export const TRACK_RECORD_IDEAS = "Suggest ideas based on my track record";
export const COACH_IDEAS = [
  TRACK_RECORD_IDEAS,
  "Explain my record",
  FIRST_RULES_QUESTION,
  `Why does ${APP_NAME} flag my cooldown?`,
  "Show my worst trade",
] as const;

/** Suggested questions used by tests and the demo coach's scripted turns. */
export const COACH_CHIPS = [
  "Explain my record",
  `Why does ${APP_NAME} flag my cooldown?`,
  "Make me a rule: no new trade within 15 minutes of a loss",
  "Block me above 10x leverage",
  "Stop me trading on Fridays",
] as const;

// ---------- Visual blocks ----------
// "The AI chooses, the code renders": the coach picks a block with a tool call and at most names a
// focus; every number, label and sentence inside a block is filled by CODE from stored data. So a
// block can never carry an invented number, and the honesty guard (which reads the AI's text) skips it.

/** The record in 3-4 big numbers. From the stored findings. */
export interface SnapshotBlock {
  type: "snapshot";
  closedTrades: number;
  severeLosses: number;
  liquidations: number;
  sessions: number;
  /** Date range of the history the record is built from (ms), null when unknown. */
  from: number | null;
  to: number | null;
}

/** One record test as a tile. Counts straight from the findings; `badge` is findingBadge(). */
export interface FindingTile {
  id: string;
  name: string;
  badge: FindingBadge;
  severeIn: number;
  nIn: number;
  severeOut: number;
  nOut: number;
  /** The engine's own sentence, shown when the tile is opened. */
  sentence: string;
}

export interface FindingsBlock {
  type: "findings";
  /** The tile the coach is talking about (highlighted), if any. */
  focus: string | null;
  tiles: FindingTile[];
}

/** One thing a rule did in the activity window, or one change to a rule. `at` in ms: shown relatively. */
export type ActivityItem =
  | { kind: "verdict"; at: number; verdict: "remind" | "pause" | "block"; rule: string; choice: "released" | "cancelled" | "proceeded" }
  | { kind: "change"; at: number; change: "create" | "tighten" | "loosen" | "disable" | "enable" | "delete"; rule: string };

export interface RuleActivityBlock {
  type: "rule_activity";
  days: number;
  items: ActivityItem[];
}

/** One suggestion flashcard. Title and reason are written by code from the findings. */
export interface Suggestion {
  id: string;
  kind: "add_rule" | "keep_rule";
  title: string;
  reason: string;
  /** "Make this a rule": the ready rule card (validated, capped, backtested). Absent for keep_rule. */
  card?: CoachCard;
  /** "Show example": a past trade from the same record test, drawn by code. */
  exampleId?: string;
  example?: ReplayChart;
}

export interface SuggestionsBlock {
  type: "suggestions";
  items: Suggestion[];
}

export type CoachBlock = SnapshotBlock | FindingsBlock | RuleActivityBlock | SuggestionsBlock;
