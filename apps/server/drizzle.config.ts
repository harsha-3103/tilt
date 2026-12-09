// drizzle-kit: `pnpm db:generate` writes SQL to ./drizzle from src/db/schema.ts,
// `pnpm db:migrate` runs it on Neon using the DIRECT url (the pooler can't run migrations safely).
import { defineConfig } from "drizzle-kit";
import { loadEnv } from "./src/env";

loadEnv();

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});
