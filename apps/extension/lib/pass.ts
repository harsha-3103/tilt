// The one-time pass: what "Proceed" on the Slow down card gives you.
//
// After a pause, the trader writes a reason and clicks Proceed. That grants ONE pass, valid for
// 60 seconds, for the same asset + side + action type, at the same size or smaller (plus a small
// tolerance, PASS_TOLERANCE, because Jupiter re-prices the retry). The trader then clicks
// Jupiter's button again.
//
// The retry is ALWAYS checked again. The pass only waives the pause rule(s) the trader
// acknowledged on the card. If the retry now breaks a block rule, or a pause rule they haven't
// acknowledged, it's handled like any other request and the pass is kept. Only a retry that
// goes through uses the pass up.
import type { Action } from "@tilt/core";

export const PASS_TTL_MS = 60_000;

/**
 * How much bigger (size and collateral) the retry may be. Jupiter rebuilds the trade at the
 * fresh price on every click, so the same trade comes back a few cents different. Found live, 9 Dec.
 */
export const PASS_TOLERANCE = 0.02;

export interface OneTimePass {
  asset: string;
  side: string;
  type: Action["type"];
  /** The paused trade's size. Absent when the action has no size (e.g. moving a stop). */
  maxSizeUsd?: number;
  /** The paused trade's collateral in USD, when known. */
  maxCollateralUsd?: number;
  /** The pause rules the trader acknowledged. Only these are waived. */
  waives: string[];
  expiresAt: number;
}

/** What Proceed acknowledged: one paused action and the pause rules shown for it. */
export interface Acknowledged {
  action: Action;
  ruleIds: string[];
}

export function passFor({ action: a, ruleIds }: Acknowledged, now: number): OneTimePass {
  return {
    asset: a.asset,
    side: a.side,
    type: a.type,
    maxSizeUsd: a.sizeUsd,
    maxCollateralUsd: a.collateralUsd,
    waives: [...ruleIds],
    expiresAt: now + PASS_TTL_MS,
  };
}

const money = (v: number) => `$${v.toFixed(2)}`;
const pct = `${PASS_TOLERANCE * 100}%`;

/** A known original amount: the retry must be known too, and at most PASS_TOLERANCE bigger. */
function amountRefusal(label: string, original: number | undefined, retry: number | undefined): string | undefined {
  if (original === undefined) return undefined;
  if (retry === undefined) return `${label} unknown, pass was for ${money(original)}`; // could be anything
  if (retry > original * (1 + PASS_TOLERANCE)) return `${label} ${money(retry)} > ${money(original)} + ${pct}`;
  return undefined;
}

/** Why this pass doesn't fit this TRADE (ignoring rules), or undefined if it does. */
function tradeRefusal(p: OneTimePass, a: Action, now: number): string | undefined {
  if (now >= p.expiresAt) return `expired ${Math.round((now - p.expiresAt) / 1000)} s ago`;
  if (p.asset !== a.asset || p.side !== a.side || p.type !== a.type)
    return `different trade: ${a.type} ${a.side} ${a.asset}, pass was for ${p.type} ${p.side} ${p.asset}`;
  if (p.maxSizeUsd === undefined && a.sizeUsd !== undefined) return `size ${money(a.sizeUsd)}, pass was for no size`;
  return amountRefusal("size", p.maxSizeUsd, a.sizeUsd) ?? amountRefusal("collateral", p.maxCollateralUsd, a.collateralUsd);
}

/**
 * Why this pass does NOT waive this request, or undefined if it does.
 * `pauseRuleIds` = the pause rules the checker fired on the retry: every one must be acknowledged.
 */
export function passRefusal(p: OneTimePass, a: Action, pauseRuleIds: string[], now: number): string | undefined {
  const trade = tradeRefusal(p, a, now);
  if (trade) return trade;
  const fresh = pauseRuleIds.filter((id) => !p.waives.includes(id));
  if (fresh.length) return `new pause rule ${fresh.join(", ")} (pass only waives ${p.waives.join(", ") || "nothing"})`;
  return undefined;
}

export const passMatches = (p: OneTimePass, a: Action, pauseRuleIds: string[], now: number) =>
  passRefusal(p, a, pauseRuleIds, now) === undefined;

export type PassCheck =
  | { ok: true }
  | {
      ok: false;
      /** Why each pass didn't fit (empty = no passes at all). */
      refused: string[];
      /** Rules already acknowledged by a pass that fits the trade: the new card needn't repeat them. */
      acknowledged: string[];
    };

/**
 * The doorway's passes. IN MEMORY ONLY, on purpose: never chrome.storage, localStorage or the
 * server. A pass is a 60 s, single-use exception; storing it anywhere would let it outlive the
 * moment (survive a reload, be replayed or edited). A page reload simply drops it.
 * `#passes` is a real JS private field, so not even code holding the PassBook can read it.
 */
export class PassBook {
  #passes: OneTimePass[] = [];

  grant(acks: Acknowledged[], now: number): void {
    this.prune(now);
    for (const ack of acks) this.#passes.push(passFor(ack, now));
  }

  /** Does a live pass waive every pause rule that fired on this action? Doesn't use it up. */
  check(a: Action, pauseRuleIds: string[], now: number): PassCheck {
    const refused: string[] = [];
    const acknowledged = new Set<string>();
    for (const p of this.#passes) {
      const why = passRefusal(p, a, pauseRuleIds, now);
      if (why === undefined) return { ok: true };
      refused.push(why);
      if (!tradeRefusal(p, a, now)) p.waives.forEach((id) => acknowledged.add(id));
    }
    return { ok: false, refused, acknowledged: [...acknowledged] };
  }

  /** Use up the pass that waives this request. Returns false if there was none. */
  consume(a: Action, pauseRuleIds: string[], now: number): boolean {
    this.prune(now);
    const i = this.#passes.findIndex((p) => passMatches(p, a, pauseRuleIds, now));
    if (i < 0) return false;
    this.#passes.splice(i, 1);
    return true;
  }

  /** How many passes are still live. For tests and the console log. */
  size(now: number): number {
    this.prune(now);
    return this.#passes.length;
  }

  private prune(now: number): void {
    this.#passes = this.#passes.filter((p) => now < p.expiresAt);
  }
}
