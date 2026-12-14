// Receipts: the one line from the trader's record shown on a card. Built from the demo findings
// (a real engine run on the synthetic wallet), with single tests edited to hit each label.
import { describe, expect, it } from "vitest";
import DEMO from "../demo/findings.json";
import { FACTS } from "../src/facts/catalog";
import { FINDING_TAIL, OBSERVATION_ONLY_NOTE } from "../src/engine/record/engine";
import type { Findings, TestFinding } from "../src/engine/findings";
import { RECEIPT_OBSERVATION_ONLY, RECEIPT_TESTS, receiptLine, receiptsByFact } from "../src/engine/receipts";

const findings = DEMO.findings as unknown as Findings;
const t1 = findings.tests.find((t) => t.id === "T1")!;
const edit = (patch: Partial<TestFinding>): TestFinding => ({ ...t1, ...patch });

describe("RECEIPT_TESTS", () => {
  it("maps the eight record facts to T1-T8, each fact in the catalog", () => {
    expect(RECEIPT_TESTS).toEqual({
      cooldown_min: "T1", size_ratio: "T2", chase_z: "T3", no_stop_at_open: "T4",
      losses_today: "T5", volatility: "T6", trend: "T7", mood: "T8",
    });
    for (const f of Object.keys(RECEIPT_TESTS)) expect(FACTS[f as keyof typeof FACTS]).toBeDefined();
  });
});

describe("receiptLine", () => {
  it("pattern, worse: counts, label and 'not proof'", () => {
    expect(receiptLine(t1)).toBe(
      "Your record: trades opened within 15 min of a losing close: 13 of 17 had a severe loss (76%), vs 25 of 217 otherwise (12%). Pattern. " + FINDING_TAIL,
    );
  });

  it("early sign, worse: labelled Early sign", () => {
    expect(receiptLine(edit({ label: "early sign", severe_loss_in: 5, n_in: 12 }))).toMatch(/: 5 of 12 had a severe loss \(42%\), .* Early sign\. An observation from your history, not proof\.$/);
  });

  it("hidden when the group did no worse (badge 'no link'), even with an engine label", () => {
    expect(receiptLine(edit({ label: "early sign", severe_loss_in: 1, n_in: 17 }))).toBeNull(); // better
    expect(receiptLine(edit({ label: "pattern", severe_loss_in: 2, n_in: 20, severe_loss_out: 10, n_out: 100 }))).toBeNull(); // same rate
  });

  it("hidden for not enough data and nothing to compare", () => {
    expect(receiptLine(edit({ label: "not enough data", n_in: 3, severe_loss_in: 3 }))).toBeNull();
    expect(receiptLine(edit({ label: "early sign", n_out: 0, severe_loss_out: 0 }))).toBeNull();
  });

  it("observation-only tests (T4, T5) are labelled so, never Pattern", () => {
    const line = receiptLine(edit({ id: "T5", label: "pattern", severe_loss_in: 6, n_in: 10 }));
    expect(line).toContain("trades opened after 2 or more losing closes the same day");
    expect(line).toContain("Observation only: can't be fairly tested on history. " + FINDING_TAIL);
    expect(RECEIPT_OBSERVATION_ONLY).toBe("Observation only: can't be fairly tested on history.");
    expect(line).not.toContain(OBSERVATION_ONLY_NOTE); // the long caption stays in the record panel
    expect(line).not.toMatch(/Pattern|Early sign/);
    expect(line).toMatch(/not proof\.$/);
  });
});

describe("receiptsByFact", () => {
  it("demo record: a receipt exactly where the record panel's badge is pattern / early sign / observation only", () => {
    const r = receiptsByFact(findings);
    // T1 is the planted pattern. T2 and T8 are "no link" (the group did no worse): no receipt.
    expect(Object.keys(r).sort()).toEqual(["chase_z", "cooldown_min", "losses_today", "no_stop_at_open", "trend", "volatility"]);
    expect(r.cooldown_min).toBe(receiptLine(t1));
    expect(r.cooldown_min).toMatch(/Pattern\./);
    expect(r.no_stop_at_open).toMatch(/Observation only: can't be fairly tested on history\./);
    expect(r.chase_z).toMatch(/Early sign\./);
    expect(r.size_ratio).toBeUndefined();
    expect(r.mood).toBeUndefined();
  });

  it("missing or malformed findings: no receipts, no error (fail open)", () => {
    expect(receiptsByFact(undefined)).toEqual({});
    expect(receiptsByFact(null)).toEqual({});
    expect(receiptsByFact({} as Findings)).toEqual({});
    expect(receiptsByFact({ tests: [null, { id: "T1" }] } as unknown as Findings)).toEqual({});
  });
});
