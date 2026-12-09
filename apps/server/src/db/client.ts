// Database connection. The app talks to Neon through the POOLED url (many short connections);
// migrations use the direct DATABASE_URL (see drizzle.config.ts). Tests use an in-memory Postgres.
import { drizzle } from "drizzle-orm/postgres-js";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import postgres from "postgres";
import * as schema from "./schema";

/** Any Postgres Drizzle database with our tables: Neon in the app, PGlite in tests. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export function connect(url: string): Db {
  // prepare: false because Neon's pooler (PgBouncer, transaction mode) can't keep prepared statements.
  const sql = postgres(url, { prepare: false, max: 5 });
  return drizzle(sql, { schema }) as unknown as Db;
}
