// TEMPORARY: the server will replace this.
//
// Until the server watches the chain, the doorway keeps the trader's positions up to date
// itself, from the trades the wallet actually SIGNED (a request the trader rejects in Phantom
// changes nothing). That's what lets "stop at 58, then try 55" be caught as a looser stop.
//
// Rough on purpose: entry = the price in the context at signing time, and a reduce shrinks
// collateral in proportion. Good enough for live testing, not for real accounting.
import type { Action, FactPosition } from "@tilt/core";

export function applySigned(
  positions: FactPosition[],
  actions: Action[],
  prices: Record<string, number> = {},
): FactPosition[] {
  let out = positions.map((p) => ({ ...p }));
  for (const a of actions) {
    if (a.asset === "unknown" || a.side === "unknown") continue; // can't tell which position: change nothing
    const i = out.findIndex((p) => p.asset === a.asset && p.side === a.side);
    const pos = i >= 0 ? out[i] : undefined;
    const price = prices[a.asset];

    switch (a.type) {
      case "open":
      case "add": {
        if (a.sizeUsd === undefined || price === undefined) break;
        if (!pos) {
          out.push({ asset: a.asset, side: a.side, sizeUsd: a.sizeUsd, entryPrice: price, collateralUsd: a.collateralUsd });
          break;
        }
        // Adding: entry becomes the size-weighted average.
        const size = pos.sizeUsd + a.sizeUsd;
        pos.entryPrice = (pos.entryPrice * pos.sizeUsd + price * a.sizeUsd) / size;
        pos.sizeUsd = size;
        pos.collateralUsd =
          pos.collateralUsd !== undefined && a.collateralUsd !== undefined ? pos.collateralUsd + a.collateralUsd : undefined;
        break;
      }
      case "reduce": {
        if (!pos || a.sizeUsd === undefined) break;
        const left = pos.sizeUsd - a.sizeUsd;
        if (left <= 0) {
          out = out.filter((_, j) => j !== i);
          break;
        }
        if (pos.collateralUsd !== undefined) pos.collateralUsd *= left / pos.sizeUsd;
        pos.sizeUsd = left;
        break;
      }
      case "close":
        out = out.filter((_, j) => j !== i);
        break;
      case "set_stop":
      case "move_stop":
        if (pos && a.stopPrice !== undefined) pos.stopPrice = a.stopPrice;
        break;
      case "set_target":
      case "move_target":
        if (pos && a.targetPrice !== undefined) pos.targetPrice = a.targetPrice;
        break;
      case "cancel_order":
        // The transaction doesn't say WHICH order was cancelled. Only clear it when there was one.
        if (pos && pos.targetPrice === undefined) delete pos.stopPrice;
        else if (pos && pos.stopPrice === undefined) delete pos.targetPrice;
        break;
      case "unknown":
        break;
    }
  }
  return out;
}
