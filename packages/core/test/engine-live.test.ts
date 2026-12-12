// Layer 2 at click time: the v3-minimal facts through the real path (computeFacts → check),
// at every threshold boundary, for long and short, and with missing inputs (never triggers).
import { describe, expect, it } from "vitest";
import type { Action, ActionType, Side } from "../src/action";
import { computeFacts, type EngineInputs, type FactContext, type FactPosition } from "../src/facts/compute";
import { FACTS, type FactId } from "../src/facts/catalog";
import { check } from "../src/rules/check";
import { DEMO_RULES } from "../src/rules/demo";
import { RuleSchema, type Rule } from "../src/rules/schema";

const NOW = Date.UTC(2026, 11, 12, 12);
const MIN = 60_000;
const T = "2026-12-12T00:00:00.000Z";

const act = (type: ActionType, side: Side, extra: Partial<Action> = {}): Action => ({ venue: "jupiter-perps", type, asset: "SOL", side, contextMissing: false, raw: [], ...extra });
const pos = (side: Side, extra: Partial<FactPosition> = {}): FactPosition => ({ asset: "SOL", side, sizeUsd: 1000, entryPrice: 100, collateralUsd: 100, ...extra });
const ctx = (engine: EngineInputs | undefined, extra: Partial<FactContext> = {}): FactContext => ({ now: NOW, positions: [], accountValueUsd: 10_000, prices: { SOL: 100 }, engine, ...extra });
const rule = (fact: FactId, op: ">" | ">=" | "<" | "<=" | "=", value: number | boolean | string, then: "remind" | "pause" | "block", when: Rule["when"]): Rule =>
  RuleSchema.parse({ id: `r-${fact}`, when, if: [{ fact, op, value }], then, traderWords: "test", createdAt: T, updatedAt: T });
const verdict = (a: Action, c: FactContext, r: Rule) => check(computeFacts(a, c), [r]);

describe("cool-down (pause < 15 min)", () => {
  const r = rule("cooldown_min", "<", 15, "pause", ["open", "add"]);
  it("14.9 min after a losing close pauses; 15.0 does not", () => {
    expect(verdict(act("open", "long", { sizeUsd: 500, collateralUsd: 50 }), ctx({ lastLosingCloseAt: NOW - 14.9 * MIN }), r).verdict).toBe("pause");
    expect(verdict(act("open", "long", { sizeUsd: 500, collateralUsd: 50 }), ctx({ lastLosingCloseAt: NOW - 15 * MIN }), r).verdict).toBe("pass");
  });
  it("no losing close on record, or no data: never triggers", () => {
    for (const e of [{ lastLosingCloseAt: null }, {}, undefined]) {
      const v = verdict(act("open", "short", { sizeUsd: 500, collateralUsd: 50 }), ctx(e), r);
      expect(v.verdict).toBe("pass");
      expect(v.skipped.map((s) => s.ruleId)).toEqual(["r-cooldown_min"]);
    }
  });
});

describe("size: risk_pct with a stop (remind > 2%, pause > 5%), capital committed without one", () => {
  // Add $1,000 to a $1,000 position at the entry price: entry stays 100; stop 10% away.
  // Risk = 2000 × 0.10 + 2000 × 0.0012 = $202.40.
  const add = (side: Side) => act("add", side, { sizeUsd: 1000, collateralUsd: 100 });
  const withStop = (side: Side) => [pos(side, { stopPrice: side === "long" ? 90 : 110 })];
  const remind = rule("risk_pct", ">", 2, "remind", ["open", "add"]);
  const pause = rule("risk_pct", ">", 5, "pause", ["open", "add"]);
  for (const side of ["long", "short"] as const) {
    it(`${side}: 1.99% passes, 2.01% reminds; 4.99% reminds only, 5.01% pauses`, () => {
      const at = (pct: number) => ctx({}, { positions: withStop(side), accountValueUsd: 202.4 / (pct / 100) });
      expect(computeFacts(add(side), at(2.01)).values.risk_pct).toBeCloseTo(2.01, 9);
      expect(verdict(add(side), at(1.99), remind).verdict).toBe("pass");
      expect(verdict(add(side), at(2.01), remind).verdict).toBe("remind");
      expect(verdict(add(side), at(4.99), pause).verdict).toBe("pass");
      expect(verdict(add(side), at(5.01), pause).verdict).toBe("pause");
      expect(computeFacts(add(side), at(3)).values.collateral_exposure_pct).toBeUndefined(); // never both
    });
  }
  it("no stop: collateral_exposure_pct (capital committed), and no risk_pct", () => {
    const f = computeFacts(act("open", "long", { sizeUsd: 1000, collateralUsd: 300 }), ctx({})).values;
    expect(f.collateral_exposure_pct).toBeCloseTo(3, 12);
    expect(f.risk_pct).toBeUndefined();
  });
  it("account value missing, zero or negative: neither fact, rules skipped", () => {
    for (const accountValueUsd of [undefined, 0, -5, Number.NaN]) {
      const f = computeFacts(add("long"), ctx({}, { positions: withStop("long"), accountValueUsd })).values;
      expect(f.risk_pct).toBeUndefined();
      expect(f.collateral_exposure_pct).toBeUndefined();
    }
  });
});

describe("chase_z (remind > 2)", () => {
  const r = rule("chase_z", ">", 2, "remind", ["open", "add"]);
  const sigmaFor = (z: number) => Math.log(1.02) / z; // a 2% move in my direction
  const at = (side: Side, z: number): FactContext =>
    ctx({ weather: { SOL: { volatility: "normal", trend: "ranging", mood: "neutral", sigma: sigmaFor(z), hourAt: NOW - H } }, price60mAgo: { SOL: { price: side === "long" ? 100 : 102, at: NOW - 60 * MIN, source: "1m" } } }, { prices: { SOL: side === "long" ? 102 : 100 } });
  for (const side of ["long", "short"] as const) {
    it(`${side}: z 1.99 passes, 2.01 reminds`, () => {
      const open = act("open", side, { sizeUsd: 500, collateralUsd: 50 });
      expect(computeFacts(open, at(side, 2.01)).values.chase_z).toBeCloseTo(side === "long" ? 2.01 : (Math.log(102 / 100) / sigmaFor(2.01)), 9);
      expect(verdict(open, at(side, 1.99), r).verdict).toBe("pass");
      expect(verdict(open, at(side, 2.01), r).verdict).toBe("remind");
    });
  }
  it("trading against the move gives a negative z; σ ≤ 1e-6 or no price an hour ago → unknown", () => {
    const shortIntoRise = computeFacts(act("open", "short", { sizeUsd: 500, collateralUsd: 50 }), ctx({ weather: { SOL: { volatility: null, trend: null, mood: null, sigma: 0.01, hourAt: 0 } }, price60mAgo: { SOL: { price: 100, at: 0, source: "5m" } } }, { prices: { SOL: 102 } })).values.chase_z!;
    expect(shortIntoRise).toBeLessThan(0);
    const tiny = computeFacts(act("open", "long", { sizeUsd: 500, collateralUsd: 50 }), ctx({ weather: { SOL: { volatility: null, trend: null, mood: null, sigma: 1e-6, hourAt: 0 } }, price60mAgo: { SOL: { price: 100, at: 0, source: "1m" } } }, { prices: { SOL: 102 } }));
    expect(tiny.values.chase_z).toBeUndefined();
    expect(computeFacts(act("open", "long", { sizeUsd: 500, collateralUsd: 50 }), ctx({})).values.chase_z).toBeUndefined();
  });
});
const H = 60 * MIN;

describe("stop discipline (no stop at open remind; widened under water block; added to loser block)", () => {
  it("no_stop_at_open: an open with no stop in the transaction; unknown when positions are missing", () => {
    expect(computeFacts(act("open", "long", { sizeUsd: 500, collateralUsd: 50 }), ctx({})).values.no_stop_at_open).toBe(true);
    expect(computeFacts(act("open", "long", { sizeUsd: 500, collateralUsd: 50, contextMissing: true }), ctx({})).values.no_stop_at_open).toBeUndefined();
  });

  const block = rule("stop_widened_underwater", "=", true, "block", ["move_stop"]);
  const move = (side: Side, from: number, to: number) => act("move_stop", side, { stopPrice: to, prevStopPrice: from });
  it("long: widening 90 → 85 while under water (price 95 < entry 100) blocks; above entry it doesn't", () => {
    expect(verdict(move("long", 90, 85), ctx({}, { positions: [pos("long", { stopPrice: 90 })], prices: { SOL: 95 } }), block).verdict).toBe("block");
    expect(verdict(move("long", 90, 85), ctx({}, { positions: [pos("long", { stopPrice: 90 })], prices: { SOL: 105 } }), block).verdict).toBe("pass");
  });
  it("short: widening 110 → 115 while under water (price 105 > entry 100) blocks", () => {
    expect(verdict(move("short", 110, 115), ctx({}, { positions: [pos("short", { stopPrice: 110 })], prices: { SOL: 105 } }), block).verdict).toBe("block");
    expect(verdict(move("short", 110, 115), ctx({}, { positions: [pos("short", { stopPrice: 110 })], prices: { SOL: 95 } }), block).verdict).toBe("pass");
  });
  it("a tighter stop is never blocked, under water or not (safety gate)", () => {
    const v = verdict(move("long", 90, 93), ctx({}, { positions: [pos("long", { stopPrice: 90 })], prices: { SOL: 95 } }), block);
    expect(v.verdict).toBe("pass");
    expect(computeFacts(move("short", 110, 107), ctx({}, { positions: [pos("short", { stopPrice: 110 })], prices: { SOL: 105 } })).values.stop_widened_underwater).toBe(false);
  });
  it("widening with no position or price: unknown, never a block", () => {
    const v = verdict(move("long", 90, 85), ctx({}, { positions: [], prices: {} }), block);
    expect(v.verdict).toBe("pass");
    expect(v.skipped).toHaveLength(1);
  });

  const loser = rule("added_to_loser", "=", true, "block", ["add"]);
  it("added_to_loser: long add below entry blocks, short add above entry blocks; otherwise passes", () => {
    const add = (side: Side) => act("add", side, { sizeUsd: 100, collateralUsd: 10 });
    expect(verdict(add("long"), ctx({}, { positions: [pos("long")], prices: { SOL: 99.99 } }), loser).verdict).toBe("block");
    expect(verdict(add("long"), ctx({}, { positions: [pos("long")], prices: { SOL: 100 } }), loser).verdict).toBe("pass");
    expect(verdict(add("short"), ctx({}, { positions: [pos("short")], prices: { SOL: 100.01 } }), loser).verdict).toBe("block");
    expect(verdict(add("short"), ctx({}, { positions: [pos("short")], prices: { SOL: 99 } }), loser).verdict).toBe("pass");
  });
  it("exits are never blocked by any of these", () => {
    for (const type of ["close", "reduce"] as const) {
      const v = check(computeFacts(act(type, "long", { sizeUsd: 100 }), ctx({ lastLosingCloseAt: NOW - MIN })), [rule("cooldown_min", "<", 15, "block", ["open", "add"]), block, loser]);
      expect(v.verdict).toBe("pass");
    }
  });
});

describe("size ratio, daily damage, weather", () => {
  it("size_ratio needs 5 earlier openings and uses the last 19", () => {
    const open = act("open", "long", { sizeUsd: 600, collateralUsd: 60 });
    expect(computeFacts(open, ctx({ previousOpenings: [100, 100, 100, 100] })).values.size_ratio).toBeUndefined();
    expect(computeFacts(open, ctx({ previousOpenings: [100, 200, 300, 400, 500] })).values.size_ratio).toBe(2);
    expect(computeFacts(open, ctx({ previousOpenings: [...Array(10).fill(1e6), ...Array(19).fill(300)] })).values.size_ratio).toBe(2);
  });
  it("day_loss_pct = today's net realised loss ÷ account value first seen today; unknown until seen", () => {
    const open = act("open", "long", { sizeUsd: 500, collateralUsd: 50 });
    const today = { lossesToday: 2, realisedUsd: -30 };
    expect(computeFacts(open, ctx({ dayStart: { accountValueUsd: 1000, firstSeenAt: NOW - H } }, { today })).values.day_loss_pct).toBeCloseTo(3, 12);
    expect(computeFacts(open, ctx({ dayStart: { accountValueUsd: 1000, firstSeenAt: NOW - H } }, { today: { lossesToday: 0, realisedUsd: 25 } })).values.day_loss_pct).toBe(0);
    expect(computeFacts(open, ctx({}, { today })).values.day_loss_pct).toBeUndefined();
  });
  it("volatility / trend / mood come from the asset's weather; missing → unknown", () => {
    const open = act("open", "long", { sizeUsd: 500, collateralUsd: 50 });
    const f = computeFacts(open, ctx({ weather: { SOL: { volatility: "high", trend: "down", mood: "extreme_fear", sigma: 0.01, hourAt: 0 } } })).values;
    expect([f.volatility, f.trend, f.mood]).toEqual(["high", "down", "extreme_fear"]);
    const unknown = computeFacts(open, ctx({ weather: { SOL: { volatility: null, trend: null, mood: null, sigma: null, hourAt: 0 } } })).values;
    expect([unknown.volatility, unknown.trend, unknown.mood]).toEqual([undefined, undefined, undefined]);
  });
});

describe("compatibility", () => {
  it("engine inputs never change a legacy fact; the demo rules give the same verdicts", () => {
    const actions = [act("open", "long", { sizeUsd: 800, collateralUsd: 100 }), act("move_stop", "long", { stopPrice: 85, prevStopPrice: 90 }), act("add", "short", { sizeUsd: 100, collateralUsd: 10 })];
    const base = ctx(undefined, { positions: [pos("long", { stopPrice: 90 }), pos("short")], today: { lossesToday: 2, lastLossAt: NOW - 5 * MIN } });
    const full: EngineInputs = { lastLosingCloseAt: NOW - MIN, previousOpenings: [1, 2, 3, 4, 5], dayStart: { accountValueUsd: 1, firstSeenAt: 0 }, weather: { SOL: { volatility: "high", trend: "up", mood: "greed", sigma: 0.01, hourAt: 0 } }, price60mAgo: { SOL: { price: 90, at: 0, source: "1m" } } };
    const legacy = (Object.keys(FACTS) as FactId[]).filter((id) => !FACTS[id].verified);
    for (const a of actions) {
      const before = computeFacts(a, base);
      const after = computeFacts(a, { ...base, engine: full });
      for (const id of legacy) expect(after.values[id]).toEqual(before.values[id]);
      expect(check(after, DEMO_RULES).verdict).toBe(check(before, DEMO_RULES).verdict);
    }
  });
  it("every verified fact is new, and the 8 overlapping old facts are marked legacy", () => {
    expect((Object.keys(FACTS) as FactId[]).filter((id) => FACTS[id].legacy)).toEqual([
      "risk_pct_of_account", "adding_to_loser", "losses_today", "minutes_since_last_loss", "run_up_1h_pct", "run_up_4h_pct", "stop_vs_volatility", "funding_crowding_pct",
    ]);
    expect((Object.keys(FACTS) as FactId[]).filter((id) => FACTS[id].verified)).toHaveLength(12);
  });
});

describe("click-time speed", () => {
  it("computeFacts + check with engine inputs: p95 well under 1 ms", () => {
    const rules = [...DEMO_RULES, rule("chase_z", ">", 2, "remind", ["open", "add"]), rule("risk_pct", ">", 2, "remind", ["open", "add"]), rule("cooldown_min", "<", 15, "pause", ["open", "add"])];
    const c = ctx({ lastLosingCloseAt: NOW - 20 * MIN, previousOpenings: Array(19).fill(500), dayStart: { accountValueUsd: 1e4, firstSeenAt: 0 }, weather: { SOL: { volatility: "high", trend: "up", mood: "greed", sigma: 0.008, hourAt: 0 } }, price60mAgo: { SOL: { price: 98, at: 0, source: "1m" } } }, { positions: [pos("long", { stopPrice: 90 })], today: { lossesToday: 1, realisedUsd: -10 } });
    const a = act("add", "long", { sizeUsd: 300, collateralUsd: 30 });
    const times: number[] = [];
    for (let i = 0; i < 2000; i++) {
      const t0 = performance.now();
      check(computeFacts(a, c), rules);
      times.push(performance.now() - t0);
    }
    times.sort((x, y) => x - y);
    const p50 = times[1000]!, p95 = times[1900]!;
    console.log(`click evaluation: p50 ${(p50 * 1000).toFixed(1)} µs, p95 ${(p95 * 1000).toFixed(1)} µs`);
    expect(p95).toBeLessThan(1);
  });
});
