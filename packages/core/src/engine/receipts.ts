// Receipts: when a rule fires, one line from the trader's own record about the same behaviour.
// Display only. Nothing here changes a verdict. The text is built by code from the findings JSON
// (counts + the record panel's badge + "not proof"), never by the AI.
import type { FactId } from "../facts/catalog";
import { FINDING_TAIL, TESTS, type TestId } from "./record/engine";
import { findingBadge, type Findings, type TestFinding } from "./findings";

/**
 * Which record test measures the same behaviour as a rule's fact. Only these facts get a receipt.
 * losses_today ↔ T5 ("2 or more losing closes the same day"). The other facts (risk_pct, leverage, …)
 * have no test, so they never get one.
 */
export const RECEIPT_TESTS: Partial<Record<FactId, TestId>> = {
  cooldown_min: "T1",
  size_ratio: "T2",
  chase_z: "T3",
  no_stop_at_open: "T4",
  losses_today: "T5",
  volatility: "T6",
  trend: "T7",
  mood: "T8",
};

/** The card's short caption for "observation only". The record panel keeps the long OBSERVATION_ONLY_NOTE. */
export const RECEIPT_OBSERVATION_ONLY = "Observation only: can't be fairly tested on history.";

/** The badges that earn a receipt. Each one means the group did WORSE (findingBadge says "no link" otherwise). */
const SHOWN = { pattern: "Pattern.", "early sign": "Early sign.", "observation only": RECEIPT_OBSERVATION_ONLY } as const;

const pct = (x: number, n: number) => `${Math.round((x / n) * 100)}%`;

/**
 * The receipt line for one test, or null when there is nothing worth showing
 * ("no link", "not enough data", "nothing to compare"). Uses the same badge as the record panel.
 */
export function receiptLine(t: TestFinding): string | null {
  const badge = findingBadge(t);
  if (!(badge in SHOWN)) return null;
  const def = TESTS.find((x) => x.id === t.id);
  if (!def || t.n_in === 0 || t.n_out === 0) return null;
  const tail = SHOWN[badge as keyof typeof SHOWN];
  return `Your record: trades ${def.cond}: ${t.severe_loss_in} of ${t.n_in} had a severe loss (${pct(t.severe_loss_in, t.n_in)}), vs ${t.severe_loss_out} of ${t.n_out} otherwise (${pct(t.severe_loss_out, t.n_out)}). ${tail} ${FINDING_TAIL}`;
}

/**
 * One receipt per fact, worked out once per sync (so a click only looks it up).
 * Fails open: missing or malformed findings give no receipts, never an error.
 */
export function receiptsByFact(findings: Findings | null | undefined): Partial<Record<FactId, string>> {
  const out: Partial<Record<FactId, string>> = {};
  try {
    const tests = findings?.tests;
    if (!Array.isArray(tests)) return out;
    for (const [fact, id] of Object.entries(RECEIPT_TESTS) as [FactId, TestId][]) {
      const t = tests.find((x) => x?.id === id);
      const line = t ? receiptLine(t) : null;
      if (line) out[fact] = line;
    }
  } catch {
    return {};
  }
  return out;
}
