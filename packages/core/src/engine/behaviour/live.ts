// Ported verbatim from math-lab/src/core/facts/live.ts (v3-minimal); only import paths differ. Parity: packages/core/test/engine-parity.test.ts
// Layer 2: the five live behaviour checks, as pure functions of numbers known at the click.
// Spec: v3-minimal Layer 2 items 1-5. Null in → null out; null never triggers a rule.

/** Item 1: minutes since the last episode that closed with net PnL < 0. Null when none is known. */
export function cooldownMin(t: number, lastLosingCloseAt: number | null): number | null {
  if (lastLosingCloseAt === null || lastLosingCloseAt > t) return null;
  return (t - lastLosingCloseAt) / 60_000;
}

/** v2.4 planned-risk fee estimate (addendum Q5): 0.06% open + 0.06% close + price impact both ways. */
export const OPEN_FEE = 0.0006;
export const CLOSE_FEE = 0.0006;
export const roundTripFees = (notional: number, impactUsd = 0) => notional * (OPEN_FEE + CLOSE_FEE) + 2 * impactUsd;

/**
 * Item 2, with a stop: risk_pct = (notional × |E − S| / E + est. round-trip fees) ÷ account_value.
 * Returned as a fraction (0.02 = 2%). Null without a stop or account value.
 */
export function riskPct(notional: number, entry: number, stop: number | null, accountValue: number | null, impactUsd = 0): number | null {
  if (stop === null || accountValue === null || !(accountValue > 0) || !(entry > 0)) return null;
  return (notional * (Math.abs(entry - stop) / entry) + roundTripFees(notional, impactUsd)) / accountValue;
}

/** Item 2, no stop: collateral_exposure_pct = collateral ÷ account_value ("capital committed", NOT risk). */
export function collateralExposurePct(collateral: number, accountValue: number | null): number | null {
  if (accountValue === null || !(accountValue > 0)) return null;
  return collateral / accountValue;
}

/** Item 2 defaults: remind above 2%, pause above 5%, on whichever of the two exists. */
export function sizeVerdict(pct: number | null): "ok" | "remind" | "pause" | null {
  if (pct === null) return null;
  return pct > 0.05 ? "pause" : pct > 0.02 ? "remind" : "ok";
}

export const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** Item 2: size_ratio = notional ÷ median of the previous ≤ 19 opening notionals; needs ≥ 5. */
export function sizeRatio(notional: number, previousOpeningNotionals: number[]): { ratio: number | null; n: number; median: number | null } {
  const ref = previousOpeningNotionals.slice(-19);
  if (ref.length < 5) return { ratio: null, n: ref.length, median: null };
  const m = median(ref)!;
  return { ratio: m > 0 ? notional / m : null, n: ref.length, median: m };
}

/** Item 3: σ at or below this is treated as no measurable volatility → null. */
export const MIN_SIGMA = 1e-6;

/** Item 3: chase_z = side × ln(p_now / p_{t−60m}) ÷ σ_h. Positive = trading in the direction of the move. */
export function chaseZ(side: "long" | "short", pNow: number | null, p60: number | null, sigma: number | null): number | null {
  if (pNow === null || p60 === null || sigma === null || !(pNow > 0) || !(p60 > 0) || !(sigma > MIN_SIGMA)) return null;
  return ((side === "long" ? 1 : -1) * Math.log(pNow / p60)) / sigma;
}

/** Item 5: day_loss_pct = net realised loss today ÷ account value at the start of the day (fraction, ≥ 0). */
export function dayLossPct(realisedTodayUsd: number | null, accountValueAtDayStart: number | null): number | null {
  if (realisedTodayUsd === null || accountValueAtDayStart === null || !(accountValueAtDayStart > 0)) return null;
  return Math.max(0, -realisedTodayUsd) / accountValueAtDayStart;
}

/** Start of the local day containing t in an IANA zone, ms. Null for a bad zone. */
export function localDayStart(t: number, tz: string): number | null {
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
        .formatToParts(t)
        .map((p) => [p.type, p.value]),
    );
    const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
    const offset = asUtc - Math.floor(t / 1000) * 1000; // local − UTC
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) - offset;
  } catch {
    return null;
  }
}
