// My rules: numbers, "covered by #N" and ladder lines (lib/rule-list.ts).
import { describe, expect, it } from "vitest";
import type { Rule } from "@tilt/core";
import { ruleListView } from "../lib/rule-list";

const T = "2026-12-01T00:00:00.000Z";
const lev = (id: string, value: number, then: Rule["then"]): Rule => ({ id, when: ["open", "add"], if: [{ fact: "leverage", op: ">", value }], then, traderWords: "", createdAt: T, updatedAt: T });

describe("ruleListView", () => {
  it("numbers active rules, marks the covered one, and draws the ladder", () => {
    const rows = [
      { id: "p4", rule: lev("p4", 4, "pause") },
      { id: "off", status: "disabled" as const, rule: lev("off", 2, "block") },
      { id: "r5", rule: lev("r5", 5, "remind") },
      { id: "b6", rule: lev("b6", 6, "block") },
    ];
    const v = ruleListView(rows);
    expect([...v.number]).toEqual([["p4", 1], ["r5", 2], ["b6", 3]]);
    expect([...v.coveredBy]).toEqual([["r5", 1]]);
    expect(v.ladders).toEqual(["Leverage: 4–6x pause · above 6x block"]);
  });
});
