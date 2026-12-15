// What Tilt did lately, for the popup's Status tab and the Record tab's rule rows. Counts only, read
// from the stored verdicts (what the doorway decided); no AI, nothing written.
//   today:  trades checked today (trader's time zone) and how many were reminded / paused / blocked
//   last:   the newest remind / pause / block (a plain "Blocked a stop move on SOL" + when)
//   fired:  per rule, how many times it fired in the last 30 days
import type { Action, FiredRule, VerdictKind } from "@tilt/core";

export const ACTIVITY_WINDOW_MS = 30 * 24 * 3_600_000;

export interface VerdictRow {
  verdict: VerdictKind;
  actions: Partial<Action>[];
  fired: FiredRule[];
  decidedAt: number;
}

export interface Activity {
  today: { checked: number; remind: number; pause: number; block: number };
  last: { verdict: "remind" | "pause" | "block"; what: string; at: number } | null;
  /** ruleId -> times fired in the last 30 days. */
  fired: Record<string, number>;
}

/** "a stop move on SOL", "a new SOL long", "a trade". Plain words for the Status tab's last line. */
export function describeAction(a: Partial<Action> | undefined): string {
  if (!a?.type) return "a trade";
  const asset = a.asset && a.asset !== "unknown" ? a.asset : "";
  const side = a.side === "long" || a.side === "short" ? a.side : "";
  switch (a.type) {
    case "open":
      return asset ? `a new ${asset}${side ? ` ${side}` : ""}` : "a new position";
    case "add":
      return asset ? `adding to ${asset}` : "adding to a position";
    case "move_stop":
      return asset ? `a stop move on ${asset}` : "a stop move";
    case "set_stop":
      return asset ? `a new stop on ${asset}` : "a new stop";
    case "cancel_order":
      return asset ? `cancelling an order on ${asset}` : "cancelling an order";
    default:
      return asset ? `a ${asset} trade` : "a trade";
  }
}

/** Pure: rows (any order) -> the summary. `dayStart` = the trader's midnight, ms. */
export function summarizeActivity(rows: VerdictRow[], dayStart: number, now: number): Activity {
  const today = { checked: 0, remind: 0, pause: 0, block: 0 };
  const fired: Record<string, number> = {};
  let last: Activity["last"] = null;
  for (const r of rows) {
    if (r.decidedAt > now) continue;
    if (r.decidedAt >= dayStart) {
      today.checked += 1;
      if (r.verdict === "remind" || r.verdict === "pause" || r.verdict === "block") today[r.verdict] += 1;
    }
    if (now - r.decidedAt <= ACTIVITY_WINDOW_MS) {
      for (const id of new Set(r.fired.map((f) => f.ruleId))) fired[id] = (fired[id] ?? 0) + 1;
    }
    if ((r.verdict === "remind" || r.verdict === "pause" || r.verdict === "block") && (!last || r.decidedAt > last.at)) {
      // The action the strongest rule fired on is not stored per action; the first one describes the click.
      last = { verdict: r.verdict, what: describeAction(r.actions[0]), at: r.decidedAt };
    }
  }
  return { today, last, fired };
}
