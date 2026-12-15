// Rule backtest + trade replay on the SYNTHETIC demo trader (fixtures/engine/demo-wallet.json: no real
// wallet, price or amount). The cooldown rule must agree with the record's T1 counts exactly.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import DEMO_FINDINGS from "../demo/findings.json";
import { DEMO_PAGE_RULES } from "../demo/rules";
import { buildEpisodes } from "../src/engine/record/episodes";
import { episodeFacts } from "../src/engine/behaviour/episode-facts";
import { BACKTEST_COINGECKO, BACKTEST_FACTS, BACKTEST_LABEL, BACKTEST_SYNTHETIC_MARKET, backtestRule, cantBacktest, recordTrades } from "../src/rules/backtest";
import { buildReplay, hoursIn, REPLAY_COINGECKO, REPLAY_NO_DATA, replayWindow } from "../src/engine/trade-replay";
import { FACTS, FACT_IDS } from "../src/facts/catalog";
import type { Rule } from "../src/rules/schema";
import { contextOf, type WalletInput } from "./helpers/engine";

const W = JSON.parse(readFileSync(new URL("./fixtures/engine/demo-wallet.json", import.meta.url), "utf8")) as WalletInput;
const eps = buildEpisodes(W.input.txs, W.input.meta);
const ctx = contextOf(W);
const facts = Object.fromEntries(eps.map((e) => [e.id, episodeFacts(e, eps, ctx)]));
const trades = recordTrades(eps, facts);
const T = (id: string) => DEMO_FINDINGS.findings.tests.find((t) => t.id === id)!;
const rule = (r: Partial<Rule>): Rule => ({ id: "r", when: ["open"], if: [], then: "remind", traderWords: "", createdAt: "", updatedAt: "", ...r }) as Rule;

describe("backtest on the demo trader", () => {
  it("the cooldown rule fires on exactly the T1 trades: 13 of 17 severe", () => {
    const cooldown = DEMO_PAGE_RULES.find((r) => r.id === "demo-cooldown")!;
    const b = backtestRule(cooldown, trades);
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    expect(T("T1")).toMatchObject({ n_in: 17, severe_loss_in: 13 });
    expect(b.fired).toEqual({ n: 17, severe: 13 });
    // The rest: every other trade with a known cooldown. Trades before any loss have no cooldown value
    // (the checker would skip the rule), so they are left out, not counted as "didn't fire".
    expect(b.rest.n + b.unknown).toBe(T("T1").n_out);
    expect(b.label).toBe(BACKTEST_LABEL);
    expect(b.attribution).toBeUndefined(); // no market fact
    expect(b.lines[0]).toBe(`Would have fired on 17 of your ${17 + b.rest.n} past trades.`);
    expect(b.lines[1]).toMatch(/^Of those 17, 13 \(76%\) ended in a severe loss, vs \d+ of \d+ \(\d+%\) of the rest\.$/);
    expect(b.lines.join(" ")).not.toMatch(/sav|\$/i);
  });

  it("each T-test's fact, as a rule, fires on the same trades as the test (where the value is known)", () => {
    const cases: [string, Rule][] = [
      ["T2", rule({ if: [{ fact: "size_ratio", op: ">=", value: 2 }] })],
      ["T4", rule({ if: [{ fact: "no_stop_at_open", op: "=", value: true }] })],
      ["T5", rule({ if: [{ fact: "losses_today", op: ">=", value: 2 }] })],
      ["T6", rule({ if: [{ fact: "volatility", op: "=", value: "high" }] })],
    ];
    for (const [id, r] of cases) {
      const b = backtestRule(r, trades);
      if (!b.ok) throw new Error(id);
      expect([id, b.fired.n, b.fired.severe]).toEqual([id, T(id).n_in, T(id).severe_loss_in]);
      expect([id, b.rest.n]).toEqual([id, T(id).n_out]);
    }
  });

  it("market facts carry the CoinGecko credit; the demo's synthetic market says so instead", () => {
    const r = rule({ if: [{ fact: "volatility", op: "=", value: "high" }] });
    expect(backtestRule(r, trades)).toMatchObject({ attribution: BACKTEST_COINGECKO });
    expect(backtestRule(r, trades, { marketSource: "synthetic" })).toMatchObject({ attribution: BACKTEST_SYNTHETIC_MARKET });
  });

  it("an asset filter: other markets count as 'didn't fire'", () => {
    const all = backtestRule(rule({ if: [{ fact: "no_stop_at_open", op: "=", value: true }] }), trades);
    const eth = backtestRule(rule({ if: [{ fact: "no_stop_at_open", op: "=", value: true }], assets: ["ETH"] }), trades);
    if (!all.ok || !eth.ok) throw new Error("not ok");
    expect(eth.fired.n).toBeLessThan(all.fired.n);
    expect(eth.fired.n + eth.rest.n).toBe(all.fired.n + all.rest.n);
  });

  it("deterministic: same input, same answer", () => {
    const r = DEMO_PAGE_RULES[0]!;
    expect(backtestRule(r, trades)).toEqual(backtestRule(r, structuredClone(trades)));
  });
});

describe("rules with no historical equivalent", () => {
  it("says so, with the reason, and never counts anything", () => {
    const risk = DEMO_PAGE_RULES.find((r) => r.id === "demo-risk-5pct")!;
    const b = backtestRule(risk, trades);
    expect(b.ok).toBe(false);
    if (b.ok) return;
    expect(b.lines[0]).toBe(`Can't backtest this rule on your history: ${b.reason}.`);
    expect(b.reason).toMatch(/account value/);
    expect(b).not.toHaveProperty("fired");
  });
  it("one unbacktestable condition is enough, even next to a good one", () => {
    const r = rule({ if: [{ fact: "cooldown_min", op: "<", value: 15 }, { fact: "trending", op: "=", value: true }] });
    expect(backtestRule(r, trades)).toMatchObject({ ok: false });
  });
  it("a rule that never watches opens can't be backtested", () => {
    const widen = DEMO_PAGE_RULES.find((r) => r.id === "demo-no-widening")!;
    expect(cantBacktest(widen)).toBe("it checks move stop actions, and past trades are checked at their open");
  });
  it("every catalog fact is either mapped or has no equivalent: none is silently guessed", () => {
    for (const id of FACT_IDS) {
      const r = rule({ if: [{ fact: id, op: "=", value: FACTS[id].kind === "boolean" ? true : FACTS[id].kind === "number" ? 1 : "x" }] });
      const reason = cantBacktest(r);
      if (id in BACKTEST_FACTS) expect([id, reason]).toEqual([id, null]);
      else expect(reason).toMatch(/no equivalent/);
    }
  });
});

describe("stored trades and replay data", () => {
  it("one stored trade per closed episode, with events in time order", () => {
    expect(trades.length).toBe(eps.filter((e) => e.closeAt !== null).length);
    for (const t of trades) {
      expect(t.events[0]).toMatchObject({ kind: "entry", t: t.openAt });
      expect(t.events.at(-1)!.kind).toMatch(/^(exit|liquidation)$/);
      expect(t.events.map((e) => e.t)).toEqual([...t.events.map((e) => e.t)].sort((a, b) => a - b));
    }
    expect(trades.some((t) => t.events.some((e) => e.kind === "stop_move"))).toBe(true);
    expect(trades.some((t) => t.liquidated && t.events.at(-1)!.kind === "liquidation")).toBe(true);
  });

  it("window is 24 h before entry to 72 h after exit, on whole hours", () => {
    const t = trades[0]!;
    const w = replayWindow(t);
    expect(w.from % 3_600_000).toBe(0);
    expect(w.to % 3_600_000).toBe(0);
    expect(t.openAt - w.from).toBeGreaterThanOrEqual(24 * 3_600_000);
    expect(w.to - t.closeAt).toBeGreaterThanOrEqual(72 * 3_600_000);
    expect(w.to - t.closeAt).toBeLessThan(73 * 3_600_000);
    expect(t.openAt - w.from).toBeLessThan(25 * 3_600_000);
  });

  it("chart shape: prices in the window, events, stop steps ending at the exit, credit", () => {
    const t = trades.find((x) => x.events.some((e) => e.kind === "stop_move"))!;
    const w = replayWindow(t);
    const prices = hoursIn(w.from - 5 * 3_600_000, w.to + 5 * 3_600_000).map((h, i) => ({ t: h, p: 100 + i }));
    const c = buildReplay(t, prices, "coingecko");
    expect(Object.keys(c).sort()).toEqual(["asset", "closeAt", "credit", "empty", "events", "from", "openAt", "prices", "side", "source", "stopSteps", "to", "tradeId"]);
    expect(c.prices.every((p) => p.t >= w.from && p.t <= w.to)).toBe(true);
    expect(c.prices.length).toBe(hoursIn(w.from, w.to).length);
    expect(c.credit).toBe(REPLAY_COINGECKO);
    expect(c.empty).toBeNull();
    expect(c.stopSteps.at(-1)).toEqual({ t: t.closeAt, price: null });
    expect(c.stopSteps.filter((s) => s.price !== null).length).toBeGreaterThanOrEqual(2); // set, then moved
  });

  it("no prices: the empty line, never an error", () => {
    const c = buildReplay(trades[0]!, [], "coingecko");
    expect(c.empty).toBe(REPLAY_NO_DATA);
    expect(c.prices).toEqual([]);
  });
});
