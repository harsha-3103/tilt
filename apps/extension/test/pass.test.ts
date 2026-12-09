// The one-time pass: same asset + side + action type, size and collateral at most 2% above the paused trade, 60 s, single use.
import { describe, expect, it } from "vitest";
import type { Action } from "@tilt/core";
import { PASS_TOLERANCE, PASS_TTL_MS, PassBook, passFor, passMatches, passRefusal } from "../lib/pass";

const NOW = Date.parse("2026-12-09T15:00:00Z");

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

describe("passMatches", () => {
  const pass = passFor(action(), NOW);

  it("matches the same trade, and a smaller one", () => {
    expect(passMatches(pass, action(), NOW + 1_000)).toBe(true);
    expect(passMatches(pass, action({ sizeUsd: 40 }), NOW + 1_000)).toBe(true);
  });

  it("price moved up 0.5%: Jupiter's rebuilt trade still matches", () => {
    const paused = action({ sizeUsd: 60.58, collateralUsd: 10 });
    const retry = action({ sizeUsd: 60.58 * 1.005, collateralUsd: 10 * 1.005 });
    expect(passMatches(passFor(paused, NOW), retry, NOW + 3_000)).toBe(true);
  });

  it("up to exactly 2% bigger matches; beyond that is refused", () => {
    expect(passMatches(pass, action({ sizeUsd: 100 * (1 + PASS_TOLERANCE) }), NOW)).toBe(true);
    expect(passMatches(pass, action({ sizeUsd: 102.01 }), NOW)).toBe(false);
  });

  it("size 5% larger is refused, with the reason in numbers", () => {
    expect(passRefusal(pass, action({ sizeUsd: 105 }), NOW)).toBe("size $105.00 > $100.00 + 2%");
  });

  it("collateral more than 2% larger is refused too", () => {
    const withCollateral = passFor(action({ collateralUsd: 20 }), NOW);
    expect(passMatches(withCollateral, action({ collateralUsd: 20.3 }), NOW)).toBe(true);
    expect(passRefusal(withCollateral, action({ collateralUsd: 21 }), NOW)).toBe("collateral $21.00 > $20.00 + 2%");
  });

  it("refuses a different asset, side or action type", () => {
    expect(passMatches(pass, action({ asset: "ETH" }), NOW)).toBe(false);
    expect(passMatches(pass, action({ side: "short" }), NOW)).toBe(false);
    expect(passMatches(pass, action({ type: "add" }), NOW)).toBe(false);
  });

  it("expires after 60 s", () => {
    expect(passMatches(pass, action(), NOW + PASS_TTL_MS - 1)).toBe(true);
    expect(passMatches(pass, action(), NOW + PASS_TTL_MS)).toBe(false);
  });

  it("refuses a request whose size we couldn't read", () => {
    expect(passMatches(pass, action({ sizeUsd: undefined }), NOW)).toBe(false);
  });

  it("works for actions without a size (moving a stop)", () => {
    const moveStop = action({ type: "move_stop", sizeUsd: undefined, stopPrice: 55 });
    expect(passMatches(passFor(moveStop, NOW), moveStop, NOW)).toBe(true);
  });
});

describe("PassBook", () => {
  it("a pass is used up by the first matching request", () => {
    const book = new PassBook();
    book.grant([action()], NOW);
    expect(book.covers(action(), NOW + 5_000)).toBe(true);
    expect(book.consume(action(), NOW + 5_000)).toBe(true);
    expect(book.covers(action(), NOW + 6_000)).toBe(false);
    expect(book.consume(action(), NOW + 6_000)).toBe(false);
  });

  it("covers() looks without using the pass up", () => {
    const book = new PassBook();
    book.grant([action()], NOW);
    book.covers(action(), NOW);
    book.covers(action(), NOW);
    expect(book.size(NOW)).toBe(1);
  });

  it("check() explains each refusal", () => {
    const book = new PassBook();
    expect(book.check(action(), NOW)).toEqual({ ok: false, refused: [] }); // no passes at all
    book.grant([action()], NOW);
    expect(book.check(action({ sizeUsd: 105 }), NOW)).toEqual({ ok: false, refused: ["size $105.00 > $100.00 + 2%"] });
    expect(book.check(action({ asset: "ETH" }), NOW)).toEqual({
      ok: false,
      refused: ["different trade: open long ETH, pass was for open long SOL"],
    });
  });

  it("a non-matching request leaves the pass in place", () => {
    const book = new PassBook();
    book.grant([action()], NOW);
    expect(book.consume(action({ sizeUsd: 500 }), NOW)).toBe(false);
    expect(book.consume(action(), NOW)).toBe(true);
  });

  it("expired passes are dropped", () => {
    const book = new PassBook();
    book.grant([action()], NOW);
    expect(book.size(NOW + PASS_TTL_MS)).toBe(0);
    expect(book.consume(action(), NOW + PASS_TTL_MS + 1)).toBe(false);
  });

  it("two passes cover two requests, one each", () => {
    const book = new PassBook();
    book.grant([action()], NOW);
    book.grant([action()], NOW + 1_000);
    expect(book.consume(action(), NOW + 2_000)).toBe(true);
    expect(book.consume(action(), NOW + 2_000)).toBe(true);
    expect(book.consume(action(), NOW + 2_000)).toBe(false);
  });
});
