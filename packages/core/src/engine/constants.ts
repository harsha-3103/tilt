// Engine thresholds that more than one file (or package) uses, each defined ONCE, with where it
// comes from in math-lab/SPEC.md. No imports on purpose: the popup's small bundle can read these
// (the catalog's descriptions are built from them) without pulling in the engine.
//
// The values are math-lab's, unchanged; the parity tests in packages/core/test check they still agree.

const MIN = 60_000;

// ---- Layer 2: live behaviour checks (SPEC v3-minimal "Layer 2: five live behaviour checks") ----

/** Estimated fee on opening, as a fraction of notional. SPEC v2.4 "Event and behaviour facts": "fees = 0.06% open + 0.06% close". */
export const OPEN_FEE = 0.0006;
/** Estimated fee on closing. Same source as OPEN_FEE. */
export const CLOSE_FEE = 0.0006;
/** Open + close: the round-trip fee rate the risk facts add (Layer 2 item 2, "est. round-trip fees"). */
export const FEE_RATE_ROUND_TRIP = OPEN_FEE + CLOSE_FEE;

/** size_ratio compares with the previous ≤ 19 opening notionals. SPEC Layer 2 item 2, and Layer 3 table T2. */
export const SIZE_RATIO_WINDOW = 19;
/** ...and needs at least 5 of them, else null (untestable). Same source. */
export const SIZE_RATIO_MIN = 5;

/** chase_z looks back 60 min: p_{t−60m}. SPEC Layer 2 item 3 "Chase". */
export const PRICE_AGO_MS = 60 * MIN;
/** A price counts for a moment if within ±3 min of it. SPEC v2.4 "Event and behaviour facts" (chase_z: "no price within ±3 min of 60 min ago"), Layer 3 table T3. */
export const PRICE_AGO_TOLERANCE_MS = 3 * MIN;

/** A stop created within 2 min of the open counts as attached at open. SPEC Layer 2 item 4 (no_stop_at_open), Addendum v2.4.1 item 4. */
export const ATTACH_WINDOW_MS = 2 * MIN;

// ---- Layer 3: the 8 tests (SPEC v3-minimal "Layer 3", test table) ----

/** T1 cooldown: opened < 15 min after a net-losing close. */
export const T1_WINDOW_MIN = 15;
/** T2 size jump: notional ≥ 2 × the median of the previous openings. */
export const T2_MULTIPLE = 2;
/** T3 chase: chase_z > 2. */
export const T3_CHASE = 2;
/** T5 loss streak today: ≥ 2 net-losing closes earlier the same day. */
export const T5_LOSSES = 2;

// ---- Layer 1: market weather ----

/**
 * Fear & Greed zones: the top of each band, inclusive. SPEC v2.4 "Axis 3: Sentiment" (CoinGecko's bands:
 * extreme fear 0-30, fear 31-45, neutral 46-55, greed 56-70, extreme greed 71-100).
 */
export const FG_ZONE_TOPS = { extreme_fear: 30, fear: 45, neutral: 55, greed: 70 } as const;
/** T8 "extreme mood": Fear & Greed ≤ 30 ... SPEC Layer 3 table T8. */
export const FG_EXTREME_FEAR_MAX = 30;
/** ... or ≥ 71. Kept as its own number (not "greed top + 1") so a non-integer value behaves exactly as before. */
export const FG_EXTREME_GREED_MIN = 71;
/** A Fear & Greed value older than 36 h is null. SPEC v2.4 "Axis 3: Sentiment" (Staleness) and "Failure modes". */
export const FG_STALE_HOURS = 36;

/** Volatility bucket dwell: 6 h. SPEC v2.4 "Hysteresis and stability" table (Volatility HIGH/LOW). */
export const VOL_DWELL_H = 6;
/** Trend bucket dwell: 6 h. SPEC v3-minimal "Layer 1" (trend dwell is 6 h, was 3 h in v2.4). */
export const TREND_DWELL_H = 6;

/** Derivatives data older than 15 min is stale. SPEC v2.4 "Failure modes and fail-open rules" (derivatives 15 min). */
export const DERIV_STALE_MIN = 15;
export const DERIV_STALE_MS = DERIV_STALE_MIN * MIN;

/** "15 min" / "36 h" written from a constant, so messages can't drift from the number they describe. */
export const minutesText = (ms: number) => `${ms / MIN} min`;
