// What the coach sends to a chat window (extension popup, demo page). Types only: the coach itself
// runs on the server (apps/server/src/coach), so the AI key and SDK never reach a client bundle.
import type { Outcome, Rule } from "./rules/schema";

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
}

export interface CoachTurn {
  reply: string;
  cards: CoachCard[];
  /** Coach messages left today (absent in the demo). */
  left?: number;
  /** True when the coach couldn't answer (no key, API down, out of credit, refusal, limit). */
  resting?: boolean;
}

export interface CoachMessage {
  role: "user" | "coach";
  text: string;
  cards: CoachCard[];
  at: number;
}

/** The fixed "can't answer" line. Never an error page, never a block. */
export const COACH_RESTING = "Coach is resting. Your rules still protect you.";
