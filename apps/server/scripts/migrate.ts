// Runs the SQL in ./drizzle on the database in DATABASE_URL (the DIRECT url, not the pooler).
// Same migrations as `drizzle-kit migrate`, but errors are printed (with any url scrubbed out).
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { loadEnv, required } from "../src/env";

loadEnv();
const url = required("DATABASE_URL");
const scrub = (s: string) => s.split(url).join("<DATABASE_URL>").replace(/postgres(ql)?:\/\/\S+/g, "<url>");

const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  await migrate(drizzle(sql), { migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
  console.log("migrations applied");
} catch (e) {
  const err = e as { message?: string; cause?: { message?: string; code?: string } };
  console.error("migration failed:", scrub(String(err.message)), scrub(String(err.cause?.message ?? "")), err.cause?.code ?? "");
  process.exitCode = 1;
} finally {
  await sql.end();
}
