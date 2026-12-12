// Ported verbatim from math-lab/src/core/discovery/engine.ts (v3-minimal); only import paths differ. Parity: packages/core/test/engine-parity.test.ts
// The 8-test engine (spec v3-minimal Layer 3): per test counts → shrinkage → comparison score →
// week-stratified permutation → BH over all 8 → stability → label → coach JSON + sentence.
import type { Episode } from "./episodes";
import type { EpisodeFacts } from "../behaviour/episode-facts";
import { baseRate, benjaminiHochberg, comparisonScore, M, permutationTest, rng, shrunk, tStat, weekStart, type Obs, type PermResult } from "./stats";

export const TESTS = [
  { id: "T1", key: "t1", name: "cooldown", cond: "opened within 15 min of a losing close" },
  { id: "T2", key: "t2", name: "size jump", cond: "opened at 2× or more your usual size" },
  { id: "T3", key: "t3", name: "chase", cond: "opened chasing a strong 1-hour move (chase_z > 2)" },
  { id: "T4", key: "t4", name: "no stop at open", cond: "opened without a stop" },
  { id: "T5", key: "t5", name: "loss streak today", cond: "opened after 2 or more losing closes the same day" },
  { id: "T6", key: "t6", name: "volatility high", cond: "opened in high volatility" },
  { id: "T7", key: "t7", name: "against the trend", cond: "opened against the trend" },
  { id: "T8", key: "t8", name: "extreme mood", cond: "opened when Fear & Greed was extreme (≤ 30 or ≥ 71)" },
] as const;
export type TestId = (typeof TESTS)[number]["id"];

export const Q = 0.1;
export const B_REAL = 10_000;
export const MIN_IN_EARLY = 5;
export const MIN_SIDE_PATTERN = 8;
export const MIN_INFORMATIVE_WEEKS = 6;
export const MIN_HALF_IN = 4;
export const PRETICK_TOTAL = 50;
export const SESSION_GAP_MS = 4 * 3_600_000;

export type Label = "not enough data" | "early sign" | "pattern";

export interface CoachJson {
  test_id: TestId;
  condition: string;
  n_in: number;
  bad_in: number;
  n_out: number;
  bad_out: number;
  shrunk_in: number;
  shrunk_out: number;
  comparison_score: number | null;
  p: number | null;
  bh_pass: boolean;
  stable_halves: boolean | null;
  label: Label;
  example_episode_ids: string[];
  sentence: string;
  suggestion: { level: "remind"; preTicked: boolean } | null;
}

export interface TestResult {
  coach: CoachJson;
  tObs: number | null;
  testable: boolean;
  untestableWhy: string | null;
  perm: PermResult | null;
  halves: { first: { nIn: number; t: number | null }; second: { nIn: number; t: number | null } } | null;
  /** Why it is or isn't a pattern, gate by gate. */
  gates: { name: string; pass: boolean; detail: string }[];
  /** p entered into BH (1 when untestable). */
  pForBh: number;
  eligible: number;
  nullLabels: number;
}

export interface DiscoveryResult {
  episodesTotal: number;
  closedKnown: number;
  badTotal: number;
  p0: number;
  sessions: number;
  weeks: number;
  B: number;
  seed: number;
  tests: TestResult[];
}

/** Sessions: a new one starts after > 4 h without a trader action. Liquidations don't extend one. */
export function sessionsOf(eps: Episode[]): { start: number; end: number }[] {
  const times = eps
    .flatMap((e) => [...e.actions.filter((a) => a.byTrader).map((a) => a.t), ...e.stops.filter((s) => s.byTrader).map((s) => s.t)])
    .sort((a, b) => a - b);
  const out: { start: number; end: number }[] = [];
  for (const t of times) {
    const last = out.at(-1);
    if (last && t - last.end <= SESSION_GAP_MS) last.end = t;
    else out.push({ start: t, end: t });
  }
  return out;
}

/** Index of the session containing t (the last session starting at or before t). */
export function sessionIndex(sessions: { start: number }[], t: number): number {
  let lo = 0, hi = sessions.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sessions[mid]!.start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

export interface Row {
  id: string;
  openAt: number;
  bad: boolean;
  session: number;
  /** Week the episode's SESSION starts in (a session is never split across weeks). */
  week: number;
  labels: (boolean | null)[];
}

/** Closed episodes with a known outcome, tagged with session, week and the 8 labels. */
export function rowsOf(eps: Episode[], facts: Record<string, EpisodeFacts>): Row[] {
  const sessions = sessionsOf(eps);
  return eps
    .filter((e) => e.bad !== null)
    .sort((a, b) => a.openAt - b.openAt)
    .map((e) => {
      const s = sessionIndex(sessions, e.openAt);
      const f = facts[e.id]!;
      return { id: e.id, openAt: e.openAt, bad: e.bad!, session: s, week: weekStart(sessions[s]?.start ?? e.openAt), labels: TESTS.map((t) => f[t.key] as boolean | null) };
    });
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The coach's template sentence: restates counts only; never a warning when the group did better. */
export function sentence(t: (typeof TESTS)[number], c: Pick<CoachJson, "n_in" | "bad_in" | "n_out" | "bad_out" | "label">): string {
  const tail = "an observation from your history, not a prediction.";
  if (c.label === "not enough data")
    return `${plural(c.n_in, "trade", "trades")} so far ${t.cond}: not enough to say anything yet (5 are needed).`;
  if (c.n_out === 0) return `All ${c.n_in} of your trades with a known outcome ${t.cond}, so there is nothing to compare them with. ${cap(tail)}`;
  const rin = c.bad_in / c.n_in;
  const rout = c.bad_out / c.n_out;
  const head = `${c.bad_in} of your ${c.n_in} trades that ${t.cond} went badly (lost half the stake or more)`;
  if (rin < rout) return `${head}: less often than your other trades (${c.bad_out} of ${c.n_out}). ${cap(tail)}`;
  if (rin === rout) return `${head}: about as often as your other trades (${c.bad_out} of ${c.n_out}). ${cap(tail)}`;
  if (c.label === "pattern")
    return `${head}, vs ${c.bad_out} of ${c.n_out} otherwise. Pattern: this held up under the luck check and in both halves of your history. It is associated with bad outcomes; ${tail}`;
  return `${head}, vs ${c.bad_out} of ${c.n_out} otherwise. Early sign: ${tail}`;
}
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export interface EngineOptions {
  B?: number;
  seed?: number;
  /** Tests that failed the null simulation: descriptive only, never "pattern". */
  descriptiveOnly?: Set<TestId>;
  /** Skip the comparison-score integral (simulations don't need it). */
  fast?: boolean;
}

/** Run all 8 tests on prepared rows. Pure given the seed. */
export function runTests(rows: Row[], opts: EngineOptions = {}): Omit<DiscoveryResult, "episodesTotal" | "sessions"> {
  const B = opts.B ?? B_REAL;
  const seed = opts.seed ?? 1;
  const N = rows.length;
  const badTotal = rows.filter((r) => r.bad).length;
  const p0 = baseRate(badTotal, N);
  const partial = TESTS.map((t, k) => {
    const elig = rows.filter((r) => r.labels[k] !== null);
    const obs: Obs[] = elig.map((r) => ({ label: r.labels[k]!, bad: r.bad, week: r.week, session: r.session }));
    const inG = elig.filter((r) => r.labels[k]);
    const outG = elig.filter((r) => !r.labels[k]);
    const nIn = inG.length, xIn = inG.filter((r) => r.bad).length, nOut = outG.length, xOut = outG.filter((r) => r.bad).length;
    const tObs = tStat(obs);
    // Permute only when the test can be a pattern at all; otherwise p stays unreported (= 1 in BH).
    let perm: PermResult | null = null;
    let why: string | null = null;
    if (nIn < MIN_SIDE_PATTERN || nOut < MIN_SIDE_PATTERN) why = `needs ≥ ${MIN_SIDE_PATTERN} in and ≥ ${MIN_SIDE_PATTERN} out (has ${nIn} / ${nOut})`;
    else {
      perm = permutationTest(obs, B, rng(seed * 1000 + k));
      if (perm && perm.informativeWeeks < MIN_INFORMATIVE_WEEKS) why = `needs ≥ ${MIN_INFORMATIVE_WEEKS} informative weeks (has ${perm.informativeWeeks})`;
    }
    const testable = why === null && perm !== null;
    // Stability: T > 0 in both chronological halves (split at the median open time), ≥ 4 in-group each.
    const half = Math.ceil(elig.length / 2);
    const h1 = obs.slice(0, half), h2 = obs.slice(half);
    const halves = { first: { nIn: h1.filter((o) => o.label).length, t: tStat(h1) }, second: { nIn: h2.filter((o) => o.label).length, t: tStat(h2) } };
    const stable =
      halves.first.nIn < MIN_HALF_IN || halves.second.nIn < MIN_HALF_IN ? null : (halves.first.t ?? 0) > 0 && (halves.second.t ?? 0) > 0 && halves.first.t !== null && halves.second.t !== null;
    return { t, k, elig, inG, nIn, xIn, nOut, xOut, tObs, perm, why, testable, halves, stable };
  });
  const pForBh = partial.map((x) => (x.testable ? x.perm!.p : 1));
  const bh = benjaminiHochberg(pForBh, Q);
  const tests: TestResult[] = partial.map((x, i) => {
    const gates = [
      { name: `≥ ${MIN_SIDE_PATTERN} in and ≥ ${MIN_SIDE_PATTERN} out`, pass: x.nIn >= MIN_SIDE_PATTERN && x.nOut >= MIN_SIDE_PATTERN, detail: `${x.nIn} in / ${x.nOut} out` },
      { name: `≥ ${MIN_INFORMATIVE_WEEKS} informative weeks`, pass: (x.perm?.informativeWeeks ?? 0) >= MIN_INFORMATIVE_WEEKS, detail: x.perm ? `${x.perm.informativeWeeks} of ${x.perm.weeks} weeks` : "not run" },
      { name: "worse in the group (T > 0)", pass: (x.tObs ?? 0) > 0, detail: x.tObs === null ? "no comparison" : `T = ${(x.tObs * 100).toFixed(1)} points` },
      { name: `BH at q = ${Q} over all 8`, pass: bh[i]!, detail: x.testable ? `p = ${x.perm!.p.toFixed(4)}` : "untestable → p = 1" },
      { name: "same direction in both halves", pass: x.stable === true, detail: `T first ${fmtT(x.halves.first.t)} (${x.halves.first.nIn} in), second ${fmtT(x.halves.second.t)} (${x.halves.second.nIn} in)` },
      { name: "passed the null simulation", pass: !opts.descriptiveOnly?.has(x.t.id), detail: opts.descriptiveOnly?.has(x.t.id) ? "descriptive only" : "ok" },
    ];
    const label: Label = x.nIn < MIN_IN_EARLY ? "not enough data" : gates.every((g) => g.pass) ? "pattern" : "early sign";
    const examples = [...x.inG].sort((a, b) => Number(b.bad) - Number(a.bad) || b.openAt - a.openAt).slice(0, 3).map((r) => r.id);
    const coachBase = {
      test_id: x.t.id,
      condition: x.t.cond,
      n_in: x.nIn,
      bad_in: x.xIn,
      n_out: x.nOut,
      bad_out: x.xOut,
      shrunk_in: shrunk(x.xIn, x.nIn, p0),
      shrunk_out: shrunk(x.xOut, x.nOut, p0),
      comparison_score: opts.fast || x.nOut === 0 || x.nIn === 0 ? null : comparisonScore(x.xIn, x.nIn, x.xOut, x.nOut, p0, M),
      p: x.testable ? x.perm!.p : null,
      bh_pass: bh[i]!,
      stable_halves: x.stable,
      label,
      example_episode_ids: examples,
      suggestion: label === "pattern" ? { level: "remind" as const, preTicked: N >= PRETICK_TOTAL } : null,
    };
    return {
      coach: { ...coachBase, sentence: sentence(x.t, coachBase) },
      tObs: x.tObs,
      testable: x.testable,
      untestableWhy: x.why,
      perm: x.perm,
      halves: x.halves,
      gates,
      pForBh: pForBh[i]!,
      eligible: x.elig.length,
      nullLabels: rows.length - x.elig.length,
    };
  });
  return { closedKnown: N, badTotal, p0, weeks: new Set(rows.map((r) => r.week)).size, B, seed, tests };
}
const fmtT = (t: number | null) => (t === null ? "n/a" : `${(t * 100).toFixed(1)} pts`);

export function runDiscovery(eps: Episode[], facts: Record<string, EpisodeFacts>, opts: EngineOptions = {}): DiscoveryResult {
  const rows = rowsOf(eps, facts);
  return { episodesTotal: eps.length, sessions: new Set(rows.map((r) => r.session)).size, ...runTests(rows, opts) };
}
