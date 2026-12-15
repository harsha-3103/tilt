// The two sentences under "Details" on a card, built by code from a hand-written template PER FACT
// (no AI). Sentence 1 = what the trader asked for; sentence 2 = what this trade does.
//   "You asked Tilt to pause trades above 5x leverage. This one is 6x."
// Presentation only: the checker decides from numbers and never reads any of this.
// Add a fact to the catalog -> add its template to TEMPLATES (the type makes you).
import type { ActionType } from "../action";
import type { Op, Outcome, Rule, Condition } from "../rules/schema";
import { readback } from "../rules/readback";
import { APP_NAME } from "../name";
import type { FactDisplay, FactId, FactValues } from "./catalog";

interface Ctx {
  then: Outcome;
  v: Partial<FactValues>;
  d: FactDisplay;
}
/** ask = what the trader asked for; now = what this trade does. undefined = a needed value is missing. */
type Pair = { ask: string; now: string } | undefined;
type Template = (c: Condition, x: Ctx) => Pair;

// ---------- small wording helpers ----------
const trim = (n: number, d = 1) => String(Number(n.toFixed(d)));
const usd = (n: number) => `$${trim(n, 2)}`;
const num = (c: Condition) => (typeof c.value === "number" ? c.value : undefined);
const OP: Record<Op, string> = { ">": "above", ">=": "at or above", "<": "below", "<=": "at or below", "=": "exactly", "!=": "anything but" };
/** "block" / "pause" / "remind you about": reads right before a noun phrase. */
const verb = (t: Outcome) => (t === "block" ? "block" : t === "pause" ? "pause" : "remind you about");
const asked = (t: Outcome, what: string) => `You asked ${APP_NAME} to ${verb(t)} ${what}.`;
const noun = (t: Outcome) => (t === "block" ? "a block" : t === "pause" ? "a pause" : "a reminder");
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
/** A duration in minutes, in words. */
function span(min: number): string {
  if (min < 1) return "less than a minute";
  if (min < 60) return plural(Math.round(min), "minute");
  if (min < 48 * 60) return plural(Math.round(min / 60), "hour");
  return plural(Math.round(min / 1440), "day");
}
const upDown = (n: number) => `${n < 0 ? "down" : "up"} ${trim(Math.abs(n))}%`;
/** A text fact's own words: "extreme_fear" -> "extreme fear". */
const plain = (s: string) => s.replace(/_/g, " ");
const isNot = (c: Condition) => c.op === "!=";
const gerund: Record<Exclude<ActionType, "unknown">, string> = {
  open: "opening a position",
  add: "adding to a position",
  reduce: "reducing a position",
  close: "closing a position",
  set_stop: "setting a stop",
  move_stop: "moving a stop",
  set_target: "setting a target",
  move_target: "moving a target",
  cancel_order: "cancelling an order",
};
/** A position fact is about the trade for an open, and the whole position after an add or a change. */
function position(action: ActionType | undefined, open: string, after: string): string {
  if (action === "open" || action === undefined) return `This one ${open}.`;
  return `After this ${action === "add" ? "add" : "change"} the position ${after}.`;
}
const moved = (d: FactDisplay) => (d.stopFrom !== undefined && d.stopTo !== undefined ? `This would move it from ${usd(d.stopFrom)} to ${usd(d.stopTo)}.` : undefined);

// ---------- one template per fact ----------
const lastLoss: Template = (c, { then, v }) => {
  const limit = num(c);
  const mins = v.cooldown_min ?? v.minutes_since_last_loss;
  if (limit === undefined || mins === undefined) return undefined;
  const now = `Your last loss was ${span(mins)} ago.`;
  if (c.op === "<" || c.op === "<=") return { ask: `You asked for ${span(limit)} after a loss.`, now };
  return { ask: asked(then, `trades when your last loss was ${OP[c.op]} ${span(limit)} ago`), now };
};
const loser: Template = (c, { then, v, d }) => {
  const losing = v.added_to_loser ?? v.adding_to_loser;
  if (losing === undefined) return undefined;
  const wantsLoser = (c.op === "=") === (c.value === true);
  const ask = asked(then, wantsLoser ? "adding to a losing position" : "adding to a position that isn't losing");
  if (d.priceVsEntryPct !== undefined && d.priceVsEntryPct !== 0) {
    // The price move, not PnL: a long is losing when price is below entry, a short when it is above.
    const p = d.priceVsEntryPct;
    return { ask, now: `Price is ${trim(Math.abs(p))}% ${p < 0 ? "below" : "above"} your entry.` };
  }
  return { ask, now: `This position is ${losing ? "losing" : "not losing"}.` };
};
const runUp = (hours: number, key: "run_up_1h_pct" | "run_up_4h_pct"): Template => (c, { then, v }) => {
  const limit = num(c);
  const move = v[key];
  if (limit === undefined || move === undefined) return undefined;
  const coin = v.asset ?? "The price";
  return {
    ask: asked(then, `trades when the price has moved ${OP[c.op]} ${trim(limit)}% in the last ${hours === 1 ? "hour" : "4 hours"}`),
    now: `${v.asset ? `${coin} is` : "It is"} ${upDown(move)} over the last ${hours === 1 ? "hour" : "4 hours"}.`,
  };
};
const risk: Template = (c, { then, v }) => {
  const limit = num(c);
  const r = v.risk_pct ?? v.risk_pct_of_account;
  if (limit === undefined || r === undefined) return undefined;
  return {
    ask: asked(then, `trades risking ${OP[c.op]} ${trim(limit)}% of your account`),
    now: position(v.action_type, `risks ${trim(r)}%`, `would risk ${trim(r)}%`),
  };
};
const stopMoveAsk = (then: Outcome) => asked(then, "moving a stop further away while losing");
const moveNow = (v: Partial<FactValues>, d: FactDisplay): string | undefined => moved(d) ?? (v.stop_moved_away_pct !== undefined ? `This moves it ${trim(v.stop_moved_away_pct)}% further away.` : undefined);

const TEMPLATES: Record<FactId, Template> = {
  action_type: (c, { then, v }) => {
    const t = c.value as Exclude<ActionType, "unknown">;
    if (!gerund[t] || v.action_type === undefined || v.action_type === "unknown") return undefined;
    return { ask: asked(then, isNot(c) ? `anything but ${gerund[t]}` : gerund[t]), now: `This is ${gerund[v.action_type]}.` };
  },
  asset: (c, { then, v }) => (v.asset === undefined ? undefined : { ask: asked(then, `trades ${isNot(c) ? "on anything but" : "on"} ${String(c.value)}`), now: `This trade is on ${v.asset}.` }),
  side: (c, { then, v }) => (v.side === undefined ? undefined : { ask: asked(then, `${isNot(c) ? "anything but " : ""}${String(c.value)} trades`), now: `This one is a ${v.side}.` }),
  leverage: (c, { then, v }) => {
    const limit = num(c);
    if (limit === undefined || v.leverage === undefined) return undefined;
    return { ask: asked(then, `trades ${OP[c.op]} ${trim(limit)}x leverage`), now: position(v.action_type, `is ${trim(v.leverage)}x`, `would be ${trim(v.leverage)}x`) };
  },
  size_usd: (c, { then, v }) => {
    const limit = num(c);
    if (limit === undefined || v.size_usd === undefined) return undefined;
    return { ask: asked(then, `trades ${OP[c.op]} ${usd(limit)} in size`), now: `This one is ${usd(v.size_usd)}.` };
  },
  risk_pct_of_account: risk,
  has_stop: (c, { then, v }) => {
    if (v.has_stop === undefined) return undefined;
    const wantsStop = (c.op === "=") === (c.value === true);
    return { ask: asked(then, wantsStop ? "positions that have a stop" : "positions with no stop"), now: `This position would ${v.has_stop ? "have a stop" : "have no stop"}.` };
  },
  stop_moved_away_pct: (c, { then, v, d }) => {
    const limit = num(c);
    const now = moveNow(v, d);
    if (limit === undefined || now === undefined) return undefined;
    return { ask: asked(then, limit > 0 ? `moving a stop more than ${trim(limit)}% further away` : "moving a stop further away"), now };
  },
  adding_to_loser: loser,
  losses_today: (c, { then, v }) => {
    const limit = num(c);
    if (limit === undefined || v.losses_today === undefined) return undefined;
    return { ask: asked(then, `trading once you've had ${c.op === ">" ? "more than" : c.op === ">=" ? "at least" : OP[c.op]} ${plural(limit, "losing trade")} today`), now: `You've had ${plural(v.losses_today, "losing trade")} today.` };
  },
  minutes_since_last_loss: lastLoss,
  run_up_1h_pct: runUp(1, "run_up_1h_pct"),
  run_up_4h_pct: runUp(4, "run_up_4h_pct"),
  stop_vs_volatility: (c, { then, v }) => {
    const limit = num(c);
    if (limit === undefined || v.stop_vs_volatility === undefined) return undefined;
    return { ask: asked(then, `stops ${OP[c.op]} ${trim(limit, 2)}× the typical move`), now: `Your stop is ${trim(v.stop_vs_volatility, 2)}× the typical move.` };
  },
  funding_crowding_pct: (c, { then, v }) => {
    const limit = num(c);
    if (limit === undefined || v.funding_crowding_pct === undefined) return undefined;
    return { ask: asked(then, `trades when your side's crowding is ${OP[c.op]} ${trim(limit, 0)} out of 100`), now: `Your side's crowding is ${trim(v.funding_crowding_pct, 0)} out of 100.` };
  },
  trending: (c, { then, v }) => {
    if (v.trending === undefined) return undefined;
    const wants = (c.op === "=") === (c.value === true);
    const coin = v.asset ?? "This coin";
    return { ask: asked(then, wants ? "trades on trending coins" : "trades on coins that aren't trending"), now: `${coin} ${v.trending ? "is" : "isn't"} trending.` };
  },
  us_market_open: (c, { then, v }) => {
    if (v.us_market_open === undefined) return undefined;
    const wants = (c.op === "=") === (c.value === true);
    return { ask: asked(then, wants ? "trades while US markets are open" : "trades while US markets are closed"), now: `US markets are ${v.us_market_open ? "open" : "closed"} now.` };
  },
  cooldown_min: lastLoss,
  risk_pct: risk,
  collateral_exposure_pct: (c, { then, v }) => {
    const limit = num(c);
    if (limit === undefined || v.collateral_exposure_pct === undefined) return undefined;
    return {
      ask: asked(then, `trades committing ${OP[c.op]} ${trim(limit)}% of your account`),
      now: position(v.action_type, `commits ${trim(v.collateral_exposure_pct)}%`, `would commit ${trim(v.collateral_exposure_pct)}%`),
    };
  },
  size_ratio: (c, { then, v }) => {
    const limit = num(c);
    if (limit === undefined || v.size_ratio === undefined) return undefined;
    return { ask: `You asked for ${noun(then)} ${OP[c.op]} ${trim(limit, 2)}× your usual size.`, now: `This trade is ${trim(v.size_ratio, 1)}× your usual.` };
  },
  chase_z: (c, { then, v }) => {
    const limit = num(c);
    if (limit === undefined || v.chase_z === undefined) return undefined;
    return {
      ask: asked(then, `trades that chase the last hour's move ${OP[c.op]} ${trim(limit, 2)}× normal hourly volatility`),
      now: `This one follows a move of ${trim(v.chase_z, 1)}× normal hourly volatility.`,
    };
  },
  no_stop_at_open: (c, { then, v }) => {
    if (v.no_stop_at_open === undefined) return undefined;
    const wants = (c.op === "=") === (c.value === true);
    return { ask: asked(then, wants ? "opening without a stop" : "opening with a stop"), now: `This trade ${v.no_stop_at_open ? "has no stop" : "has a stop"}.` };
  },
  added_to_loser: loser,
  stop_widened_underwater: (c, { then, v, d }) => {
    if (v.stop_widened_underwater === undefined) return undefined;
    const now = moved(d);
    if (!now) return undefined;
    const wants = (c.op === "=") === (c.value === true);
    return { ask: wants ? stopMoveAsk(then) : asked(then, "moving a stop when the position isn't losing"), now };
  },
  day_loss_pct: (c, { v }) => {
    const limit = num(c);
    if (limit === undefined || v.day_loss_pct === undefined) return undefined;
    return { ask: `You set a ${trim(limit)}% daily loss limit.`, now: v.day_loss_pct > 0 ? `You're down ${trim(v.day_loss_pct)}% today.` : "You're not down today." };
  },
  volatility: (c, { then, v }) =>
    v.volatility === undefined ? undefined : { ask: asked(then, `trades when volatility is ${isNot(c) ? "not " : ""}${plain(String(c.value))}`), now: `Volatility is ${plain(v.volatility)} right now.` },
  trend: (c, { then, v }) =>
    v.trend === undefined ? undefined : { ask: asked(then, `trades when the market trend is ${isNot(c) ? "not " : ""}${plain(String(c.value))}`), now: `The market trend is ${plain(v.trend)} right now.` },
  mood: (c, { then, v }) =>
    v.mood === undefined ? undefined : { ask: asked(then, `trades when the market mood is ${isNot(c) ? "not " : ""}${plain(String(c.value))}`), now: `The market mood is ${plain(v.mood)} right now.` },
};

/** Facts that only say where the rule applies. They're skipped when the rule has a real condition too. */
const SCOPE: readonly FactId[] = ["action_type", "asset", "side"];

/**
 * The Details text for one rule that fired: its two sentences. A rule with several conditions
 * gets each condition's sentences in turn. If any value a template needs is missing, one plain
 * short readback of the rule instead: never a guess.
 */
export function detailSentences(rule: Rule, values: Partial<FactValues>, display: FactDisplay = {}): string {
  const real = rule.if.filter((c) => !SCOPE.includes(c.fact));
  const conds = real.length ? real : rule.if;
  const x: Ctx = { then: rule.then, v: values, d: display };
  const pairs = conds.map((c) => TEMPLATES[c.fact](c, x));
  if (pairs.length === 0 || pairs.some((p) => p === undefined)) return readback(rule);
  const ok = pairs as { ask: string; now: string }[];
  return [...ok.map((p) => p.ask), ...ok.map((p) => p.now)].join(" ");
}
