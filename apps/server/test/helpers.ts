// Test harness: the real app on an in-memory Postgres (PGlite) with the real migrations.
// Nothing here touches Neon.
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { fileURLToPath } from "node:url";
import bs58 from "bs58";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createApp, type AppOptions } from "../src/app";
import type { LiveServices } from "../src/routes/context";
import type { Db } from "../src/db/client";
import * as schema from "../src/db/schema";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));

export type Clock = { t: number };

/** `live` builds the chain + CoinGecko services from the test db and clock (see live.test.ts). */
export async function testApp(live?: (db: Db, clock: Clock) => LiveServices, opts: AppOptions = {}) {
  const db = drizzle(new PGlite(), { schema }) as unknown as Db;
  await migrate(db as never, { migrationsFolder: MIGRATIONS });
  const clock: Clock = { t: Date.parse("2026-12-09T15:00:00Z") };
  const services = live?.(db, clock);
  const app = createApp(db, { domain: "localhost:8787", uri: "http://localhost:8787", now: () => clock.t }, services, opts);
  return { app, db, clock, live: services };
}

/** A throwaway Solana keypair: base58 address + a way to sign a message like a wallet would. */
export function testWallet() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  return {
    address: bs58.encode(raw),
    sign: (message: string) => bs58.encode(sign(null, Buffer.from(message, "utf8"), privateKey as KeyObject)),
  };
}

type App = Awaited<ReturnType<typeof testApp>>["app"];

export const post = (app: App, path: string, body: unknown, token?: string) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

/** The full sign-in: nonce -> wallet signs -> verify. Returns the session token. */
export async function signIn(app: App, wallet = testWallet()): Promise<string> {
  const { nonce, message } = (await (await post(app, "/auth/nonce", { address: wallet.address })).json()) as {
    nonce: string;
    message: string;
  };
  const res = await post(app, "/auth/verify", { nonce, signature: wallet.sign(message) });
  return ((await res.json()) as { token: string }).token;
}

/** A rule as a client would send it (no id or timestamps). */
export const maxLeverage = (value = 5, then = "pause") => ({
  when: ["open", "add"],
  if: [{ fact: "leverage", op: ">", value }],
  then,
  traderWords: "Above 5x I stop thinking.",
});
