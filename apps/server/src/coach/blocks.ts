// The coach's visual blocks: "the AI chooses, the code renders".
// The AI calls show_snapshot / show_findings / show_rule_activity / suggest and at most names a focus,
// a fact or a value. Everything the trader then SEES in the block (counts, labels, sentences, titles,
// reasons) is filled in here, by code, from stored data. So a block can't carry an invented number.
//
// Each builder takes the tool's raw input (untrusted), validates it with Zod, and returns either a
// block or an error the AI reads back ("Not shown: ...").
import { z } from "zod";
import {
  engine,
  findingBadge,
  readback,
  RECEIPT_TESTS,
  type ActivityItem,
  type CoachBlock,
  type CoachCard,
  type FactId,
  type Findings,
  type FindingsBlock,
  type ReplayChart,
  type Rule,
  type RuleActivityBlock,
  type SnapshotBlock,
  type Suggestion,
  type SuggestionsBlock,
  type TestFinding,
} from "@tilt/core";
import type { ActivityInput, ReplayableGroup } from "./context";
import { buildCard } from "./proposals";
import { ACTIVITY_DAYS } from "../config";

/** Stored data the blocks are filled from. The routes load it; runTurn passes it through. */
export interface BlockSources {
  findings: Findings | null;
  /** Recent verdicts and rule changes. Absent on the demo (no recorded activity). */
  activity?: ActivityInput;
  replayable?: readonly ReplayableGroup[];
}

export type Built<T> = { ok: true; block: T } | { ok: false; error: string };

const TEST_IDS = engine.TESTS.map((t) => t.id);
const testDef = (id: string) => engine.TESTS.find((t) => t.id === id);

// ---------- show_snapshot ----------

export const SnapshotInput = z.object({}).strict();

export function snapshotBlock(raw: unknown, s: BlockSources): Built<SnapshotBlock> {
  if (!SnapshotInput.safeParse(raw ?? {}).success) return { ok: false, error: "show_snapshot takes no input" };
  const f = s.findings;
  if (!f || f.record.closedWithOutcome === 0) return { ok: false, error: "no closed trades in the record yet: say 'not enough data yet' instead" };
  return {
    ok: true,
    block: {
      type: "snapshot",
      closedTrades: f.record.closedWithOutcome,
      severeLosses: f.record.severeLoss,
      liquidations: f.record.liquidated,
      sessions: f.record.sessions,
      from: f.history.from === null ? null : Math.round(f.history.from),
      to: f.history.to === null ? null : Math.round(f.history.to),
    },
  };
}

// ---------- show_findings ----------

export const FindingsInput = z.object({ focus: z.enum(TEST_IDS as [string, ...string[]]).optional() }).strict();

export function findingsBlock(raw: unknown, s: BlockSources): Built<FindingsBlock> {
  const p = FindingsInput.safeParse(raw ?? {});
  if (!p.success) return { ok: false, error: `focus must be one of ${TEST_IDS.join(", ")}` };
  const f = s.findings;
  if (!f) return { ok: false, error: "no record yet: say 'not enough data yet' instead" };
  return {
    ok: true,
    block: {
      type: "findings",
      focus: p.data.focus ?? null,
      tiles: f.tests.map((t) => ({
        id: t.id,
        name: t.name,
        badge: findingBadge(t),
        severeIn: t.severe_loss_in,
        nIn: t.n_in,
        severeOut: t.severe_loss_out,
        nOut: t.n_out,
        sentence: t.sentence,
      })),
    },
  };
}

// ---------- show_rule_activity ----------

export const ActivityToolInput = z.object({}).strict();

export function ruleActivityBlock(raw: unknown, s: BlockSources, rules: readonly Rule[]): Built<RuleActivityBlock> {
  if (!ActivityToolInput.safeParse(raw ?? {}).success) return { ok: false, error: "show_rule_activity takes no input" };
  const a = s.activity;
  if (!a) return { ok: false, error: "this trader has no recorded rule activity (demo)" };
  const known = new Map(rules.map((r) => [r.id, r]));
  for (const ch of a.ruleChanges) for (const r of [ch.oldRule, ch.newRule]) if (r && !known.has(r.id)) known.set(r.id, r);
  const ruleText = (id: string, fallback: string | null) => (known.has(id) ? readback(known.get(id)!) : fallback || "a rule since removed");

  const items: ActivityItem[] = [
    ...a.verdicts.flatMap((v): ActivityItem[] =>
      v.verdict === "remind" || v.verdict === "pause" || v.verdict === "block"
        ? [{ kind: "verdict", at: v.decidedAt, verdict: v.verdict, rule: v.fired[0] ? ruleText(v.fired[0].ruleId, v.fired[0].traderWords) : "a rule", choice: v.choice }]
        : [],
    ),
    ...a.ruleChanges.map((c): ActivityItem => ({ kind: "change", at: c.at, change: c.kind, rule: c.newRule ? readback(c.newRule) : c.oldRule ? readback(c.oldRule) : ruleText(c.ruleId, null) })),
  ]
    .sort((x, y) => y.at - x.at)
    .slice(0, ACTIVITY_ITEMS_SHOWN);
  return { ok: true, block: { type: "rule_activity", days: ACTIVITY_DAYS, items } };
}

/** A timeline longer than this stops being glanceable. */
export const ACTIVITY_ITEMS_SHOWN = 8;

// ---------- suggest ----------

/** Facts a suggestion may be about: the offered facts that have a record test behind them, with a rule template. */
export const SUGGEST_FACTS = ["cooldown_min", "size_ratio", "chase_z", "no_stop_at_open", "volatility"] as const satisfies readonly FactId[];
type SuggestFact = (typeof SUGGEST_FACTS)[number];

const SuggestItem = z
  .object({
    kind: z.enum(["add_rule", "keep_rule"]),
    factId: z.enum(SUGGEST_FACTS),
    minutes: z.number().optional(),
    value: z.number().optional(),
  })
  .strict();
export const SuggestInput = z.object({ items: z.array(SuggestItem).min(1).max(3) }).strict();

/** The rule a suggestion would make, from the fact's template. Defaults = the record test's own threshold. */
function template(fact: SuggestFact, n: number | undefined): Pick<Rule, "when" | "if"> & { label: string } {
  switch (fact) {
    case "cooldown_min": {
      const m = n ?? engine.T1_WINDOW_MIN;
      return { when: ["open", "add"], if: [{ fact, op: "<", value: m }], label: `Add a ${m}-min cooldown` };
    }
    case "size_ratio": {
      const v = n ?? engine.T2_MULTIPLE;
      return { when: ["open"], if: [{ fact, op: ">=", value: v }], label: `Watch size jumps (${v}× your usual)` };
    }
    case "chase_z": {
      const v = n ?? engine.T3_CHASE;
      return { when: ["open", "add"], if: [{ fact, op: ">", value: v }], label: "Don't chase strong moves" };
    }
    case "no_stop_at_open":
      return { when: ["open"], if: [{ fact, op: "=", value: true }], label: "Set a stop before you open" };
    case "volatility":
      return { when: ["open"], if: [{ fact, op: "=", value: "high" }], label: "Take care in high volatility" };
  }
}

/**
 * What a suggestion card says about its rule: ONE short sentence a beginner understands. No fact names
 * (chase_z), no thresholds, no stats: the numbers live in the record tiles, the exact rule on the card.
 */
export const PLAIN_REASON: Record<SuggestFact, string> = {
  cooldown_min: "Makes you wait a little before opening a new trade right after a loss.",
  size_ratio: "Warns you when a new trade is much bigger than the ones you usually take.",
  chase_z: "Warns you when you open a trade right after the price jumped a lot in the last hour.",
  no_stop_at_open: "Reminds you to set a stop-loss, the price where you get out, before you open a trade.",
  volatility: "Warns you when you open a trade while the price is swinging wildly.",
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The one-line reason, by code, from the finding that measures the same behaviour. */
export function reasonFor(t: TestFinding | undefined): string {
  if (!t) return "Your record has no test for this yet.";
  const badge = findingBadge(t);
  const cond = testDef(t.id)?.cond ?? t.condition;
  const counts = `severe loss in ${t.severe_loss_in} of ${t.n_in} trades ${cond}, vs ${t.severe_loss_out} of ${t.n_out} otherwise.`;
  switch (badge) {
    case "pattern":
    case "early sign":
    case "observation only":
      return `${cap(badge)}: ${counts}`;
    case "no link":
      return "Your record shows no link here so far: this would be a guard, not a fix.";
    case "nothing to compare":
      return "Nothing to compare in your record yet.";
    case "not enough data":
      return "Not enough trades yet to tell if this matters for you.";
  }
}

export interface SuggestOutcome {
  block: SuggestionsBlock | null;
  /** One line per item the AI reads back: shown, or why not. */
  notes: string[];
}

/**
 * @param active  the trader's active rules (keep_rule needs one; add_rule on a fact already covered
 *                becomes a "make it stricter" card, which buildCard only allows when provably tighter)
 */
export function suggestBlock(raw: unknown, s: BlockSources, active: readonly Rule[], newId: () => string): SuggestOutcome {
  const p = SuggestInput.safeParse(raw ?? {});
  if (!p.success) {
    const i = p.error.issues[0];
    return { block: null, notes: [`Not shown: ${i ? `${i.path.join(".") || "input"}: ${i.message}` : "invalid input"}`] };
  }
  const items: Suggestion[] = [];
  const notes: string[] = [];
  const seen = new Set<string>();
  for (const it of p.data.items) {
    const key = `${it.kind}:${it.factId}`;
    if (seen.has(key)) {
      notes.push(`${key}: not shown twice`);
      continue;
    }
    seen.add(key);
    const testId = RECEIPT_TESTS[it.factId];
    const finding = s.findings?.tests.find((t) => t.id === testId);
    const name = testDef(testId ?? "")?.name ?? it.factId;
    const reason = reasonFor(finding); // the card's "why" (evidence from the record)
    const plain = PLAIN_REASON[it.factId]; // the one sentence the card shows
    const existing = active.find((r) => r.if.some((c) => c.fact === it.factId));
    const example = s.replayable?.find((g) => g.test === testId)?.trades[0]?.episodeId;

    if (it.kind === "keep_rule") {
      if (!existing) {
        notes.push(`${key}: not shown: no active rule uses ${it.factId}; use add_rule`);
        continue;
      }
      items.push({ id: newId(), kind: "keep_rule", title: `Keep your ${name} rule`, reason: plain, ...(example ? { exampleId: example } : {}) });
      notes.push(`${key}: shown`);
      continue;
    }

    const t = template(it.factId, it.minutes ?? it.value);
    const made = buildCard(
      { when: t.when, if: t.if, then: "remind", traderWords: "", why: reason, ...(existing ? { replacesRuleId: existing.id } : {}) },
      active,
      newId(),
    );
    if (!made.ok) {
      notes.push(`${key}: not shown: ${made.error}`);
      continue;
    }
    const card: CoachCard = made.card;
    items.push({ id: newId(), kind: "add_rule", title: existing ? `Make your ${name} rule stricter` : t.label, reason: plain, card, ...(example ? { exampleId: example } : {}) });
    notes.push(`${key}: shown`);
  }
  return { block: items.length ? { type: "suggestions", items } : null, notes };
}

/** Numbers a block puts on screen. The honesty guard allows these in the text too (they came from data). */
export function blockNumbers(b: SnapshotBlock | FindingsBlock | RuleActivityBlock | SuggestionsBlock): number[] {
  switch (b.type) {
    case "snapshot":
      return [b.closedTrades, b.severeLosses, b.liquidations, b.sessions];
    case "findings":
      return b.tiles.flatMap((t) => [t.severeIn, t.nIn, t.severeOut, t.nOut]);
    case "rule_activity":
      return [b.days, b.items.length];
    case "suggestions":
      return b.items.flatMap((i) => (i.card ? i.card.rule.if.flatMap((c) => (typeof c.value === "number" ? [c.value] : [])) : []));
  }
}

// ---------- after the AI is done ----------

/** Every rule card inside suggestion blocks (to backtest and store them like any card). */
export const suggestionCards = (blocks: readonly CoachBlock[]): CoachCard[] =>
  blocks.flatMap((b) => (b.type === "suggestions" ? b.items.flatMap((i) => (i.card ? [i.card] : [])) : []));

/**
 * Code's last touches, after the AI is done: backtest each suggestion's card (same as any card) and
 * attach each suggestion's example chart. `chartOf` answers undefined when a chart can't be built:
 * the "Show example" button then simply isn't there.
 */
export async function finishBlocks(
  blocks: readonly CoachBlock[],
  backtest: (cards: CoachCard[]) => CoachCard[],
  chartOf: (id: string) => Promise<ReplayChart | undefined> | ReplayChart | undefined,
): Promise<CoachBlock[]> {
  const out: CoachBlock[] = [];
  for (const b of blocks) {
    if (b.type !== "suggestions") {
      out.push(b);
      continue;
    }
    const items: Suggestion[] = [];
    for (const it of b.items) {
      const card = it.card ? backtest([it.card])[0] : undefined;
      const example = it.exampleId ? await chartOf(it.exampleId) : undefined;
      const { exampleId: _id, card: _card, example: _ex, ...rest } = it;
      items.push({ ...rest, ...(card ? { card } : {}), ...(example ? { exampleId: it.exampleId!, example } : {}) });
    }
    out.push({ ...b, items });
  }
  return out;
}

/** What is stored: blocks without example charts (history rebuilds them from exampleId, like replays). */
export const storableBlocks = (blocks: readonly CoachBlock[]): CoachBlock[] =>
  blocks.map((b) => (b.type === "suggestions" ? { ...b, items: b.items.map(({ example: _e, ...i }) => i) } : b));

/** A short note of what was shown, for the history the AI reads back (no numbers: it can't re-quote them). */
export function blocksForModel(blocks: readonly CoachBlock[] | undefined): string[] {
  return (blocks ?? []).map((b) => {
    switch (b.type) {
      case "snapshot":
        return "(Shown: record snapshot)";
      case "findings":
        return `(Shown: findings tiles${b.focus ? `, focus ${b.focus}` : ""})`;
      case "rule_activity":
        return "(Shown: rule activity timeline)";
      case "suggestions":
        return `(Shown: suggestions: ${b.items.map((i) => `${i.title}${i.card?.status ? ` [${i.card.status}]` : ""}`).join("; ")})`;
    }
  });
}
