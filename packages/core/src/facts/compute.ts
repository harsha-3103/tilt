// Action + plain context data -> facts. No network calls: everything arrives in FactContext,
// so this runs inside a sign request in well under a millisecond.
// The one rule here: if an input is missing, the fact stays undefined. Never fill in a value.
import type { Action, Side } from "../action";
import type { PositionContext } from "../adapters/jupiter/normalize";
import type { FactValues, Facts } from "./catalog";

/** An open position, plus the collateral we need for resulting leverage and no-stop risk. */
export interface FactPosition extends PositionContext {
  collateralUsd?: number;
}

export interface TodaySummary {
  lossesToday: number;
  /** When the last losing trade closed, ms since epoch. Absent = no loss on record. */
  lastLossAt?: number;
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
}

/**
 * Jupiter Perps charges about 0.06% to open and 0.06% to close. Risk counts both,
 * because a stopped-out trade pays the close fee too.
 */
export const FEE_RATE_ROUND_TRIP = 0.0012;

const money = (v: number) => `$${Number(v.toFixed(2))}`;

/** The position (and its numbers) as it will be right AFTER this action. */
interface Resulting {
  sizeUsd?: number;
  collateralUsd?: number;
  /** number = a stop at this price, null = known to have no stop, undefined = can't tell. */
  stop?: number | null;
}

function resultingPosition(a: Action, pos: FactPosition | undefined): Resulting {
  switch (a.type) {
    case "open":
      // Without positions, "open" might really be an add: the resulting position is unknown.
      if (a.contextMissing) return {};
      return { sizeUsd: a.sizeUsd, collateralUsd: a.collateralUsd, stop: null };
    case "add":
      if (!pos) return {};
      return {
        sizeUsd: a.sizeUsd !== undefined ? pos.sizeUsd + a.sizeUsd : undefined,
        collateralUsd:
          a.collateralUsd !== undefined && pos.collateralUsd !== undefined
            ? pos.collateralUsd + a.collateralUsd
            : undefined,
        stop: pos.stopPrice ?? null,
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
  return minutes >= 9 * 60 + 30 && minutes < 16 * 60;
}

export function computeFacts(a: Action, ctx: FactContext): Facts {
  const v: Partial<FactValues> = {};
  const notes: Facts["notes"] = {};

  const asset = a.asset !== "unknown" ? a.asset : undefined;
  const side = a.side !== "unknown" ? a.side : undefined;
  const pos = asset && side ? ctx.positions?.find((p) => p.asset === asset && p.side === side) : undefined;
  const price = asset ? ctx.prices?.[asset] : undefined;
  const market = asset ? ctx.market?.assets[asset] : undefined;
  const res = resultingPosition(a, pos);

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

  return { values: v, notes };
}
