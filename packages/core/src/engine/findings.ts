// The findings JSON: the ONLY thing the AI coach sees about a trader's record. Every number here is
// computed by the engine; the only text is the engine's own template sentence and fixed labels.
import type { Episode } from "./record/episodes";
import { runDiscovery, SEVERE_LOSS_DEFINITION, TESTS, type Label, type TestId } from "./record/engine";
import type { EpisodeFacts } from "./behaviour/episode-facts";

export const ENGINE_VERSION = "v3-minimal" as const;

/**
 * Tests that stay descriptive only: they can never become a "pattern".
 * Source: math-lab/REPORT.md, Stage 3 "Simulation 1: null" (1,000 histories on Wallet A's structure,
 * seed 100000, 999 shuffles): T5's false-positive rate was 7.2% against a 6.4% limit (fail);
 * T4 could not be checked (Wallet A has no episodes with a stop at open). Approved 12 Dec 2026.
 */
export const DESCRIPTIVE_ONLY: readonly TestId[] = ["T4", "T5"];

/** Cap on transactions loaded per user (newest first). Approved 12 Dec 2026. */
export const MAX_HISTORY_TXS = 5000;

export interface HistoryInfo {
  transactions: number;
  /** Older history wasn't loaded: the record is based on the most recent `transactions`. */
  truncated: boolean;
  /** Earliest loaded transaction time, ms (null when none). */
  from: number | null;
  to: number | null;
}

export interface TestFinding {
  id: TestId;
  name: string;
  condition: string;
  /** The lab's label, unchanged. */
  label: Label;
  descriptiveOnly: boolean;
  n_in: number;
  severe_loss_in: number;
  n_out: number;
  severe_loss_out: number;
  rate_in: number | null;
  rate_out: number | null;
  shrunk_in: number;
  shrunk_out: number;
  comparison_score: number | null;
  p: number | null;
  /** Benjamini-Hochberg adjusted p over all 8 (untestable = 1). Display only: decisions use bh_pass. */
  q_bh: number;
  bh_pass: boolean;
  stable_halves: boolean | null;
  informative_weeks: number | null;
  untestable_why: string | null;
  example_episode_ids: string[];
  sentence: string;
  suggestion: { level: "remind"; preTicked: boolean } | null;
}

/** What a finding's badge says. "no link" / "nothing to compare" are display words, not engine labels. */
export type FindingBadge = Label | "no link" | "nothing to compare";

/**
 * The badge shown next to a finding. It follows the SAME branches as the engine's sentence(), so the
 * two can never disagree: when the group did no worse (reverse or flat), the sentence says
 * "no link to report", and so does the badge, even though the engine's label is still "early sign".
 * The engine's label itself is left unchanged (math-lab parity).
 */
export function findingBadge(t: Pick<TestFinding, "label" | "n_in" | "severe_loss_in" | "n_out" | "severe_loss_out">): FindingBadge {
  if (t.label === "not enough data") return t.label;
  if (t.n_out === 0) return "nothing to compare";
  if (t.severe_loss_in / t.n_in <= t.severe_loss_out / t.n_out) return "no link";
  return t.label;
}

export interface Findings {
  engineVersion: typeof ENGINE_VERSION;
  /** The outcome every test counts: a severe-loss outcome (see outcomeDefinition). */
  outcomeName: "severe_loss";
  outcomeDefinition: typeof SEVERE_LOSS_DEFINITION;
  computedAt: number;
  seed: number;
  B: number;
  timeZone: string;
  history: HistoryInfo & { basedOn: string };
  record: {
    episodes: number;
    completeEpisodes: number;
    closedWithOutcome: number;
    /** Closed episodes with a severe-loss outcome. */
    severeLoss: number;
    liquidated: number;
    baseRate: number;
    sessions: number;
    weeks: number;
  };
  descriptiveOnly: { tests: readonly TestId[]; source: string };
  tests: TestFinding[];
}

/** BH-adjusted p-values (step-up): q_(i) = min over j ≥ i of (m / j) · p_(j), capped at 1. */
export function bhAdjusted(ps: number[]): number[] {
  const m = ps.length;
  const order = ps.map((p, i) => [p, i] as const).sort((a, b) => a[0] - b[0]);
  const q = new Array<number>(m).fill(1);
  let running = 1;
  for (let r = m - 1; r >= 0; r--) {
    const [p, i] = order[r]!;
    running = Math.min(running, (m / (r + 1)) * p);
    q[i] = Math.min(1, running);
  }
  return q;
}

export interface FindingsInput {
  episodes: Episode[];
  facts: Record<string, EpisodeFacts>;
  /** Passed in, never Date.now(). */
  now: number;
  seed: number;
  B?: number;
  timeZone: string;
  history: HistoryInfo;
}

export function buildFindings(input: FindingsInput): Findings {
  const descriptiveOnly = new Set<TestId>(DESCRIPTIVE_ONLY);
  const d = runDiscovery(input.episodes, input.facts, { seed: input.seed, B: input.B, descriptiveOnly });
  const q = bhAdjusted(d.tests.map((t) => t.pForBh));
  const closed = input.episodes.filter((e) => e.severeLoss !== null);
  const h = input.history;
  return {
    engineVersion: ENGINE_VERSION,
    outcomeName: "severe_loss",
    outcomeDefinition: SEVERE_LOSS_DEFINITION,
    computedAt: input.now,
    seed: input.seed,
    B: d.B,
    timeZone: input.timeZone,
    history: { ...h, basedOn: h.truncated ? `based on the most recent ${h.transactions} transactions` : "based on the full history" },
    record: {
      episodes: input.episodes.length,
      completeEpisodes: input.episodes.filter((e) => e.complete).length,
      closedWithOutcome: d.closedKnown,
      severeLoss: d.severeLossTotal,
      liquidated: closed.filter((e) => e.liquidated).length,
      baseRate: d.p0,
      sessions: d.sessions,
      weeks: d.weeks,
    },
    descriptiveOnly: { tests: DESCRIPTIVE_ONLY, source: "math-lab null simulation, 12 Dec 2026: T5 above its false-positive limit; T4 not checkable" },
    tests: d.tests.map((t, i) => {
      const c = t.coach;
      return {
        id: c.test_id,
        name: TESTS[i]!.name,
        condition: c.condition,
        label: c.label,
        descriptiveOnly: descriptiveOnly.has(c.test_id),
        n_in: c.n_in,
        severe_loss_in: c.severe_loss_in,
        n_out: c.n_out,
        severe_loss_out: c.severe_loss_out,
        rate_in: c.n_in ? c.severe_loss_in / c.n_in : null,
        rate_out: c.n_out ? c.severe_loss_out / c.n_out : null,
        shrunk_in: c.shrunk_in,
        shrunk_out: c.shrunk_out,
        comparison_score: c.comparison_score,
        p: c.p,
        q_bh: q[i]!,
        bh_pass: c.bh_pass,
        stable_halves: c.stable_halves,
        informative_weeks: t.perm?.informativeWeeks ?? null,
        untestable_why: t.untestableWhy,
        example_episode_ids: c.example_episode_ids,
        sentence: c.sentence,
        suggestion: c.suggestion,
      };
    }),
  };
}
