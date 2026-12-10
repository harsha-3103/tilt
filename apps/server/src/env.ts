// Loads the repo-root .env (git-ignored) into process.env. On the host, real env vars win.
// Nothing here prints values: secrets must never reach a log.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT_ENV = fileURLToPath(new URL("../../../.env", import.meta.url));

export function loadEnv(): void {
  if (existsSync(ROOT_ENV)) process.loadEnvFile(ROOT_ENV);
}

export function required(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} is missing (set it in .env or the host's env vars)`);
  return v;
}

/** What the server can't start without. Checked once at boot, all at once. */
export const REQUIRED_ENV = ["DATABASE_URL_POOLED", "COINGECKO_API_KEY", "HELIUS_API_KEY", "PUBLIC_URL"] as const;

/** The names (never the values) of required variables that are missing or blank. */
export function missingEnv(env: Record<string, string | undefined> = process.env, names: readonly string[] = REQUIRED_ENV): string[] {
  return names.filter((n) => !env[n]?.trim());
}

/** Crash at boot with one clear line, so a Railway deploy fails in its logs instead of half-working. */
export function checkEnv(): void {
  const missing = missingEnv();
  if (missing.length) {
    console.error(`Missing environment variables: ${missing.join(", ")}. Set them in .env (dev) or the host's variables.`);
    process.exit(1);
  }
  const url = process.env.PUBLIC_URL!;
  if (!/^https?:\/\/[^/]+/.test(url)) {
    console.error("PUBLIC_URL must be a full URL like https://example.up.railway.app (no value printed).");
    process.exit(1);
  }
}
