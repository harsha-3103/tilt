// The database tables. Drizzle turns this file into SQL migrations (pnpm db:generate).
// Rules are stored as validated JSON (the same Rule type the checker reads), never as code.
import { doublePrecision, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { Action, FiredRule, MarketSnapshot, Rule, VerdictKind } from "@tilt/core";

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
    ruleId: text("rule_id").notNull().references(() => rules.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["create", "tighten", "loosen", "disable"] }).notNull(),
    oldRule: jsonb("old_rule").$type<Rule>(),
    newRule: jsonb("new_rule").$type<Rule>(),
    /** Required for loosen and disable (10+ characters). */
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
