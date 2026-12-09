// One sign request -> one decision. Pure and synchronous, so it fits inside the sign call
// (target: under 50 ms) and can be unit-tested without a browser.
//
//   tx bytes -> decodeTransaction -> normalize (with cached positions) -> per Action:
//   computeFacts -> check -> a live one-time pass can turn "pause" into "pass".
//   The tx's decision is its strictest Action. Anything that throws = "unreadable" (released).
import {
  check,
  computeFacts,
  decodeTransaction,
  normalize,
  type Action,
  type TxInput,
  type Verdict,
  type VerdictKind,
} from "@tilt/core";
import type { DoorwayContext } from "./messages";
import type { PassBook } from "./pass";

export interface ActionResult {
  action: Action;
  verdict: Verdict;
  /** A one-time pass covered this pause. */
  passed: boolean;
  /** Paused, there were passes, and none fitted: why each one didn't (for the console). */
  passRefused?: string[];
}

export interface Decision {
  kind: VerdictKind;
  results: ActionResult[];
  /** Set when we couldn't decode at all. */
  error?: string;
}

/** Strictness for the whole request. remind/unreadable still release; pause/block reject. */
const RANK: VerdictKind[] = ["pass", "unreadable", "remind", "pause", "block"];
const stricter = (a: VerdictKind, b: VerdictKind) => (RANK.indexOf(b) > RANK.indexOf(a) ? b : a);

export const releases = (k: VerdictKind) => k !== "pause" && k !== "block";

export function decide(txs: TxInput[], ctx: DoorwayContext | undefined, passes: PassBook, now: number): Decision {
  let actions: Action[];
  try {
    actions = txs.flatMap((tx) =>
      normalize(decodeTransaction(tx), { positions: ctx?.positions, prices: ctx?.prices }),
    );
  } catch (e) {
    return { kind: "unreadable", results: [], error: String(e) };
  }

  const factCtx = {
    now,
    positions: ctx?.positions,
    accountValueUsd: ctx?.accountValueUsd,
    prices: ctx?.prices,
    today: ctx?.today,
    market: ctx?.market,
  };
  const rules = ctx?.rules ?? [];

  let kind: VerdictKind = "pass"; // a tx with no Perps instructions (e.g. a swap) just passes
  const results = actions.map((action): ActionResult => {
    const verdict = check(computeFacts(action, factCtx), rules);
    const pass = verdict.verdict === "pause" ? passes.check(action, now) : undefined;
    const passed = pass?.ok === true;
    const passRefused = pass && !pass.ok && pass.refused.length ? pass.refused : undefined;
    // A pass lifts the pause only: a reminder that fired alongside it still shows.
    const effective = passed ? (verdict.fired.some((f) => f.then === "remind") ? "remind" : "pass") : verdict.verdict;
    kind = stricter(kind, effective);
    return { action, verdict, passed, passRefused };
  });

  // Use passes up only when the request really goes through: if another action in the same
  // request is still paused or blocked, the trader keeps the pass for the next try.
  if (releases(kind)) for (const r of results) if (r.passed) passes.consume(r.action, now);
  return { kind, results };
}
