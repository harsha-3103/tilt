// Stage 2: Layer 2 live facts and the T1-T8 conditions at an episode's open.
import { describe, expect, it } from "vitest";
import { chaseZ, collateralExposurePct, cooldownMin, dayLossPct, localDayStart, riskPct, sizeRatio, sizeVerdict } from "../src/core/facts/live";
import { episodeFacts, type FactsContext } from "../src/core/facts/episode-facts";
import type { Episode } from "../src/core/episodes/episodes";
import type { HourRow } from "../src/core/market/replay";

const M = 60_000;
const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 1, 12);

describe("Layer 2 live facts (v3-minimal)", () => {
  it("chase_z: long into a rise is positive, short into a rise is negative", () => {
    expect(chaseZ("long", 101, 100, 0.005)).toBeCloseTo(Math.log(1.01) / 0.005, 12); // ≈ 1.99
    expect(chaseZ("short", 101, 100, 0.005)).toBeCloseTo(-Math.log(1.01) / 0.005, 12);
    expect(chaseZ("short", 97, 100, 0.005)).toBeGreaterThan(2); // shorting into a drop = chasing
  });

  it("chase_z: an extreme move gives a big z; σ ≤ 1e-6 or a missing price → null", () => {
    expect(chaseZ("long", 120, 100, 0.008)).toBeCloseTo(Math.log(1.2) / 0.008, 9); // ≈ 22.8
    expect(chaseZ("long", 101, 100, 1e-6)).toBeNull();
    expect(chaseZ("long", 101, 100, 0)).toBeNull();
    expect(chaseZ("long", 101, null, 0.005)).toBeNull();
    expect(chaseZ("long", 101, 100, 1.1e-6)).not.toBeNull();
  });

  it("risk_pct with a stop; collateral_exposure_pct without; thresholds 2% / 5%", () => {
    // $1,000 notional, entry 100, stop 95: 5% move = $50, + fees $1.20 → $51.20 of $2,000 = 2.56%
    expect(riskPct(1000, 100, 95, 2000)).toBeCloseTo(51.2 / 2000, 12);
    expect(riskPct(1000, 100, null, 2000)).toBeNull();
    expect(riskPct(1000, 100, 95, null)).toBeNull();
    expect(riskPct(1000, 100, 95, 0)).toBeNull();
    expect(collateralExposurePct(100, 2000)).toBe(0.05);
    expect([0.02, 0.0201, 0.05, 0.0501].map(sizeVerdict)).toEqual(["ok", "remind", "remind", "pause"]);
    expect(sizeVerdict(null)).toBeNull();
  });

  it("size_ratio needs ≥ 5 previous openings and uses only the last 19", () => {
    expect(sizeRatio(100, [10, 10, 10, 10]).ratio).toBeNull();
    expect(sizeRatio(100, [10, 20, 30, 40, 50]).ratio).toBe(100 / 30);
    const many = [...Array(10).fill(1000), ...Array(19).fill(10)];
    expect(sizeRatio(100, many)).toEqual({ ratio: 10, n: 19, median: 10 });
  });

  it("cooldown and day loss", () => {
    expect(cooldownMin(T0, T0 - 14 * M)).toBe(14);
    expect(cooldownMin(T0, null)).toBeNull();
    expect(dayLossPct(-30, 1000)).toBe(0.03);
    expect(dayLossPct(25, 1000)).toBe(0);
    expect(dayLossPct(-30, null)).toBeNull();
  });

  it("local day start in the trader's timezone (IST is UTC+5:30)", () => {
    expect(localDayStart(Date.UTC(2026, 11, 12, 20, 0), "Asia/Kolkata")).toBe(Date.UTC(2026, 11, 12, 18, 30));
    expect(localDayStart(Date.UTC(2026, 11, 12, 10, 0), "Asia/Kolkata")).toBe(Date.UTC(2026, 11, 11, 18, 30));
    expect(localDayStart(Date.UTC(2026, 11, 12, 10, 0), "UTC")).toBe(Date.UTC(2026, 11, 12));
  });
});

// ---------- T1-T8 at open ----------

const ep = (id: string, openAt: number, closeAt: number | null, netPnl: number | null, extra: Partial<Episode> = {}): Episode => ({
  id, position: "P", asset: "SOL", side: "long", collateralToken: "SOL", openAt, closeAt, status: closeAt ? "closed" : "open", openPrice: 100,
  openingNotional: 100, maxNotional: 100, collateral: 10, paidOut: 0, fees: 0, netPnl, netPnlWhy: null, jupiterPnl: null, reconcileResidual: null,
  liquidated: false, actions: [], stops: [], stopAtOpen: null, noStopAtOpen: true, addedToLoser: false, addedToLoserAt: [], stopWidenings: [],
  complete: true, incompleteWhy: [], bad: null, anyLoss: null, lossPctCollateral: null, ...extra,
});
const row = (t: number, over: Partial<HourRow> = {}): HourRow => ({
  t, p: 100, r: 0, sigma: 0.005, warmup: false, volPct: 50, volN: 9000, vol: "normal", volWhy: "", z: 0, p24: 100, sigma24: 0.005, trend: "ranging", trendWhy: "", fg: 50, zone: "neutral", fgDay: 0, ...over,
});
const ctx = (rows: HourRow[] = [], prices: Record<number, number> = {}): FactsContext => ({
  market: { SOL: new Map(rows.map((r) => [r.t, r])) },
  priceAt: (asset, t) => (asset === "SOL" && prices[t] !== undefined ? { price: prices[t]!, offMs: 0 } : null),
  tz: "UTC",
  historyStart: null,
});

describe("T1-T8 at an episode's open (v3-minimal Layer 3)", () => {
  const open = T0 + 2 * H;

  it("T1: opened < 15 min after a net-losing close; null if a close in the window can't be valued", () => {
    const at = (closeMinBefore: number, pnl: number | null) => {
      const loser = ep("a", open - 60 * M, open - closeMinBefore * M, pnl);
      const me = ep("b", open, open + M, 1);
      return episodeFacts(me, [loser, me], ctx()).t1;
    };
    expect(at(14, -1)).toBe(true);
    expect(at(16, -1)).toBe(false);
    expect(at(14, 1)).toBe(false);
    expect(at(14, null)).toBeNull();
  });

  it("T1 is null when the loaded history doesn't cover the 15-minute window", () => {
    const me = ep("b", open, open + M, 1);
    expect(episodeFacts(me, [me], { ...ctx(), historyStart: open - 5 * M }).t1).toBeNull();
    expect(episodeFacts(me, [me], ctx()).t1).toBe(false);
  });

  it("T2: notional ≥ 2 × median of previous openings; untestable with fewer than 5", () => {
    const prev = [1, 2, 3, 4, 5].map((i) => ep(`p${i}`, open - i * H, open - i * H + M, 1, { openingNotional: 100 }));
    const big = ep("big", open, open + M, 1, { openingNotional: 200 });
    expect(episodeFacts(big, [...prev, big], ctx()).t2).toBe(true);
    const small = ep("s", open, open + M, 1, { openingNotional: 199 });
    expect(episodeFacts(small, [...prev, small], ctx()).t2).toBe(false);
    expect(episodeFacts(big, [...prev.slice(0, 4), big], ctx()).t2).toBeNull();
  });

  it("T3: SOL chase from 1-min prices and the hour's σ; ETH/BTC have no historical source → null", () => {
    const rows = [row(Math.floor(open / H) * H, { sigma: 0.005 })];
    const me = ep("m", open, open + M, 1);
    const f = episodeFacts(me, [me], ctx(rows, { [open]: 101.5, [open - H]: 100 }));
    expect(f.chase.z).toBeCloseTo(Math.log(1.015) / 0.005, 9); // ≈ 2.98
    expect(f.t3).toBe(true);
    const eth = ep("e", open, open + M, 1, { asset: "ETH" });
    expect(episodeFacts(eth, [eth], ctx(rows, { [open]: 101.5, [open - H]: 100 })).t3).toBeNull();
    expect(episodeFacts(me, [me], ctx(rows, { [open]: 101.5 })).chase.why).toBe("no 1-min candle within ±3 min");
    expect(episodeFacts(me, [me], { ...ctx(rows, {}), priceFrom: { SOL: open } }).chase.why).toBe("before the 1-min SOL history starts (~May 2026)");
  });

  it("T4 = no stop at open, null stays null", () => {
    const a = ep("a", open, open + M, 1, { noStopAtOpen: true });
    const b = ep("b", open, open + M, 1, { noStopAtOpen: null });
    expect(episodeFacts(a, [a], ctx()).t4).toBe(true);
    expect(episodeFacts(b, [b], ctx()).t4).toBeNull();
  });

  it("T5: ≥ 2 net-losing closes earlier the same day (trader's timezone)", () => {
    const l1 = ep("l1", open - 3 * H, open - 2 * H, -1);
    const l2 = ep("l2", open - 90 * M, open - 60 * M, -2);
    const yesterday = ep("y", open - 30 * H, open - 26 * H, -5);
    const me = ep("m", open, open + M, 1);
    expect(episodeFacts(me, [yesterday, l1, me], ctx()).t5).toBe(false);
    expect(episodeFacts(me, [yesterday, l1, l2, me], ctx()).t5).toBe(true);
    const unknown = ep("u", open - 3 * H, open - 2 * H, null);
    expect(episodeFacts(me, [unknown, l2, me], ctx()).t5).toBeNull();
  });

  it("T6 volatility high, T7 trend against the trade, T8 extreme mood (≤ 30 or ≥ 71)", () => {
    const h = Math.floor(open / H) * H;
    const long = ep("l", open, open + M, 1);
    const short = ep("s", open, open + M, 1, { side: "short" });
    const f = (e: Episode, r: Partial<HourRow>) => episodeFacts(e, [e], ctx([row(h, r)]));
    expect(f(long, { vol: "high" }).t6).toBe(true);
    expect(f(long, { vol: "unknown" }).t6).toBeNull();
    expect(f(long, { trend: "down" }).t7).toBe(true);
    expect(f(short, { trend: "down" }).t7).toBe(false);
    expect(f(short, { trend: "up" }).t7).toBe(true);
    expect([30, 31, 70, 71].map((fg) => f(long, { fg }).t8)).toEqual([true, false, false, true]);
    expect(f(long, { fg: null }).t8).toBeNull();
  });

  it("market facts use the last completed hour, never a later one", () => {
    const h = Math.floor(open / H) * H;
    const me = ep("m", h + 59 * M, h + 70 * M, 1);
    const f = episodeFacts(me, [me], ctx([row(h, { vol: "low" }), row(h + H, { vol: "high" })]));
    expect(f.vol).toBe("low");
  });

  it("stop widened underwater: needs the mark at the move; long below entry = underwater", () => {
    const me = ep("m", open, open + 10 * M, -1, { stopWidenings: [{ t: open + 5 * M, from: 58, to: 55, entry: 59.07 }] });
    expect(episodeFacts(me, [me], ctx([], { [open + 5 * M]: 59.0 })).stopWidenedUnderwater).toBe(true);
    expect(episodeFacts(me, [me], ctx([], { [open + 5 * M]: 59.1 })).stopWidenedUnderwater).toBe(false);
    expect(episodeFacts(me, [me], ctx([], {})).stopWidenedUnderwater).toBeNull();
  });
});
