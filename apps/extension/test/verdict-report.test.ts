// What the doorway reports for each decision, on real transactions with the demo rules.
import { describe, expect, it } from "vitest";
import { decide } from "../lib/decide";
import { testContext as demoContext } from "./helpers/context";
import { PassBook } from "../lib/pass";
import { verdictReport, worthReporting } from "../lib/verdict-report";
import { loadFixture, toBytes } from "../../../packages/core/test/helpers/fixtures";

const NOW = Date.parse("2026-12-09T15:00:00Z");
const bytes = (name: string) => toBytes(loadFixture(name));
const solLong = { asset: "SOL", side: "long" as const, sizeUsd: 11.024522, entryPrice: 60, collateralUsd: 10, stopPrice: 58 };

describe("verdictReport", () => {
  it("a blocked looser stop: the action without raw bytes, the rule that fired, the choice", () => {
    const d = decide([bytes("move-stop-2H2N4sZy.json")], demoContext([solLong], NOW, NOW), new PassBook(), NOW);
    const r = verdictReport(d, "cancelled", NOW);
    expect(r.verdict).toBe("block");
    expect(r.choice).toBe("cancelled");
    expect(r.decidedAt).toBe("2026-12-09T15:00:00.000Z");
    expect(r.actions[0]).toMatchObject({ type: "move_stop", asset: "SOL" });
    expect(r.actions[0]).not.toHaveProperty("raw");
    expect(r.fired.map((f) => f.ruleId)).toEqual(["demo-no-looser-stops"]);
    expect(r).not.toHaveProperty("reason");
  });

  it("proceeded carries the trader's reason", () => {
    const d = decide([bytes("open-2D41JoPR.json")], demoContext([], NOW, NOW), new PassBook(), NOW);
    expect(verdictReport(d, "proceeded", NOW, "planned entry, stop at 55").reason).toBe("planned entry, stop at 55");
  });

  it("the report survives JSON (it travels by postMessage and fetch)", () => {
    const d = decide([bytes("open-2D41JoPR.json")], demoContext([], NOW, NOW), new PassBook(), NOW);
    const r = verdictReport(d, "released", NOW);
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });

  it("a request with no Perps trade in it isn't reported; an unreadable one is", () => {
    expect(worthReporting({ kind: "pass", results: [], txs: [] })).toBe(false);
    expect(worthReporting({ kind: "unreadable", results: [], txs: [], error: "bad bytes" })).toBe(true);
  });
});
