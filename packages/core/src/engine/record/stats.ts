// Ported verbatim from math-lab/src/core/discovery/stats.ts (v3-minimal); only import paths differ. Parity: packages/core/test/engine-parity.test.ts
// Layer 3 statistics, pure (spec v3-minimal "Per test", "Shrinkage", "Luck check", "Stability").
// Randomness is always passed in (a seeded generator), so every result is reproducible.

/** Small, fast, seeded PRNG (mulberry32). Not cryptographic; it only needs to be reproducible. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal draw (Box-Muller). */
export function normal(r: () => number): number {
  let u = 0;
  while (u === 0) u = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

/** Inverse standard normal CDF (Acklam's rational approximation, |error| < 1.2e-9). */
export function probit(p: number): number {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
  if (p > 1 - lo) return -probit(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
}

// ---------- shrinkage ----------

export const M = 10;

/** Trader base rate, smoothed so it is never exactly 0 or 1: p0 = (B + 0.5) / (N + 1). */
export const baseRate = (severe: number, n: number) => (severe + 0.5) / (n + 1);

/** Shrunk rate θ̂ = (x + m·p0) / (n + m). */
export const shrunk = (x: number, n: number, p0: number, m = M) => (x + m * p0) / (n + m);

/** ln Γ(z), Lanczos (g = 7, n = 9); accurate to ~1e-15 for z > 0. */
export function lgamma(z: number): number {
  const g = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  z -= 1;
  let x = g[0]!;
  for (let i = 1; i < 9; i++) x += g[i]! / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

const GRID = 4000;

/** Beta(a, b) density on the midpoint grid, normalised to sum to 1 (so it's a probability mass). */
function betaMass(a: number, b: number): Float64Array {
  const out = new Float64Array(GRID);
  const lb = lgamma(a) + lgamma(b) - lgamma(a + b);
  let s = 0;
  for (let i = 0; i < GRID; i++) {
    const t = (i + 0.5) / GRID;
    out[i] = Math.exp((a - 1) * Math.log(t) + (b - 1) * Math.log(1 - t) - lb);
    s += out[i]!;
  }
  for (let i = 0; i < GRID; i++) out[i]! /= s;
  return out;
}

/**
 * Comparison score P(θ_in > θ_out) with θ_g ~ Beta(x_g + m·p0, n_g − x_g + m·(1 − p0)) (plug-in p0).
 * Exact numerical integration on a 4,000-point grid; ties on a grid cell count half.
 * A ranking score, not a calibrated probability (p0's own uncertainty is ignored).
 */
export function comparisonScore(xIn: number, nIn: number, xOut: number, nOut: number, p0: number, m = M): number {
  const fin = betaMass(xIn + m * p0, nIn - xIn + m * (1 - p0));
  const fout = betaMass(xOut + m * p0, nOut - xOut + m * (1 - p0));
  let cum = 0; // P(θ_out below this cell)
  let p = 0;
  for (let i = 0; i < GRID; i++) {
    p += fin[i]! * (cum + fout[i]! / 2);
    cum += fout[i]!;
  }
  return p;
}

// ---------- permutation test ----------

/** One eligible episode as the test sees it. */
export interface Obs {
  label: boolean;
  severeLoss: boolean;
  week: number;
  session: number;
}

export interface Unit {
  n: number;
  severeLosses: number;
}
interface Week {
  units: Unit[];
  inCount: number;
  bySession: boolean;
}

export interface PermResult {
  tObs: number;
  p: number;
  B: number;
  informativeWeeks: number;
  weeks: number;
  weeksBySession: number;
}

/** T = severe-loss rate in − severe-loss rate out. Null when either side is empty. */
export function tStat(obs: Pick<Obs, "label" | "severeLoss">[]): number | null {
  let nIn = 0, xIn = 0, nOut = 0, xOut = 0;
  for (const o of obs) {
    if (o.label) { nIn++; if (o.severeLoss) xIn++; } else { nOut++; if (o.severeLoss) xOut++; }
  }
  return nIn && nOut ? xIn / nIn - xOut / nOut : null;
}

/**
 * Build the strata. Per week: if the label is constant inside every session of that week, whole
 * sessions are the shuffling unit; otherwise single episodes are.
 */
export function strata(obs: Obs[]): Week[] {
  const weeks = new Map<number, Obs[]>();
  for (const o of obs) (weeks.get(o.week) ?? weeks.set(o.week, []).get(o.week)!).push(o);
  const out: Week[] = [];
  for (const list of weeks.values()) {
    const sessions = new Map<number, Obs[]>();
    for (const o of list) (sessions.get(o.session) ?? sessions.set(o.session, []).get(o.session)!).push(o);
    const constant = [...sessions.values()].every((s) => s.every((o) => o.label === s[0]!.label));
    // In-group units go first, so the observed assignment is "the first inCount units".
    const groups = constant ? [...sessions.values()] : list.map((o) => [o]);
    const inU = groups.filter((g) => g[0]!.label);
    const outU = groups.filter((g) => !g[0]!.label);
    const toUnit = (g: Obs[]): Unit => ({ n: g.length, severeLosses: g.filter((o) => o.severeLoss).length });
    out.push({ units: [...inU.map(toUnit), ...outU.map(toUnit)], inCount: inU.length, bySession: constant });
  }
  return out;
}

/**
 * One-sided week-stratified permutation test of "in-group is worse".
 * p = (1 + #{T_j ≥ T_obs}) / (B + 1). Each week keeps its own number of in-group units.
 */
export function permutationTest(obs: Obs[], B: number, r: () => number): PermResult | null {
  const tObs = tStat(obs);
  if (tObs === null) return null;
  const ws = strata(obs);
  const informative = ws.filter((w) => w.inCount > 0 && w.inCount < w.units.length);
  // Totals are fixed; only the in-group's (n, severe losses) changes, so T needs two sums per permutation.
  let N = 0, X = 0, nFixed = 0, xFixed = 0;
  for (const w of ws) {
    for (const u of w.units) { N += u.n; X += u.severeLosses; }
    if (w.inCount === w.units.length) for (const u of w.units) { nFixed += u.n; xFixed += u.severeLosses; }
  }
  const idx = informative.map((w) => Int32Array.from(w.units.keys()));
  let hits = 0;
  const eps = 1e-12; // floating-point ties count as "≥"
  for (let j = 0; j < B; j++) {
    let nIn = nFixed, xIn = xFixed;
    for (let k = 0; k < informative.length; k++) {
      const w = informative[k]!;
      const ix = idx[k]!;
      // Partial Fisher-Yates: draw inCount units without replacement.
      for (let i = 0; i < w.inCount; i++) {
        const pick = i + Math.floor(r() * (ix.length - i));
        const tmp = ix[i]!; ix[i] = ix[pick]!; ix[pick] = tmp;
        const u = w.units[ix[i]!]!;
        nIn += u.n; xIn += u.severeLosses;
      }
    }
    const nOut = N - nIn;
    if (nIn === 0 || nOut === 0) continue; // can't happen when T_obs exists; guard anyway
    const t = xIn / nIn - (X - xIn) / nOut;
    if (t >= tObs - eps) hits++;
  }
  return { tObs, p: (1 + hits) / (B + 1), B, informativeWeeks: informative.length, weeks: ws.length, weeksBySession: ws.filter((w) => w.bySession).length };
}

/** Benjamini-Hochberg: which hypotheses pass at level q (untestable ones should be entered as p = 1). */
export function benjaminiHochberg(ps: number[], q: number): boolean[] {
  const order = ps.map((p, i) => [p, i] as const).sort((a, b) => a[0] - b[0]);
  let k = 0;
  order.forEach(([p], r) => {
    if (p <= ((r + 1) / ps.length) * q) k = r + 1;
  });
  const pass = ps.map(() => false);
  for (let r = 0; r < k; r++) pass[order[r]![1]] = true;
  return pass;
}

/** UTC Monday 00:00 of the week containing t. */
export function weekStart(t: number): number {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
}
