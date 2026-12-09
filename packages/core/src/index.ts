// The product name lives here and nowhere else (CLAUDE.md hard rule).
export const APP_NAME = "Tilt";

export * from "./action";
export { decodeTransaction, type DecodedTx, type DecodeOptions, type TxInput } from "./adapters/jupiter/decode";
export { normalize, type NormalizeOptions, type PositionContext } from "./adapters/jupiter/normalize";
export { CUSTODIES, PERPS_PROGRAM, identifyPosition } from "./adapters/jupiter/markets";
export * from "./facts/catalog";
export * from "./facts/compute";
export * from "./rules/schema";
export * from "./rules/check";
export { readback } from "./rules/readback";
