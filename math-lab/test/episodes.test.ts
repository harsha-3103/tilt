// Stage 2: position episodes. Real transactions (the owner's full history) + synthetic edge cases.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildEpisodes, type HistoryMeta, type InTx } from "../src/core/episodes/episodes";

const fx = JSON.parse(readFileSync(new URL("./fixtures/owner-history.json", import.meta.url), "utf8")) as { meta: HistoryMeta; txs: InTx[] };
const real = buildEpisodes(fx.txs, fx.meta);

describe("episodes on real transactions (owner's wallet)", () => {
  it("builds 9 closed, complete SOL-long episodes", () => {
    expect(real).toHaveLength(9);
    expect(real.every((e) => e.status === "closed" && e.complete && e.asset === "SOL" && e.side === "long")).toBe(true);
  });

  it("net PnL reconciles with Jupiter's own pnlDelta and fee fields to the micro-dollar", () => {
    for (const e of real) {
      expect(e.netPnl).toBeCloseTo(e.paidOut - e.collateral, 9);
      expect(Math.abs(e.reconcileResidual!)).toBeLessThan(1e-6);
    }
    expect(real[0]!.netPnl).toBeCloseTo(-0.023, 3);
  });

  it("stop history: the $58 stop, the cancel-and-recreate move to $55, then Jupiter's keeper cleanup", () => {
    const ops = real[0]!.stops.map((s) => [s.op, s.prevTrigger, s.trigger, s.byTrader]);
    expect(ops).toEqual([
      ["create", null, 58, true],
      ["cancel", null, 58, true],
      ["move", 58, 55, true],
      ["cleanup", null, 55, false],
    ]);
    expect(real[0]!.stopWidenings).toEqual([expect.objectContaining({ from: 58, to: 55 })]);
  });

  it("blocked actions are correctly absent: no $52 stop was ever signed", () => {
    const triggers = real.flatMap((e) => e.stops.map((s) => s.trigger));
    expect(triggers).not.toContain(52);
    expect(new Set(triggers)).toEqual(new Set([58, 55]));
  });

  it("2-minute rule: a stop 4 m 52 s after the open is not 'at open'; one 1 m 56 s after is", () => {
    expect(real[0]!.noStopAtOpen).toBe(true); // 01:50:27 open, 01:55:19 stop
    expect(real[2]!.stopAtOpen).toBe(58); // 06:14:31 open, 06:16:27 stop
    expect(real[2]!.noStopAtOpen).toBe(false);
  });

  it("episode collateral sums every deposit; outcomes follow v3", () => {
    for (const e of real) {
      expect(e.collateral).toBeCloseTo(e.actions.reduce((s, a) => s + a.collateralIn, 0), 9);
      expect(e.bad).toBe(e.liquidated || e.netPnl! <= -0.5 * e.collateral);
      expect(e.anyLoss).toBe(e.netPnl! < 0);
    }
  });
});

// ---------- synthetic transactions ----------

const W = "Trader1111111111111111111111111111111111111";
const LONG = "PosLong11111111111111111111111111111111111";
const SHORT = "PosShort1111111111111111111111111111111111";
const meta: HistoryMeta = {
  wallet: W,
  positions: [
    { address: LONG, asset: "SOL", side: "long", collateral: "SOL", complete: true },
    { address: SHORT, asset: "SOL", side: "short", collateral: "USDC", complete: true },
  ],
  truncatedBefore: null,
};
const M = 60_000;
const T0 = Date.UTC(2026, 10, 1, 12);
const u = (x: number) => String(Math.round(x * 1e6));
let n = 0;
const tx = (t: number, parts: Partial<InTx>, payer = W): InTx => ({
  signature: `sig${++n}`.padEnd(12, "x"), slot: n, index: 0, time: T0 + t, failed: false, feePayer: payer, instructions: [], events: [], cpiInstructions: 0, ...parts,
});
const inc = (pos: string, sizeAfter: number, delta: number, coll: number, price: number, fee = 0) => ({
  name: "InstantIncreasePositionEvent",
  fields: { positionKey: pos, positionSizeUsd: u(sizeAfter), sizeUsdDelta: u(delta), collateralUsdDelta: u(coll), price: u(price), feeUsd: u(fee) },
});
const dec = (pos: string, sizeAfter: number, delta: number, paid: number, price: number, pnl: number, fee = 0) => ({
  name: "InstantDecreasePositionEvent",
  fields: { positionKey: pos, positionSizeUsd: u(sizeAfter), sizeUsdDelta: u(delta), transferAmountUsd: u(paid), price: u(price), hasProfit: pnl >= 0, pnlDelta: u(Math.abs(pnl)), feeUsd: u(fee) },
});
const tpsl = (pos: string, req: string, trigger: number, above: boolean, entire = true) => ({
  name: "instantCreateTpsl", accounts: { position: pos, positionRequest: req }, args: { params: { triggerPrice: u(trigger), triggerAboveThreshold: above, entirePosition: entire, sizeUsdDelta: "0" } },
});
const cancel = (pos: string, req: string) => ({ name: "closePositionRequest3", accounts: { position: pos, positionRequest: req }, args: {} });

describe("episodes: synthetic edge cases", () => {
  it("side flip in one transaction: the close ends the long episode, the open starts a short one", () => {
    const eps = buildEpisodes(
      [
        tx(0, { events: [inc(LONG, 100, 100, 10, 50)] }),
        tx(10 * M, { events: [dec(LONG, 0, 100, 12, 51, 2), inc(SHORT, 200, 200, 20, 51)] }),
        tx(20 * M, { events: [dec(SHORT, 0, 200, 19, 51.25, -1)] }),
      ],
      meta,
    );
    expect(eps.map((e) => [e.side, e.status])).toEqual([["long", "closed"], ["short", "closed"]]);
    expect(eps[0]!.closeAt).toBe(eps[1]!.openAt);
    expect(eps[0]!.netPnl).toBeCloseTo(2, 9);
  });

  it("partial exits stay inside the episode; collateral top-ups never start an episode; withdrawals aren't subtracted", () => {
    const eps = buildEpisodes(
      [
        tx(0, { events: [inc(LONG, 100, 100, 10, 50)] }),
        tx(5 * M, { events: [inc(LONG, 100, 0, 5, 49)] }), // top-up: size unchanged
        tx(6 * M, { events: [dec(LONG, 100, 0, 3, 49, 0)] }), // collateral withdrawal
        tx(10 * M, { events: [dec(LONG, 50, 50, 6, 51, 1)] }), // partial exit
        tx(20 * M, { events: [dec(LONG, 0, 50, 7, 52, 2)] }),
      ],
      meta,
    );
    expect(eps).toHaveLength(1);
    const e = eps[0]!;
    expect(e.actions.map((a) => a.type)).toEqual(["open", "collateral_in", "collateral_out", "reduce", "close"]);
    expect(e.collateral).toBe(15); // 10 + 5, the withdrawal not subtracted
    expect(e.netPnl).toBeCloseTo(3 + 6 + 7 - 15, 9);
  });

  it("bad = net PnL ≤ −0.5 × collateral, or liquidated", () => {
    const at = (paid: number) => buildEpisodes([tx(0, { events: [inc(LONG, 100, 100, 10, 50)] }), tx(M, { events: [dec(LONG, 0, 100, paid, 45, -10 + paid)] })], meta)[0]!;
    expect(at(5).bad).toBe(true); // −5 = −0.5 × 10
    expect(at(5.01).bad).toBe(false);
    expect(at(5.01).anyLoss).toBe(true);
    const liq = buildEpisodes(
      [tx(0, { events: [inc(LONG, 100, 100, 10, 50)] }), tx(M, { events: [{ name: "LiquidateFullPositionEvent", fields: { positionKey: LONG, transferAmountUsd: "0", price: u(46), hasProfit: false, pnlDelta: u(8), feeUsd: u(1), liquidationFeeUsd: u(1) } }] })],
      meta,
    )[0]!;
    expect(liq.status).toBe("liquidated");
    expect(liq.bad).toBe(true);
  });

  it("added_to_loser: an add below the long's entry; tracked entry follows Jupiter's convention", () => {
    const eps = buildEpisodes(
      [tx(0, { events: [inc(LONG, 100, 100, 10, 50)] }), tx(M, { events: [inc(LONG, 200, 100, 10, 45)] }), tx(2 * M, { events: [dec(LONG, 0, 200, 20, 45, 0)] })],
      meta,
    );
    const e = eps[0]!;
    expect(e.addedToLoser).toBe(true);
    expect(e.actions[1]!.unrealisedBefore).toBeCloseTo(-10, 9); // 100 × (45 − 50) / 50
    expect(e.actions[2]!.entryBefore).toBeCloseTo(200 / (100 / 50 + 100 / 45), 9);
  });

  it("short stop moved HIGHER is a widening; a stop is a trigger ABOVE price for a short", () => {
    const eps = buildEpisodes(
      [
        tx(0, { events: [inc(SHORT, 100, 100, 10, 50)] }),
        tx(M, { instructions: [tpsl(SHORT, "R1", 52, true)] }),
        tx(3 * M, { instructions: [cancel(SHORT, "R1"), tpsl(SHORT, "R1", 54, true)] }),
        tx(4 * M, { events: [dec(SHORT, 0, 100, 10, 50, 0)] }),
      ],
      meta,
    );
    const e = eps[0]!;
    expect(e.stopAtOpen).toBe(52);
    expect(e.stopWidenings).toEqual([expect.objectContaining({ from: 52, to: 54 })]);
  });

  it("a partial order smaller than the position is not a stop at open", () => {
    const eps = buildEpisodes([tx(0, { events: [inc(LONG, 100, 100, 10, 50)] }), tx(M, { instructions: [{ ...tpsl(LONG, "R1", 45, false, false), args: { params: { triggerPrice: u(45), triggerAboveThreshold: false, entirePosition: false, sizeUsdDelta: u(40) } } }] }), tx(2 * M, { events: [dec(LONG, 0, 100, 10, 50, 0)] })], meta);
    expect(eps[0]!.noStopAtOpen).toBe(true);
  });

  it("a stop after another trader action is not 'at open', even inside 2 minutes", () => {
    const eps = buildEpisodes(
      [tx(0, { events: [inc(LONG, 100, 100, 10, 50)] }), tx(30_000, { events: [inc(LONG, 150, 50, 5, 50)] }), tx(60_000, { instructions: [tpsl(LONG, "R1", 45, false)] }), tx(2 * M, { events: [dec(LONG, 0, 150, 15, 50, 0)] })],
      meta,
    );
    expect(eps[0]!.noStopAtOpen).toBe(true);
  });

  it("false needs a complete history: missing start, unreadable tx, or a stop change from another program → null", () => {
    const missingStart = buildEpisodes([tx(0, { events: [dec(LONG, 0, 100, 10, 50, 0)] })], meta)[0]!;
    expect(missingStart.complete).toBe(false);
    expect(missingStart.netPnl).toBeNull();
    expect(missingStart.noStopAtOpen).toBeNull();

    const unreadable = buildEpisodes([tx(0, { events: [inc(LONG, 100, 100, 10, 50)] }), tx(M, { unreadable: "v1 tx" }), tx(2 * M, { events: [dec(LONG, 0, 100, 10, 50, 0)] })], meta)[0]!;
    expect(unreadable.complete).toBe(false);
    expect(unreadable.noStopAtOpen).toBeNull();
    expect(unreadable.addedToLoser).toBeNull();

    const cpi = buildEpisodes(
      [tx(0, { events: [inc(LONG, 100, 100, 10, 50)] }), tx(M, { events: [{ name: "InstantCreateTpslEvent", fields: { positionKey: LONG, positionRequestKey: "R9" } }] }), tx(2 * M, { events: [dec(LONG, 0, 100, 10, 50, 0)] })],
      meta,
    )[0]!;
    expect(cpi.complete).toBe(false);
    expect(cpi.noStopAtOpen).toBeNull();
  });

  it("a keeper's cancel after the close is a cleanup, not the trader cancelling", () => {
    const eps = buildEpisodes(
      [tx(0, { events: [inc(LONG, 100, 100, 10, 50)] }), tx(M, { instructions: [tpsl(LONG, "R1", 45, false)] }), tx(2 * M, { events: [dec(LONG, 0, 100, 10, 50, 0)] }), tx(2 * M + 5000, { instructions: [cancel(LONG, "R1")] }, "Keeper11111111111111111111111111111111111")],
      meta,
    );
    expect(eps[0]!.stops.map((s) => s.op)).toEqual(["create", "cleanup"]);
  });

  it("a retired instruction (not in today's IDL) closing a stop: the event still retires the order as a keeper cleanup", () => {
    const unknownIx = { name: "unknown(2869d9bcdc2d6d6e)", accounts: {}, args: {} };
    const eps = buildEpisodes(
      [
        tx(0, { events: [inc(LONG, 100, 100, 10, 50)] }),
        tx(M, { instructions: [tpsl(LONG, "R1", 45, false)] }),
        tx(2 * M, { events: [dec(LONG, 0, 100, 10, 50, 0)] }),
        tx(3 * M, { instructions: [unknownIx], events: [{ name: "ClosePositionRequestEvent", fields: { positionRequestKey: "R1", executed: false } }] }, "Keeper11111111111111111111111111111111111"),
      ],
      meta,
    );
    expect(eps[0]!.stops.map((s) => s.op)).toEqual(["create", "cleanup"]);
    expect(eps[0]!.complete).toBe(true);
  });

  it("a decrease request created by an instruction we can't decode makes the episode incomplete", () => {
    const eps = buildEpisodes(
      [
        tx(0, { events: [inc(LONG, 100, 100, 10, 50)] }),
        tx(M, { instructions: [{ name: "unknown(abcd)", accounts: {}, args: {} }], events: [{ name: "CreatePositionRequestEvent", fields: { positionKey: LONG, positionRequestKey: "R7", requestChange: 2 } }] }),
        tx(2 * M, { events: [dec(LONG, 0, 100, 10, 50, 0)] }),
      ],
      meta,
    );
    expect(eps[0]!.complete).toBe(false);
    expect(eps[0]!.noStopAtOpen).toBeNull();
  });
});
