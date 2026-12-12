// Ported verbatim from math-lab/src/core/discovery/sim.ts (v3-minimal); only import paths differ. Parity: packages/core/test/engine-parity.test.ts
// Simulations for the 8-test engine (spec v3-minimal "Simulations", design approved 12 Dec):
//  - NULL (gates tests): labels and outcomes each AR(1)-autocorrelated within weeks, generated
//    independently (no association). T6-T8 labels fixed within a session. Strength matched to
//    Wallet A's observed lag-1 autocorrelation, separately for each label and for the outcome.
//  - STRESS (informational only): one shared within-week regime drives both labels and outcomes.
//  - PLANTED: in-group severe-loss rate = out-group + δ, prevalence 25%, noise from the NULL generator.
// Structure (weeks, sessions, which episodes have a non-null label) is copied from Wallet A.
import { runTests, TESTS, type Row, type TestId } from "./engine";
import { normal, probit, rng } from "./stats";

/** T6-T8 are market facts: fixed for a whole session in the simulation. */
export const SESSION_FIXED = new Set([5, 6, 7]);

export interface Template {
  rows: Row[];
  /** Per test: share of eligible episodes in the group. */
  prevalence: number[];
  baseSevereLoss: number;
  acLabel: (number | null)[];
  acOutcome: number;
}

/** Lag-1 autocorrelation of a 0/1 series over consecutive episodes in the same week (both defined). */
export function lag1WithinWeek(rows: Row[], value: (r: Row) => boolean | null): number | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1]!, b = rows[i]!;
    if (a.week !== b.week) continue;
    const va = value(a), vb = value(b);
    if (va === null || vb === null) continue;
    xs.push(+va);
    ys.push(+vb);
  }
  if (xs.length < 3) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / xs.length, my = ys.reduce((s, v) => s + v, 0) / ys.length;
  let sxy = 0, sxx = 0, syy = 0;
  xs.forEach((x, i) => { sxy += (x - mx) * (ys[i]! - my); sxx += (x - mx) ** 2; syy += (ys[i]! - my) ** 2; });
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null;
}

export function templateOf(rows: Row[]): Template {
  return {
    rows,
    prevalence: TESTS.map((_, k) => {
      const e = rows.filter((r) => r.labels[k] !== null);
      return e.length ? e.filter((r) => r.labels[k]).length / e.length : 0;
    }),
    baseSevereLoss: rows.filter((r) => r.severeLoss).length / rows.length,
    acLabel: TESTS.map((_, k) => lag1WithinWeek(rows, (r) => r.labels[k] ?? null)),
    acOutcome: lag1WithinWeek(rows, (r) => r.severeLoss) ?? 0,
  };
}

/**
 * AR(1) latent series, restarted at each week: x_i = φ·x_{i−1} + √(1−φ²)·ε. Stationary N(0, 1),
 * so thresholding at probit(p) gives prevalence p whatever φ is. With bySession, one value per
 * session (the AR(1) runs over sessions), repeated for each of its episodes.
 */
function ar1(rows: Row[], phi: number, r: () => number, bySession: boolean): Float64Array {
  const out = new Float64Array(rows.length);
  const s = Math.sqrt(1 - phi * phi);
  let prev = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const newWeek = i === 0 || rows[i - 1]!.week !== row.week;
    const sameSession = i > 0 && rows[i - 1]!.session === row.session;
    if (bySession && sameSession && !newWeek) { out[i] = prev; continue; }
    prev = newWeek ? normal(r) : phi * prev + s * normal(r);
    out[i] = prev;
  }
  return out;
}

const thresholded = (lat: Float64Array, p: number) => Array.from(lat, (x) => x < probit(p));

/** Simulated lag-1 autocorrelation at φ, averaged over 60 histories with fixed seeds (smooth in φ). */
export function simulatedAc(rows: Row[], phi: number, p: number, bySession: boolean, mask: ((r: Row) => boolean) | null = null): number {
  if (p <= 0 || p >= 1) return 0;
  const pos = new Map(rows.map((r, i) => [r, i]));
  let s = 0, n = 0;
  for (let rep = 0; rep < 60; rep++) {
    const v = thresholded(ar1(rows, phi, rng(9000 + rep), bySession), p);
    const x = lag1WithinWeek(rows, (r) => (mask && !mask(r) ? null : v[pos.get(r)!]!));
    if (x !== null) { s += x; n++; }
  }
  return n ? s / n : 0;
}

/**
 * φ whose simulated lag-1 autocorrelation matches the target. Bisection on [0, 0.99]. When even
 * φ = 0 overshoots (session-fixed labels repeat within a session by construction), φ = 0.
 */
export function calibratePhi(rows: Row[], target: number | null, p: number, bySession: boolean, mask: ((r: Row) => boolean) | null = null): number {
  if (target === null || target <= 0 || p <= 0 || p >= 1) return 0;
  const ac = (phi: number) => simulatedAc(rows, phi, p, bySession, mask);
  let lo = 0, hi = 0.99;
  if (ac(hi) <= target) return hi;
  if (ac(lo) >= target) return lo;
  for (let it = 0; it < 18; it++) {
    const mid = (lo + hi) / 2;
    if (ac(mid) < target) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface NullParams {
  phiLabel: number[];
  phiOutcome: number;
  /** Autocorrelation the generator actually produces, to show next to Wallet A's target. */
  achievedLabel: number[];
  achievedOutcome: number;
}

export function calibrateNull(t: Template): NullParams {
  const mask = (k: number) => (r: Row) => r.labels[k] !== null;
  const phiLabel = TESTS.map((_, k) => calibratePhi(t.rows, t.acLabel[k] ?? null, t.prevalence[k]!, SESSION_FIXED.has(k), mask(k)));
  const phiOutcome = calibratePhi(t.rows, t.acOutcome, t.baseSevereLoss, false);
  return {
    phiLabel,
    phiOutcome,
    achievedLabel: TESTS.map((_, k) => simulatedAc(t.rows, phiLabel[k]!, t.prevalence[k]!, SESSION_FIXED.has(k), mask(k))),
    achievedOutcome: simulatedAc(t.rows, phiOutcome, t.baseSevereLoss, false),
  };
}

/** One NULL history: Wallet A's structure and masks, independent AR(1) labels and outcome. */
export function nullHistory(t: Template, par: NullParams, r: () => number): Row[] {
  const severe = thresholded(ar1(t.rows, par.phiOutcome, r, false), t.baseSevereLoss);
  const labels = TESTS.map((_, k) => thresholded(ar1(t.rows, par.phiLabel[k]!, r, SESSION_FIXED.has(k)), t.prevalence[k]!));
  return t.rows.map((row, i) => ({ ...row, severeLoss: severe[i]!, labels: row.labels.map((l, k) => (l === null ? null : labels[k]![i]!)) }));
}

// ---------- stress test: one shared regime ----------

export const STRESS_PHI = 0.9;

export interface StressParams {
  wLabel: number[];
  wOutcome: number;
}

/** Latent = √w·z + √(1−w)·e, z a shared within-week AR(1) (φ = 0.9), e independent noise. */
function loaded(z: Float64Array, w: number, rows: Row[], r: () => number, bySession: boolean): Float64Array {
  const out = new Float64Array(z.length);
  for (let i = 0; i < z.length; i++) {
    // A session-fixed label keeps the value it had at the session's first episode.
    const same = bySession && i > 0 && rows[i - 1]!.session === rows[i]!.session && rows[i - 1]!.week === rows[i]!.week;
    out[i] = same ? out[i - 1]! : Math.sqrt(w) * z[i]! + Math.sqrt(1 - w) * normal(r);
  }
  return out;
}

export function calibrateStress(t: Template): StressParams {
  const fit = (target: number | null, p: number, bySession: boolean, mask: ((r: Row) => boolean) | null) => {
    if (target === null || target <= 0) return 0;
    const pos = new Map(t.rows.map((row, i) => [row, i]));
    const ac = (w: number) => {
      let s = 0, n = 0;
      for (let rep = 0; rep < 60; rep++) {
        const rr = rng(7000 + rep);
        const z = ar1(t.rows, STRESS_PHI, rr, false);
        const v = thresholded(loaded(z, w, t.rows, rr, bySession), p);
        const x = lag1WithinWeek(t.rows, (row) => (mask && !mask(row) ? null : v[pos.get(row)!]!));
        if (x !== null) { s += x; n++; }
      }
      return n ? s / n : 0;
    };
    let lo = 0, hi = 1;
    if (ac(hi) <= target) return hi;
    for (let it = 0; it < 16; it++) {
      const mid = (lo + hi) / 2;
      if (ac(mid) < target) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  };
  return {
    wLabel: TESTS.map((_, k) => fit(t.acLabel[k] ?? null, t.prevalence[k]!, SESSION_FIXED.has(k), (r) => r.labels[k] !== null)),
    wOutcome: fit(t.acOutcome, t.baseSevereLoss, false, null),
  };
}

export function stressHistory(t: Template, par: StressParams, r: () => number): Row[] {
  const z = ar1(t.rows, STRESS_PHI, r, false);
  const severe = thresholded(loaded(z, par.wOutcome, t.rows, r, false), t.baseSevereLoss);
  const labels = TESTS.map((_, k) => thresholded(loaded(z, par.wLabel[k]!, t.rows, r, SESSION_FIXED.has(k)), t.prevalence[k]!));
  return t.rows.map((row, i) => ({ ...row, severeLoss: severe[i]!, labels: row.labels.map((l, k) => (l === null ? null : labels[k]![i]!)) }));
}

// ---------- running the simulations ----------

export const B_SIM = 999;
export const NOMINAL = 0.05;

export interface NullTestStats {
  id: TestId;
  histories: number;
  testable: number;
  rawRate: number | null;
  limit: number | null;
  patternRate: number;
  pass: boolean | null;
}

export interface NullRun {
  histories: number;
  tests: NullTestStats[];
  anyPatternRate: number;
}

/** Run n histories from a generator and tally the false-positive rates. */
export function runNull(n: number, gen: (r: () => number) => Row[], seed: number, onProgress?: (i: number) => void): NullRun {
  const testable = new Array(8).fill(0), raw = new Array(8).fill(0), pattern = new Array(8).fill(0);
  let any = 0;
  for (let h = 0; h < n; h++) {
    const rows = gen(rng(seed + h));
    const res = runTests(rows, { B: B_SIM, seed: seed + h, fast: true });
    let anyP = false;
    res.tests.forEach((t, k) => {
      if (t.testable) { testable[k]++; if (t.perm!.p <= NOMINAL) raw[k]++; }
      if (t.coach.label === "pattern") { pattern[k]++; anyP = true; }
    });
    if (anyP) any++;
    if (onProgress && h % 50 === 0) onProgress(h);
  }
  return {
    histories: n,
    anyPatternRate: any / n,
    tests: TESTS.map((t, k) => {
      const m = testable[k];
      const rate = m ? raw[k] / m : null;
      const limit = m ? NOMINAL + 2 * Math.sqrt((NOMINAL * (1 - NOMINAL)) / m) : null;
      return { id: t.id, histories: n, testable: m, rawRate: rate, limit, patternRate: pattern[k] / n, pass: rate === null ? null : rate <= limit! };
    }),
  };
}

// ---------- planted effect ----------

export const PLANT_SLOT = 0; // the planted test occupies T1's slot (an episode-level label)
export const PLANT_PREVALENCE = 0.25;

export interface PlantedCell {
  size: number;
  delta: number;
  histories: number;
  power: number;
  earlyOrBetter: number;
  direction: number;
  testable: number;
}

/** A contiguous window of `size` episodes from the template, so real week/session structure is kept. */
function window(t: Template, size: number, r: () => number): Row[] {
  const start = Math.floor(r() * (t.rows.length - size + 1));
  return t.rows.slice(start, start + size);
}

export function plantedHistory(t: Template, par: NullParams, size: number, delta: number, r: () => number): Row[] {
  const rows = window(t, size, r);
  const pOut = t.baseSevereLoss - PLANT_PREVALENCE * delta; // keeps the overall severe-loss rate ≈ Wallet A's
  const planted = thresholded(ar1(rows, par.phiLabel[PLANT_SLOT]!, r, false), PLANT_PREVALENCE);
  const lat = ar1(rows, par.phiOutcome, r, false);
  const severe = rows.map((_, i) => lat[i]! < probit(planted[i] ? pOut + delta : pOut));
  const labels = TESTS.map((_, k) => (k === PLANT_SLOT ? planted : thresholded(ar1(rows, par.phiLabel[k]!, r, SESSION_FIXED.has(k)), t.prevalence[k]!)));
  return rows.map((row, i) => ({
    ...row,
    severeLoss: severe[i]!,
    labels: row.labels.map((l, k) => (k === PLANT_SLOT ? labels[k]![i]! : l === null ? null : labels[k]![i]!)),
  }));
}

export function runPlanted(t: Template, par: NullParams, size: number, delta: number, n: number, seed: number): PlantedCell {
  let power = 0, early = 0, dir = 0, testable = 0;
  for (let h = 0; h < n; h++) {
    const r = rng(seed + h);
    const rows = plantedHistory(t, par, size, delta, r);
    const res = runTests(rows, { B: B_SIM, seed: seed + h, fast: true });
    const x = res.tests[PLANT_SLOT]!;
    if (x.coach.label === "pattern") power++;
    if (x.coach.label !== "not enough data") early++;
    if ((x.tObs ?? 0) > 0) dir++;
    if (x.testable) testable++;
  }
  return { size, delta, histories: n, power: power / n, earlyOrBetter: early / n, direction: dir / n, testable: testable / n };
}
