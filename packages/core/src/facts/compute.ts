// Action + plain context data -> facts. No network calls: everything arrives in FactContext,
// so this runs inside a sign request in well under a millisecond.
// The one rule here: if an input is missing, the fact stays undefined. Never fill in a value.
import type { Action, Side } from "../action";
import type { PositionContext } from "../adapters/jupiter/normalize";
import type { FactDisplay, FactValues, Facts } from "./catalog";
import { FEE_RATE_ROUND_TRIP } from "../engine/constants";
import { chaseZ, collateralExposurePct, cooldownMin, dayLossPct, riskPct, sizeRatio } from "../engine/behaviour/live";
import type { TrendBucket, VolBucket } from "../engine/weather/hysteresis";
import type { Zone } from "../engine/weather/sentiment";

/** An open position, plus the collateral we need for resulting leverage and no-stop risk. */
export interface FactPosition extends PositionContext {
  collateralUsd?: number;
}

export interface TodaySummary {
  lossesToday: number;
  /** When the last losing trade closed, ms since epoch. Absent = no loss on record. */
  lastLossAt?: number;
  /** Net USD of every trade closed today, after fees (negative = a loss). Absent = unknown. */
  realisedUsd?: number;
}

/** Per-asset market numbers, prepared by the server from CoinGecko. */
export interface AssetMarket {
  runUp1hPct?: number;
  runUp4hPct?: number;
  /** Typical price move in %, used to judge if a stop sits inside normal noise. */
  volatilityPct?: number;
  fundingCrowdingPct?: number;
  /** Open-interest change over 24 h, %. Shown to the trader; no rule uses it yet. */
  oiChange24hPct?: number;
  /** Position on CoinGecko's trending list (1 = top). Absent = not trending or no list. */
  trendingRank?: number;
}

export interface MarketSnapshot {
  assets: Record<string, AssetMarket>;
  /** Symbols on CoinGecko's trending list. Absent = we don't have the list. */
  trending?: string[];
  /** Latest daily CoinGecko fear & greed reading (0-100). Shown only; no fact uses it yet. */
  fearGreed?: { value: number; label: string; at: number };
  /** When this snapshot was taken, ms. */
  at?: number;
}

/**
 * Inputs the server precomputes for the v3-minimal engine facts. The action-dependent facts are
 * computed from these at click time, with the math lab's own functions. Every part is optional:
 * a missing part leaves its facts unknown (rules on them are skipped), never a guess.
 */
export interface EngineInputs {
  /** Per asset, the last completed hour's market weather (Layer 1). */
  weather?: Record<string, { volatility: VolBucket | null; trend: TrendBucket | null; mood: Zone | null; sigma: number | null; hourAt: number }>;
  /** Per asset, the price about 60 minutes before `now` (1-min snapshot, else 5-min chart, within ±3 min). */
  price60mAgo?: Record<string, { price: number; at: number; source: "1m" | "5m" }>;
  /** When the last position closed with a net loss after fees. null = none on record. */
  lastLosingCloseAt?: number | null;
  /** Opening sizes (USD) of the previous episodes, oldest first; the last 19 are used. */
  previousOpenings?: number[];
  /** The first account value seen today (trader's timezone). */
  dayStart?: { accountValueUsd: number; firstSeenAt: number };
}

export interface FactContext {
  /** Current time, ms since epoch. Passed in (not Date.now()) so tests are repeatable. */
  now: number;
  /** Open positions. Absent = unknown; [] = we know there are none. */
  positions?: FactPosition[];
  accountValueUsd?: number;
  /** Current USD price per symbol. */
  prices?: Record<string, number>;
  today?: TodaySummary;
  market?: MarketSnapshot;
  engine?: EngineInputs;
  /**
   * Stops set in the SAME sign request as this action (same tx, or same signAllTransactions batch).
   * A stop attached at open counts as a stop. A stop sent in a later request isn't visible at click
   * time, so it can't count here. Build it with stopsInRequest().
   */
  requestStops?: RequestStop[];
}

/** A stop being set in this sign request, for one position (asset + side, i.e. custody + side). */
export interface RequestStop {
  asset: string;
  side: Side;
  stopPrice: number;
}

/** Every new stop (set_stop) in one sign request's actions, for positions we could identify. */
export function stopsInRequest(actions: Action[]): RequestStop[] {
  const out: RequestStop[] = [];
  for (const a of actions)
    if (a.type === "set_stop" && a.stopPrice !== undefined && a.asset !== "unknown" && a.side !== "unknown")
      out.push({ asset: a.asset, side: a.side, stopPrice: a.stopPrice });
  return out;
}

/**
 * Jupiter Perps charges about 0.06% to open and 0.06% to close. Risk counts both,
 * because a stopped-out trade pays the close fee too. Defined once in engine/constants (OPEN_FEE + CLOSE_FEE).
 */
export { FEE_RATE_ROUND_TRIP };

/**
 * US stock market regular session, New York time, in minutes after midnight (9:30 and 16:00).
 * Not from SPEC: it is the NYSE/Nasdaq regular session, used only by the us_market_open fact.
 */
export const US_MARKET_OPEN_MIN = 9 * 60 + 30;
export const US_MARKET_CLOSE_MIN = 16 * 60;

const money = (v: number) => `$${Number(v.toFixed(2))}`;

/** The position (and its numbers) as it will be right AFTER this action. */
interface Resulting {
  sizeUsd?: number;
  collateralUsd?: number;
  /** number = a stop at this price, null = known to have no stop, undefined = can't tell. */
  stop?: number | null;
}

/**
 * `attached` = a stop for this same position set in the same sign request (see requestStops).
 * It only fills in a missing stop: it never replaces a stop the position already has.
 */
function resultingPosition(a: Action, pos: FactPosition | undefined, attached: number | undefined): Resulting {
  switch (a.type) {
    case "open":
      // Without positions, "open" might really be an add: the resulting position is unknown.
      if (a.contextMissing) return {};
      return { sizeUsd: a.sizeUsd, collateralUsd: a.collateralUsd, stop: attached ?? null };
    case "add":
      if (!pos) return {};
      return {
        sizeUsd: a.sizeUsd !== undefined ? pos.sizeUsd + a.sizeUsd : undefined,
        collateralUsd:
          a.collateralUsd !== undefined && pos.collateralUsd !== undefined
            ? pos.collateralUsd + a.collateralUsd
            : undefined,
        stop: pos.stopPrice ?? attached ?? null,
      };
    case "set_stop":
    case "move_stop":
      return { sizeUsd: pos?.sizeUsd, collateralUsd: pos?.collateralUsd, stop: a.stopPrice };
    case "set_target":
    case "move_target":
      return pos ? { sizeUsd: pos.sizeUsd, collateralUsd: pos.collateralUsd, stop: pos.stopPrice ?? null } : {};
    case "cancel_order": {
      if (!pos) return {};
      const base = { sizeUsd: pos.sizeUsd, collateralUsd: pos.collateralUsd };
      // The adapter can't see WHICH order was cancelled. Only sure cases get a value:
      if (pos.stopPrice === undefined) return { ...base, stop: null }; // there was no stop to begin with
      if (pos.targetPrice === undefined) return { ...base, stop: null }; // the stop was the only order: now gone
      return base; // stop AND target: can't tell which one went
    }
    case "reduce":
    case "close":
    case "unknown":
      // Exits are never blocked, and we don't know the collateral left after a reduce.
      return {};
  }
}

/** Fraction of price between price and stop, on the losing side. 0 if price is already past it. */
function stopDistance(side: Side, price: number, stop: number): number {
  const d = side === "long" ? (price - stop) / price : (stop - price) / price;
  return Math.max(0, d);
}

/** Mon-Fri 9:30-16:00 in New York. Intl handles daylight saving for us. */
export function usMarketOpen(now: number): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(now));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  if (get("weekday") === "Sat" || get("weekday") === "Sun") return false;
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  return minutes >= US_MARKET_OPEN_MIN && minutes < US_MARKET_CLOSE_MIN;
}

export function computeFacts(a: Action, ctx: FactContext): Facts {
  const v: Partial<FactValues> = {};
  const notes: Facts["notes"] = {};
  const display: FactDisplay = {};

  const asset = a.asset !== "unknown" ? a.asset : undefined;
  const side = a.side !== "unknown" ? a.side : undefined;
  const pos = asset && side ? ctx.positions?.find((p) => p.asset === asset && p.side === side) : undefined;
  const price = asset ? ctx.prices?.[asset] : undefined;
  const market = asset ? ctx.market?.assets[asset] : undefined;
  // The last stop for this position in the request, if any (normally there's only one).
  const attached = asset && side ? ctx.requestStops?.filter((s) => s.asset === asset && s.side === side).at(-1)?.stopPrice : undefined;
  const res = resultingPosition(a, pos, attached);

  v.action_type = a.type;
  if (asset) v.asset = asset;
  if (side) v.side = side;
  if (a.sizeUsd !== undefined) v.size_usd = a.sizeUsd;

  // Leverage of the RESULTING position, so an add can't sneak past a leverage limit.
  if (res.sizeUsd !== undefined && res.collateralUsd) {
    v.leverage = res.sizeUsd / res.collateralUsd;
    notes.leverage = `${money(res.sizeUsd)} size on ${money(res.collateralUsd)} collateral`;
  }

  if (res.stop !== undefined) v.has_stop = res.stop !== null;

  // Risk: what hitting the stop costs, as % of account. No stop = the whole collateral is at risk.
  // An account value of 0, negative, NaN or Infinity can't be divided by: the fact stays undefined
  // and the rule is skipped, never fired on an infinite or negative "risk".
  const account = ctx.accountValueUsd;
  if (account !== undefined && Number.isFinite(account) && account > 0 && res.stop !== undefined) {
    let loss: number | undefined;
    if (res.stop === null) {
      loss = res.collateralUsd;
      if (loss !== undefined) notes.risk_pct_of_account = `no stop: ${money(loss)} collateral at risk`;
    } else if (res.sizeUsd !== undefined && price !== undefined && side) {
      loss = res.sizeUsd * stopDistance(side, price, res.stop) + res.sizeUsd * FEE_RATE_ROUND_TRIP;
      notes.risk_pct_of_account = `${money(loss)} if the stop at ${money(res.stop)} hits`;
    }
    if (loss !== undefined) {
      v.risk_pct_of_account = (loss / account) * 100;
      notes.risk_pct_of_account += ` of ${money(account)}`;
    }
  }

  // Positive = the new stop is further from price than the old one. Long stops sit below price,
  // short stops above, so "further" flips with the side.
  if (a.type === "move_stop" && a.stopPrice !== undefined && a.prevStopPrice && side) {
    const moved = side === "long" ? a.prevStopPrice - a.stopPrice : a.stopPrice - a.prevStopPrice;
    v.stop_moved_away_pct = (moved / a.prevStopPrice) * 100;
    notes.stop_moved_away_pct = `${money(a.prevStopPrice)} -> ${money(a.stopPrice)}`;
    display.stopFrom = a.prevStopPrice;
    display.stopTo = a.stopPrice;
  }
  // Where price is against entry, for "Price is 8% below your entry". Raw price direction, same for
  // longs and shorts (a short is hurt by "above"); never PnL. Display only.
  if ((a.type === "add" || a.type === "move_stop") && pos && price !== undefined && side && pos.entryPrice > 0) {
    display.priceVsEntryPct = ((price - pos.entryPrice) / pos.entryPrice) * 100;
  }

  if (a.type === "add") {
    if (pos && price !== undefined && side) {
      v.adding_to_loser = side === "long" ? price < pos.entryPrice : price > pos.entryPrice;
      notes.adding_to_loser = `entry ${money(pos.entryPrice)}, now ${money(price)}`;
    }
  } else if (a.type !== "unknown" && !(a.type === "open" && a.contextMissing)) {
    v.adding_to_loser = false; // only an add can add to a loser
  }

  if (ctx.today) {
    v.losses_today = ctx.today.lossesToday;
    if (ctx.today.lastLossAt !== undefined) {
      v.minutes_since_last_loss = (ctx.now - ctx.today.lastLossAt) / 60_000;
    }
  }

  if (market?.runUp1hPct !== undefined) v.run_up_1h_pct = market.runUp1hPct;
  if (market?.runUp4hPct !== undefined) v.run_up_4h_pct = market.runUp4hPct;
  if (market?.fundingCrowdingPct !== undefined) v.funding_crowding_pct = market.fundingCrowdingPct;

  if (typeof res.stop === "number" && price !== undefined && side && market?.volatilityPct) {
    const distPct = stopDistance(side, price, res.stop) * 100;
    v.stop_vs_volatility = distPct / market.volatilityPct;
    notes.stop_vs_volatility = `stop ${Number(distPct.toFixed(1))}% away, typical move ${market.volatilityPct}%`;
  }

  if (asset && ctx.market?.trending) v.trending = ctx.market.trending.includes(asset);

  v.us_market_open = usMarketOpen(ctx.now);

  // v3-minimal engine facts. Fail open: if anything here throws, these facts stay unknown.
  try {
    engineFacts(a, ctx, { asset, side, pos, price, res }, v, notes);
  } catch {
    // Missing facts skip their rules; the legacy facts above are unaffected.
  }

  return { values: v, notes, display };
}

interface Known {
  asset?: string;
  side?: Side;
  pos?: FactPosition;
  price?: number;
  res: Resulting;
}

/** Entry of the position after this action: Jupiter's size-weighted (harmonic) average. */
function entryAfter(a: Action, k: Known): number | undefined {
  if (a.type === "open") return k.price;
  if (!k.pos) return undefined;
  if (a.type !== "add") return k.pos.entryPrice;
  if (a.sizeUsd === undefined || k.price === undefined) return undefined;
  return (k.pos.sizeUsd + a.sizeUsd) / (k.pos.sizeUsd / k.pos.entryPrice + a.sizeUsd / k.price);
}

const pct = (x: number | null) => (x === null ? undefined : x * 100);

function engineFacts(a: Action, ctx: FactContext, k: Known, v: Partial<FactValues>, notes: Facts["notes"]) {
  const e = ctx.engine;
  const { asset, side, pos, price, res } = k;
  const account = ctx.accountValueUsd !== undefined && Number.isFinite(ctx.accountValueUsd) && ctx.accountValueUsd > 0 ? ctx.accountValueUsd : null;

  if (e?.lastLosingCloseAt !== undefined) {
    const cd = cooldownMin(ctx.now, e.lastLosingCloseAt);
    if (cd !== null) v.cooldown_min = cd;
  }

  // Size, Layer 2 item 2: risk with a stop, capital committed without one. Never both.
  if (res.sizeUsd !== undefined && typeof res.stop === "number") {
    const entry = entryAfter(a, k);
    const r = entry !== undefined ? pct(riskPct(res.sizeUsd, entry, res.stop, account)) : undefined;
    if (r !== undefined) {
      v.risk_pct = r;
      notes.risk_pct = `entry ${money(entry!)}, stop ${money(res.stop)}, on ${money(res.sizeUsd)}`;
    }
  } else if (res.stop === null && res.collateralUsd !== undefined) {
    const c = pct(collateralExposurePct(res.collateralUsd, account));
    if (c !== undefined) {
      v.collateral_exposure_pct = c;
      notes.collateral_exposure_pct = `${money(res.collateralUsd)} collateral, no stop`;
    }
  }

  if (a.type === "open" && !a.contextMissing) {
    v.no_stop_at_open = res.stop === null;
    if (a.sizeUsd !== undefined && e?.previousOpenings) {
      const sr = sizeRatio(a.sizeUsd, e.previousOpenings);
      if (sr.ratio !== null) {
        v.size_ratio = sr.ratio;
        notes.size_ratio = `${money(a.sizeUsd)} vs median ${money(sr.median!)} of the last ${sr.n} openings`;
      }
    }
  }

  if ((a.type === "open" || a.type === "add") && asset && side && price !== undefined) {
    const p60 = e?.price60mAgo?.[asset];
    const sigma = e?.weather?.[asset]?.sigma ?? null;
    const z = chaseZ(side, price, p60?.price ?? null, sigma);
    if (z !== null) {
      v.chase_z = z;
      notes.chase_z = `${money(p60!.price)} -> ${money(price)} in about an hour; hourly volatility ${(sigma! * 100).toFixed(2)}%`;
    }
  }

  if (a.type === "add" && pos && price !== undefined && side) {
    v.added_to_loser = side === "long" ? price < pos.entryPrice : price > pos.entryPrice;
  }

  if (a.type === "move_stop" && a.stopPrice !== undefined && a.prevStopPrice !== undefined && side) {
    const widened = side === "long" ? a.stopPrice < a.prevStopPrice : a.stopPrice > a.prevStopPrice;
    if (!widened) v.stop_widened_underwater = false;
    else if (pos && price !== undefined) {
      v.stop_widened_underwater = side === "long" ? price < pos.entryPrice : price > pos.entryPrice;
      notes.stop_widened_underwater = `entry ${money(pos.entryPrice)}, now ${money(price)}`;
    }
  }

  if (e?.dayStart && ctx.today?.realisedUsd !== undefined) {
    const d = pct(dayLossPct(ctx.today.realisedUsd, e.dayStart.accountValueUsd));
    if (d !== undefined) {
      v.day_loss_pct = d;
      notes.day_loss_pct = `${money(ctx.today.realisedUsd)} today, since first seen today at ${money(e.dayStart.accountValueUsd)}`;
    }
  }

  const w = asset ? e?.weather?.[asset] : undefined;
  if (w?.volatility) v.volatility = w.volatility;
  if (w?.trend) v.trend = w.trend;
  if (w?.mood) v.mood = w.mood;
}
