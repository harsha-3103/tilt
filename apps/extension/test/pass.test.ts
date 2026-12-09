// The one-time pass: same asset + side + action type, size and collateral at most 2% above the
// paused trade, 60 s, single use, and it only waives the pause rules the trader acknowledged.
import { describe, expect, it } from "vitest";
import type { Action } from "@tilt/core";
import { PASS_TOLERANCE, PASS_TTL_MS, PassBook, passFor, passMatches, passRefusal } from "../lib/pass";

const NOW = Date.parse("2026-12-09T15:00:00Z");
const LEV = "max-5x"; // the pause rule acknowledged in most tests

const action = (extra: Partial<Action> = {}): Action => ({
  venue: "jupiter-perps",
  type: "open",
  asset: "SOL",
  side: "long",
  sizeUsd: 100,
  contextMissing: false,
  raw: [],
  ...extra,
});
const ack = (extra: Partial<Action> = {}, ruleIds = [LEV]) => ({ action: action(extra), ruleIds });

describe("passMatches", () => {
  const pass = passFor(ack(), NOW);

  it("matches the same trade, and a smaller one", () => {
    expect(passMatches(pass, action(), [LEV], NOW + 1_000)).toBe(true);
    expect(passMatches(pass, action({ sizeUsd: 40 }), [LEV], NOW + 1_000)).toBe(true);
  });

  it("price moved up 0.5%: Jupiter's rebuilt trade still matches", () => {
    const paused = passFor(ack({ sizeUsd: 60.58, collateralUsd: 10 }), NOW);
    const retry = action({ sizeUsd: 60.58 * 1.005, collateralUsd: 10 * 1.005 });
    expect(passMatches(paused, retry, [LEV], NOW + 3_000)).toBe(true);
  });

  it("up to exactly 2% bigger matches; beyond that is refused", () => {
    expect(passMatches(pass, action({ sizeUsd: 100 * (1 + PASS_TOLERANCE) }), [LEV], NOW)).toBe(true);
    expect(passMatches(pass, action({ sizeUsd: 102.01 }), [LEV], NOW)).toBe(false);
  });

  it("size 5% larger is refused, with the reason in numbers", () => {
    expect(passRefusal(pass, action({ sizeUsd: 105 }), [LEV], NOW)).toBe("size $105.00 > $100.00 + 2%");
  });

  it("collateral more than 2% larger is refused too", () => {
    const withCollateral = passFor(ack({ collateralUsd: 20 }), NOW);
    expect(passMatches(withCollateral, action({ collateralUsd: 20.3 }), [LEV], NOW)).toBe(true);
    expect(passRefusal(withCollateral, action({ collateralUsd: 21 }), [LEV], NOW)).toBe("collateral $21.00 > $20.00 + 2%");
  });

  it("refuses a different asset, side or action type", () => {
    expect(passMatches(pass, action({ asset: "ETH" }), [LEV], NOW)).toBe(false);
    expect(passMatches(pass, action({ side: "short" }), [LEV], NOW)).toBe(false);
    expect(passMatches(pass, action({ type: "add" }), [LEV], NOW)).toBe(false);
  });

  it("expires after 60 s", () => {
    expect(passMatches(pass, action(), [LEV], NOW + PASS_TTL_MS - 1)).toBe(true);
    expect(passMatches(pass, action(), [LEV], NOW + PASS_TTL_MS)).toBe(false);
  });

  it("refuses a request whose size we couldn't read", () => {
    expect(passMatches(pass, action({ sizeUsd: undefined }), [LEV], NOW)).toBe(false);
  });

  it("works for actions without a size (moving a stop)", () => {
    const moveStop = { type: "move_stop" as const, sizeUsd: undefined, stopPrice: 55 };
    expect(passMatches(passFor(ack(moveStop), NOW), action(moveStop), [LEV], NOW)).toBe(true);
  });

  it("only waives the pause rules it was granted for", () => {
    expect(passRefusal(pass, action(), [LEV, "cooldown"], NOW)).toBe("new pause rule cooldown (pass only waives max-5x)");
    expect(passMatches(pass, action(), ["cooldown"], NOW)).toBe(false);
  });
});

describe("PassBook", () => {
  it("a pass is used up by the first matching request", () => {
    const book = new PassBook();
    book.grant([ack()], NOW);
    expect(book.check(action(), [LEV], NOW + 5_000).ok).toBe(true);
    expect(book.consume(action(), [LEV], NOW + 5_000)).toBe(true);
    expect(book.check(action(), [LEV], NOW + 6_000).ok).toBe(false);
    expect(book.consume(action(), [LEV], NOW + 6_000)).toBe(false);
  });

  it("a consumed pass never matches again, even for the identical trade", () => {
    const book = new PassBook();
    book.grant([ack()], NOW);
    expect(book.consume(action(), [LEV], NOW + 1_000)).toBe(true);
    // Same asset, side, type, size and rule, still inside the 60 s: nothing left to match.
    for (const t of [NOW + 1_000, NOW + 2_000, NOW + PASS_TTL_MS - 1]) {
      expect(book.check(action(), [LEV], t)).toEqual({ ok: false, refused: [], acknowledged: [] });
      expect(book.consume(action(), [LEV], t)).toBe(false);
    }
    expect(book.size(NOW + 2_000)).toBe(0);
  });

  it("check() looks without using the pass up", () => {
    const book = new PassBook();
    book.grant([ack()], NOW);
    book.check(action(), [LEV], NOW);
    book.check(action(), [LEV], NOW);
    expect(book.size(NOW)).toBe(1);
  });

  it("check() explains each refusal, and which rules are already acknowledged", () => {
    const book = new PassBook();
    expect(book.check(action(), [LEV], NOW)).toEqual({ ok: false, refused: [], acknowledged: [] }); // no passes
    book.grant([ack()], NOW);
    expect(book.check(action({ sizeUsd: 105 }), [LEV], NOW)).toEqual({
      ok: false,
      refused: ["size $105.00 > $100.00 + 2%"],
      acknowledged: [], // the trade itself doesn't fit, so nothing counts as acknowledged
    });
    expect(book.check(action(), [LEV, "cooldown"], NOW)).toEqual({
      ok: false,
      refused: ["new pause rule cooldown (pass only waives max-5x)"],
      acknowledged: [LEV],
    });
  });

  it("a non-matching request leaves the pass in place", () => {
    const book = new PassBook();
    book.grant([ack()], NOW);
    expect(book.consume(action({ sizeUsd: 500 }), [LEV], NOW)).toBe(false);
    expect(book.consume(action(), ["cooldown"], NOW)).toBe(false);
    expect(book.consume(action(), [LEV], NOW)).toBe(true);
  });

  it("expired passes are dropped", () => {
    const book = new PassBook();
    book.grant([ack()], NOW);
    expect(book.size(NOW + PASS_TTL_MS)).toBe(0);
    expect(book.consume(action(), [LEV], NOW + PASS_TTL_MS + 1)).toBe(false);
  });

  it("two passes cover two requests, one each", () => {
    const book = new PassBook();
    book.grant([ack()], NOW);
    book.grant([ack()], NOW + 1_000);
    expect(book.consume(action(), [LEV], NOW + 2_000)).toBe(true);
    expect(book.consume(action(), [LEV], NOW + 2_000)).toBe(true);
    expect(book.consume(action(), [LEV], NOW + 2_000)).toBe(false);
  });
});
