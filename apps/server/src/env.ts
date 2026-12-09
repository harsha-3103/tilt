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
