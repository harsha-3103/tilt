// Stage 3: the 8-test engine (statistics, permutation, BH, stability, labels, coach) and the simulations.
import { describe, expect, it } from "vitest";
import { runTests, sentence, sessionIndex, sessionsOf, TESTS, type Row } from "../src/core/discovery/engine";
import { baseRate, benjaminiHochberg, comparisonScore, permutationTest, probit, rng, shrunk, strata, weekStart, type Obs } from "../src/core/discovery/stats";
import { lag1WithinWeek, nullHistory, plantedHistory, templateOf, type NullParams } from "../src/core/discovery/sim";
import type { Episode } from "../src/core/episodes/episodes";

const H = 3_600_000;
const WEEK = 7 * 24 * H;
const MON = Date.UTC(2026, 10, 2); // a Monday

describe("shrinkage and comparison score (v3-minimal)", () => {
  it("p0 = (B + 0.5) / (N + 1); θ̂ = (x + 10·p0) / (n + 10)", () => {
    expect(baseRate(117, 371)).toBeCloseTo(117.5 / 372, 12);
    expect(baseRate(0, 9)).toBe(0.05);
    expect(shrunk(4, 6, 0.3)).toBeCloseTo((4 + 3) / 16, 12);
  });

  it("comparison score: 0.5 for identical groups, matches Monte Carlo otherwise", () => {
    expect(comparisonScore(3, 10, 3, 10, 0.3)).toBeCloseTo(0.5, 6);
    const exact = comparisonScore(6, 10, 3, 20, 0.3);
    // Independent check: 200k Monte Carlo draws, Beta(a, b) = G_a / (G_a + G_b) from gamma draws.
    const r = rng(1);
    const gamma = (k: number): number => {
      // Marsaglia-Tsang, k ≥ 1; boost for k < 1.
      if (k < 1) return gamma(k + 1) * Math.pow(r(), 1 / k);
      const d = k - 1 / 3, c = 1 / Math.sqrt(9 * d);
      for (;;) {
        let x: number, v: number;
        do { const u1 = r() || 1e-12, u2 = r(); x = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2); v = 1 + c * x; } while (v <= 0);
        v = v * v * v;
        const u = r();
        if (Math.log(u) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
      }
    };
    const beta = (a: number, b: number) => { const x = gamma(a); return x / (x + gamma(b)); };
    let hits = 0;
    const n = 200_000;
    for (let i = 0; i < n; i++) if (beta(6 + 3, 4 + 7) > beta(3 + 3, 17 + 7)) hits++;
    expect(exact).toBeGreaterThan(0.9);
    expect(Math.abs(exact - hits / n)).toBeLessThan(0.005);
  });
});

const obs = (label: boolean, bad: boolean, week = 0, session = 0): Obs => ({ label, bad, week, session });

describe("week-stratified permutation test", () => {
  it("plus-one p-value matches exact enumeration (1 week, 4 episodes, 2 in: worst assignment p = 1/6)", () => {
    const o = [obs(true, true, 0, 1), obs(true, true, 0, 2), obs(false, false, 0, 3), obs(false, false, 0, 4)];
    const r = permutationTest(o, 60_000, rng(3))!;
    expect(r.tObs).toBe(1);
    expect(r.p).toBeCloseTo(1 / 6, 2);
    expect(r.informativeWeeks).toBe(1);
  });

  it("a week where everyone is in (or out) is not informative: nothing moves, p = 1", () => {
    const o = [obs(true, true, 0, 1), obs(true, true, 0, 2), obs(false, false, 1, 3), obs(false, false, 1, 4)];
    const r = permutationTest(o, 999, rng(1))!;
    expect(r.informativeWeeks).toBe(0);
    expect(r.p).toBe(1);
  });

  it("labels never move between weeks", () => {
    // Week 0: in-group all bad; week 1: everyone good. Mixing weeks would make T_obs look extreme.
    const o = [obs(true, true, 0, 1), obs(false, true, 0, 2), obs(false, false, 1, 3), obs(false, false, 1, 4), obs(true, false, 1, 5)];
    const r = permutationTest(o, 5000, rng(2))!;
    expect(r.p).toBeGreaterThan(0.3);
  });

  it("unit = session when the label is constant inside every session of the week, else episode", () => {
    const constant = strata([obs(true, true, 0, 1), obs(true, false, 0, 1), obs(false, false, 0, 2)]);
    expect(constant[0]!.bySession).toBe(true);
    expect(constant[0]!.units).toEqual([{ n: 2, bad: 1 }, { n: 1, bad: 0 }]);
    const mixed = strata([obs(true, true, 0, 1), obs(false, false, 0, 1), obs(false, false, 0, 2)]);
    expect(mixed[0]!.bySession).toBe(false);
    expect(mixed[0]!.units).toHaveLength(3);
  });

  it("Benjamini-Hochberg at q = 0.10 over 8 (untestable entered as p = 1)", () => {
    expect(benjaminiHochberg([0.001, 0.02, 1, 1, 1, 1, 1, 1], 0.1)).toEqual([true, true, false, false, false, false, false, false]);
    expect(benjaminiHochberg([0.013, 1, 1, 1, 1, 1, 1, 1], 0.1)).toEqual(Array(8).fill(false)); // needs ≤ 0.0125
    expect(benjaminiHochberg([0.04, 0.05, 0.03, 0.02, 0.06, 1, 1, 1], 0.1).filter(Boolean)).toHaveLength(5);
  });
});

describe("sessions and weeks", () => {
  const ep = (times: number[], byTrader = true): Episode => ({ actions: times.map((t) => ({ t, byTrader })), stops: [] }) as unknown as Episode;

  it("a new session after > 4 h without a trader action; keeper/liquidation actions don't extend it", () => {
    const s = sessionsOf([ep([0, 3 * H, 7 * H]), ep([11.5 * H], false), ep([12 * H])]);
    expect(s.map((x) => [x.start / H, x.end / H])).toEqual([[0, 7], [12, 12]]);
    expect(sessionIndex(s, 8 * H)).toBe(0);
    expect(sessionIndex(s, 12 * H)).toBe(1);
  });

  it("weeks are UTC Monday-Sunday", () => {
    expect(weekStart(MON + 6 * 24 * H + 23 * H)).toBe(MON);
    expect(weekStart(MON + WEEK)).toBe(MON + WEEK);
  });
});

// ---------- engine end to end on synthetic rows ----------

const NULLS = () => TESTS.map(() => null as boolean | null);
/** 40 weeks × 4 one-episode sessions; slot 0 labels the first two of each week. */
function rows(make: (w: number, i: number) => { label: boolean; bad: boolean }, weeks = 40): Row[] {
  const out: Row[] = [];
  for (let w = 0; w < weeks; w++)
    for (let i = 0; i < 4; i++) {
      const { label, bad } = make(w, i);
      const labels = NULLS();
      labels[0] = label;
      out.push({ id: `e${w}-${i}`, openAt: MON + w * WEEK + i * 6 * H, bad, session: w * 4 + i, week: MON + w * WEEK, labels });
    }
  return out;
}

describe("labels, stability and the coach", () => {
  const strong = rows((_, i) => ({ label: i < 2, bad: i < 2 }));

  it("a strong, stable, harmful effect is a 'pattern' with a remind suggestion, pre-ticked at ≥ 50 episodes", () => {
    const t = runTests(strong, { B: 2000 }).tests[0]!;
    expect(t.coach.label).toBe("pattern");
    expect(t.coach.bh_pass).toBe(true);
    expect(t.coach.stable_halves).toBe(true);
    expect(t.coach.suggestion).toEqual({ level: "remind", preTicked: true });
    expect(t.coach.sentence).toMatch(/^80 of your 80 trades that opened within 15 min of a losing close went badly .*vs 0 of 80 otherwise\. Pattern/);
    // untestable tests are in the BH family as p = 1
    expect(runTests(strong, { B: 2000 }).tests.slice(1).every((x) => x.pForBh === 1)).toBe(true);
  });

  it("a test that failed the null simulation never becomes a pattern", () => {
    const t = runTests(strong, { B: 2000, descriptiveOnly: new Set(["T1"]) }).tests[0]!;
    expect(t.coach.label).toBe("early sign");
  });

  it("T_obs ≤ 0 is never a pattern, and the sentence is neutral (no warning)", () => {
    const better = rows((_, i) => ({ label: i < 2, bad: i >= 2 }));
    const t = runTests(better, { B: 2000 }).tests[0]!;
    expect(t.tObs).toBe(-1);
    expect(t.coach.label).toBe("early sign");
    expect(t.coach.sentence).toContain("less often than your other trades");
    expect(t.coach.sentence).not.toMatch(/Early sign|Pattern|vs \d+ of \d+ otherwise/);
  });

  it("stability needs the same direction in both halves, each with ≥ 4 in-group", () => {
    // Harmful in the first 20 weeks, protective in the last 20.
    const flip = rows((w, i) => ({ label: i < 2, bad: w < 20 ? i < 2 : i >= 2 }));
    expect(runTests(flip, { B: 500 }).tests[0]!.coach.stable_halves).toBe(false);
    // Only 3 in-group episodes in the second half → stability can't be judged.
    const few = rows((w, i) => ({ label: i === 0 && (w < 20 || w < 23), bad: i === 0 }));
    expect(runTests(few, { B: 500 }).tests[0]!.coach.stable_halves).toBeNull();
  });

  it("< 5 in-group = 'not enough data'; < 6 informative weeks = untestable", () => {
    const four = rows((w, i) => ({ label: i === 0 && w < 4, bad: false }));
    expect(runTests(four, { B: 200 }).tests[0]!.coach.label).toBe("not enough data");
    const fiveWeeks = rows((_, i) => ({ label: i < 2, bad: i < 2 }), 5);
    const t = runTests(fiveWeeks, { B: 200 }).tests[0]!;
    expect(t.testable).toBe(false);
    expect(t.untestableWhy).toMatch(/informative weeks/);
    expect(t.coach.p).toBeNull();
  });

  it("sentence wording for each direction", () => {
    const t1 = TESTS[0];
    expect(sentence(t1, { n_in: 6, bad_in: 4, n_out: 20, bad_out: 3, label: "early sign" })).toBe(
      "4 of your 6 trades that opened within 15 min of a losing close went badly (lost half the stake or more), vs 3 of 20 otherwise. Early sign: an observation from your history, not a prediction.",
    );
    expect(sentence(t1, { n_in: 3, bad_in: 1, n_out: 20, bad_out: 3, label: "not enough data" })).toMatch(/^3 trades so far .*not enough/);
  });
});

// ---------- simulation generators ----------

describe("simulation generators", () => {
  const base = rows((w, i) => ({ label: (w + i) % 3 === 0, bad: (w * i) % 4 === 0 }), 200);
  const tpl = templateOf(base);

  it("lag-1 autocorrelation only pairs consecutive episodes in the same week", () => {
    // Each week is (bad, good). Same-week pairs are all (1 → 0): no variance → null.
    // If the (0 → 1) pairs across week boundaries were counted, it would come out as −1.
    const r = [0, 1, 2].flatMap((w) => [true, false].map((bad, i) => ({ ...base[0]!, week: w, id: `${w}${i}`, bad })));
    expect(lag1WithinWeek(r, (x) => x.bad)).toBeNull();
  });

  it("thresholded AR(1) keeps the prevalence; nulls stay null; label and outcome are independent", () => {
    const par: NullParams = { phiLabel: TESTS.map(() => 0.8), phiOutcome: 0.6, achievedLabel: [], achievedOutcome: 0 };
    let lab = 0, bad = 0, both = 0, n = 0;
    for (let h = 0; h < 40; h++) {
      const x = nullHistory(tpl, par, rng(h));
      for (const r of x) {
        expect(r.labels.slice(1).every((l) => l === null)).toBe(true);
        n++; if (r.labels[0]) lab++; if (r.bad) bad++; if (r.labels[0] && r.bad) both++;
      }
    }
    expect(lab / n).toBeCloseTo(tpl.prevalence[0]!, 1);
    expect(bad / n).toBeCloseTo(tpl.baseBad, 1);
    expect(both / n - (lab / n) * (bad / n)).toBeCloseTo(0, 2);
  });

  it("planted effect: in-group bad rate ≈ out-group + δ, prevalence ≈ 25%", () => {
    const par: NullParams = { phiLabel: TESTS.map(() => 0.3), phiOutcome: 0.3, achievedLabel: [], achievedOutcome: 0 };
    let nIn = 0, xIn = 0, nOut = 0, xOut = 0;
    for (let h = 0; h < 200; h++)
      for (const r of plantedHistory(tpl, par, 300, 0.2, rng(h))) {
        if (r.labels[0]) { nIn++; if (r.bad) xIn++; } else { nOut++; if (r.bad) xOut++; }
      }
    expect(nIn / (nIn + nOut)).toBeCloseTo(0.25, 1);
    expect(xIn / nIn - xOut / nOut).toBeCloseTo(0.2, 1);
  });

  it("probit is the inverse normal CDF", () => {
    expect(probit(0.5)).toBe(0);
    expect(probit(0.975)).toBeCloseTo(1.959964, 5);
    expect(probit(0.01)).toBeCloseTo(-2.326348, 5);
  });
});
