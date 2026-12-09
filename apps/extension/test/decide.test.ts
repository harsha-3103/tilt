// The doorway's full decision on REAL Jupiter transactions, with the demo rules and context.
import { describe, expect, it } from "vitest";
import { demoContext } from "../lib/demo";
import { decide } from "../lib/decide";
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

    passes.grant(first.results.map((r) => r.action), NOW);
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
