// The one-time pass: what "Proceed" on the Slow down card gives you.
//
// After a pause, the trader writes a reason and clicks Proceed. That grants ONE pass, valid for
// 60 seconds, for the same asset + side + action type, at the same size or smaller (plus a small
// tolerance, PASS_TOLERANCE, because Jupiter re-prices the retry). The trader
// then clicks Jupiter's button again; that request matches the pass, is released instantly,
// and uses the pass up. A bigger trade, a different market, or a request after 60 s gets checked
// normally again. Passes never cover "block".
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
  expiresAt: number;
}

export function passFor(a: Action, now: number): OneTimePass {
  return {
    asset: a.asset,
    side: a.side,
    type: a.type,
    maxSizeUsd: a.sizeUsd,
    maxCollateralUsd: a.collateralUsd,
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

/** Why this pass does NOT cover this action, or undefined if it does. */
export function passRefusal(p: OneTimePass, a: Action, now: number): string | undefined {
  if (now >= p.expiresAt) return `expired ${Math.round((now - p.expiresAt) / 1000)} s ago`;
  if (p.asset !== a.asset || p.side !== a.side || p.type !== a.type)
    return `different trade: ${a.type} ${a.side} ${a.asset}, pass was for ${p.type} ${p.side} ${p.asset}`;
  if (p.maxSizeUsd === undefined && a.sizeUsd !== undefined) return `size ${money(a.sizeUsd)}, pass was for no size`;
  return amountRefusal("size", p.maxSizeUsd, a.sizeUsd) ?? amountRefusal("collateral", p.maxCollateralUsd, a.collateralUsd);
}

export const passMatches = (p: OneTimePass, a: Action, now: number) => passRefusal(p, a, now) === undefined;

/** The doorway's passes. In memory only: a page reload drops them, which is fine for 60 s passes. */
export class PassBook {
  private passes: OneTimePass[] = [];

  grant(actions: Action[], now: number): void {
    this.prune(now);
    for (const a of actions) this.passes.push(passFor(a, now));
  }

  /**
   * Is there a live pass for this action? Doesn't use it up.
   * When there isn't, `refused` says why each pass didn't fit (empty = no passes at all).
   */
  check(a: Action, now: number): { ok: true } | { ok: false; refused: string[] } {
    const refused: string[] = [];
    for (const p of this.passes) {
      const why = passRefusal(p, a, now);
      if (why === undefined) return { ok: true };
      refused.push(why);
    }
    return { ok: false, refused };
  }

  covers(a: Action, now: number): boolean {
    return this.check(a, now).ok;
  }

  /** Use up the pass for this action. Returns false if there was none. */
  consume(a: Action, now: number): boolean {
    this.prune(now);
    const i = this.passes.findIndex((p) => passMatches(p, a, now));
    if (i < 0) return false;
    this.passes.splice(i, 1);
    return true;
  }

  /** How many passes are still live. For tests and the console log. */
  size(now: number): number {
    this.prune(now);
    return this.passes.length;
  }

  private prune(now: number): void {
    this.passes = this.passes.filter((p) => now < p.expiresAt);
  }
}
