// Stage 1: market engine. Worked numbers from the spec + edge cases.
import { describe, expect, it } from "vitest";
import { ewmaSeries, ewmaUpdate, LAMBDA, plainVariance, usableSigma } from "../src/core/market/ewma";
import { buildCloses, HOUR_MS } from "../src/core/market/series";
import { percentileRank, trailingPercentiles } from "../src/core/market/percentile";
import { initialState, replay, step, trendConfig, volatilityConfig } from "../src/core/market/hysteresis";
import { trendSeries, trendZ } from "../src/core/market/trend";
import { sentimentAt, zoneOf } from "../src/core/market/sentiment";
import { inTradingHours } from "../src/core/market/hours";
import { capWeights, crowdingInfo, to8h, weightedMedian, type TickerIn } from "../src/core/market/crowding";

const H = HOUR_MS;
const T0 = Date.UTC(2026, 0, 1);

describe("EWMA (spec Axis 1 Step 1)", () => {
  it("λ = 0.5^(1/12) ≈ 0.9439, so an hour's weight halves after 12 hours", () => {
    expect(LAMBDA).toBeCloseTo(0.9439, 4);
    expect(LAMBDA ** 12).toBeCloseTo(0.5, 12);
  });

  it("worked example: σ 0.80%, a 2.0% move → σ 0.91% (σ² = 0.0000829)", () => {
    const v = ewmaUpdate(0.008 ** 2, 0.02);
    expect(v).toBeCloseTo(0.0000829, 7);
    expect(Math.sqrt(v) * 100).toBeCloseTo(0.91, 2);
  });

  it("half-life check: one shock's contribution to σ² halves after 12 quiet hours", () => {
    let v = ewmaUpdate(0, 0.05); // a single 5% shock, then nothing
    const first = v;
    for (let i = 0; i < 12; i++) v = ewmaUpdate(v, 0);
    expect(v / first).toBeCloseTo(0.5, 12);
  });

  it("seed = plain variance of the first 24 returns; σ appears at the 24th return", () => {
    const closes = Array.from({ length: 30 }, (_, i) => ({ t: T0 + i * H, p: 100 * Math.exp(0.01 * ((i % 2) * 2 - 1) * i) }));
    const s = ewmaSeries(closes);
    expect(s[23]!.sigma).toBeNull(); // 23 returns so far
    const rets = s.slice(1, 25).map((x) => x.r!);
    expect(s[24]!.sigma).toBeCloseTo(Math.sqrt(plainVariance(rets)), 12);
    expect(s[25]!.sigma).toBeCloseTo(Math.sqrt(ewmaUpdate(plainVariance(rets), s[25]!.r!)), 12);
  });

  it("first 48 hours are warm-up: σ unusable until t ≥ start + 48 h", () => {
    const closes = Array.from({ length: 60 }, (_, i) => ({ t: T0 + i * H, p: 100 + (i % 3) }));
    const s = ewmaSeries(closes);
    expect(usableSigma(s[47])).toBeNull();
    expect(usableSigma(s[48])).not.toBeNull();
  });

  it("no return across a 2-6 h gap; a gap > 6 h restarts with a fresh seed and warm-up", () => {
    const pts = [];
    for (let i = 0; i < 80; i++) pts.push({ t: T0 + i * H, p: 100 + (i % 4) });
    pts.push({ t: T0 + 83 * H, p: 105 }); // 4-hour gap
    for (let i = 84; i < 100; i++) pts.push({ t: T0 + i * H, p: 100 + (i % 4) });
    pts.push({ t: T0 + 110 * H, p: 101 }); // 11-hour gap
    for (let i = 111; i < 170; i++) pts.push({ t: T0 + i * H, p: 100 + (i % 4) });
    const s = ewmaSeries(pts);
    const at = (h: number) => s.find((x) => x.t === T0 + h * H)!;
    expect(at(83).r).toBeNull(); // across the 4 h gap
    expect(at(83).sigma).toBe(at(79).sigma); // σ carried, not updated by a fake return
    expect(at(84).r).not.toBeNull();
    expect(at(110).r).toBeNull();
    expect(at(110).segmentStart).toBe(T0 + 110 * H);
    expect(at(110).sigma).toBeNull(); // restarted: no seed yet
    expect(usableSigma(at(157))).toBeNull(); // 110 + 47
    expect(usableSigma(at(158))).not.toBeNull(); // 110 + 48
  });
});

describe("series (spec Axis 1 Step 2)", () => {
  it("dedupes window overlaps keeping the point closest to the hour, sorts, reports gaps", () => {
    const r = buildCloses([
      [T0 + 2 * H + 30_000, 3],
      [T0, 1],
      [T0 + H + 5000, 2],
      [T0 + H + 1000, 2.1], // closer to the hour: wins
      [T0 + 5 * H, 5],
      [T0 + 6 * H + 30 * 60_000, 9], // 30 min off: dropped
    ]);
    expect(r.closes.map((c) => c.p)).toEqual([1, 2.1, 3, 5]);
    expect(r.duplicatesDropped).toBe(1);
    expect(r.misaligned).toBe(1);
    expect(r.gaps).toEqual([{ from: T0 + 2 * H, to: T0 + 5 * H, hours: 3 }]);
  });
});

describe("percentile (spec Axis 1 Step 2)", () => {
  it("ties count half", () => {
    expect(percentileRank(5, [1, 5, 5, 9])).toBe(50); // (1 + 0.5×2)/4
    expect(percentileRank(10, [1, 2, 3, 4])).toBe(100);
    expect(percentileRank(0, [1, 2, 3, 4])).toBe(0);
    expect(percentileRank(1, [])).toBeNull();
  });

  it("uses only values strictly before t, within 360 days, and needs the minimum reference size", () => {
    const ts = Array.from({ length: 10 }, (_, i) => T0 + i * H);
    const sig = [1, 2, 3, null, 5, 6, 7, 8, 9, 0.5];
    const { pct, n } = trailingPercentiles(ts, sig, 360 * 86_400_000, 3);
    expect(n[2]).toBe(2);
    expect(pct[2]).toBeNull(); // only 2 references
    expect(n[4]).toBe(3); // the null is left out
    expect(pct[4]).toBe(100);
    expect(pct[9]).toBe(0); // the current value isn't in its own reference
    // A 3-hour baseline: hour 9 sees hours 6-8 only.
    const short = trailingPercentiles(ts, sig, 3 * H, 1);
    expect(short.n[9]).toBe(3);
  });
});

describe("hysteresis (spec Hysteresis and stability)", () => {
  const vol = volatilityConfig();
  const at = (i: number) => T0 + i * H;

  it("the restart starts the dwell clock: 70 one hour after a restart stays normal", () => {
    const vals = [68, 70, 65, 62, 59, 59, 59, 59, 59, 59];
    const s = replay(vol, vals.map((_, i) => at(i)), vals).map((x) => x.state);
    // hour 0: restart → plain(68) = normal; hour 1: high (dwell from restart at 0 hasn't passed!)
    expect(s[0]).toBe("normal");
    expect(s[1]).toBe("normal"); // blocked by the 6 h dwell after the restart at hour 0
  });

  it("enter at 70, stay at 65, exit only below 60 after the dwell", () => {
    const vals = [50, 50, 50, 50, 50, 50, 50, 70, 65, 62, 59, 59, 59, 59, 59];
    const s = replay(vol, vals.map((_, i) => at(i)), vals).map((x) => x.state);
    expect(s[6]).toBe("normal");
    expect(s[7]).toBe("high"); // 70 ≥ 70, dwell since hour 0 passed
    expect(s[8]).toBe("high"); // 65: inside the band
    expect(s[9]).toBe("high");
    expect(s[10]).toBe("high"); // 59 < 60 but only 3 h since entering
    expect(s[12]).toBe("high"); // 5 h
    expect(s[13]).toBe("normal"); // 6 h passed
  });

  it("no flicker: values hovering 64-70 around 67 produce at most one change", () => {
    const vals = [50, 50, 50, 50, 50, 50, 50];
    for (let i = 0; i < 200; i++) vals.push(67 + 3 * Math.sin(i * 1.7)); // 64..70
    const s = replay(vol, vals.map((_, i) => at(i)), vals).map((x) => x.state);
    let changes = 0;
    for (let i = 1; i < s.length; i++) if (s[i] !== s[i - 1]) changes++;
    expect(changes).toBeLessThanOrEqual(1);
  });

  it("LOW: enter ≤30, leave >40", () => {
    const vals = [50, 50, 50, 50, 50, 50, 50, 30, 35, 40, 40, 40, 40, 40, 41];
    const s = replay(vol, vals.map((_, i) => at(i)), vals).map((x) => x.state);
    expect(s[7]).toBe("low");
    expect(s[13]).toBe("low"); // 40 is not > 40
    expect(s[14]).toBe("normal");
  });

  it("null → unknown immediately (even inside the dwell), then restart with plain cut-offs and a new dwell clock", () => {
    const vals: (number | null)[] = [50, 50, 50, 50, 50, 50, 50, 75, null, 62, 59, 59, 59, 59, 59, 59, 59];
    const r = replay(vol, vals.map((_, i) => at(i)), vals);
    expect(r[7]!.state).toBe("high");
    expect(r[8]!.state).toBe("unknown"); // 1 h after entering: dwell does not keep a stale label
    expect(r[9]!.state).toBe("normal"); // restart: plain(62) = normal (NOT high, no memory)
    expect(r[9]!.since).toBe(at(9));
  });

  it("restart into high keeps high until dwell passes, even if the value drops below exit", () => {
    let s = step(vol, initialState(), at(0), 80);
    expect(s.state).toBe("high");
    s = step(vol, s, at(1), 20);
    expect(s.state).toBe("high");
    s = step(vol, s, at(6), 20);
    expect(s.state).toBe("low");
  });

  it("trend: up above +1, stays until < +0.8, dwell 6 h (v3-minimal)", () => {
    const tc = trendConfig();
    const vals = [0, 0, 0, 0, 0, 0, 0, 1.05, 0.9, 0.85, 0.79, 0.79, 0.79, 0.79, 0.5];
    const s = replay(tc, vals.map((_, i) => at(i)), vals).map((x) => x.state);
    expect(s[6]).toBe("ranging");
    expect(s[7]).toBe("up"); // 7 h after the restart: dwell passed
    expect(s[9]).toBe("up"); // 0.85 is above the 0.8 exit
    expect(s[10]).toBe("up"); // 0.79 < 0.8 but only 3 h since entering
    expect(s[12]).toBe("up"); // 5 h
    expect(s[13]).toBe("ranging"); // 6 h since entering
    const d = [0, 0, 0, 0, 0, 0, 0, -1.2, -0.7, -0.7];
    expect(replay(tc, d.map((_, i) => at(i)), d).map((x) => x.state)[9]).toBe("down"); // dwell (2 h)
  });
});

describe("trend (spec Axis 2)", () => {
  it("worked example: $60.00 → $63.60 with σ 0.80% → z = 1.49, up", () => {
    const z = trendZ(63.6, 60, 0.008);
    expect(z).toBeCloseTo(1.49, 2);
    expect(trendConfig().plain(z)).toBe("up");
  });

  it("uses σ from 24 h earlier and is null when that σ is warm-up or the old close is missing", () => {
    const closes = Array.from({ length: 100 }, (_, i) => ({ t: T0 + i * H, p: 100 * Math.exp(0.001 * i + 0.004 * Math.sin(i)) }));
    const vol = ewmaSeries(closes);
    const tr = trendSeries(vol);
    expect(tr[71]!.z).toBeNull(); // σ at hour 47 is warm-up
    const h = 90;
    const expected = Math.log(vol[h]!.p / vol[h - 24]!.p) / (vol[h - 24]!.sigma! * Math.sqrt(24));
    expect(tr[h]!.z).toBeCloseTo(expected, 12);
    const gappy = ewmaSeries(closes.filter((_, i) => i !== 66));
    const g = trendSeries(gappy).find((x) => x.t === T0 + 90 * H)!;
    expect(g.z).toBeNull(); // close at h−24 is missing
  });
});

describe("sentiment (spec Axis 3)", () => {
  it("zones use CoinGecko's bands", () => {
    expect([0, 30, 31, 45, 46, 55, 56, 70, 71, 100].map(zoneOf)).toEqual([
      "extreme_fear", "extreme_fear", "fear", "fear", "neutral", "neutral", "greed", "greed", "extreme_greed", "extreme_greed",
    ]);
  });

  it("a day's value is available at 03:00 UTC the next day: 02:59 uses the day before, 03:01 the new one", () => {
    const d10 = Date.UTC(2026, 11, 10);
    const d11 = Date.UTC(2026, 11, 11);
    const pts = [
      { day: Date.UTC(2026, 11, 9), value: 20 },
      { day: d10, value: 16 },
      { day: d11, value: 50 },
    ];
    expect(sentimentAt(pts, Date.UTC(2026, 11, 12, 2, 59)).value).toBe(16);
    expect(sentimentAt(pts, Date.UTC(2026, 11, 12, 3, 1)).value).toBe(50);
    expect(sentimentAt(pts, Date.UTC(2026, 11, 11, 12)).value).toBe(16); // the 11th's own value is never used on the 11th
  });

  it("older than 36 h (from publication) → null", () => {
    const pts = [{ day: Date.UTC(2026, 11, 10), value: 16 }]; // published 11 Dec 03:00
    expect(sentimentAt(pts, Date.UTC(2026, 11, 12, 15)).value).toBe(16); // 36 h after publication
    expect(sentimentAt(pts, Date.UTC(2026, 11, 12, 15, 1)).value).toBeNull();
  });
});

describe("trading hours (spec Axis 5)", () => {
  it("IST window 09:00-23:00", () => {
    const cfg = { tz: "Asia/Kolkata", windows: ["09:00-23:00"] };
    expect(inTradingHours(Date.UTC(2026, 0, 1, 3, 30), cfg)).toBe(true); // 09:00 IST
    expect(inTradingHours(Date.UTC(2026, 0, 1, 17, 30), cfg)).toBe(false); // 23:00 IST (end is exclusive)
    expect(inTradingHours(Date.UTC(2026, 0, 1, 17, 29), cfg)).toBe(true);
  });

  it("wraps past midnight: 22:00-02:00", () => {
    const cfg = { tz: "UTC", windows: ["22:00-02:00"] };
    expect(inTradingHours(Date.UTC(2026, 0, 1, 23, 30), cfg)).toBe(true);
    expect(inTradingHours(Date.UTC(2026, 0, 1, 1, 59), cfg)).toBe(true);
    expect(inTradingHours(Date.UTC(2026, 0, 1, 2, 0), cfg)).toBe(false);
    expect(inTradingHours(Date.UTC(2026, 0, 1, 12, 0), cfg)).toBe(false);
  });

  it("no windows / no timezone / bad timezone → null", () => {
    expect(inTradingHours(T0, { tz: "UTC", windows: [] })).toBeNull();
    expect(inTradingHours(T0, null)).toBeNull();
    expect(inTradingHours(T0, { tz: "Mars/Olympus", windows: ["09:00-10:00"] })).toBeNull();
  });
});

describe("crowding info-only (v3-minimal Layer 1)", () => {
  const tk = (exchangeId: string, rate: number, oi: number, symbol = "X"): TickerIn => ({
    exchangeId, market: exchangeId, symbol, fundingRate: rate, openInterestUsd: oi, lastTradedAt: T0,
  });
  const info = (tickers: TickerIn[]) => crowdingInfo({ tickers, t: T0, fetchedAt: T0, dOI24: 3 });

  it("normalises to % per 8 h and clips to ±0.3", () => {
    expect(to8h(0.00125, 1).v).toBeCloseTo(0.01, 12);
    expect(to8h(0.01, 8).v).toBe(0.01);
    expect(to8h(0.1, 1)).toEqual({ v: 0.3, clipped: true });
  });

  it("weighted median ignores one broken feed; exact half → midpoint", () => {
    expect(weightedMedian([{ v: 0.01, w: 30 }, { v: 0.012, w: 30 }, { v: 0.3, w: 40 }])).toBe(0.012);
    expect(weightedMedian([{ v: 1, w: 1 }, { v: 3, w: 1 }])).toBe(2);
  });

  it("caps any weight at 40% and hands the excess to the others pro rata", () => {
    const w = capWeights([70, 10, 10, 10]);
    expect(w[0]).toBeCloseTo(0.4, 12);
    expect(w[1]).toBeCloseTo(0.2, 12);
    expect(w.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 12);
    const two = capWeights([50, 45, 5]); // both big ones capped, the small one takes the rest
    expect(two).toEqual([0.4, 0.4, expect.closeTo(0.2, 12)]);
    expect(capWeights([25, 25, 25, 25])).toEqual([0.25, 0.25, 0.25, 0.25]);
  });

  it("the cap changes the median: a dominant venue no longer decides alone", () => {
    const r = info([tk("binance_futures", 0.05, 70), tk("bybit", 0.01, 10), tk("okex_swap", 0.01, 10), tk("bitget_futures", 0.01, 10)]);
    expect(r.F).toBe(0.01); // uncapped, Binance's 70% would make the median 0.05
    expect(r.why).toMatch(/Binance capped at 40%/);
  });

  it("uses only the 4 predicted venues; Hyperliquid is a separate cross-check; others count only in coverage", () => {
    const r = info([tk("binance_futures", 0.01, 30), tk("bybit", 0.01, 30), tk("okex_swap", 0.01, 20), tk("hyperliquid", 0.2, 50), tk("weird_dex", 1, 70)]);
    expect(r.venues.map((v) => v.exchangeId)).toEqual(["binance_futures", "bybit", "okex_swap"]);
    expect(r.F).toBe(0.01);
    expect(r.crossCheck!.rate8h).toBeCloseTo(0.3, 12); // 0.2 × 8 = 1.6, clipped
    expect(r.coverage).toBeCloseTo(80 / 200, 12);
    expect(r.label).toBe("Info only · coverage 40% of reported OI");
  });

  it("fewer than 3 of the 4 predicted venues → unknown", () => {
    const r = info([tk("binance_futures", 0.01, 50), tk("bybit", 0.01, 50), tk("hyperliquid", 0.01, 50)]);
    expect(r.reading).toBe("unknown");
    expect(r.F).toBeNull();
  });

  it("readings: high above +0.03, negative below −0.01, else normal", () => {
    const three = (f: number) => info([tk("binance_futures", f, 30), tk("bybit", f, 30), tk("okex_swap", f, 30)]).reading;
    expect(three(0.031)).toBe("high");
    expect(three(-0.011)).toBe("negative");
    expect(three(0.01)).toBe("normal");
  });
});
