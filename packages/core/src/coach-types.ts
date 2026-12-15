// What the coach sends to a chat window (extension popup, demo page). Types only: the coach itself
// runs on the server (apps/server/src/coach), so the AI key and SDK never reach a client bundle.
import type { Outcome, Rule } from "./rules/schema";
import type { Backtest } from "./rules/backtest";
import type { ReplayChart } from "./engine/trade-replay";
import { STARTER_LIMITS } from "./limits";
import { APP_NAME } from "./name";

export type { Outcome };

/** A rule as a client sends it: no server-owned id or timestamps. */
export type RuleDraft = Omit<Rule, "id" | "createdAt" | "updatedAt">;

/**
 * One rule the coach proposed, already checked by code: valid against the catalog, capped by the
 * strength policy, and (for a change) proven tighter. Nothing is saved until the trader taps Confirm.
 */
export interface CoachCard {
  id: string;
  kind: "new" | "tighten";
  /** For "tighten": the rule this replaces, and its sentence today. */
  replacesRuleId?: string;
  oldReadback?: string;
  rule: RuleDraft;
  /** Outcomes the trader may pick, weakest first. Never more than `ceiling`. */
  options: Outcome[];
  /** What's selected when the card appears: always the weakest option (pause/block never pre-selected). */
  selected: Outcome;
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

/** Suggested-question chips (demo page and popup). */
export const COACH_CHIPS = [
  "Explain my record",
  `Why does ${APP_NAME} flag my cooldown?`,
  "Make me a rule: no new trade within 15 minutes of a loss",
  "Block me above 10x leverage",
  "Stop me trading on Fridays",
] as const;
