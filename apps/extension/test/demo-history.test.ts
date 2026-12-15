// The demo page's bundled history (packages/core/demo/history.json): past trades for rule backtests and
// the replays it may show. It must be exactly what the real code gives for the SYNTHETIC demo trader, and the
// replays must use the demo's own made-up prices, never real ones.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { backtestRule, buildReplay, engine, recordTrades, REPLAY_COINGECKO, REPLAY_SYNTHETIC, replayProblems, type PastTrade, type ReplayChart } from "@tilt/core";
import { DEMO_PAGE_RULES } from "@tilt/core/demo-rules";
import BUNDLED from "@tilt/core/demo/history.json";
import FINDINGS from "@tilt/core/demo/findings.json";
import { contextOf, type WalletInput } from "../../../packages/core/test/helpers/engine";
import { demoHistory, syntheticPath, syntheticSeries } from "../lib/demo-page/history";

const W = JSON.parse(readFileSync(new URL("../../../packages/core/test/fixtures/engine/demo-wallet.json", import.meta.url), "utf8")) as WalletInput & { note: string };
const eps = engine.buildEpisodes(W.input.txs, W.input.meta);
const ctx = contextOf(W);
const facts = Object.fromEntries(eps.map((e) => [e.id, engine.episodeFacts(e, eps, ctx)]));
/** The synthetic data ends at the demo trader's last transaction (as scripts/demo-data.ts passes it). */
const UNTIL = Math.max(...W.input.txs.map((t) => t.time));
const fresh = demoHistory(eps, facts, BUNDLED.note, UNTIL);
const replays = BUNDLED.replays as ReplayChart[];
const lossPct = (id: string) => eps.find((e) => e.id === id)!.lossPctCollateral ?? 0;

describe("demo history", () => {
  it("is what the real code gives for the synthetic demo trader", () => {
    expect(BUNDLED.note).toMatch(/^SYNTHETIC \(demo\)/);
    expect(BUNDLED).toEqual(JSON.parse(JSON.stringify(fresh)));
  });

  it("the demo cooldown rule's backtest agrees with the demo record's T1 (13 of 17)", () => {
    const t1 = FINDINGS.findings.tests.find((t) => t.id === "T1")!;
    const b = backtestRule(DEMO_PAGE_RULES.find((r) => r.id === "demo-cooldown")!, BUNDLED.trades as PastTrade[], { marketSource: "synthetic" });
    expect(b).toMatchObject({ ok: true, fired: { n: t1.n_in, severe: t1.severe_loss_in } });
    expect([t1.n_in, t1.severe_loss_in]).toEqual([17, 13]);
  });

  it("the panel: 3 replays (a cooldown trade that went badly, a moved stop, a winner)", () => {
    const panel = BUNDLED.panel.map((id) => replays.find((r) => r.tradeId === id)!);
    expect(panel).toHaveLength(3);
    expect(facts[panel[0]!.tradeId]!.t1).toBe(true);
    expect(eps.find((e) => e.id === panel[0]!.tradeId)!.severeLoss).toBe(true);
    expect(panel[1]!.events.some((e) => e.kind === "stop_move")).toBe(true);
    expect(eps.find((e) => e.id === panel[2]!.tradeId)!.netPnl).toBeGreaterThan(0);
    for (const r of panel) expect(r.empty).toBeNull();
  });

  it("only self-consistent charts are offered; the synthetic history and its counts are untouched", () => {
    // Every bundled chart passes: no price beyond an active stop before the exit, no exit beyond the stop unless liquidated.
    for (const r of replays) expect([r.tradeId, replayProblems(r)]).toEqual([r.tradeId, []]);
    // Some cooldown trades WOULD contradict themselves on the synthetic path (the generator picks exits off it):
    // they are filtered out, not changed.
    const t1Severe = recordTrades(eps, facts).filter((t) => facts[t.id]!.t1 === true && t.severeLoss === true);
    expect(t1Severe).toHaveLength(13);
    const bad = t1Severe.filter((t) => replayProblems(buildReplay(t, syntheticSeries(t, UNTIL), "synthetic")).length > 0);
    expect(bad.length).toBeGreaterThan(0);
    expect(bad.map((t) => t.id)).toContain("SOL-long-2026-11-27T18:00-0000");
    const shown = new Set([...BUNDLED.panel, ...BUNDLED.examples.T1!, ...replays.map((r) => r.tradeId)]);
    for (const t of bad) expect(shown.has(t.id)).toBe(false);
    // The coach's T1 examples are the consistent rest, clearest (biggest loss of collateral) first.
    expect(BUNDLED.examples.T1).toEqual(t1Severe.filter((t) => !bad.includes(t)).sort((a, b) => lossPct(a.id) - lossPct(b.id) || b.openAt - a.openAt).map((t) => t.id));
    // History and counts unchanged: every trade still there, the backtest still 13 of 17.
    expect(BUNDLED.trades).toHaveLength(eps.length);
    expect(BUNDLED.trades.filter((t) => t.severeLoss).length).toBe(FINDINGS.findings.record.severeLoss);
  });

  it("a long that exits below its stop is flagged; the same exit as a liquidation is not", () => {
    const t = recordTrades(eps, facts).find((x) => x.id === "SOL-long-2026-11-27T18:00-0000")!;
    const c = buildReplay(t, syntheticSeries(t, UNTIL), "synthetic");
    expect(replayProblems(c)).toContain("exit below a long's stop (not a liquidation)");
    const liq = { ...c, prices: [], events: c.events.map((e) => (e.kind === "exit" ? { ...e, kind: "liquidation" as const } : e)) };
    expect(replayProblems(liq)).toEqual([]);
  });

  it("replay prices are the demo's own synthetic path, never real prices, and say so", () => {
    let matchedRows = 0;
    for (const r of replays) {
      const rows = new Map((W.input.rows[r.asset] ?? []).map((x) => [x.t, x.p]));
      expect(r.source).toBe("synthetic");
      expect(r.credit).toBe(REPLAY_SYNTHETIC);
      expect(r.credit).not.toBe(REPLAY_COINGECKO);
      for (const p of r.prices.filter((x) => x.t <= r.openAt)) {
        // Up to the entry the line IS the synthetic path, and equals the demo's market rows where they exist.
        expect(p.p).toBeCloseTo(syntheticPath(r.asset, p.t), 9);
        if (rows.has(p.t)) {
          expect(p.p).toBeCloseTo(rows.get(p.t)!, 9);
          matchedRows++;
        }
      }
      // ...and it ends on the trade's own exit price.
      const exit = r.events.find((e) => e.kind === "exit" || e.kind === "liquidation")!;
      const after = r.prices.find((x) => x.t >= r.closeAt)!;
      expect(after.p / syntheticPath(r.asset, after.t)).toBeCloseTo(exit.price! / syntheticPath(r.asset, r.closeAt), 9);
    }
    expect(matchedRows).toBeGreaterThan(0);
  });
});
