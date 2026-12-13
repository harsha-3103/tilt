// The server's answer -> the doorway's context, and when a local position update gives way.
import { describe, expect, it } from "vitest";
import { DEMO_RULES } from "@tilt/core";
import { LOCAL_HOLD_MS, toDoorwayContext, withLocalPositions, type ServerContext } from "../lib/sync";

const T = Date.parse("2026-12-09T15:00:00Z");
const serverPos = { asset: "SOL", side: "long" as const, sizeUsd: 100, entryPrice: 60, collateralUsd: 10 };
const body: ServerContext = {
  context: { now: T, positions: [serverPos], accountValueUsd: 1234, prices: { SOL: 61 }, today: { lossesToday: 1 } },
  rules: DEMO_RULES,
  notes: { accountValue: "approximate" },
  attribution: "Data by Coingecko API",
};

describe("toDoorwayContext", () => {
  it("copies the facts and rules across, marked as real (not demo)", () => {
    const c = toDoorwayContext(body, T + 500);
    expect(c).toMatchObject({ demo: false, accountValueUsd: 1234, prices: { SOL: 61 }, positions: [serverPos], sentAt: T + 500 });
    expect(c.rules).toBe(DEMO_RULES);
  });

  it("passes the v3-minimal engine inputs through; an older server without them leaves them unknown", () => {
    const engine = { lastLosingCloseAt: T - 60_000, previousOpenings: [100, 200] };
    expect(toDoorwayContext({ ...body, context: { ...body.context, engine } }, T).engine).toBe(engine);
    expect(toDoorwayContext(body, T).engine).toBeUndefined();
  });

  it("missing on the server stays missing (never filled in)", () => {
    const c = toDoorwayContext({ context: { now: T }, rules: [] }, T);
    expect(c.positions).toBeUndefined();
    expect(c.accountValueUsd).toBeUndefined();
  });
});

describe("withLocalPositions", () => {
  const server = toDoorwayContext(body, T);
  const local = { positions: [{ ...serverPos, stopPrice: 58 }], at: T };

  it("no local update: the server's positions", () => {
    expect(withLocalPositions(server, T, undefined)).toEqual({ context: server, keepLocal: false });
  });

  it("a refresh that started right after the trade can't know about it yet: local wins", () => {
    const r = withLocalPositions(server, T + 2_000, local);
    expect(r.keepLocal).toBe(true);
    expect(r.context.positions![0]!.stopPrice).toBe(58);
    expect(r.context.prices).toEqual({ SOL: 61 }); // everything else is the server's
  });

  it("the next refresh after the hold window: the server's truth, and the local copy is dropped", () => {
    const r = withLocalPositions(server, T + LOCAL_HOLD_MS, local);
    expect(r.keepLocal).toBe(false);
    expect(r.context.positions![0]!.stopPrice).toBeUndefined();
  });
});
