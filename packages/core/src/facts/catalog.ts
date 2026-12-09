// The fact catalog: every fact a rule can test, in one list.
// A rule may only name a fact from here, the schema checks values against `range`/`values`,
// and readback.ts turns `subject` into English. Add a fact here first, then compute it in compute.ts.
import type { ActionType } from "../action";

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

interface Base {
  id: FactId;
  description: string;
  /** Noun phrase the readback uses, in the trader's voice: "my leverage after the trade". */
  subject: string;
  /** Short name for the checker's reason line: "leverage after this trade is 7x". */
  label: string;
  /**
   * The fact only has a value for these action types (e.g. stop_moved_away_pct only for move_stop).
   * Readback skips the "when I ..." part if a rule targets nothing else. Omitted = any action.
   */
  onlyFor?: readonly ActionType[];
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
    id: "action_type", label: "action",
    kind: "text",
    values: RULE_ACTION_TYPES,
    subject: "the action",
    description: "What the trade does: open, add, reduce, close, set/move a stop or target, cancel an order.",
  },
  { id: "asset", label: "market", kind: "text", subject: "the market", description: "Market symbol, e.g. SOL. Missing if not in our list." },
  { id: "side", label: "side", kind: "text", values: ["long", "short"], subject: "the side", description: "Long or short." },
  {
    id: "leverage", label: "leverage after this trade",
    kind: "number",
    unit: "x",
    range: { min: 0, max: 500 },
    subject: "my leverage after the trade",
    description: "Leverage of the RESULTING position (position size / collateral after this action).",
  },
  {
    id: "size_usd", label: "trade size",
    kind: "number",
    unit: "usd",
    range: { min: 0, max: 1e9 },
    subject: "the trade size",
    description: "USD size this action opens, adds or reduces (not the whole position).",
  },
  {
    id: "risk_pct_of_account", label: "risk",
    kind: "number",
    unit: "pct",
    range: { min: 0, max: 100 },
    subject: "the risk on this position",
    description:
      "What I'd lose if the stop hits, as % of account value: size x distance to stop + fees. No stop = the full collateral.",
  },
  {
    id: "has_stop", label: "stop",
    kind: "boolean",
    subject: "the stop",
    whenTrue: "the position has a stop",
    whenFalse: "the position has no stop",
    description: "Whether the position has a stop AFTER this action.",
  },
  {
    id: "stop_moved_away_pct", label: "stop moved",
    kind: "number",
    unit: "pct",
    range: { min: -100, max: 100 },
    onlyFor: ["move_stop"],
    subject: "how far I move my stop away",
    description: "How far a moved stop went from the old one, in %. Positive = further from price (looser).",
  },
  {
    id: "adding_to_loser", label: "adding to loser",
    kind: "boolean",
    subject: "adding to a loser",
    whenTrue: "I add to a losing position",
    whenFalse: "I'm not adding to a losing position",
    description: "True when adding to a position that is currently under water.",
  },
  {
    id: "losses_today", label: "losses today",
    kind: "number",
    unit: "count",
    range: { min: 0, max: 100 },
    subject: "the number of losing trades today",
    description: "Number of losing trades closed today.",
  },
  {
    id: "minutes_since_last_loss", label: "time since last loss",
    kind: "number",
    unit: "minutes",
    range: { min: 0, max: 10_080 },
    subject: "the time since my last loss",
    description: "Minutes since the last losing trade closed.",
  },
  {
    id: "run_up_1h_pct", label: "1h move",
    kind: "number",
    unit: "pct",
    range: { min: -100, max: 1000 },
    subject: "the 1-hour price move",
    description: "Price change of the asset over the last hour, in % (negative = down). CoinGecko.",
  },
  {
    id: "run_up_4h_pct", label: "4h move",
    kind: "number",
    unit: "pct",
    range: { min: -100, max: 1000 },
    subject: "the 4-hour price move",
    description: "Price change of the asset over the last 4 hours, in % (negative = down). CoinGecko.",
  },
  {
    id: "stop_vs_volatility", label: "stop distance vs typical move",
    kind: "number",
    unit: "ratio",
    range: { min: 0, max: 100 },
    subject: "my stop distance compared to normal volatility",
    description: "Stop distance divided by the asset's typical move. Below 1 = the stop sits inside normal noise.",
  },
  {
    id: "funding_crowding_pct", label: "crowding",
    kind: "number",
    unit: "pct",
    range: { min: 0, max: 100 },
    subject: "how crowded my side is",
    description: "Crowding score 0-100 from funding + open interest (server-computed percentile). CoinGecko.",
  },
  {
    id: "trending", label: "trending",
    kind: "boolean",
    subject: "trending",
    whenTrue: "the coin is trending",
    whenFalse: "the coin is not trending",
    description: "The asset is on CoinGecko's trending search list.",
  },
  {
    id: "us_market_open", label: "US market open",
    kind: "boolean",
    subject: "US market hours",
    whenTrue: "the US stock market is open",
    whenFalse: "the US stock market is closed",
    description: "Mon-Fri 9:30-16:00 New York time. Holidays are not counted.",
  },
];

export const FACTS: Record<FactId, FactDef> = Object.fromEntries(defs.map((d) => [d.id, d])) as Record<FactId, FactDef>;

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
}

/** Output of computeFacts: values plus the numbers behind them, for the checker's reasons. */
export interface Facts {
  values: Partial<FactValues>;
  /** Extra context for a reason line, e.g. stop_moved_away_pct: "$58 -> $55". */
  notes: Partial<Record<FactId, string>>;
}

/** Short display of a value with its unit: 7.0x, $120, 5.2%. Used by the checker and readback. */
export function formatValue(id: FactId, v: number | boolean | string): string {
  const def = FACTS[id];
  if (typeof v !== "number" || def.kind !== "number") return String(v);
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
