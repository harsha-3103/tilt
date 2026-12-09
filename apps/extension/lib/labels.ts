// Words for the trader, named after what they see on jup.ag.
import type { Action } from "@tilt/core";

/**
 * The Jupiter button to click again after Proceed. Opening or adding is the "Long" / "Short"
 * button; for anything else we don't know Jupiter's exact label, so we don't guess one.
 */
export function retryButton(actions: Action[]): string {
  const sides = new Set(actions.map((a) => (a.type === "open" || a.type === "add" ? a.side : "other")));
  if (sides.size === 1 && sides.has("long")) return "Long";
  if (sides.size === 1 && sides.has("short")) return "Short";
  return "the same button";
}

/** Shown after Proceed. The pass still expires after PASS_TTL_MS; the trader isn't shown a timer. */
export const passReadyText = (actions: Action[]) => `Pass ready. Click ${retryButton(actions)} on Jupiter again to continue.`;
