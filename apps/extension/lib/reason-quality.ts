// Is the Paused card's "why" a real reason? Simple checks, no AI: the point is a moment of
// thought, so we only catch the obvious ways around it (filler, key-mashing, pasting the same
// text again). The card shows a calm hint instead of unlocking. Pure, so it is unit-tested.

/** Distinct words a reason needs. */
export const REASON_MIN_WORDS = 6;
/** This many of the same character in a row ("aaaaa", "!!!!!") reads as key-mashing. */
export const REASON_MAX_RUN = 5;
/** A reason may not repeat any of this many recent ones. */
export const REASON_RECENT = 3;

export type ReasonIssue = "few-words" | "repeated-chars" | "same-as-recent";

/** Calm, never scolding: the trader is already being slowed down. */
export const REASON_HINT: Record<ReasonIssue, string> = {
  "few-words": `Try a few more of your own words (at least ${REASON_MIN_WORDS} different ones).`,
  "repeated-chars": "Looks like a key held down. Say it in words instead.",
  "same-as-recent": "That's the same as a recent reason. What's different this time?",
};

/** Lower case, single spaces: "Same  Reason " and "same reason" count as the same. */
const normal = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();

export function reasonIssue(text: string, recent: readonly string[] = []): ReasonIssue | undefined {
  if (new RegExp(`(\\S)\\1{${REASON_MAX_RUN - 1},}`, "u").test(text)) return "repeated-chars";
  const words = new Set(normal(text).match(/[\p{L}\p{N}']+/gu) ?? []);
  if (words.size < REASON_MIN_WORDS) return "few-words";
  const n = normal(text);
  if (recent.slice(0, REASON_RECENT).some((r) => normal(r) === n)) return "same-as-recent";
  return undefined;
}

/** The recent list after a new reason: newest first, at most REASON_RECENT. */
export function rememberReason(recent: readonly string[], reason: string): string[] {
  return [reason, ...recent].slice(0, REASON_RECENT);
}
