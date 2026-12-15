// The demo page runs the REAL checker. Each scenario must give its expected action through decide(),
// built from real Jupiter transaction bytes (so the real decoder runs); the bundled record must still
// be what the real engine gives for the synthetic trader.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildFindings, decodeTransaction, engine, findingBadge } from "@tilt/core";
import { positionPdas } from "@tilt/core";
import { decide, decideDecoded, pauseRuleIds } from "../lib/decide";
import { PassBook } from "../lib/pass";
import { DEMO_PAGE_RULES } from "@tilt/core/demo-rules";
import { SCENARIOS, SCENARIO_CATEGORIES, demoPageContext, moveStopTx, openTx, runScenario, runTicket, setStopTx, type DemoMarket } from "../lib/demo-page/scenarios";
import TXS from "@tilt/core/demo/txs.json";
import BUNDLED from "@tilt/core/demo/findings.json";
import SNAP from "@tilt/core/demo/snapshot.json";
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

  // 16 Dec: live SOL was "high volatility + extreme fear", so scenario k's market rule fired on EVERY open
  // and "Open with no stop" (a Reminder) opened a Pause. Scenarios now run on calm weather unless they set their own.
  it("the library gives the same answer on a stormy live market", () => {
    const STORM: DemoMarket = { from: "live", at: NOW, assets: { SOL: { price: 61.5, hourAt: NOW - 3_600_000, volatility: "high", trend: "down", mood: "extreme_fear", sigma: 0.012 } } };
    for (const s of SCENARIOS) expect(runScenario(s, STORM, new PassBook(), NOW).decision.kind, `${s.id}) ${s.title}`).toBe(s.expected);
  });

  it("the fired rules are the ones each scenario is about", () => {
    const fired = (id: string) => runScenario(SCENARIOS.find((s) => s.id === id)!, SNAPSHOT, new PassBook(), NOW).decision.results.flatMap((r) => r.verdict.fired.map((f) => f.ruleId));
    expect(fired("a")).toContain("demo-cooldown");
    expect(fired("b")).toEqual(["demo-risk-5pct"]); // the stop sent with the open counts: risk, not capital committed
    expect(fired("c")).toEqual(["demo-no-stop"]);
    expect(fired("d")).toEqual(["demo-no-widening"]);
    expect(fired("e")).toContain("demo-no-adding-to-losers");
    expect(fired("f")).toEqual([]);
    expect(fired("g")).toEqual([]);
    // The library's new scenarios: each fires only its own (demo-only) rule.
    expect(fired("h")).toEqual(["demo-day-loss-3pct"]);
    expect(fired("i")).toEqual(["demo-size-3x"]);
    expect(fired("j")).toEqual(["demo-no-chasing"]);
    expect(fired("k")).toEqual(["demo-calm-markets"]);
  });

  it("every scenario sits on one shelf, and every shelf has at least two", () => {
    for (const c of SCENARIO_CATEGORIES) expect(SCENARIOS.filter((s) => s.category === c).length).toBeGreaterThanOrEqual(2);
    expect(SCENARIOS.every((s) => SCENARIO_CATEGORIES.includes(s.category))).toBe(true);
  });

  it("the no-stop reminder says a stop added within 2 minutes counts, and stays a reminder", () => {
    const { decision } = runScenario(SCENARIOS.find((s) => s.id === "c")!, SNAPSHOT, new PassBook(), NOW);
    expect(decision.kind).toBe("remind");
    expect(decision.results[0]!.verdict.fired).toMatchObject([{ ruleId: "demo-no-stop", then: "remind", reason: "No stop yet. Add one within 2 minutes and it counts." }]);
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

// A $3,500 SOL long ($350 collateral) with a stop 10% below: ~7% of the $5,000 account at risk.
// Built from the real open + real set-stop bytes (same trader, same SOL-long position).
describe("a stop sent with the open counts at click time", () => {
  const p = SNAPSHOT.assets.SOL!.price;
  const ctx = demoPageContext({ market: SNAPSHOT, now: NOW, lastLossMinAgo: 180, positions: [] });
  const openFired = (d: ReturnType<typeof decide>) => d.results.find((r) => r.action.type === "open")!.verdict.fired.map((f) => f.ruleId);
  const open = () => openTx(3_500, 350, p);
  const stop = () => setStopTx(p * 0.9, 3_500);

  it("same batch (signAllTransactions): risk rule, not capital committed or no-stop", () => {
    const d = decide([open(), stop()], ctx, new PassBook(), NOW);
    expect(openFired(d)).toEqual(["demo-risk-5pct"]);
    expect(d.kind).toBe("pause");
  });

  it("same transaction: risk rule, not capital committed or no-stop", () => {
    const [o, s] = [decodeTransaction(open()), decodeTransaction(stop())];
    const d = decideDecoded([{ ...o, instructions: [...o.instructions, ...s.instructions] }], ctx, new PassBook(), NOW);
    expect(openFired(d)).toEqual(["demo-risk-5pct"]);
    // The stop is part of the open, not a reduction: "adds", so the risk rule can pause.
    expect(d.txs.map((t) => t.class)).toEqual(["adds"]);
    expect(d.kind).toBe("pause");
  });

  it("a stop for a DIFFERENT position (ETH long) doesn't count", () => {
    const s = decodeTransaction(stop());
    const ix = s.instructions.at(-1)!;
    const ethLong = positionPdas(ix.accounts.owner!).find((x) => x.asset === "ETH" && x.side === "long")!.address;
    const other = { ...s, instructions: [...s.instructions.slice(0, -1), { ...ix, accounts: { ...ix.accounts, position: ethLong } }] };
    const d = decideDecoded([decodeTransaction(open()), other], ctx, new PassBook(), NOW);
    expect(openFired(d)).toEqual(["demo-capital-5pct", "demo-no-stop"]);
  });

  it("open alone: no stop, capital committed + the no-stop reminder", () => {
    const d = decide([open()], ctx, new PassBook(), NOW);
    expect(openFired(d)).toEqual(["demo-capital-5pct", "demo-no-stop"]);
    expect(d.kind).toBe("pause");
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
  it("the rules are the demo page's own (not DEMO_RULES)", () => {
    expect(DEMO_PAGE_RULES.map((r) => r.then).sort()).toEqual(["block", "block", "pause", "pause", "pause", "remind"]);
  });
  it("the bundled record is what the real engine gives for the SYNTHETIC demo trader", () => {
    const W = JSON.parse(readFileSync(new URL("../../../packages/core/test/fixtures/engine/demo-wallet.json", import.meta.url), "utf8")) as WalletInput & { note: string };
    expect(W.note).toMatch(/^SYNTHETIC \(demo\)/);
    expect(BUNDLED.note).toBe(W.note);
    const eps = engine.buildEpisodes(W.input.txs, W.input.meta);
    const ctx = contextOf(W);
    const facts = Object.fromEntries(eps.map((e) => [e.id, engine.episodeFacts(e, eps, ctx)]));
    const b = BUNDLED.findings;
    const fresh = buildFindings({ episodes: eps, facts, now: b.computedAt, seed: b.seed, timeZone: W.tz, history: { transactions: b.history.transactions, truncated: false, from: b.history.from, to: b.history.to } });
    expect(JSON.parse(JSON.stringify(fresh))).toEqual(b);
    for (const t of b.tests) expect(t.sentence.endsWith("An observation from your history, not proof.")).toBe(true);
  });

  it("the planted effect shows: cooldown is the one pattern, and every badge agrees with its sentence", () => {
    const tests = BUNDLED.findings.tests;
    expect(tests.filter((t) => t.label === "pattern").map((t) => t.id)).toEqual(["T1"]);
    const t1 = tests.find((t) => t.id === "T1")!;
    expect(t1.name).toBe("cooldown");
    expect(t1.severe_loss_in / t1.n_in).toBeGreaterThan(3 * (t1.severe_loss_out / t1.n_out)); // clearly higher
    for (const t of tests) {
      const badge = findingBadge(t as Parameters<typeof findingBadge>[0]);
      if (badge === "no link") expect(t.sentence).toMatch(/no link to report/);
      if (badge === "observation only") expect(t.sentence).toMatch(/Observation only:/);
      if (badge === "early sign") expect(t.sentence).toMatch(/Early sign:/);
      if (badge === "pattern") expect(t.sentence).toMatch(/held up under the luck check/);
    }
  });
});
