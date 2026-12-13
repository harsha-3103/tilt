// The demo page runs the REAL checker. Each scenario must give its expected action through decide(),
// built from real Jupiter transaction bytes (so the real decoder runs); the bundled record must still
// be what the real engine gives for the synthetic trader.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildFindings, decodeTransaction, engine } from "@tilt/core";
import { pauseRuleIds } from "../lib/decide";
import { PassBook } from "../lib/pass";
import { DEMO_PAGE_RULES } from "../lib/demo-page/rules";
import { SCENARIOS, moveStopTx, openTx, runScenario, runTicket, setStopTx, type DemoMarket } from "../lib/demo-page/scenarios";
import TXS from "../lib/demo-page/data/txs.json";
import BUNDLED from "../lib/demo-page/data/findings.json";
import SNAP from "../lib/demo-page/data/snapshot.json";
import { contextOf, type WalletInput } from "../../../packages/core/test/helpers/engine";
import { loadFixture, toBytes } from "../../../packages/core/test/helpers/fixtures";

const NOW = Date.parse("2026-12-13T10:00:00Z");
const SNAPSHOT: DemoMarket = { from: "snapshot", at: SNAP.at, assets: SNAP.assets as DemoMarket["assets"] };
// A second market (another SOL price), so nothing depends on one price.
const OTHER: DemoMarket = { from: "live", at: NOW, assets: { SOL: { price: 61.5, hourAt: NOW - 3_600_000, volatility: "high", trend: "up", mood: "greed", sigma: 0.012 } } };

describe("demo scenarios through the real checker", () => {
  for (const market of [SNAPSHOT, OTHER])
    for (const s of SCENARIOS)
      it(`${s.id}) ${s.title} → ${s.expected} (SOL ${market.assets.SOL!.price.toFixed(2)})`, () => {
        const { decision } = runScenario(s, market, new PassBook(), NOW);
        expect(decision.kind).toBe(s.expected);
        expect(decision.error).toBeUndefined(); // the real decoder read it
        expect(decision.txs.every((t) => t.class !== "undecodable" && t.class !== "unknown")).toBe(true);
      });

  it("the fired rules are the ones each scenario is about", () => {
    const fired = (id: string) => runScenario(SCENARIOS.find((s) => s.id === id)!, SNAPSHOT, new PassBook(), NOW).decision.results.flatMap((r) => r.verdict.fired.map((f) => f.ruleId));
    expect(fired("a")).toContain("demo-cooldown");
    expect(fired("b")).toContain("demo-capital-5pct");
    expect(fired("c")).toEqual(["demo-no-stop"]);
    expect(fired("d")).toEqual(["demo-no-widening"]);
    expect(fired("e")).toContain("demo-no-adding-to-losers");
    expect(fired("f")).toEqual([]);
    expect(fired("g")).toEqual([]);
  });

  it("exits and tighter stops are risk-reducing transactions", () => {
    for (const id of ["f", "g"]) {
      const { decision } = runScenario(SCENARIOS.find((s) => s.id === id)!, SNAPSHOT, new PassBook(), NOW);
      expect(decision.txs.map((t) => t.class)).toEqual(["reduces_only"]);
    }
  });

  it("pause flow: Proceed grants a one-time pass; the same trade then goes through once", () => {
    const a = SCENARIOS.find((s) => s.id === "a")!;
    const passes = new PassBook();
    const first = runScenario(a, SNAPSHOT, passes, NOW).decision;
    expect(first.kind).toBe("pause");
    const paused = first.results.filter((r) => r.verdict.verdict === "pause");
    passes.grant(paused.map((r) => ({ action: r.action, ruleIds: pauseRuleIds(r.verdict) })), NOW + 1_000);
    const second = runScenario(a, SNAPSHOT, passes, NOW + 2_000).decision;
    expect(second.kind).toBe("remind"); // the pause is lifted; the no-stop reminder still shows
    expect(second.results.some((r) => r.passed)).toBe(true);
    expect(runScenario(a, SNAPSHOT, passes, NOW + 3_000).decision.kind).toBe("pause"); // the pass was used up
  });
});

describe("transactions are real Jupiter bytes, patched in place", () => {
  it("each bundled transaction is byte-for-byte the real fixture", () => {
    for (const t of Object.values(TXS)) {
      const real = toBytes(loadFixture(`${t.source}`));
      expect(Buffer.from(t.bytes, "base64").equals(Buffer.from(real))).toBe(true);
    }
  });
  it("patched amounts decode to what was asked", () => {
    const open = decodeTransaction(openTx(1_234, 100, 50)).instructions.find((i) => i.name === "instantIncreasePosition")!;
    expect((open.args.params as Record<string, unknown>).sizeUsdDelta).toBe("1234000000");
    expect((open.args.params as Record<string, unknown>).collateralTokenDelta).toBe("2000000000"); // $100 / $50 = 2 SOL
    const mv = decodeTransaction(moveStopTx(57.25)).instructions.find((i) => i.name === "instantCreateTpsl")!;
    expect((mv.args.params as Record<string, unknown>).triggerPrice).toBe("57250000");
    const st = decodeTransaction(setStopTx(55, 300)).instructions.find((i) => i.name === "instantCreateTpsl")!;
    expect(st.args.params).toMatchObject({ triggerPrice: "55000000", sizeUsdDelta: "300000000", triggerAboveThreshold: false });
  });
});

describe("custom ticket", () => {
  it("long: real bytes; a big no-stop position pauses, a small one reminds", () => {
    const big = runTicket({ side: "long", sizeUsd: 2_000, leverage: 5 }, SNAPSHOT, new PassBook(), NOW);
    expect([big.simulated, big.decision.kind]).toEqual([false, "pause"]); // $400 collateral = 8% of $5,000
    const small = runTicket({ side: "long", sizeUsd: 500, leverage: 5 }, SNAPSHOT, new PassBook(), NOW);
    expect([small.simulated, small.decision.kind]).toEqual([false, "remind"]);
  });
  it("long with a stop: the stop is read as a stop (set_stop) in the same request", () => {
    const r = runTicket({ side: "long", sizeUsd: 500, leverage: 5, stopPrice: 100 }, SNAPSHOT, new PassBook(), NOW);
    expect(r.decision.results.map((x) => x.action.type)).toEqual(["open", "set_stop"]);
  });
  it("short: simulated (skips decode), labelled as such, same checker after that", () => {
    const r = runTicket({ side: "short", sizeUsd: 2_000, leverage: 5 }, SNAPSHOT, new PassBook(), NOW);
    expect(r.simulated).toBe(true);
    expect(r.decision.results[0]!.action).toMatchObject({ type: "open", side: "short", asset: "SOL" });
    expect(r.decision.kind).toBe("pause");
  });
});

describe("demo data", () => {
  it("the rules are the demo page's own (the jup.ag Demo mode keeps DEMO_RULES)", () => {
    expect(DEMO_PAGE_RULES.map((r) => r.then).sort()).toEqual(["block", "block", "pause", "pause", "pause", "remind"]);
  });
  it("the bundled record is what the real engine gives for the SYNTHETIC trader", () => {
    const W = JSON.parse(readFileSync(new URL("../../../packages/core/test/fixtures/engine/synthetic-wallet.json", import.meta.url), "utf8")) as WalletInput & { note: string };
    expect(W.note).toMatch(/^SYNTHETIC/);
    const eps = engine.buildEpisodes(W.input.txs, W.input.meta);
    const ctx = contextOf(W);
    const facts = Object.fromEntries(eps.map((e) => [e.id, engine.episodeFacts(e, eps, ctx)]));
    const b = BUNDLED.findings;
    const fresh = buildFindings({ episodes: eps, facts, now: b.computedAt, seed: b.seed, timeZone: W.tz, history: { transactions: b.history.transactions, truncated: false, from: b.history.from, to: b.history.to } });
    expect(JSON.parse(JSON.stringify(fresh))).toEqual(b);
    for (const t of b.tests) expect(t.sentence.endsWith("An observation from your history, not proof.")).toBe(true);
  });
});
