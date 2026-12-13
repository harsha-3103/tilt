// Transaction safety matrix: what a whole transaction does to the trader's risk, from ALL of its
// actions (not just the first), and the strictest verdict it may get.
//
//   class          what's in it                                 max verdict
//   reduces_only   closes, reductions, new/tighter stops,       remind  (never pause, never block)
//                  cancelled orders
//   mixed          reduces an EXISTING position (close, partial remind  (only the risk-adding part is
//                  close, tighter stop, cancel) AND adds risk            checked; never pause or block)
//   adds           risk-adding actions only                     block   (the trader's rules decide)
//                  (a new stop for a position this same tx opens or increases is part of that
//                  open, not a reduction: open + its own stop = adds)
//   neutral        take-profit set/move only                    block   (as before: rules decide)
//   unknown        nothing we could read                        unreadable (released, reason logged)
//   no_perps       no Jupiter Perps instruction (e.g. a swap)   pass
//
// Enforced in code, after the rules, so no rule can turn a risk-reducing transaction into a stop.
// The per-action safety gate in check.ts still passes exits and tighter stops outright.
import type { Action } from "../action";
import type { Verdict, VerdictKind } from "./check";

export type RiskEffect = "reduces" | "adds" | "neutral" | "unknown";
export type TxClass = "reduces_only" | "mixed" | "adds" | "neutral" | "unknown" | "no_perps";

/** Did the stop move further from price? undefined = can't tell (no previous stop known). */
export function stopWidened(a: Pick<Action, "side" | "stopPrice" | "prevStopPrice">): boolean | undefined {
  if (a.stopPrice === undefined || a.prevStopPrice === undefined || a.side === "unknown") return undefined;
  return a.side === "long" ? a.stopPrice < a.prevStopPrice : a.stopPrice > a.prevStopPrice;
}

/** One action's effect on risk. */
export function riskEffect(a: Action): RiskEffect {
  switch (a.type) {
    case "open":
    case "add":
      return "adds";
    case "reduce":
    case "close":
    case "set_stop":
    case "cancel_order":
      return "reduces";
    case "move_stop": {
      const wider = stopWidened(a);
      // Direction unknown: the rules run, as they always have (counts as risk-adding).
      return wider === false ? "reduces" : "adds";
    }
    case "set_target":
    case "move_target":
      return "neutral";
    case "unknown":
      return "unknown";
  }
}

export interface TxSafety {
  class: TxClass;
  /** The strictest verdict any action in this transaction may end with. */
  max: VerdictKind;
  reason: string;
}

export function classifyTx(actions: Action[]): TxSafety {
  if (!actions.length) return { class: "no_perps", max: "pass", reason: "no Jupiter Perps instruction" };
  // Positions this tx opens or increases. A new stop on one of them belongs to that open: it doesn't
  // make the tx "mixed" (which would cap the open at a reminder).
  const key = (a: Action) => `${a.asset}|${a.side}`;
  const opening = new Set(actions.filter((a) => (a.type === "open" || a.type === "add") && a.asset !== "unknown" && a.side !== "unknown").map(key));
  const effects = new Set(actions.map((a): RiskEffect => (a.type === "set_stop" && opening.has(key(a)) ? "adds" : riskEffect(a))));
  const adds = effects.has("adds");
  const reduces = effects.has("reduces");
  if (adds && reduces) return { class: "mixed", max: "remind", reason: "reduces and adds risk in one transaction: only the risk-adding part is checked, a reminder at most" };
  if (adds) return { class: "adds", max: "block", reason: "adds risk: the trader's rules decide" };
  if (reduces) return { class: "reduces_only", max: "remind", reason: "only reduces risk: never paused or blocked" };
  if (effects.has("neutral")) return { class: "neutral", max: "block", reason: "take-profit change only: the trader's rules decide" };
  return { class: "unknown", max: "unreadable", reason: "couldn't read any instruction: allowed (fail open)" };
}

const ORDER: VerdictKind[] = ["pass", "unreadable", "remind", "pause", "block"];

/** Lower a verdict to `max` if it's stricter. Fired pause/block rules become reminders, so the UI says why. */
export function capVerdict(v: Verdict, safety: TxSafety): Verdict {
  if (ORDER.indexOf(v.verdict) <= ORDER.indexOf(safety.max) || safety.max === "unreadable") return v;
  return {
    ...v,
    verdict: safety.max,
    fired: v.fired.map((f) => (ORDER.indexOf(f.then) > ORDER.indexOf(safety.max) ? { ...f, then: safety.max as typeof f.then } : f)),
    safety: safety.reason,
  };
}
