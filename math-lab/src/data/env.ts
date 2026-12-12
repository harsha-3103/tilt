// Loads ../.env (the repo root's, git-ignored) by explicit path. Values are never printed.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT_ENV = fileURLToPath(new URL("../../../.env", import.meta.url));
let loaded = false;

export function secret(name: "COINGECKO_API_KEY" | "HELIUS_API_KEY"): string {
  if (!loaded && existsSync(ROOT_ENV)) process.loadEnvFile(ROOT_ENV);
  loaded = true;
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} is missing from ../.env`);
  return v;
}
