// The doorway's full decision on REAL Jupiter transactions, with the demo rules and context.
import { describe, expect, it } from "vitest";
import { RuleSchema, type Rule } from "@tilt/core";
import { DEMO_RULES, testContext as demoContext } from "./helpers/context";
import { decide, pauseRuleIds } from "../lib/decide";
import { PassBook } from "../lib/pass";
import { loadFixture, toBytes } from "../../../packages/core/test/helpers/fixtures";

const NOW = Date.parse("2026-12-09T15:00:00Z");
const bytes = (name: string) => toBytes(loadFixture(name));
const solLong = { asset: "SOL", side: "long" as const, sizeUsd: 11.024522, entryPrice: 60, collateralUsd: 10 };

describe("decide (demo rules)", () => {
  it("moving the stop further away (58 -> real fixture's stop) is blocked", () => {
    const ctx = demoContext([{ ...solLong, stopPrice: 58 }], NOW, NOW);
    const d = decide([bytes("move-stop-2H2N4sZy.json")], ctx, new PassBook(), NOW);
    expect(d.results[0]!.action.type).toBe("move_stop");
    expect(d.kind).toBe("block");
    expect(d.results[0]!.verdict.fired[0]!.ruleId).toBe("demo-no-looser-stops");
  });

  it("a close always passes", () => {
    const ctx = demoContext([solLong], NOW, NOW);
    expect(decide([bytes("close-9W5ggXPE.json")], ctx, new PassBook(), NOW).kind).toBe("pass");
  });

  it("an open after two losses today is a reminder", () => {
    const ctx = demoContext([], NOW, NOW);
    const d = decide([bytes("open-2D41JoPR.json")], ctx, new PassBook(), NOW);
    expect(d.results[0]!.action.type).toBe("open");
    expect(d.kind).toBe("remind");
  });

  it("an over-5x add pauses; a one-time pass releases it once", () => {
    // Small existing position + the fixture's add -> leverage well above 5x.
    const ctx = demoContext([{ ...solLong, sizeUsd: 133.859281, collateralUsd: 10 }], NOW, NOW);
    const passes = new PassBook();
    const first = decide([bytes("open-2D41JoPR.json")], ctx, passes, NOW);
    expect(first.kind).toBe("pause");

    passes.grant(first.results.map((r) => ({ action: r.action, ruleIds: pauseRuleIds(r.verdict) })), NOW);
    const second = decide([bytes("open-2D41JoPR.json")], ctx, passes, NOW + 10_000);
    expect(second.kind).toBe("remind"); // the pause is lifted; the 2-losses reminder still shows
    expect(second.results[0]!.passed).toBe(true);

    expect(decide([bytes("open-2D41JoPR.json")], ctx, passes, NOW + 20_000).kind).toBe("pause");
  });

  it("a transaction object we don't recognise is unreadable (released), never a guess", () => {
    const d = decide([{ someNewFormat: true } as never], demoContext([], NOW, NOW), new PassBook(), NOW);
    expect(d.kind).toBe("unreadable");
  });

  it("decides in well under 50 ms once the wallet's position addresses are cached", () => {
    const ctx = demoContext([{ ...solLong, stopPrice: 58 }], NOW, NOW);
    const tx = bytes("move-stop-2H2N4sZy.json");
    const cold = performance.now();
    decide([tx], ctx, new PassBook(), NOW);
    const coldMs = performance.now() - cold;
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) decide([tx], ctx, new PassBook(), NOW);
    const warmMs = (performance.now() - t0) / 20;
    console.log(`decide: first call ${coldMs.toFixed(1)} ms, then ${warmMs.toFixed(2)} ms`);
    expect(warmMs).toBeLessThan(50);
  });
});

// Proceed waives only the pause rule(s) the trader saw. The retry is always checked again.
describe("decide: the retry after Proceed", () => {
  const T = "2026-12-09T00:00:00.000Z";
  const rule = (r: Omit<Rule, "createdAt" | "updatedAt">) => RuleSchema.parse({ ...r, createdAt: T, updatedAt: T });
  const thirdLossBlocks = rule({
    id: "third-loss-blocks",
    when: ["open", "add"],
    if: [{ fact: "losses_today", op: ">=", value: 3 }],
    then: "block",
    traderWords: "Three losses and I'm done for the day.",
  });
  const noChasing = rule({
    id: "no-chasing",
    when: ["open", "add"],
    if: [{ fact: "run_up_1h_pct", op: ">", value: 3 }],
    then: "pause",
    traderWords: "Don't chase a pump.",
  });
  const rules = [...DEMO_RULES, thirdLossBlocks, noChasing];
  const tx = () => bytes("open-2D41JoPR.json");

  // The fixture's add on a small SOL long -> leverage above 5x -> only "demo-max-5x" pauses at first.
  const base = () => ({
    ...demoContext([{ ...solLong, sizeUsd: 133.859281, collateralUsd: 10 }], NOW, NOW),
    rules,
    today: { lossesToday: 2, lastLossAt: NOW - 3 * 3_600_000 },
    market: { assets: { SOL: { runUp1hPct: 1 } } },
  });

  /** First click pauses on max-5x; the trader writes a reason and clicks Proceed. */
  function pausedThenProceed() {
    const passes = new PassBook();
    const first = decide([tx()], base(), passes, NOW);
    expect(first.kind).toBe("pause");
    expect(pauseRuleIds(first.results[0]!.verdict)).toEqual(["demo-max-5x"]);
    passes.grant(first.results.map((r) => ({ action: r.action, ruleIds: pauseRuleIds(r.verdict) })), NOW);
    return passes;
  }

  it("(1) same pause rule again -> released, pass used up", () => {
    const passes = pausedThenProceed();
    const retry = decide([tx()], base(), passes, NOW + 5_000);
    expect(retry.kind).toBe("remind"); // pause waived; the demo 2-losses reminder still shows
    expect(retry.results[0]!.passed).toBe(true);
    expect(passes.size(NOW + 5_000)).toBe(0);
  });

  it("after the pass is used, the identical trade pauses again", () => {
    const passes = pausedThenProceed();
    expect(decide([tx()], base(), passes, NOW + 5_000).results[0]!.passed).toBe(true);
    const again = decide([tx()], base(), passes, NOW + 6_000); // same bytes, same context, inside 60 s
    expect(again.kind).toBe("pause");
    expect(again.results[0]!.passed).toBe(false);
  });

  it("(2) retry now breaks a block rule -> blocked, pass kept", () => {
    const passes = pausedThenProceed();
    // A third loss closed meanwhile and the context refreshed.
    const ctx = { ...base(), today: { lossesToday: 3, lastLossAt: NOW - 3 * 3_600_000 } };
    const retry = decide([tx()], ctx, passes, NOW + 5_000);
    expect(retry.kind).toBe("block");
    expect(retry.results[0]!.passed).toBe(false);
    expect(passes.size(NOW + 5_000)).toBe(1);
  });

  it("(3) retry now breaks a different pause rule -> new Slow down for that rule, pass kept", () => {
    const passes = pausedThenProceed();
    // CoinGecko refresh: SOL ran up 4% in the last hour.
    const ctx = { ...base(), market: { assets: { SOL: { runUp1hPct: 4 } } } };
    const retry = decide([tx()], ctx, passes, NOW + 5_000);
    const r = retry.results[0]!;
    expect(retry.kind).toBe("pause");
    expect(r.passed).toBe(false);
    expect(pauseRuleIds(r.verdict)).toEqual(["demo-max-5x", "no-chasing"]);
    expect(r.acknowledged).toEqual(["demo-max-5x"]); // the new card shows only no-chasing
    expect(r.passRefused).toEqual(["new pause rule no-chasing (pass only waives demo-max-5x)"]);
    expect(passes.size(NOW + 5_000)).toBe(1);

    // Proceed on the new card waives both; the next retry goes through.
    passes.grant([{ action: r.action, ruleIds: pauseRuleIds(r.verdict) }], NOW + 6_000);
    const third = decide([tx()], ctx, passes, NOW + 8_000);
    expect(third.kind).toBe("remind");
    expect(third.results[0]!.passed).toBe(true);
  });
});

describe("v3-minimal facts at the click (server engine inputs → computeFacts → check)", () => {
  const cooldown = RuleSchema.parse({
    id: "cooldown-15",
    when: ["open", "add"],
    if: [{ fact: "cooldown_min", op: "<", value: 15 }],
    then: "pause",
    traderWords: "After a loss I wait 15 minutes.",
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
  });
  const ctxWith = (engine: object | undefined) => ({ ...demoContext([], NOW, NOW), rules: [cooldown], engine });

  it("an open 5 min after a losing close pauses; 20 min after passes; no engine inputs → the rule is skipped", () => {
    const open = bytes("open-2D41JoPR.json");
    expect(decide([open], ctxWith({ lastLosingCloseAt: NOW - 5 * 60_000 }), new PassBook(), NOW).kind).toBe("pause");
    expect(decide([open], ctxWith({ lastLosingCloseAt: NOW - 20 * 60_000 }), new PassBook(), NOW).kind).toBe("pass");
    expect(decide([open], ctxWith(undefined), new PassBook(), NOW).kind).toBe("pass");
  });
});
