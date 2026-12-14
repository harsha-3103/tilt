// The demo page's bundled history (packages/core/demo/history.json): past trades for rule backtests and
// 3 trade replays. It must be exactly what the real code gives for the SYNTHETIC demo trader, and the
// replays must use the demo's own made-up prices, never real ones.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { backtestRule, engine, REPLAY_COINGECKO, REPLAY_SYNTHETIC, type PastTrade, type ReplayChart } from "@tilt/core";
import { DEMO_PAGE_RULES } from "@tilt/core/demo-rules";
import BUNDLED from "@tilt/core/demo/history.json";
import FINDINGS from "@tilt/core/demo/findings.json";
import { contextOf, type WalletInput } from "../../../packages/core/test/helpers/engine";
import { demoHistory, syntheticPath } from "../lib/demo-page/history";

const W = JSON.parse(readFileSync(new URL("../../../packages/core/test/fixtures/engine/demo-wallet.json", import.meta.url), "utf8")) as WalletInput & { note: string };
const eps = engine.buildEpisodes(W.input.txs, W.input.meta);
const ctx = contextOf(W);
const facts = Object.fromEntries(eps.map((e) => [e.id, engine.episodeFacts(e, eps, ctx)]));
const fresh = demoHistory(eps, facts, BUNDLED.note);
const replays = BUNDLED.replays as ReplayChart[];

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

  it("3 replays: a cooldown trade that went badly, a moved stop, a winner", () => {
    expect(replays).toHaveLength(3);
    expect(facts[replays[0]!.tradeId]!.t1).toBe(true);
    expect(eps.find((e) => e.id === replays[0]!.tradeId)!.severeLoss).toBe(true);
    expect(replays[1]!.events.some((e) => e.kind === "stop_move")).toBe(true);
    expect(eps.find((e) => e.id === replays[2]!.tradeId)!.netPnl).toBeGreaterThan(0);
    for (const r of replays) expect(r.empty).toBeNull();
  });

  it("replay prices are the demo's own synthetic path, never real prices, and say so", () => {
    const rows = new Map((W.input.rows.SOL ?? []).map((r) => [r.t, r.p]));
    let matchedRows = 0;
    for (const r of replays) {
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
