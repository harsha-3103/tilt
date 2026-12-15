// The 15 Dec failure, end to end through the doorway's real decision, on the REAL transactions:
// leverage rules on USDC-paid opens, and "never silent" when a trade goes through unchecked.
import { describe, expect, it } from "vitest";
import { RuleSchema, type Outcome, type Rule } from "@tilt/core";
import { decide } from "../lib/decide";
import { PassBook } from "../lib/pass";
import { uncheckedNote } from "../lib/unchecked";
import { verdictReport } from "../lib/verdict-report";
import type { DoorwayContext } from "../lib/messages";
import { loadFixture, toBytes } from "../../../packages/core/test/helpers/fixtures";

const T = "2026-12-15T00:00:00.000Z";
const NOW = Date.parse("2026-12-15T16:33:00Z");
const ELEVEN_X = "open-preswap-usdc-64yTccYf.json"; // $129.97 on $11.03 USDC, SOL long
const ONE_X = "open-preswap-usdc-GGTan68x.json"; // $12.75 on $11.61 USDC

const levRule = (max: number, then: Outcome): Rule =>
  RuleSchema.parse({ id: `lev-${max}`, when: ["open", "add"], if: [{ fact: "leverage", op: ">", value: max }], then, traderWords: `never above ${max}x`, createdAt: T, updatedAt: T });
const ctx = (rules: Rule[], over: Partial<DoorwayContext> = {}): DoorwayContext => ({ state: "ok", rules, positions: [], prices: { SOL: 55.2 }, sentAt: NOW, ...over });
const run = (fixture: string, c: DoorwayContext | undefined) => decide([toBytes(loadFixture(fixture))], c, new PassBook(), NOW);

describe("leverage rules on the real 15 Dec USDC-paid opens", () => {
  it("2x BLOCK rule + the 11.8x open -> BLOCKED", () => {
    const d = run(ELEVEN_X, ctx([levRule(2, "block")]));
    expect(d.kind).toBe("block");
    expect(d.results[0]!.action.leverage).toBeCloseTo(11.78, 2);
    expect(d.results[0]!.verdict.fired[0]!.reason).toContain("$129.97 size on $11.03 collateral");
  });

  it("3x REMIND rule + the 11.8x open -> a reminder card (released)", () => {
    const d = run(ELEVEN_X, ctx([levRule(3, "remind")]));
    expect(d.kind).toBe("remind");
    expect(uncheckedNote(d, ctx([]))).toBeUndefined(); // fully checked: no extra note
  });

  it("2x and 3x block rules + the 1.1x open -> pass, nothing skipped", () => {
    const c = ctx([levRule(2, "block"), levRule(3, "block")]);
    const d = run(ONE_X, c);
    expect(d.kind).toBe("pass");
    expect(uncheckedNote(d, c)).toBeUndefined();
  });
});

describe("never silent", () => {
  it("leverage unknown (no SOL price): released, and the trader is TOLD which rule wasn't checked", () => {
    const c = ctx([levRule(2, "block")], { prices: {} });
    const d = run(ELEVEN_X, c);
    expect(d.kind).toBe("pass");
    const note = uncheckedNote(d, c)!;
    expect(note.text).toMatch(/couldn't check this trade against 1 of your rules \(leverage after this trade unknown\), so it was let through/);
    expect(note.skipped.map((s) => s.ruleId)).toEqual(["lev-2"]);
    // ...and the verdict record keeps which rules were skipped.
    expect(verdictReport(d, "released", NOW, undefined, note.skipped).skipped).toEqual(note.skipped);
  });

  it("signed out: says the trade wasn't checked", () => {
    const c: DoorwayContext = { state: "signed-out", rules: [], sentAt: NOW };
    expect(uncheckedNote(run(ELEVEN_X, c), c)!.text).toMatch(/isn't connected, so this trade wasn't checked/);
    expect(uncheckedNote(run(ELEVEN_X, undefined), undefined)!.text).toMatch(/isn't connected/);
  });

  it("rules not loaded yet: says so", () => {
    const c: DoorwayContext = { state: "syncing", rules: [], sentAt: NOW };
    expect(uncheckedNote(run(ELEVEN_X, c), c)!.text).toMatch(/hadn't loaded your rules yet/);
  });

  it("an undecodable transaction: says it couldn't read it", () => {
    const c = ctx([levRule(2, "block")]);
    const d = decide([{ someNewFormat: true } as never], c, new PassBook(), NOW);
    expect(d.kind).toBe("unreadable");
    expect(uncheckedNote(d, c)!.text).toMatch(/couldn't read this trade, so it was let through unchecked/);
  });

  it("a block already stops the trade: no extra note", () => {
    const c = ctx([levRule(2, "block")]);
    expect(uncheckedNote(run(ELEVEN_X, c), c)).toBeUndefined();
  });
});
