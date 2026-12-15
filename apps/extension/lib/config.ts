// The extension's operational limits in one place: timers, polls, queue sizes, demo-page caps.
// An extension can't read env vars at runtime (only at build time), so these are constants: change
// them here and rebuild. Values are unchanged from where they used to sit.
// Not here on purpose: the safety design (lib/pass.ts one-time pass, lib/sync.ts local hold) and the
// Proceed reason length (ui/cards.tsx), which are product rules, not knobs.

const SEC = 1_000;
const MIN = 60_000;

// ---------- background ----------

/** A jup.ag tab loading triggers a refresh, but not more often than this (several tabs, reloads). */
export const MIN_REFRESH_GAP_MS = 5 * SEC;
/** A cached context older than this has its prices and market dropped: better "missing" than stale. */
export const MAX_CONTEXT_AGE_MS = 5 * MIN;
/** Verdicts waiting to be sent while offline; the oldest are dropped past this. */
export const MAX_QUEUED_VERDICTS = 200;
/** How often the background refreshes the context (Chrome alarms: 1 minute is the minimum). */
export const CONTEXT_ALARM_MINUTES = 1;
/**
 * Demo mode: the popup's market rows come from the public GET /v1/weather, asked at most this often
 * (the popup polls every 2 s; the server caches the answer for 60 s and rate-limits per IP).
 */
export const DEMO_MARKET_REFRESH_MS = 60 * SEC;

// ---------- page and popup ----------

/** Wallets inject at different times: look for them every WALLET_POLL_MS, WALLET_POLL_TRIES times (~20 s). */
export const WALLET_POLL_MS = 200;
export const WALLET_POLL_TRIES = 100;
/** The popup re-asks the background for its status this often while open. */
export const POPUP_POLL_MS = 2 * SEC;
/** A toast card closes itself after this. */
export const TOAST_MS = 6 * SEC;

// ---------- demo page ----------

/** The live weather fetch gives up after this and the bundled snapshot is used. */
export const DEMO_WEATHER_TIMEOUT_MS = 4 * SEC;
/** The demo coach's request gives up after this (the server's own limit is 30 s per model call, up to 3 rounds). */
export const DEMO_COACH_TIMEOUT_MS = 75 * SEC;
/** The demo trade ticket accepts sizes up to this, USD... */
export const DEMO_TICKET_MAX_SIZE_USD = 1_000_000;
/** ...and leverage in this range. */
export const DEMO_TICKET_LEVERAGE = { min: 1.1, max: 100 } as const;
