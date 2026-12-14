// Closed Jupiter Perps trades and their net result, from confirmed transactions (Helius getTransaction JSON).
// Jupiter writes an "event" into every trade (an Anchor CPI event: an inner instruction to its own
// program). Those events carry exact USD numbers, so we read them instead of re-deriving anything.
//
// One TRADE = one position from size 0 back to size 0. The position account is reused for the next
// trade, so a trade starts at the increase that takes size from 0 and ends at the decrease (or
// liquidation) that brings it back to 0. Partial closes in between belong to the same trade.
//
// Net result after ALL fees = USD paid back to the trader - USD collateral the trader put in.
// (Opening fees come out of the deposit; close and borrow fees out of the payout, so both are counted.)
import { JUPITER_USD_SCALE } from "./units";
import type { Side } from "../../action";
import type { TodaySummary } from "../../facts/compute";
import { anchorTag, decodeStruct } from "./decode";
import { decodeEventPrefix } from "./legacy-events";
import { PERPS_PROGRAM, custodyByAddress } from "./markets";
import { sideOf } from "./accounts";

/** Anchor's event-CPI marker: the u64 0x1d9acb512ea545e4, stored little-endian. */
const EVENT_IX = "e445a52e51cb9a1d";

const INCREASE = ["InstantIncreasePositionEvent", "IncreasePositionEvent"];
const DECREASE = ["InstantDecreasePositionEvent", "DecreasePositionEvent"];
const LIQUIDATE = ["LiquidateFullPositionEvent"];
/** These carry token amounts, not USD: a trade that has one can't be valued without a price guess. */
const UNPRICED = ["DepositCollateralEvent", "WithdrawCollateralEvent"];
const TRACKED = [...INCREASE, ...DECREASE, ...LIQUIDATE, ...UNPRICED];
const BY_TAG = new Map(TRACKED.map((n) => [anchorTag("event", n), n]));

const usd = (v: unknown) => Number(v) / JUPITER_USD_SCALE;

/** The parts of getTransaction's JSON (encoding "json", maxSupportedTransactionVersion 0) we read. */
export interface ConfirmedTx {
  blockTime?: number | null;
  meta: {
    err: unknown;
    innerInstructions?: { instructions: { programIdIndex: number; data: string }[] }[] | null;
    loadedAddresses?: { writable: string[]; readonly: string[] };
  } | null;
  transaction: { signatures: string[]; message: { accountKeys: string[] } };
}

export interface PerpsEvent {
  name: string;
  signature: string;
  /** ms since epoch (the block's time). */
  at: number;
  fields: Record<string, unknown>;
}

/**
 * Today's layout first. Older (2024-era) events are shorter: Jupiter appended fields over time, so
 * they decode as a clean prefix of today's layout (math lab, Stage 2). Anything else still throws.
 */
function decodeEvent(name: string, data: Uint8Array): Record<string, unknown> {
  try {
    return decodeStruct(name, data, 16);
  } catch (e) {
    const old = decodeEventPrefix(name, data, 16);
    if (!old) throw e;
    return old.fields;
  }
}

const ALPH = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function b58decode(s: string): Uint8Array {
  let n = 0n;
  for (const c of s) {
    const i = ALPH.indexOf(c);
    if (i < 0) throw new Error("bad base58");
    n = n * 58n + BigInt(i);
  }
  const out: number[] = [];
  while (n > 0n) {
    out.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== "1") break;
    out.unshift(0); // leading "1"s are leading zero bytes
  }
  return Uint8Array.from(out);
}

const hex = (u8: Uint8Array) => Array.from(u8, (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * The trade events in one confirmed transaction, in order. Failed transactions have none.
 * Throws if a trade event is there but doesn't decode: the caller must treat that as "unreadable".
 */
export function perpsEvents(tx: ConfirmedTx): PerpsEvent[] {
  if (!tx.meta || tx.meta.err != null) return []; // a failed tx changed nothing
  const keys = [
    ...tx.transaction.message.accountKeys,
    ...(tx.meta.loadedAddresses?.writable ?? []),
    ...(tx.meta.loadedAddresses?.readonly ?? []),
  ];
  const signature = tx.transaction.signatures[0] ?? "";
  const at = (tx.blockTime ?? 0) * 1000;
  const out: PerpsEvent[] = [];
  for (const group of tx.meta.innerInstructions ?? []) {
    for (const ix of group.instructions) {
      // Only Jupiter's own program can emit its events; anything else is ignored.
      if (keys[ix.programIdIndex] !== PERPS_PROGRAM) continue;
      const data = b58decode(ix.data);
      if (hex(data.subarray(0, 8)) !== EVENT_IX) continue;
      const name = BY_TAG.get(hex(data.subarray(8, 16)));
      if (!name) continue; // an event we don't need (swaps, TP/SL bookkeeping, ...)
      out.push({ name, signature, at, fields: decodeEvent(name, data) });
    }
  }
  return out;
}

export interface ClosedTrade {
  position: string;
  asset: string;
  side?: Side;
  /** When the trade's last close confirmed, ms. */
  closedAt: number;
  /** USD after all fees. Absent = we couldn't value it (see `unknownReason`). */
  netUsd?: number;
  unknownReason?: string;
  liquidated: boolean;
  signatures: string[];
}

interface OpenTrade {
  deposited: number;
  paidOut: number;
  /** Why the net can't be known, if it can't. */
  problem?: string;
  signatures: string[];
}

/**
 * Walk events oldest -> newest and cut them into trades. Returns the trades that CLOSED within the
 * events given. A trade whose start is older than the events given gets netUsd undefined
 * ("started before the history we read"): the caller can fetch further back and try again.
 */
export function closedTrades(events: PerpsEvent[]): ClosedTrade[] {
  const open = new Map<string, OpenTrade>();
  const closed: ClosedTrade[] = [];
  const begin = (key: string, problem?: string): OpenTrade => {
    const t: OpenTrade = { deposited: 0, paidOut: 0, problem, signatures: [] };
    open.set(key, t);
    return t;
  };

  for (const e of events) {
    const f = e.fields;
    const key = String(f.positionKey);
    let t = open.get(key);

    if (UNPRICED.includes(e.name)) {
      t ??= begin(key, "started before the history we read");
      t.problem ??= "collateral was added or withdrawn in tokens; no USD value to count";
      t.signatures.push(e.signature);
      continue;
    }

    if (INCREASE.includes(e.name)) {
      // positionSizeUsd is the size AFTER this event; equal to the delta = it was 0 = a new trade.
      const opening = f.positionSizeUsd === f.sizeUsdDelta;
      if (!t) t = begin(key, opening ? undefined : "started before the history we read");
      else if (opening) t.problem ??= "a new trade started before the last one closed: events out of order";
      t.deposited += usd(f.collateralUsdDelta);
      t.signatures.push(e.signature);
      continue;
    }

    // Decrease or liquidation.
    t ??= begin(key, "started before the history we read");
    t.paidOut += usd(f.transferAmountUsd);
    t.signatures.push(e.signature);
    const liquidated = LIQUIDATE.includes(e.name);
    if (liquidated || f.positionSizeUsd === "0") {
      const market = custodyByAddress(String(f.positionCustody));
      closed.push({
        position: key,
        asset: market && !market.stable ? market.symbol : "unknown",
        side: sideOf(f.positionSide),
        closedAt: e.at,
        ...(t.problem ? { unknownReason: t.problem } : { netUsd: t.paidOut - t.deposited }),
        liquidated,
        signatures: t.signatures,
      });
      open.delete(key);
    }
  }
  return closed;
}

export type TodayResult = { ok: true; summary: TodaySummary; trades: ClosedTrade[] } | { ok: false; reason: string };

/**
 * Losses since `dayStart` (ms), counted per TRADE, after fees. If any trade closed today can't be
 * valued, the whole answer is "unknown": a partial count would understate the losses.
 */
export function todaySummary(trades: ClosedTrade[], dayStart: number): TodayResult {
  const today = trades.filter((t) => t.closedAt >= dayStart);
  const bad = today.find((t) => t.netUsd === undefined);
  if (bad) return { ok: false, reason: `couldn't value the ${bad.asset} trade closed in ${bad.signatures.at(-1)}: ${bad.unknownReason}` };
  const losses = today.filter((t) => t.netUsd! < 0);
  const summary: TodaySummary = { lossesToday: losses.length, realisedUsd: today.reduce((s, t) => s + t.netUsd!, 0) };
  if (losses.length) summary.lastLossAt = Math.max(...losses.map((t) => t.closedAt));
  return { ok: true, summary, trades: today };
}
