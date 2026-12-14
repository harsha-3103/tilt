// Size limits that the extension and the server must agree on, defined once.
// No imports, so the doorway bundle can read them through "@tilt/core/limits" without pulling in more.

/**
 * POST /v1/verdicts body caps. The server's schema refuses anything bigger; the extension trims to
 * the same numbers first, so a huge multi-instruction request is never refused whole.
 */
export const VERDICT_LIMITS = {
  /** Actions judged in one decision. */
  actions: 20,
  /** Rules that fired in one decision. */
  fired: 50,
  /** The trader's Proceed reason, characters. */
  reasonChars: 4000,
  /** A Solana transaction signature, characters. */
  txSignatureChars: 100,
} as const;

/** The coach's starter-plan answers: the questions (coach-types.ts) and the server's check both use these. */
export const STARTER_LIMITS = {
  maxRiskPct: { min: 0.1, max: 100 },
  pauseAfterLossMin: { min: 0, max: 1440 },
  hoursChars: 80,
} as const;
