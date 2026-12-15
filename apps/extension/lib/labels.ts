// Words for the trader, named after what they see on jup.ag.
import type { Action } from "@tilt/core";
import { PASS_TTL_MS } from "./pass";

/**
 * The Jupiter button to click again after Proceed. Opening or adding is the "Long" / "Short"
 * button; for anything else we don't know Jupiter's exact label, so we don't guess one.
 */
export function retryButton(actions: Action[]): string | undefined {
  const sides = new Set(actions.map((a) => (a.type === "open" || a.type === "add" ? a.side : "other")));
  if (sides.size === 1 && sides.has("long")) return "Long";
  if (sides.size === 1 && sides.has("short")) return "Short";
  return undefined;
}

const unlockedFor = `Unlocked for this trade for ${Math.round(PASS_TTL_MS / 1000)} seconds.`;

/** Shown after Proceed on jup.ag. Names the button when we know it ("Click Long again on Jupiter"). */
export const unlockedText = (actions: Action[]) => {
  const button = retryButton(actions);
  return `${unlockedFor} Click ${button ? `${button} ` : ""}again on Jupiter to continue.`;
};

/** The same, on the demo page (no Jupiter there: the trade is run again from the page). */
export const DEMO_UNLOCKED_TEXT = `${unlockedFor} Run the trade again to continue.`;
