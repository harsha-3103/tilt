// The one-time pass: what "Proceed" on the Slow down card gives you.
//
// After a pause, the trader writes a reason and clicks Proceed. That grants ONE pass, valid for
// 60 seconds, for the same asset + side + action type, at the same size or smaller. The trader
// then clicks Jupiter's button again; that request matches the pass, is released instantly,
// and uses the pass up. A bigger trade, a different market, or a request after 60 s gets checked
// normally again. Passes never cover "block".
import type { Action } from "@tilt/core";

export const PASS_TTL_MS = 60_000;

export interface OneTimePass {
  asset: string;
  side: string;
  type: Action["type"];
  /** The paused trade's size. Absent when the action has no size (e.g. moving a stop). */
  maxSizeUsd?: number;
  expiresAt: number;
}

export function passFor(a: Action, now: number): OneTimePass {
  return { asset: a.asset, side: a.side, type: a.type, maxSizeUsd: a.sizeUsd, expiresAt: now + PASS_TTL_MS };
}

export function passMatches(p: OneTimePass, a: Action, now: number): boolean {
  if (now >= p.expiresAt) return false;
  if (p.asset !== a.asset || p.side !== a.side || p.type !== a.type) return false;
  if (p.maxSizeUsd === undefined) return a.sizeUsd === undefined;
  // A sized pass needs a sized request: "unknown size" could be anything.
  return a.sizeUsd !== undefined && a.sizeUsd <= p.maxSizeUsd;
}

/** The doorway's passes. In memory only: a page reload drops them, which is fine for 60 s passes. */
export class PassBook {
  private passes: OneTimePass[] = [];

  grant(actions: Action[], now: number): void {
    this.prune(now);
    for (const a of actions) this.passes.push(passFor(a, now));
  }

  /** Is there a live pass for this action? Doesn't use it up. */
  covers(a: Action, now: number): boolean {
    return this.passes.some((p) => passMatches(p, a, now));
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
