// The standard Action: one trader intent, venue-neutral.
// Rules and facts only ever see this type, never Jupiter-specific fields.
// A new venue = a new adapter that produces Actions.

export type ActionType =
  | "open"
  | "add"
  | "reduce"
  | "close"
  | "set_stop"
  | "move_stop"
  | "set_target"
  | "move_target"
  | "cancel_order"
  | "unknown"; // we could not read it: the UI says "couldn't read this trade", never a guess

export type Side = "long" | "short";

export type Venue = "jupiter-perps";

/** One decoded on-chain instruction, kept on the Action for debugging and logs. */
export interface RawInstruction {
  program: string;
  /** Instruction name from the IDL, or "unknown(<8-byte hex>)" when the IDL doesn't know it. */
  name: string;
  /** Decoded arguments. Big integers stay strings so nothing loses precision. */
  args: Record<string, unknown>;
  /** Account addresses in IDL order. "lookup#N" when the address sits in a lookup table we couldn't resolve. */
  accounts: Record<string, string>;
  /** Set when the bytes didn't match the IDL layout. */
  error?: string;
}

export interface Action {
  venue: Venue;
  type: ActionType;
  /** Market symbol such as "SOL". "unknown" when the market isn't in our list. Never guessed. */
  asset: string;
  side: Side | "unknown";
  /** Position size change in USD (open/add/reduce), or the whole size for close when known. */
  sizeUsd?: number;
  /** Collateral in USD. Only set when it is USD already (stablecoin) or a price was supplied. */
  collateralUsd?: number;
  /** Collateral token symbol and amount in whole tokens (e.g. 0.18 SOL). */
  collateralToken?: string;
  collateralAmount?: number;
  /** Resulting leverage = sizeUsd / collateralUsd, only when both are known. */
  leverage?: number;
  stopPrice?: number;
  prevStopPrice?: number;
  targetPrice?: number;
  prevTargetPrice?: number;
  /**
   * True when the label depends on the trader's positions and we didn't have them
   * (e.g. open vs add, or the previous stop for move_stop). The checker should treat it with care.
   */
  contextMissing: boolean;
  /** Plain-English reason for "unknown" actions. */
  note?: string;
  txSignature?: string;
  raw: RawInstruction[];
}
