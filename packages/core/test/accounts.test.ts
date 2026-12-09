// Position + PositionRequest accounts, from real mainnet account bytes (test/fixtures/accounts,
// saved by `pnpm fetch:account-fixtures`). Shapes: the test wallet's own (now empty) SOL long, and
// other traders' positions with a stop, a target, and limit orders to add.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  attachOrders,
  decodePosition,
  decodeTriggerOrder,
  triggerKind,
  type OnchainPosition,
  type TriggerOrder,
} from "../src/adapters/jupiter/accounts";

const DIR = new URL("./fixtures/accounts/", import.meta.url);
function load(file: string) {
  const { accounts } = JSON.parse(readFileSync(new URL(file, DIR), "utf8")) as { accounts: { address: string; base64: string }[] };
  const [p, ...reqs] = accounts.map((a) => ({ address: a.address, bytes: Buffer.from(a.base64, "base64") }));
  const position = decodePosition(p!.address, p!.bytes);
  const orders = reqs.map((r) => decodeTriggerOrder(r.address, r.bytes)).filter((o): o is TriggerOrder => !!o);
  return { position, orders, requestCount: reqs.length };
}

describe("decodePosition", () => {
  it("reads the test wallet's SOL long account (closed: size 0, the account stays for the next trade)", () => {
    const { position } = load("wallet-positions.json");
    expect(position).toMatchObject({
      address: "2R5yXLkPLbHCkRcMVXLLRs9eXYoXFCeSUFgaeKK2ir5Q",
      owner: "3kbKk6aTFXGVTbctiBjH3ndfMqDFz8yJonKSCGF9U2hW",
      asset: "SOL",
      side: "long",
      sizeUsd: 0,
      collateralUsd: 0,
    });
    // Empty positions are not open positions.
    expect(attachOrders([position], [])).toEqual([]);
  });

  it("reads an open BTC long: size, collateral, entry in USD", () => {
    const { position } = load("position-with-stop.json");
    expect(position).toMatchObject({ asset: "BTC", side: "long", sizeUsd: 254.712941, entryPrice: 44579.598302 });
    expect(position.collateralUsd).toBeGreaterThan(0);
  });

  it("refuses bytes that aren't a Position account", () => {
    const { bytes } = { bytes: Buffer.from(load("position-with-stop.json").position.address) };
    expect(() => decodePosition("x", bytes)).toThrow(/not a Jupiter Perps Position/);
  });
});

describe("stop vs target: from triggerAboveThreshold + side, never from the current price", () => {
  it("long: below = stop, above = target; short: reversed", () => {
    expect(triggerKind("long", false)).toBe("stop");
    expect(triggerKind("long", true)).toBe("target");
    expect(triggerKind("short", true)).toBe("stop");
    expect(triggerKind("short", false)).toBe("target");
  });

  it("a real full-position stop on a BTC long", () => {
    const { position, orders } = load("position-with-stop.json");
    const [p] = attachOrders([position], orders);
    expect(p).toMatchObject({ stopPrice: 44579, partialOrders: [] });
    expect(p!.targetPrice).toBeUndefined();
  });

  it("a real full-position target on an ETH long", () => {
    const { position, orders } = load("position-with-target.json");
    const [p] = attachOrders([position], orders);
    expect(p).toMatchObject({ targetPrice: 2996, partialOrders: [] });
    expect(p!.stopPrice).toBeUndefined();
  });

  it("the label holds even after price moves past the trigger (a long's stop stays a stop)", () => {
    const { position, orders } = load("position-with-stop.json");
    // The stop sits at $44,579; whatever the market does, the account data doesn't change.
    const [p] = attachOrders([{ ...position, entryPrice: 40_000 }], orders);
    expect(p!.stopPrice).toBe(44579);
  });

  it("limit orders to ADD (Trigger + Increase) are not stops or targets", () => {
    const { position, orders, requestCount } = load("position-with-limit-order.json");
    expect(requestCount).toBe(5); // five real limit orders at $48-52 below a SOL long
    expect(orders).toEqual([]);
    const [p] = attachOrders([position], orders);
    expect(p!.stopPrice).toBeUndefined();
    expect(p!.targetPrice).toBeUndefined();
  });
});

describe("attachOrders: several orders on one position", () => {
  const long: OnchainPosition = { address: "P", owner: "O", asset: "SOL", side: "long", sizeUsd: 100, collateralUsd: 20, entryPrice: 60, openTime: 0, updateTime: 0 };
  const short: OnchainPosition = { ...long, address: "S", side: "short" };
  const order = (position: string, triggerPrice: number, triggerAboveThreshold: boolean, entirePosition = true): TriggerOrder => ({
    address: `${position}-${triggerPrice}`,
    position,
    triggerPrice,
    triggerAboveThreshold,
    entirePosition,
  });

  it("the stop and target that trigger FIRST count (long: highest stop, lowest target)", () => {
    const [p] = attachOrders([long], [order("P", 50, false), order("P", 55, false), order("P", 70, true), order("P", 65, true)]);
    expect(p).toMatchObject({ stopPrice: 55, targetPrice: 65 });
  });

  it("short: lowest stop, highest target", () => {
    const [p] = attachOrders([short], [order("S", 70, true), order("S", 66, true), order("S", 50, false), order("S", 55, false)]);
    expect(p).toMatchObject({ stopPrice: 66, targetPrice: 55 });
  });

  it("partial stops are listed but don't count as the stop", () => {
    const [p] = attachOrders([long], [order("P", 55, false, false)]);
    expect(p!.stopPrice).toBeUndefined();
    expect(p!.partialOrders).toEqual([{ kind: "stop", triggerPrice: 55 }]);
  });

  it("orders for other positions are ignored", () => {
    const [p] = attachOrders([long], [order("someone-else", 55, false)]);
    expect(p!.stopPrice).toBeUndefined();
  });
});
