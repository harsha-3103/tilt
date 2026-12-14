// Jupiter Perps ACCOUNTS (what the trader holds right now), decoded from raw account bytes.
//   Position        = one open (or empty, size 0) position. The account is reused for the next trade.
//   PositionRequest = a pending order. Stops and targets are "Trigger" requests.
// No network here: the server fetches the bytes (Helius) and core turns them into plain numbers.
import { JUPITER_USD_SCALE } from "./units";
import type { Side } from "../../action";
import { anchorTag, decodeStruct } from "./decode";
import { custodyByAddress } from "./markets";

const USD = JUPITER_USD_SCALE; // Jupiter stores USD amounts and prices with 6 decimals
const usd = (v: unknown) => Number(v) / USD;

export const POSITION_TAG = anchorTag("account", "Position");
export const POSITION_REQUEST_TAG = anchorTag("account", "PositionRequest");

const hex = (u8: Uint8Array) => Array.from(u8.subarray(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");

/** Long: a trigger BELOW the threshold is the stop. Short: ABOVE is the stop. Never uses the current price. */
export function triggerKind(side: Side, triggerAboveThreshold: boolean): "stop" | "target" {
  return (side === "long" ? !triggerAboveThreshold : triggerAboveThreshold) ? "stop" : "target";
}

/** The IDL's Side enum decodes to "None" | "Long" | "Short"; events store it as a raw u8 (1 / 2). */
export function sideOf(v: unknown): Side | undefined {
  if (v === "Long" || v === 1) return "long";
  if (v === "Short" || v === 2) return "short";
  return undefined;
}

export interface OnchainPosition {
  address: string;
  owner: string;
  /** "unknown" when the custody isn't in markets.ts: shown as is, never guessed. */
  asset: string;
  side: Side;
  sizeUsd: number;
  collateralUsd: number;
  entryPrice: number;
  /** ms since epoch. */
  openTime: number;
  /** Last change to this account (any trade), ms. Older than today = no trade on it today. */
  updateTime: number;
}

export function decodePosition(address: string, data: Uint8Array): OnchainPosition {
  if (hex(data) !== POSITION_TAG) throw new Error("not a Jupiter Perps Position account");
  const p = decodeStruct("Position", data, 8);
  const side = sideOf(p.side);
  if (!side) throw new Error(`position ${address} has no side`);
  const market = custodyByAddress(String(p.custody));
  return {
    address,
    owner: String(p.owner),
    asset: market && !market.stable ? market.symbol : "unknown",
    side,
    sizeUsd: usd(p.sizeUsd),
    collateralUsd: usd(p.collateralUsd),
    entryPrice: usd(p.price),
    openTime: Number(p.openTime) * 1000,
    updateTime: Number(p.updateTime) * 1000,
  };
}

export interface TriggerOrder {
  address: string;
  /** The Position account this order belongs to. */
  position: string;
  triggerPrice: number;
  triggerAboveThreshold: boolean;
  /** true = closes the whole position when hit. false = a partial take-profit / stop. */
  entirePosition: boolean;
}

/**
 * A pending stop / target, or undefined if this request is anything else (a market order in
 * flight, a limit order to open or add, an already-executed request, a trigger without a price).
 */
export function decodeTriggerOrder(address: string, data: Uint8Array): TriggerOrder | undefined {
  if (hex(data) !== POSITION_REQUEST_TAG) throw new Error("not a Jupiter Perps PositionRequest account");
  const r = decodeStruct("PositionRequest", data, 8);
  // requestChange "Increase" + Trigger = a limit order to open/add, not a stop or target.
  if (
    r.requestType !== "Trigger" ||
    r.requestChange !== "Decrease" ||
    r.executed === true ||
    r.triggerPrice == null ||
    r.triggerAboveThreshold == null
  ) {
    return undefined;
  }
  return {
    address,
    position: String(r.position),
    triggerPrice: usd(r.triggerPrice),
    triggerAboveThreshold: r.triggerAboveThreshold === true,
    entirePosition: r.entirePosition === true,
  };
}

export interface PositionWithOrders extends OnchainPosition {
  /** The full-position stop that would trigger first. Absent = no full-position stop. */
  stopPrice?: number;
  targetPrice?: number;
  /** Partial stops / targets: listed, but not used as "the" stop (they leave the rest unprotected). */
  partialOrders: { kind: "stop" | "target"; triggerPrice: number }[];
}

/**
 * Open positions (size > 0) with their orders attached. With several full-position stops, the one
 * that triggers first counts (long: highest, short: lowest); same for targets (long: lowest, short: highest).
 */
export function attachOrders(positions: OnchainPosition[], orders: TriggerOrder[]): PositionWithOrders[] {
  return positions
    .filter((p) => p.sizeUsd > 0)
    .map((p) => {
      const out: PositionWithOrders = { ...p, partialOrders: [] };
      const first = (a: number | undefined, b: number, highestFirst: boolean) =>
        a === undefined ? b : highestFirst ? Math.max(a, b) : Math.min(a, b);
      for (const o of orders.filter((o) => o.position === p.address)) {
        const kind = triggerKind(p.side, o.triggerAboveThreshold);
        if (!o.entirePosition) {
          out.partialOrders.push({ kind, triggerPrice: o.triggerPrice });
        } else if (kind === "stop") {
          out.stopPrice = first(out.stopPrice, o.triggerPrice, p.side === "long");
        } else {
          out.targetPrice = first(out.targetPrice, o.triggerPrice, p.side === "short");
        }
      }
      return out;
    });
}
