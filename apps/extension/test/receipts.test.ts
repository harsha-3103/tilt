// Receipts on the cards: the server's findings → one line per fact in the doorway context → the
// card's one line. Display only: verdicts are identical with and without receipts.
import { describe, expect, it } from "vitest";
import { receiptLine, type Findings, type TestFinding } from "@tilt/core";
import BUNDLED from "@tilt/core/demo/findings.json";
import SNAP from "@tilt/core/demo/snapshot.json";
import { cardReceipt, firedViews } from "../lib/fired";
import { PassBook } from "../lib/pass";
import { toDoorwayContext, type ServerContext } from "../lib/sync";
import { DEMO_RECEIPTS, SCENARIOS, runScenario, type DemoMarket } from "../lib/demo-page/scenarios";
import { decide } from "../lib/decide";

const NOW = Date.parse("2026-12-13T10:00:00Z");
const SNAPSHOT: DemoMarket = { from: "snapshot", at: SNAP.at, assets: SNAP.assets as DemoMarket["assets"] };
const DEMO = BUNDLED.findings as unknown as Findings;
const T1 = DEMO.tests.find((t) => t.id === "T1")!;

/** The demo record with T1 replaced. */
const withT1 = (patch: Partial<TestFinding>): Findings => ({ ...DEMO, tests: DEMO.tests.map((t) => (t.id === "T1" ? { ...t, ...patch } : t)) });
const server = (findings: ServerContext["findings"]): ServerContext => ({ context: { now: NOW }, rules: [], findings });

/** Scenario a (cooldown) with the given receipts: the pause card's items and receipt. */
function scenarioA(receipts: ReturnType<typeof toDoorwayContext>["receipts"]) {
  const a = SCENARIOS.find((s) => s.id === "a")!;
  const { txs, ctx } = a.build(SNAPSHOT, NOW);
  const c = { ...ctx, receipts };
  const decision = decide(txs, c, new PassBook(), NOW);
  const items = firedViews(decision.results, "pause", c.rules);
  return { decision, items, receipt: cardReceipt(items, c.rules, c.receipts) };
}

describe("receipts from the server's findings (toDoorwayContext)", () => {
  it("pattern, worse: the cooldown rule's card shows the record line", () => {
    const r = toDoorwayContext(server({ json: DEMO }), NOW).receipts;
    expect(scenarioA(r).receipt).toBe(
      "Your record: trades opened within 15 min of a losing close: 13 of 17 had a severe loss (76%), vs 25 of 217 otherwise (12%). Pattern. An observation from your history, not proof.",
    );
  });

  it("early sign, worse: shown, labelled Early sign", () => {
    const r = toDoorwayContext(server({ json: withT1({ label: "early sign" }) }), NOW).receipts;
    expect(scenarioA(r).receipt).toMatch(/13 of 17 .* Early sign\. An observation from your history, not proof\.$/);
  });

  it("no link (the group did no worse): hidden", () => {
    const r = toDoorwayContext(server({ json: withT1({ label: "early sign", severe_loss_in: 1 }) }), NOW).receipts;
    expect(scenarioA(r).receipt).toBeUndefined();
  });

  it("not enough data: hidden", () => {
    const r = toDoorwayContext(server({ json: withT1({ label: "not enough data", n_in: 3, severe_loss_in: 2 }) }), NOW).receipts;
    expect(scenarioA(r).receipt).toBeUndefined();
  });

  it("observation only (T4 no stop at open): shown with that label on a no-stop reminder", () => {
    const r = toDoorwayContext(server({ json: DEMO }), NOW).receipts;
    const c = SCENARIOS.find((s) => s.id === "c")!;
    const { txs, ctx } = c.build(SNAPSHOT, NOW);
    const decision = decide(txs, { ...ctx, receipts: r }, new PassBook(), NOW);
    const items = firedViews(decision.results, "remind", ctx.rules);
    const line = cardReceipt(items, ctx.rules, r);
    expect(line).toContain("trades opened without a stop");
    expect(line).toMatch(/Observation only: can't be fairly tested on history\. An observation from your history, not proof\.$/);
    expect(line).not.toMatch(/Pattern|Early sign/);
  });

  it("missing findings (none computed yet, older server, malformed): no receipt", () => {
    for (const f of [null, undefined, {}, { json: { tests: "nope" } as unknown as Findings }]) {
      const r = toDoorwayContext(server(f as ServerContext["findings"]), NOW).receipts;
      expect(r).toEqual({});
      expect(scenarioA(r).receipt).toBeUndefined();
    }
    expect(scenarioA(undefined).receipt).toBeUndefined(); // context with no receipts field at all
  });

  it("a rule whose fact has no record test (risk_pct) never gets a receipt", () => {
    const r = toDoorwayContext(server({ json: DEMO }), NOW).receipts;
    expect(cardReceipt([{ ruleId: "demo-risk-5pct", rule: "", traderWords: "", reason: "" }], SCENARIOS[0]!.build(SNAPSHOT, NOW).ctx.rules, r)).toBeUndefined();
  });

  it("display only: the decision is identical with and without receipts", () => {
    const strip = (d: ReturnType<typeof scenarioA>["decision"]) => JSON.parse(JSON.stringify(d));
    expect(strip(scenarioA({}).decision)).toEqual(strip(scenarioA(DEMO_RECEIPTS).decision));
  });
});

describe("demo page", () => {
  it("scenario a (cooldown) shows the planted pattern on its Slow down card", () => {
    const { decision, ctx } = runScenario(SCENARIOS.find((s) => s.id === "a")!, SNAPSHOT, new PassBook(), NOW);
    expect(decision.kind).toBe("pause");
    const items = firedViews(decision.results, "pause", ctx.rules);
    expect(items[0]!.ruleId).toBe("demo-cooldown");
    expect(cardReceipt(items, ctx.rules, ctx.receipts)).toBe(receiptLine(T1));
    expect(receiptLine(T1)).toMatch(/13 of 17 had a severe loss \(76%\), vs 25 of 217 otherwise \(12%\)\. Pattern\./);
  });
});
