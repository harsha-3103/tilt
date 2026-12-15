// The database tables. Drizzle turns this file into SQL migrations (pnpm db:generate).
// Rules are stored as validated JSON (the same Rule type the checker reads), never as code.
import { bigint, doublePrecision, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { Action, CoachBlock, CoachCard, FiredRule, Findings, MarketSnapshot, RecordTrade, Rule, SkippedRule, VerdictKind, engine } from "@tilt/core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Solana wallet address (base58). The wallet IS the account: no email, no password. */
  wallet: text("wallet").notNull().unique(),
  /** Set by the trader: replaces the computed account value. Null = use the computed one. */
  manualAccountValueUsd: doublePrecision("manual_account_value_usd"),
  createdAt: createdAt(),
});

/** One-time sign-in messages. A nonce works once, for 5 minutes. */
export const authNonces = pgTable("auth_nonces", {
  nonce: text("nonce").primaryKey(),
  wallet: text("wallet").notNull(),
  /** The exact text the wallet must sign. Kept here so the client can't change it. */
  message: text("message").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: createdAt(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    /** sha256 of the token. The token itself is never stored: a leaked table can't sign anyone in. */
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const rules = pgTable(
  "rules",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    /** The whole rule, validated with RuleSchema before every write. */
    rule: jsonb("rule").$type<Rule>().notNull(),
    status: text("status", { enum: ["active", "disabled"] }).notNull().default("active"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("rules_user_idx").on(t.userId)],
);

/** Every change to a rule: the coach reads this to spot loosening habits. */
export const ruleChanges = pgTable(
  "rule_changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /**
     * No foreign key since migration 0008: a DELETED rule's history must stay (what it was, and the
     * trader's reason), so the row outlives the rule it describes.
     */
    ruleId: text("rule_id").notNull(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["create", "tighten", "loosen", "disable", "enable", "delete"] }).notNull(),
    oldRule: jsonb("old_rule").$type<Rule>(),
    newRule: jsonb("new_rule").$type<Rule>(),
    /** Required for loosen, disable and delete (10+ characters). */
    reason: text("reason"),
    createdAt: createdAt(),
  },
  (t) => [index("rule_changes_user_idx").on(t.userId, t.createdAt)],
);

/** What the doorway decided, and what the trader did next. */
export const verdicts = pgTable(
  "verdicts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    verdict: text("verdict").$type<VerdictKind>().notNull(),
    actions: jsonb("actions").$type<Partial<Action>[]>().notNull(),
    fired: jsonb("fired").$type<FiredRule[]>().notNull(),
    /** Rules skipped for missing data on a trade that went through (migration 0007; null = none, or an older row). */
    skipped: jsonb("skipped").$type<SkippedRule[]>(),
    choice: text("choice", { enum: ["released", "cancelled", "proceeded"] }).notNull(),
    /** The trader's Proceed reason. */
    reason: text("reason"),
    txSignature: text("tx_signature"),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("verdicts_user_idx").on(t.userId, t.decidedAt)],
);

/** Rules the trader asked for that no fact can express yet. The most-asked get built. */
export const missingFactRequests = pgTable("missing_fact_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** The trader's own words. */
  wish: text("wish").notNull(),
  /** The closest fact the coach offered instead, if any (always labelled as different). */
  closestFact: text("closest_fact"),
  createdAt: createdAt(),
});

/**
 * The CoinGecko market picture, one row per job tick while someone is using the app.
 * Each part keeps its own fetch time (`fetchedAt`), because parts refresh on different schedules
 * and a part that failed keeps its last good value: /v1/context drops parts that are too old.
 */
export const marketSnapshots = pgTable(
  "market_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    takenAt: timestamp("taken_at", { withTimezone: true }).notNull(),
    /** USD price per symbol (SOL, ETH, BTC). */
    prices: jsonb("prices").$type<Record<string, number>>().notNull(),
    market: jsonb("market").$type<MarketSnapshot>().notNull(),
    /** ms per part: prices, charts, derivatives, trending, fearGreed. */
    fetchedAt: jsonb("fetched_at").$type<Partial<Record<SnapshotPart, number>>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("market_snapshots_taken_idx").on(t.takenAt)],
);

export type SnapshotPart = "prices" | "charts" | "derivatives" | "trending" | "fearGreed";

// ---------- v3-minimal engine (added by migration 0002; additive only) ----------

/**
 * Layer 1: the latest hourly market weather per asset (volatility / trend / mood + the hour's σ),
 * replayed from 720 days of CoinGecko hourly prices. One row per asset, overwritten each hour.
 */
export const marketWeather = pgTable("market_weather", {
  asset: text("asset").primaryKey(),
  /** The completed hour this row describes (its close). */
  hourAt: timestamp("hour_at", { withTimezone: true }).notNull(),
  row: jsonb("row").$type<engine.HourRow>().notNull(),
  computedAt: timestamp("computed_at", { withTimezone: true }).notNull(),
});

/**
 * Parsed Jupiter Perps transactions (core parseTx output), cached forever: a confirmed transaction
 * never changes, so each is fetched from Helius once.
 */
export const perpsTxs = pgTable(
  "perps_txs",
  {
    signature: text("signature").primaryKey(),
    wallet: text("wallet").notNull(),
    slot: bigint("slot", { mode: "number" }).notNull(),
    blockTime: timestamp("block_time", { withTimezone: true }),
    tx: jsonb("tx").$type<engine.InTx>().notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("perps_txs_wallet_idx").on(t.wallet, t.slot)],
);

/** Layer 3: the trader's record (findings JSON, the only thing the coach sees) + the live inputs derived from it. */
export const recordFindings = pgTable(
  "record_findings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    engineVersion: text("engine_version").notNull(),
    seed: integer("seed").notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull(),
    json: jsonb("json").$type<Findings>().notNull(),
    /** Click-time inputs taken from the same episodes (last losing close, previous opening sizes). */
    inputs: jsonb("inputs").$type<RecordInputs>().notNull(),
    /**
     * Each CLOSED trade's facts at its open + its events (migration 0004; null on older rows).
     * Read by the rule backtest and the trade replay: computed once here, never by the AI.
     */
    trades: jsonb("trades").$type<RecordTrade[]>(),
    createdAt: createdAt(),
  },
  (t) => [index("record_findings_user_idx").on(t.userId, t.computedAt)],
);

export interface RecordInputs {
  lastLosingCloseAt: number | null;
  /** Opening notionals (USD) of the last 19 episodes, oldest first. */
  previousOpenings: number[];
  /** Latest close (any result) the record has seen: a newer one means the record is out of date. */
  lastCloseAt: number | null;
}

/** The first account value seen on each local day: the base for day_loss_pct ("since first seen today"). */
export const dayStartValues = pgTable(
  "day_start_values",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    timeZone: text("time_zone").notNull(),
    /** Local calendar day in timeZone, YYYY-MM-DD. */
    day: text("day").notNull(),
    accountValueUsd: doublePrecision("account_value_usd").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("day_start_values_key").on(t.userId, t.timeZone, t.day)],
);

/**
 * Historical prices at exact moments (episode opens, an hour before, stop moves), resolved from
 * CoinGecko onchain (GeckoTerminal) 1-minute candles exactly as the math lab does (T3, T7).
 * price null = definitively no candle within ±3 min. Past moments never change, so each is fetched once.
 */
export const pricePoints = pgTable(
  "price_points",
  {
    asset: text("asset").notNull(),
    at: bigint("at", { mode: "number" }).notNull(),
    price: doublePrecision("price"),
    offMs: integer("off_ms"),
  },
  (t) => [primaryKey({ columns: [t.asset, t.at] })],
);

/**
 * CoinGecko hourly prices for trade replays, one row per asset and whole hour. A past hour never
 * changes, so each is fetched at most once. price null = CoinGecko had no point near that hour.
 */
export const priceHours = pgTable(
  "price_hours",
  {
    asset: text("asset").notNull(),
    hourAt: bigint("hour_at", { mode: "number" }).notNull(),
    price: doublePrecision("price"),
  },
  (t) => [primaryKey({ columns: [t.asset, t.hourAt] })],
);

// ---- The AI coach (apps/server/src/coach). Additive: nothing above changes. ----

/** The chat history, both sides. Also the daily count (30 user messages a day). */
export const coachMessages = pgTable(
  "coach_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["user", "coach"] }).notNull(),
    text: text("text").notNull(),
    /** Ids of the cards shown with this reply (rows in coach_proposals). */
    cardIds: jsonb("card_ids").$type<string[]>().notNull().default([]),
    /** The coach couldn't answer (no key, API down, limit): not counted, not sent back to the AI. */
    resting: integer("resting").notNull().default(0),
    /** The past trade the coach showed with this reply (show_replay), if any (migration 0005). */
    replayId: text("replay_id"),
    /**
     * Visual blocks shown with this reply, as code filled them then (migration 0006). Suggestion
     * example charts are NOT stored (only their exampleId): history rebuilds them like replays.
     */
    blocks: jsonb("blocks").$type<CoachBlock[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [index("coach_messages_user_idx").on(t.userId, t.createdAt)],
);

/**
 * A rule card the coach proposed, as the SERVER validated it. Confirm saves this stored copy (never
 * what a client sends back), only once, and only before it expires.
 */
export const coachProposals = pgTable(
  "coach_proposals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    card: jsonb("card").$type<CoachCard>().notNull(),
    status: text("status", { enum: ["pending", "confirmed", "dismissed"] }).notNull().default("pending"),
    /** The rule it created or tightened, once confirmed. */
    savedRuleId: text("saved_rule_id"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("coach_proposals_user_idx").on(t.userId, t.createdAt)],
);

/** What the trader told the starter plan (style, max risk per trade, pause after a loss, hours). One row per key. */
export const userDeclarations = pgTable(
  "user_declarations",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: text("value").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

/** Sentences the honesty guard removed (a number not found in the coach's context). user null = demo. */
export const coachGuardLog = pgTable("coach_guard_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  /** The numbers that weren't in the context. */
  numbers: jsonb("numbers").$type<string[]>().notNull(),
  removed: text("removed").notNull(),
  createdAt: createdAt(),
});
