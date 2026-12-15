// The fact catalog: every fact a rule can test, in one list.
// A rule may only name a fact from here, the schema checks values against `range`/`values`,
// and readback.ts turns `subject` into English. Add a fact here first, then compute it in compute.ts.
import type { ActionType } from "../action";
import { SIZE_RATIO_MIN, SIZE_RATIO_WINDOW, T3_CHASE } from "../engine/constants";

export const FACT_IDS = [
  "action_type",
  "asset",
  "side",
  "leverage",
  "size_usd",
  "risk_pct_of_account",
  "has_stop",
  "stop_moved_away_pct",
  "adding_to_loser",
  "losses_today",
  "minutes_since_last_loss",
  "run_up_1h_pct",
  "run_up_4h_pct",
  "stop_vs_volatility",
  "funding_crowding_pct",
  "trending",
  "us_market_open",
  // v3-minimal engine facts (math lab, verified). The coach offers these.
  "cooldown_min",
  "risk_pct",
  "collateral_exposure_pct",
  "size_ratio",
  "chase_z",
  "no_stop_at_open",
  "added_to_loser",
  "stop_widened_underwater",
  "day_loss_pct",
  "volatility",
  "trend",
  "mood",
] as const;

export type FactId = (typeof FACT_IDS)[number];

/** Every action type a rule can target. "unknown" is never a target: it always returns "unreadable". */
export const RULE_ACTION_TYPES = [
  "open",
  "add",
  "reduce",
  "close",
  "set_stop",
  "move_stop",
  "set_target",
  "move_target",
  "cancel_order",
] as const satisfies readonly ActionType[];

/** How the popup and the coach group facts. */
export const FACT_CATEGORIES = ["Timing", "Exposure", "Momentum", "Discipline", "Drawdown", "Market"] as const;
export type FactCategory = (typeof FACT_CATEGORIES)[number];

interface Base {
  id: FactId;
  category: FactCategory;
  description: string;
  /** Noun phrase the readback uses, in the trader's voice: "my leverage". Use factSubject() to word it for a rule. */
  subject: string;
  /** Short name for the checker's reason line: "leverage". Use factLabel() to word it for an action. */
  label: string;
  /**
   * Measured on the POSITION as it will be after the action, not on the trade alone. For an open
   * that's the same thing; for an add it's the whole position. factLabel() words it per action.
   */
  position?: true;
  /**
   * The fact only has a value for these action types (e.g. stop_moved_away_pct only for move_stop).
   * Readback skips the "when I ..." part if a rule targets nothing else. Omitted = any action.
   */
  onlyFor?: readonly ActionType[];
  /**
   * An older fact that overlaps a verified v3-minimal fact. Kept unchanged so existing rules behave
   * exactly as before; the coach doesn't offer it for new rules.
   */
  legacy?: true;
  /**
   * Still computed and still valid in a rule, but not shown or offered yet (e.g. US market hours,
   * kept for future tokenized-stock markets).
   */
  hidden?: true;
  /** Computed by the v3-minimal engine (ported from the math lab, parity-tested). */
  verified?: true;
}
export interface NumberFact extends Base {
  kind: "number";
  unit: "x" | "usd" | "pct" | "count" | "minutes" | "ratio";
  /** The values a rule may compare against. Computed values are never clamped to it. */
  range: { min: number; max: number };
}
export interface BooleanFact extends Base {
  kind: "boolean";
  /** Readback phrases for "= true" and "= false". */
  whenTrue: string;
  whenFalse: string;
}
export interface TextFact extends Base {
  kind: "text";
  /** Allowed values; undefined = any non-empty text (asset symbols change as markets get listed). */
  values?: readonly string[];
}
export type FactDef = NumberFact | BooleanFact | TextFact;

const defs: FactDef[] = [
  {
    id: "action_type", category: "Exposure", label: "action",
    kind: "text",
    values: RULE_ACTION_TYPES,
    subject: "the action",
    description: "What the trade does: open, add, reduce, close, set/move a stop or target, cancel an order.",
  },
  { id: "asset", category: "Exposure", label: "market", kind: "text", subject: "the market", description: "Market symbol, e.g. SOL. Missing if not in our list." },
  { id: "side", category: "Exposure", label: "side", kind: "text", values: ["long", "short"], subject: "the side", description: "Long or short." },
  {
    id: "leverage", category: "Exposure", label: "leverage", position: true,
    kind: "number",
    unit: "x",
    range: { min: 0, max: 500 },
    subject: "my leverage",
    description: "Open: leverage of this trade. Add: leverage of the whole position after the add (position size / collateral).",
  },
  {
    id: "size_usd", category: "Exposure", label: "trade size",
    kind: "number",
    unit: "usd",
    range: { min: 0, max: 1e9 },
    subject: "the trade size",
    description: "USD size this action opens, adds or reduces (not the whole position).",
  },
  {
    id: "risk_pct_of_account", category: "Exposure", legacy: true, label: "risk", position: true,
    kind: "number",
    unit: "pct",
    range: { min: 0, max: 100 },
    subject: "the risk on this position",
    description:
      "What I'd lose if the stop hits, as % of account value: size x distance to stop + fees. No stop = the full collateral.",
  },
  {
    id: "has_stop", category: "Discipline", label: "stop",
    kind: "boolean",
    subject: "the stop",
    whenTrue: "the position has a stop",
    whenFalse: "the position has no stop",
    description: "Whether the position has a stop AFTER this action.",
  },
  {
    id: "stop_moved_away_pct", category: "Discipline", label: "stop moved",
    kind: "number",
    unit: "pct",
    range: { min: -100, max: 100 },
    onlyFor: ["move_stop"],
    subject: "how far I move my stop away",
    description: "How far a moved stop went from the old one, in %. Positive = further from price (looser).",
  },
  {
    id: "adding_to_loser", category: "Discipline", legacy: true, label: "adding to loser",
    kind: "boolean",
    subject: "adding to a loser",
    whenTrue: "I add to a losing position",
    whenFalse: "I'm not adding to a losing position",
    description: "True when adding to a position that is currently under water.",
  },
  {
    id: "losses_today", category: "Drawdown", legacy: true, label: "losses today",
    kind: "number",
    unit: "count",
    range: { min: 0, max: 100 },
    subject: "the number of losing trades today",
    description: "Number of losing trades closed today.",
  },
  {
    id: "minutes_since_last_loss", category: "Timing", legacy: true, label: "time since last loss",
    kind: "number",
    unit: "minutes",
    range: { min: 0, max: 10_080 },
    subject: "the time since my last loss",
    description: "Minutes since the last losing trade closed.",
  },
  {
    id: "run_up_1h_pct", category: "Momentum", legacy: true, label: "1h move",
    kind: "number",
    unit: "pct",
    range: { min: -100, max: 1000 },
    subject: "the 1-hour price move",
    description: "Price change of the asset over the last hour, in % (negative = down). CoinGecko.",
  },
  {
    id: "run_up_4h_pct", category: "Momentum", legacy: true, label: "4h move",
    kind: "number",
    unit: "pct",
    range: { min: -100, max: 1000 },
    subject: "the 4-hour price move",
    description: "Price change of the asset over the last 4 hours, in % (negative = down). CoinGecko.",
  },
  {
    id: "stop_vs_volatility", category: "Discipline", legacy: true, label: "stop distance vs typical move",
    kind: "number",
    unit: "ratio",
    range: { min: 0, max: 100 },
    subject: "my stop distance compared to normal volatility",
    description: "Stop distance divided by the asset's typical move. Below 1 = the stop sits inside normal noise.",
  },
  {
    id: "funding_crowding_pct", category: "Market", legacy: true, label: "crowding",
    kind: "number",
    unit: "pct",
    range: { min: 0, max: 100 },
    subject: "how crowded my side is",
    description: "Crowding score 0-100 from funding + open interest (server-computed percentile). CoinGecko.",
  },
  {
    id: "trending", category: "Momentum", label: "trending",
    kind: "boolean",
    subject: "trending",
    whenTrue: "the coin is trending",
    whenFalse: "the coin is not trending",
    description: "The asset is on CoinGecko's trending search list.",
  },
  {
    id: "us_market_open", category: "Timing", hidden: true, label: "US market open",
    kind: "boolean",
    subject: "US market hours",
    whenTrue: "the US stock market is open",
    whenFalse: "the US stock market is closed",
    description: "Mon-Fri 9:30-16:00 New York time. Holidays are not counted.",
  },
  // ---------- v3-minimal engine facts (verified in the math lab) ----------
  {
    id: "cooldown_min", category: "Timing", verified: true, label: "time since last losing close",
    kind: "number",
    unit: "minutes",
    range: { min: 0, max: 10_080 },
    subject: "the time since my last losing trade closed",
    description: "Minutes since the last position closed with a net loss after fees. Unknown if there's none on record.",
  },
  {
    id: "risk_pct", category: "Exposure", verified: true, label: "risk", position: true,
    kind: "number",
    unit: "pct",
    range: { min: 0, max: 100 },
    subject: "my planned risk",
    description: "With a stop only: (size x distance from entry to stop + estimated fees) as % of account value. Open: this trade. Add: the whole position after the add.",
  },
  {
    id: "collateral_exposure_pct", category: "Exposure", verified: true, label: "capital committed", position: true,
    kind: "number",
    unit: "pct",
    range: { min: 0, max: 100 },
    subject: "the capital I commit",
    description: "Without a stop only: collateral as % of account value. Capital committed, not risk. Open: this trade. Add: the whole position after the add.",
  },
  {
    id: "size_ratio", category: "Exposure", verified: true, label: "size vs my usual",
    kind: "number",
    unit: "ratio",
    range: { min: 0, max: 1000 },
    onlyFor: ["open"],
    subject: "my opening size compared to my usual",
    description: `Opening size divided by the median of my previous (up to ${SIZE_RATIO_WINDOW}) opening sizes. Needs ${SIZE_RATIO_MIN} earlier openings.`,
  },
  {
    id: "chase_z", category: "Momentum", verified: true, label: "chase score",
    kind: "number",
    unit: "ratio",
    range: { min: -100, max: 100 },
    onlyFor: ["open", "add"],
    subject: "how hard I'm chasing the last hour's move",
    description: `The last hour's move in my direction, in units of normal hourly volatility. Above ${T3_CHASE} = chasing. CoinGecko.`,
  },
  {
    id: "no_stop_at_open", category: "Discipline", verified: true, label: "no stop at open",
    kind: "boolean",
    onlyFor: ["open"],
    subject: "opening without a stop",
    whenTrue: "I open without a stop",
    whenFalse: "I open with a stop",
    description: "An open with no stop attached in the same transaction.",
  },
  {
    id: "added_to_loser", category: "Discipline", verified: true, label: "adding to a loser",
    kind: "boolean",
    onlyFor: ["add"],
    subject: "adding to a losing position",
    whenTrue: "I add to a losing position",
    whenFalse: "I add to a position that isn't losing",
    description: "An add while the position is under water at the current price.",
  },
  {
    id: "stop_widened_underwater", category: "Discipline", verified: true, label: "stop widened under water",
    kind: "boolean",
    onlyFor: ["move_stop"],
    subject: "widening my stop while losing",
    whenTrue: "I move my stop further away while the position is losing",
    whenFalse: "I'm not widening a stop on a losing position",
    description: "A stop moved further from price while the position is under water.",
  },
  {
    id: "day_loss_pct", category: "Drawdown", verified: true, label: "Daily trading damage (realised)",
    kind: "number",
    unit: "pct",
    range: { min: 0, max: 100 },
    subject: "my daily trading damage (realised)",
    description: "Net realised loss today as % of the account value first seen today (\"since first seen today\").",
  },
  {
    id: "volatility", category: "Market", verified: true, label: "volatility",
    kind: "text",
    values: ["low", "normal", "high"],
    subject: "the market's volatility",
    description: "The asset's volatility state now (hourly, vs its own last 360 days). CoinGecko.",
  },
  {
    id: "trend", category: "Market", verified: true, label: "trend",
    kind: "text",
    values: ["down", "ranging", "up"],
    subject: "the market trend",
    description: "The asset's 24-hour trend state now. CoinGecko.",
  },
  {
    id: "mood", category: "Market", verified: true, label: "market mood",
    kind: "text",
    values: ["extreme_fear", "fear", "neutral", "greed", "extreme_greed"],
    subject: "the market mood",
    description: "Fear & Greed zone from the latest published value. CoinGecko.",
  },
];

export const FACTS: Record<FactId, FactDef> = Object.fromEntries(defs.map((d) => [d.id, d])) as Record<FactId, FactDef>;

/**
 * A fact's name worded for the action it is shown with. Position facts say what they measure:
 *   open -> "leverage for this trade", add -> "position leverage after this add",
 *   a stop/target change -> "position leverage after this change". No action known -> "leverage".
 */
export function factLabel(id: FactId, action?: ActionType): string {
  const def = FACTS[id];
  if (!def.position || !action) return def.label;
  if (action === "open") return `${def.label} for this trade`;
  if (action === "add") return `position ${def.label} after this add`;
  if (action === "unknown") return def.label;
  return `position ${def.label} after this change`;
}

/**
 * The readback's name for a fact. A position fact is just its label ("leverage"); the readback adds
 * what it covers with scopeWords(): "leverage is above 5x · opens and adds".
 */
export function factSubject(id: FactId): string {
  const def = FACTS[id];
  return def.position ? def.label : def.subject;
}

/** What a position fact covers, from the actions a rule watches: "opens and adds", "opens only". */
export function scopeWords(when: readonly ActionType[]): string {
  const parts: string[] = [];
  if (when.includes("open")) parts.push("opens");
  if (when.includes("add")) parts.push("adds");
  if (when.some((t) => t !== "open" && t !== "add")) parts.push("changes");
  if (parts.length === 1) return when.length === 1 ? `${parts[0]} only` : parts[0]!;
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** Facts grouped by category, in FACT_CATEGORIES order (catalog order inside each). */
export function factsByCategory(include: (f: FactDef) => boolean = () => true): { category: FactCategory; facts: FactDef[] }[] {
  return FACT_CATEGORIES.map((category) => ({ category, facts: defs.filter((d) => d.category === category && include(d)) })).filter((g) => g.facts.length);
}

/** The computed value of each fact. Absent = we don't know it (missing input), never a guess. */
export interface FactValues {
  action_type: ActionType;
  asset: string;
  side: "long" | "short";
  leverage: number;
  size_usd: number;
  risk_pct_of_account: number;
  has_stop: boolean;
  stop_moved_away_pct: number;
  adding_to_loser: boolean;
  losses_today: number;
  minutes_since_last_loss: number;
  run_up_1h_pct: number;
  run_up_4h_pct: number;
  stop_vs_volatility: number;
  funding_crowding_pct: number;
  trending: boolean;
  us_market_open: boolean;
  cooldown_min: number;
  risk_pct: number;
  collateral_exposure_pct: number;
  size_ratio: number;
  chase_z: number;
  no_stop_at_open: boolean;
  added_to_loser: boolean;
  stop_widened_underwater: boolean;
  day_loss_pct: number;
  volatility: "low" | "normal" | "high";
  trend: "down" | "ranging" | "up";
  mood: "extreme_fear" | "fear" | "neutral" | "greed" | "extreme_greed";
}

/** Extra numbers a card sentence quotes ("down 8%", "from $52 to $49"). Absent = we don't know it. */
export interface FactDisplay {
  /** Where price is against the position's entry, in %: positive = above entry, negative = below. Price only, never PnL. */
  priceVsEntryPct?: number;
  /** A moved stop: the old and the new price. */
  stopFrom?: number;
  stopTo?: number;
}

/** Output of computeFacts: values plus the numbers behind them, for the checker's reasons. */
export interface Facts {
  values: Partial<FactValues>;
  /** Numbers for the card's Details sentences. Display only: no rule and no check reads these. */
  display?: FactDisplay;
  /** Extra context for a reason line, e.g. stop_moved_away_pct: "$58 -> $55". */
  notes: Partial<Record<FactId, string>>;
}

/** Short display of a value with its unit: 7.0x, $120, 5.2%. Used by the checker and readback. */
export function formatValue(id: FactId, v: number | boolean | string): string {
  const def = FACTS[id];
  // Enum values are stored as extreme_fear; the trader reads "extreme fear".
  if (typeof v !== "number" || def.kind !== "number") return String(v).replace(/_/g, " ");
  const n = (d: number) => String(Number(v.toFixed(d)));
  switch (def.unit) {
    case "x":
      return `${n(1)}x`;
    case "usd":
      return `$${n(2)}`;
    case "pct":
      return `${n(1)}%`;
    case "minutes":
      return `${n(0)} min`;
    case "ratio":
      return n(2);
    case "count":
      return n(0);
  }
}
