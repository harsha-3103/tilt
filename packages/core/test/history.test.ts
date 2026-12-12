// Closed trades and today's losses from real confirmed transactions (test/fixtures).
// Timeline of the test wallet's SOL long (8 Dec 2026, about 01:50-03:20 UTC):
//   open 5GE3cfAi -> close 9W5ggXPE   (loss: -$0.022971 after fees)
//   open 2D41JoPR -> close txyuCfoF   (Jupiter says "profit" +$0.015491, but after fees it's -$0.000955)
import { describe, expect, it } from "vitest";
import {
  closedTrades,
  perpsEvents,
  todaySummary,
  type ConfirmedTx,
  type PerpsEvent,
} from "../src/adapters/jupiter/history";
import { loadFixture } from "./helpers/fixtures";

const tx = (name: string) => loadFixture(name).tx as unknown as ConfirmedTx & { blockTime: number };
const events = (...names: string[]) => names.flatMap((n) => perpsEvents(tx(n)));

const OPEN1 = "open-5GE3cfAi.json";
const CLOSE1 = "close-9W5ggXPE.json";
const OPEN2 = "open-2D41JoPR.json";
const CLOSE2 = "close-txyuCfoF.json";
const ALL = [OPEN1, CLOSE1, OPEN2, CLOSE2];
const DAY_START = Date.parse("2026-12-08T00:00:00Z");

describe("perpsEvents: Jupiter's own trade events, read from the inner instructions", () => {
  it("an open has one increase event, a close one decrease event, with exact USD numbers", () => {
    const [open] = events(OPEN1);
    expect(open).toMatchObject({ name: "InstantIncreasePositionEvent", at: tx(OPEN1).blockTime * 1000 });
    expect(open!.fields).toMatchObject({ collateralUsdDelta: "10041827", sizeUsdDelta: "11024522", positionSizeUsd: "11024522" });

    const [close] = events(CLOSE1);
    expect(close!.name).toBe("InstantDecreasePositionEvent");
    expect(close!.fields).toMatchObject({ hasProfit: false, pnlDelta: "7517", transferAmountUsd: "10018856", positionSizeUsd: "0" });
  });

  it("other events in the same tx (the swap to USDC) are skipped", () => {
    expect(events(CLOSE2).map((e) => e.name)).toEqual(["InstantDecreasePositionEvent"]);
  });

  it("a failed transaction has no events: it changed nothing", () => {
    const failed = structuredClone(tx(CLOSE1));
    failed.meta!.err = { InstructionError: [3, { Custom: 6001 }] };
    expect(perpsEvents(failed)).toEqual([]);
  });

  it("an event-shaped inner instruction from ANOTHER program is ignored", () => {
    const spoof = structuredClone(tx(CLOSE1));
    const inner = spoof.meta!.innerInstructions!.flatMap((g) => g.instructions);
    const ev = inner.find((ix) => spoof.transaction.message.accountKeys[ix.programIdIndex] === "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu" && ix.data.length > 100);
    ev!.programIdIndex = 0; // the fee payer is not Jupiter
    expect(perpsEvents(spoof)).toEqual([]);
  });
});

describe("closedTrades: one trade = size 0 -> size 0, net after all fees", () => {
  it("the two real trades, both losses after fees", () => {
    const trades = closedTrades(events(...ALL));
    expect(trades).toHaveLength(2);
    expect(trades[0]).toMatchObject({ asset: "SOL", side: "long", liquidated: false, closedAt: tx(CLOSE1).blockTime * 1000 });
    expect(trades[0]!.netUsd).toBeCloseTo(10.018856 - 10.041827, 6); // -0.022971
    // Jupiter's hasProfit is true here (+$0.015491 price move), but the fees were bigger.
    expect(events(CLOSE2)[0]!.fields.hasProfit).toBe(true);
    expect(trades[1]!.netUsd).toBeCloseTo(10.673852 - 10.674807, 6); // -0.000955
    expect(trades[1]!.netUsd!).toBeLessThan(0);
  });

  it("a position closed in two partial decreases counts as ONE trade", () => {
    // The real close, split in two: the first half leaves size > 0, the second takes it to 0.
    const [open, close] = events(OPEN1, CLOSE1) as [PerpsEvent, PerpsEvent];
    const half1: PerpsEvent = { ...close, at: close.at - 60_000, fields: { ...close.fields, positionSizeUsd: "5512261", transferAmountUsd: "5000000" } };
    const half2: PerpsEvent = { ...close, fields: { ...close.fields, transferAmountUsd: "5018856" } };
    const trades = closedTrades([open, half1, half2]);
    expect(trades).toHaveLength(1);
    expect(trades[0]!.netUsd).toBeCloseTo(10.018856 - 10.041827, 6);
  });

  it("a close whose open is older than the history we read: net unknown, never guessed", () => {
    const [t] = closedTrades(events(CLOSE1));
    expect(t!.netUsd).toBeUndefined();
    expect(t!.unknownReason).toMatch(/started before/);
  });

  it("collateral moved in tokens mid-trade: net unknown (no USD value to count)", () => {
    const [open, close] = events(OPEN1, CLOSE1) as [PerpsEvent, PerpsEvent];
    const deposit: PerpsEvent = { ...open, name: "DepositCollateralEvent", fields: { positionKey: open.fields.positionKey, depositAmount: "1000000" } };
    const [t] = closedTrades([open, deposit, close]);
    expect(t!.netUsd).toBeUndefined();
    expect(t!.unknownReason).toMatch(/in tokens/);
  });

  it("a still-open trade isn't a closed trade", () => {
    expect(closedTrades(events(OPEN1))).toEqual([]);
  });
});

describe("todaySummary", () => {
  it("counts losing TRADES closed today and the time of the last one", () => {
    const r = todaySummary(closedTrades(events(...ALL)), DAY_START);
    expect(r).toMatchObject({ ok: true, summary: { lossesToday: 2, lastLossAt: tx(CLOSE2).blockTime * 1000 } });
  });

  it("trades closed before the day started don't count", () => {
    const afterFirst = tx(CLOSE1).blockTime * 1000 + 1;
    const r = todaySummary(closedTrades(events(...ALL)), afterFirst);
    expect(r).toMatchObject({ ok: true, summary: { lossesToday: 1 } });
  });

  it("a winning trade after fees is not a loss", () => {
    const [open, close] = events(OPEN1, CLOSE1) as [PerpsEvent, PerpsEvent];
    const win: PerpsEvent = { ...close, fields: { ...close.fields, transferAmountUsd: "10100000" } };
    const r = todaySummary(closedTrades([open, win]), DAY_START);
    expect(r).toEqual({ ok: true, summary: { lossesToday: 0, realisedUsd: expect.any(Number) }, trades: expect.any(Array) });
    if (r.ok) expect(r.summary.realisedUsd).toBeGreaterThan(0); // a win: realised PnL is positive
  });

  it("no trades today: zero losses, no last-loss time", () => {
    expect(todaySummary([], DAY_START)).toEqual({ ok: true, summary: { lossesToday: 0, realisedUsd: 0 }, trades: [] });
  });

  it("if ANY trade closed today can't be valued, the answer is unknown (a partial count would understate)", () => {
    const r = todaySummary(closedTrades(events(CLOSE1, OPEN2, CLOSE2)), DAY_START);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/couldn't value the SOL trade.*started before/);
  });
});

describe("fees are counted exactly once", () => {
  // Checked on both real trades: Jupiter's pnlDelta is the PRICE move only (no fees), and the payout
  // already has the close + borrow fees taken out. The open fee comes out of the deposit.
  // So net = payout - deposit includes every fee once, and we never subtract a fee ourselves.
  const n = (v: unknown) => Number(v) / 1e6;
  it.each([
    [OPEN1, CLOSE1],
    [OPEN2, CLOSE2],
  ])("%s -> %s: payout = collateral + signed pnl - close fees; collateral = deposit - open fee", (o, c) => {
    const open = events(o)[0]!.fields;
    const close = events(c)[0]!.fields;
    const pnl = (close.hasProfit ? 1 : -1) * n(close.pnlDelta);
    // feeUsd at close = position fee + borrow (funding) fee.
    expect(n(close.feeUsd)).toBeCloseTo(n(close.positionFeeUsd) + n(close.fundingFeeUsd), 6);
    expect(n(close.transferAmountUsd)).toBeCloseTo(n(close.originalPositionCollateralUsd) + pnl - n(close.feeUsd), 6);
    expect(n(close.originalPositionCollateralUsd)).toBeCloseTo(n(open.collateralUsdDelta) - n(open.feeUsd), 6);
    // Price impact is NOT charged separately: it's already in the fill price (the identities above hold without it).
    expect(n(close.priceImpactFeeUsd)).toBeGreaterThan(0);
  });
});

describe("closes executed by Jupiter's keeper (a stop or target that triggered)", () => {
  // Real, 9 Dec 2026: the trader opened, the order triggered seconds later, and Jupiter's keeper
  // closed the position. The keeper pays the fee, so the wallet didn't sign the close.
  it.each([
    ["open-bwwmWQuC.json", "keeper-close-3viaVAPg.json"],
    ["open-286osQnU.json", "keeper-close-3xgEdEGG.json"],
  ])("%s -> %s: a DecreasePositionEvent ends the trade; net after fees is a loss", (o, c) => {
    const close = tx(c);
    expect(close.transaction.message.accountKeys[0]).not.toBe("3kbKk6aTFXGVTbctiBjH3ndfMqDFz8yJonKSCGF9U2hW");
    expect(events(c).map((e) => e.name)).toEqual(["DecreasePositionEvent"]);
    const trades = closedTrades(events(o, c));
    expect(trades).toHaveLength(1);
    const deposit = Number(events(o)[0]!.fields.collateralUsdDelta) / 1e6;
    const payout = Number(events(c)[0]!.fields.transferAmountUsd) / 1e6;
    expect(trades[0]!.netUsd).toBeCloseTo(payout - deposit, 6);
    expect(trades[0]!.netUsd!).toBeLessThan(0);
    expect(trades[0]!.closedAt).toBe(close.blockTime * 1000);
  });

  it("even a keeper close Jupiter marks as profit (+$0.001) is a loss after fees", () => {
    expect(events("keeper-close-3xgEdEGG.json")[0]!.fields).toMatchObject({ hasProfit: true, pnlDelta: "1057" });
    const [t] = closedTrades(events("open-286osQnU.json", "keeper-close-3xgEdEGG.json"));
    expect(t!.netUsd).toBeCloseTo(-0.083719, 6);
  });
});
