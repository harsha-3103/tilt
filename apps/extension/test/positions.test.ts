// TEMPORARY position tracking: the doorway's cached positions follow the trades the wallet signed.
import { describe, expect, it } from "vitest";
import type { Action } from "@tilt/core";
import { applySigned } from "../lib/positions";

const prices = { SOL: 60 };
const act = (type: Action["type"], extra: Partial<Action> = {}): Action => ({
  venue: "jupiter-perps",
  type,
  asset: "SOL",
  side: "long",
  contextMissing: false,
  raw: [],
  ...extra,
});

describe("applySigned", () => {
  it("open -> stop at 58 -> stop moved to 55 -> close", () => {
    let p = applySigned([], [act("open", { sizeUsd: 300, collateralUsd: 50 })], prices);
    expect(p).toEqual([{ asset: "SOL", side: "long", sizeUsd: 300, entryPrice: 60, collateralUsd: 50 }]);
    p = applySigned(p, [act("set_stop", { stopPrice: 58 })], prices);
    expect(p[0]!.stopPrice).toBe(58);
    p = applySigned(p, [act("move_stop", { stopPrice: 55, prevStopPrice: 58 })], prices);
    expect(p[0]!.stopPrice).toBe(55);
    p = applySigned(p, [act("set_target", { targetPrice: 70 })], prices);
    expect(p[0]!.targetPrice).toBe(70);
    expect(applySigned(p, [act("close")], prices)).toEqual([]);
  });

  it("open + stop in one transaction", () => {
    const p = applySigned([], [act("open", { sizeUsd: 100, collateralUsd: 20 }), act("set_stop", { stopPrice: 57 })], prices);
    expect(p[0]).toMatchObject({ sizeUsd: 100, stopPrice: 57 });
  });

  it("add averages the entry; reduce shrinks size and collateral", () => {
    let p = applySigned([], [act("open", { sizeUsd: 100, collateralUsd: 20 })], { SOL: 60 });
    p = applySigned(p, [act("add", { sizeUsd: 100, collateralUsd: 20 })], { SOL: 50 });
    expect(p[0]).toMatchObject({ sizeUsd: 200, entryPrice: 55, collateralUsd: 40 });
    p = applySigned(p, [act("reduce", { sizeUsd: 50 })], prices);
    expect(p[0]).toMatchObject({ sizeUsd: 150, collateralUsd: 30 });
  });

  it("never changes anything for an unknown market or an unreadable action", () => {
    const start = [{ asset: "SOL", side: "long" as const, sizeUsd: 100, entryPrice: 60 }];
    expect(applySigned(start, [act("close", { asset: "unknown" })], prices)).toEqual(start);
    expect(applySigned(start, [act("unknown")], prices)).toEqual(start);
  });

  it("doesn't change the list it was given", () => {
    const start = [{ asset: "SOL", side: "long" as const, sizeUsd: 100, entryPrice: 60 }];
    applySigned(start, [act("set_stop", { stopPrice: 58 })], prices);
    expect(start[0]).not.toHaveProperty("stopPrice");
  });
});
