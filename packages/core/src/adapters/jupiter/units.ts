// Jupiter Perps stores USD amounts and USD prices as integers with 6 decimals ($1 = 1_000_000).
// Protocol fact (Jupiter Perps IDL), used by every decoder: one constant so they can't disagree.
export const JUPITER_USD_SCALE = 1e6;
