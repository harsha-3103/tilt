// The one-time pass: same asset + side + action type, size <= the paused trade, 60 s, single use.
import { describe, expect, it } from "vitest";
import type { Action } from "@tilt/core";
import { PASS_TTL_MS, PassBook, passFor, passMatches } from "../lib/pass";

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

  it("refuses a bigger trade", () => {
    expect(passMatches(pass, action({ sizeUsd: 100.01 }), NOW)).toBe(false);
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
