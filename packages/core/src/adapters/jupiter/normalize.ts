// Decoded Jupiter Perps instructions (+ optional position context) -> standard Actions.
// This is where Jupiter's vocabulary becomes the trader's: "instantDecreasePosition2 with
// entirePosition" becomes "close". Anything we can't map with certainty becomes "unknown".
import { JUPITER_USD_SCALE } from "./units";
import type { Action, RawInstruction, Side } from "../../action";
import type { DecodedTx } from "./decode";
import { triggerKind } from "./accounts";
import { custodyByAddress, identifyPosition, paidValueUsd, type PositionKey } from "./markets";

/** One open position the trader holds, as the extension knows it (mirrored from the server). */
export interface PositionContext {
  asset: string;
  side: Side;
  sizeUsd: number;
  entryPrice: number;
  stopPrice?: number;
  targetPrice?: number;
}

export interface NormalizeOptions {
  /**
   * The trader's open Perps positions. Leave out when unknown (labels that depend on it get
   * contextMissing: true). An empty array means "we know: no open positions".
   */
  positions?: PositionContext[];
  /** USD price per symbol, used only to value non-stablecoin collateral (e.g. SOL). */
  prices?: Record<string, number>;
  /**
   * USD price per token MINT (CoinGecko onchain, Solana), the fallback when a paid token has no
   * symbol price. Missing too = the collateral stays unknown (and the doorway says so).
   */
  tokenPrices?: Record<string, number>;
}

// Jupiter Perps stores USD amounts and prices as integers with 6 decimals: 58_000_000 = $58.
const USD_DECIMALS = JUPITER_USD_SCALE;
const usd = (v: unknown) => Number(v) / USD_DECIMALS;
const tokens = (v: unknown, decimals: number) => Number(v) / 10 ** decimals;

/** Plumbing that moves tokens around a trade but isn't a trade by itself. */
const HELPERS = new Set(["setTokenLedger", "swapWithTokenLedger"]);

type Params = Record<string, unknown>;
const paramsOf = (ix: RawInstruction) => (ix.args.params ?? {}) as Params;

/** Asset + side for the position this instruction touches, from the position address. */
function positionOf(ix: RawInstruction): PositionKey | undefined {
  const { owner, position } = ix.accounts;
  if (!owner || !position || owner.startsWith("lookup#") || position.startsWith("lookup#")) return undefined;
  try {
    return identifyPosition(owner, position);
  } catch {
    return undefined; // malformed address: treat as unknown market, never guess
  }
}

export function normalize(tx: DecodedTx, opts: NormalizeOptions = {}): Action[] {
  const { positions, prices = {}, tokenPrices = {} } = opts;
  /** USD price of one token of this custody: stablecoins are $1, others by symbol, then by mint. */
  const priceOf = (c: { symbol: string; mint: string; stable: boolean }) => (c.stable ? 1 : prices[c.symbol] ?? tokenPrices[c.mint]);
  const actions: Action[] = [];

  const base = (raw: RawInstruction[], key: PositionKey | undefined) => ({
    venue: "jupiter-perps" as const,
    asset: key?.asset ?? "unknown",
    side: key?.side ?? ("unknown" as const),
    txSignature: tx.signature,
    raw,
    contextMissing: false,
  });
  const findPosition = (key: PositionKey | undefined) =>
    key ? positions?.find((p) => p.asset === key.asset && p.side === key.side) : undefined;
  const unknown = (raw: RawInstruction[], note: string): Action => ({
    ...base(raw, positionOf(raw[0]!)),
    type: "unknown",
    note,
  });

  let preSwap: RawInstruction | undefined;
  const pendingCancels: RawInstruction[] = [];

  for (const ix of tx.instructions) {
    if (ix.error || ix.name.startsWith("unknown(")) {
      actions.push(unknown([ix], `couldn't read this trade (${ix.name}${ix.error ? `: ${ix.error}` : ""})`));
      continue;
    }
    if (HELPERS.has(ix.name)) continue;

    switch (ix.name) {
      // Swaps the trader's USDC (or other token) into the collateral token, then the
      // instantIncreasePosition that follows does the actual open/add.
      case "instantIncreasePositionPreSwap":
        preSwap = ix;
        break;

      case "instantIncreasePosition": {
        const p = paramsOf(ix);
        const key = positionOf(ix);
        const argSide: Side | undefined = p.side === "Long" ? "long" : p.side === "Short" ? "short" : undefined;
        const b = base(preSwap ? [preSwap, ix] : [ix], key);
        const side = key?.side ?? argSide ?? "unknown";
        const sizeUsd = usd(p.sizeUsdDelta);

        let collateralToken: string | undefined;
        let collateralAmount: number | undefined;
        let collateralUsd: number | undefined;
        if (preSwap) {
          // Collateral paid in another token (normally USDC) and swapped first. The pool RECEIVES
          // the token the trader pays (receivingCustody) and DISPENSES the position's collateral
          // token (dispensingCustody). Reading the dispensing side was the 15 Dec bug: USDC amounts
          // were read as SOL, so leverage was unknown and every leverage rule was skipped.
          const pp = paramsOf(preSwap);
          const paid = custodyByAddress(preSwap.accounts.receivingCustody ?? "");
          if (paid) {
            collateralToken = paid.symbol;
            collateralAmount = tokens(pp.amountIn, paid.decimals);
            const price = priceOf(paid);
            if (price !== undefined) collateralUsd = collateralAmount * price;
          } else if (key) {
            // The paid token's custody sits in a lookup table we can't read: work it out from the
            // swap's minimum output, which is in the position's collateral token (see paidValueUsd).
            const outPrice = priceOf(key.collateral);
            const minOutUsd = outPrice !== undefined ? tokens(pp.minAmountOut, key.collateral.decimals) * outPrice : undefined;
            const v = minOutUsd !== undefined ? paidValueUsd(Number(pp.amountIn), minOutUsd, priceOf) : undefined;
            if (v) {
              collateralToken = v.token;
              collateralUsd = v.usd;
            }
          }
        } else if (p.collateralTokenDelta != null && key) {
          collateralToken = key.collateral.symbol;
          collateralAmount = tokens(p.collateralTokenDelta, key.collateral.decimals);
          const price = priceOf(key.collateral);
          if (price !== undefined) collateralUsd = collateralAmount * price;
        }
        preSwap = undefined;

        // Open vs add depends on whether a position already exists. Without context we say
        // "open" (the trader's rules for new trades apply) and flag it.
        const contextMissing = positions === undefined || !key;
        const existing = findPosition(key);
        actions.push({
          ...b,
          side,
          type: existing ? "add" : "open",
          sizeUsd,
          collateralToken,
          collateralAmount,
          collateralUsd,
          leverage: collateralUsd ? sizeUsd / collateralUsd : undefined,
          contextMissing,
        });
        break;
      }

      case "instantDecreasePosition2": {
        const p = paramsOf(ix);
        const key = positionOf(ix);
        const existing = findPosition(key);
        const sizeUsdDelta = usd(p.sizeUsdDelta);
        // entirePosition is in the data itself, so close vs reduce never needs context.
        // Context can still upgrade a reduce that takes the whole size to a close.
        const isClose = p.entirePosition === true || (existing !== undefined && sizeUsdDelta >= existing.sizeUsd);
        actions.push({
          ...base([ix], key),
          type: isClose ? "close" : "reduce",
          sizeUsd: isClose ? existing?.sizeUsd : sizeUsdDelta,
        });
        break;
      }

      case "closePositionRequest3":
        // Cancels an open TP/SL order. If a new TP/SL follows, the pair is a "move".
        pendingCancels.push(ix);
        break;

      case "instantCreateTpsl": {
        const p = paramsOf(ix);
        const key = positionOf(ix);
        if (!key) {
          actions.push(unknown([ix], "couldn't tell which position this stop/target is for"));
          break;
        }
        // Long: a trigger BELOW price is the stop. Short: ABOVE is the stop. (Shared with accounts.ts.)
        const isStop = triggerKind(key.side, p.triggerAboveThreshold === true) === "stop";
        const price = usd(p.triggerPrice);
        const cancelIdx = pendingCancels.findIndex((c) => c.accounts.position === ix.accounts.position);
        const cancel = cancelIdx >= 0 ? pendingCancels.splice(cancelIdx, 1)[0] : undefined;

        if (!cancel) {
          actions.push(
            isStop
              ? { ...base([ix], key), type: "set_stop", stopPrice: price }
              : { ...base([ix], key), type: "set_target", targetPrice: price },
          );
          break;
        }
        const existing = findPosition(key);
        const prev = isStop ? existing?.stopPrice : existing?.targetPrice;
        const b = { ...base([cancel, ix], key), contextMissing: prev === undefined };
        actions.push(
          isStop
            ? { ...b, type: "move_stop", stopPrice: price, prevStopPrice: prev }
            : { ...b, type: "move_target", targetPrice: price, prevTargetPrice: prev },
        );
        break;
      }

      default:
        actions.push(unknown([ix], `couldn't read this trade (${ix.name} is not supported yet)`));
    }
  }

  if (preSwap) actions.push(unknown([preSwap], "couldn't read this trade (a pre-swap with no position change)"));
  for (const c of pendingCancels) actions.push({ ...base([c], positionOf(c)), type: "cancel_order" });
  return actions;
}
