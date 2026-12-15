// One doorway decision + what the trader did next -> the body of POST /v1/verdicts.
// Built in the page (it knows the decision), sent through the bridge, and POSTed by the background
// (it holds the session token; the page never sees it).
import type { Action, FiredRule, SkippedRule, VerdictKind } from "@tilt/core";
import type { Decision } from "./decide";
import { VERDICT_LIMITS } from "@tilt/core/limits";

export type Choice = "released" | "cancelled" | "proceeded";

export interface VerdictReport {
  verdict: VerdictKind;
  /** The Actions judged, without the raw instruction bytes. */
  actions: Omit<Action, "raw">[];
  fired: FiredRule[];
  /** Rules that applied but were skipped for missing data (the trader was told on jup.ag). */
  skipped?: SkippedRule[];
  choice: Choice;
  reason?: string;
  decidedAt: string;
}

/** Same limits as the server's schema, so a huge multi-instruction request isn't refused whole. */
const MAX_ACTIONS = VERDICT_LIMITS.actions;
const MAX_FIRED = VERDICT_LIMITS.fired;

/** A sign request with no Perps trade in it (a swap, a sign-in message) isn't worth a record. */
export const worthReporting = (d: Decision) => d.results.length > 0 || d.kind === "unreadable";

export function verdictReport(d: Decision, choice: Choice, decidedAt: number, reason?: string, skipped?: SkippedRule[]): VerdictReport {
  const seen = new Set<string>();
  const fired = d.results
    .flatMap((r) => r.verdict.fired)
    .filter((f) => !seen.has(f.ruleId) && seen.add(f.ruleId)) // one line per rule, even if two actions fired it
    .slice(0, MAX_FIRED);
  return {
    verdict: d.kind,
    actions: d.results.slice(0, MAX_ACTIONS).map(({ action: { raw: _raw, ...rest } }) => rest),
    fired,
    ...(skipped?.length ? { skipped: skipped.slice(0, MAX_FIRED) } : {}),
    choice,
    ...(reason ? { reason } : {}),
    decidedAt: new Date(decidedAt).toISOString(),
  };
}
