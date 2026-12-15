// The server's operational limits in one place: rate limits, caps, timeouts, cache times, page sizes.
// These are knobs, not maths: the engine's thresholds live in @tilt/core (engine/constants.ts), with
// their SPEC references. Values here are unchanged from where they used to sit.
//
// Five of them can be overridden from the environment (see coachLimits below). Everything else is a
// named constant: change it here, in code, with a commit.

const SEC = 1_000;
const MIN = 60_000;
const H = 3_600_000;
const DAY = 86_400_000;

// ---------- coach (overridable from env: see coachLimits) ----------

/** Coach messages per signed-in trader per day (their time zone). Env: COACH_DAILY_LIMIT. */
export const COACH_DAILY_LIMIT = 30;
/** Messages of chat history the popup loads and the coach reads. Env: COACH_HISTORY. */
export const COACH_HISTORY = 50;
/** Demo coach calls per IP per day. Env: DEMO_COACH_PER_IP_PER_DAY. */
export const DEMO_PER_IP_PER_DAY = 15;
/** Demo coach calls per UTC day, all visitors together (owner's budget cap). Env: DEMO_COACH_GLOBAL_PER_DAY. */
export const DEMO_GLOBAL_PER_DAY = 300;
/** Opus can be slow on a long context: one try, 30 s, then "Coach is resting". Env: COACH_TIMEOUT_MS. */
export const COACH_TIMEOUT_MS = 30 * SEC;

export interface CoachLimits {
  dailyLimit: number;
  history: number;
  demoPerIpPerDay: number;
  demoGlobalPerDay: number;
  timeoutMs: number;
}

/**
 * The five limits that may be set from the environment, each falling back to the default above.
 * Read when the routes and the model are built (after index.ts has loaded .env), not at import time.
 * A value that isn't a positive whole number is ignored (with a warning naming the variable, never its value).
 */
export function coachLimits(env: Record<string, string | undefined> = process.env): CoachLimits {
  return {
    dailyLimit: envInt(env, "COACH_DAILY_LIMIT", COACH_DAILY_LIMIT),
    history: envInt(env, "COACH_HISTORY", COACH_HISTORY),
    demoPerIpPerDay: envInt(env, "DEMO_COACH_PER_IP_PER_DAY", DEMO_PER_IP_PER_DAY),
    demoGlobalPerDay: envInt(env, "DEMO_COACH_GLOBAL_PER_DAY", DEMO_GLOBAL_PER_DAY),
    timeoutMs: envInt(env, "COACH_TIMEOUT_MS", COACH_TIMEOUT_MS),
  };
}

function envInt(env: Record<string, string | undefined>, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (Number.isInteger(n) && n > 0) return n;
  console.warn(`${name} is not a positive whole number; using the default.`);
  return fallback;
}

// ---------- coach (fixed) ----------

/** Most tokens one coach reply may use. */
export const COACH_MAX_TOKENS = 4_000;
/** How hard the model thinks. "medium" keeps replies inside COACH_TIMEOUT_MS. */
export const COACH_EFFORT = "medium" as const;
/** Model rounds per attempt: the first answer, plus up to 2 rounds after tool results. */
export const COACH_MAX_ROUNDS = 3;
/** Most sentences of text in one coach reply: the visual blocks carry the rest. Extra ones are cut and logged. */
export const COACH_MAX_SENTENCES = 2;
/** A proposed rule card can be confirmed for this long. */
export const PROPOSAL_TTL_MS = 24 * H;
/** Longest message a trader may send the coach, characters. */
export const MAX_MESSAGE_CHARS = 1_000;
/** How far back the coach looks at verdicts and rule changes. */
export const ACTIVITY_DAYS = 30;
/** At most this many of each, newest first: keeps the context (and the bill) small. */
export const ACTIVITY_MAX = 30;
/** A card's "why" line, characters. */
export const CARD_WHY_CHARS = 300;
/** A "can't track" wish as stored, characters. */
export const CANT_TRACK_WISH_CHARS = 500;
/** Honesty guard: whole numbers the coach may write without a source (small counts like "2 rules"). */
export const GUARD_SMALL_COUNT_MAX = 10;
/** ...and years. */
export const GUARD_YEAR_RANGE = { min: 2000, max: 2100 } as const;
/** The demo client sends back the chat so far; only the last few turns are used. */
export const DEMO_HISTORY = 10;
/** Demo request body: at most this many past messages... */
export const DEMO_BODY_MAX_MESSAGES = 50;
/** ...each at most this long, characters. */
export const DEMO_BODY_MESSAGE_CHARS = 4_000;

// ---------- sign-in and health ----------

export const HEALTH_DB_TIMEOUT_MS = 2 * SEC;
export const NONCE_TTL_MS = 5 * MIN;
export const SESSION_TTL_MS = 7 * DAY;

// ---------- public weather endpoint ----------

export const WEATHER_CACHE_MS = 60 * SEC;
export const WEATHER_RATE_WINDOW_MS = 60 * SEC;
export const WEATHER_RATE_MAX = 30;
/** The in-memory rate limiter sweeps old entries once it tracks more keys than this. */
export const RATE_LIMITER_MAX_KEYS = 10_000;

// ---------- /v1/context ----------

/** How long a /v1/context call waits for the wake-up refresh before answering with what it has. */
export const WAKE_WAIT_MS = 8 * SEC;

// ---------- market jobs (CoinGecko) ----------

/** How often each part of the market snapshot is refreshed while someone is active. */
export const REFRESH_MS = {
  prices: 1 * MIN,
  charts: 5 * MIN,
  derivatives: 5 * MIN,
  trending: 15 * MIN,
  fearGreed: 60 * MIN,
} as const;
export const TICK_MS = MIN;
/** No /v1/context call for this long: the snapshot job stops polling. */
export const IDLE_AFTER_MS = 10 * MIN;
/** Safety cap on derivatives pages (about 250 coins each). */
export const MAX_UNDERLYING_PAGES = 10;
/** CoinGecko's derivatives page size. */
export const UNDERLYINGS_PER_PAGE = 250;
/** A chart point counts for a moment (1 h / 24 h change) if within this of it. */
export const CHART_PRICE_TOLERANCE_MS = 10 * MIN;
/** CoinGecko returns hourly steps for ranges up to 90 days. */
export const WINDOW_DAYS = 90;
/** Cache time for the weather job's hourly-history and Fear & Greed calls. */
export const WEATHER_FETCH_CACHE_MS = 50 * MIN;
/** CoinGecko client cache: plenty for the live paths (a dozen) plus history windows; oldest-written goes first. */
export const MAX_CACHE_ENTRIES = 500;

// ---------- the trader's record ----------

/** The record is rebuilt at most once per this, per trader. */
export const RECORD_MIN_GAP_MS = 1 * H;
/** A minute-price moment this recent may still gain candles: resolve it, but don't store the answer. */
export const PRICE_SETTLE_MS = 15 * MIN;

// ---------- trade replay (price_hours) ----------

/** Hours newer than this aren't asked for or stored: CoinGecko's latest hourly point can still move. */
export const PRICE_HOURS_SETTLE_MS = 2 * H;
/** CoinGecko gives 5-minute steps for ranges under 2 days: every replay fetch asks for at least this. */
export const PRICE_HOURS_MIN_RANGE_MS = 2 * DAY + 2 * H;
/** At most this many CoinGecko calls for one replay (each up to WINDOW_DAYS): a very long trade shows what it got. */
export const PRICE_HOURS_MAX_FETCHES = 3;
/** Trades listed in the popup's Record tab, newest first. */
export const RECORD_TRADES_LISTED = 30;

// ---------- wallet data (Helius) ----------

export const WALLET_BALANCES_TTL_MS = 60 * SEC;
export const POSITIONS_TTL_MS = 15 * SEC;
export const TODAY_TTL_MS = 60 * SEC;
/** Signatures per page when reading today's trades. */
export const TODAY_PAGE = 100;
/** Most transactions we read per position account before giving up on a long-running trade. */
export const MAX_TXS_PER_POSITION = 500;
/** Signatures per page when reading a wallet's full history. */
export const HISTORY_PAGE = 1_000;
/** Parallel getTransaction calls. Helius's plan allows more; this keeps bursts polite. */
export const HISTORY_PARALLEL = 8;
