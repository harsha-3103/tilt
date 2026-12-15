// Turning the server's GET /v1/context answer into what the doorway uses, and the short-lived
// local position update after a signed trade. Pure functions: the background does the I/O.
import { receiptsByFact, type AssetFreshness, type FactContext, type FactPosition, type Findings, type Rule } from "@tilt/core";
import type { DoorwayContext } from "./messages";

/** The parts of GET /v1/context the extension reads (see apps/server/src/routes/context.ts). */
export interface ServerContext {
  context: FactContext;
  rules: Rule[];
  /** Additive (newer servers): USD price per token mint, for collateral with no symbol price. */
  tokenPrices?: Record<string, number>;
  notes?: Record<string, string | string[]>;
  attribution?: string;
  /** Additive (newer servers): per-asset data freshness for the popup. */
  freshness?: Record<string, AssetFreshness>;
  /** The latest stored record, or null when none is computed yet. Only `json` is read (for receipts). */
  findings?: { json?: Findings } | null;
}

export function toDoorwayContext(body: ServerContext, fetchedAt: number): DoorwayContext {
  const c = body.context;
  return {
    state: "ok",
    accountValueUsd: c.accountValueUsd,
    prices: c.prices,
    ...(body.tokenPrices ? { tokenPrices: body.tokenPrices } : {}),
    today: c.today,
    market: c.market,
    positions: c.positions,
    engine: c.engine,
    rules: body.rules,
    receipts: receiptsByFact(body.findings?.json),
    sentAt: fetchedAt,
  };
}

/** Positions the doorway worked out itself after a trade the wallet signed. */
export interface LocalPositions {
  positions: FactPosition[];
  at: number;
}

/**
 * How long a local update beats the server. The trade needs a few seconds to land on chain, and
 * the server caches positions for 15 s, so a refresh that STARTED sooner than this could still
 * show the position from before the trade (and forget the stop that was just set). The next
 * 60-second refresh after this window always wins.
 */
export const LOCAL_HOLD_MS = 20_000;

/**
 * The server's context, with the local positions on top if they're newer than what the server
 * could know. `keepLocal: false` = the server has caught up: drop the local copy.
 */
export function withLocalPositions(
  server: DoorwayContext,
  fetchStartedAt: number,
  local: LocalPositions | undefined,
): { context: DoorwayContext; keepLocal: boolean } {
  if (local && fetchStartedAt < local.at + LOCAL_HOLD_MS) {
    return { context: { ...server, positions: local.positions }, keepLocal: true };
  }
  return { context: server, keepLocal: false };
}

/** The browser's IANA time zone ("Asia/Kolkata"), so "losses today" starts at the trader's midnight. */
export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
