// Runs the REAL server (real routes, jobs, CoinGecko + Helius from .env) on an IN-MEMORY Postgres
// (PGlite, with the real migrations), signs in with a throwaway keypair, and prints /health and the
// new /v1/context fields. Nothing touches Neon. Wallet addresses are redacted in the output.
//
//   pnpm --filter @tilt/server exec tsx scripts/local-engine-run.ts
//
// Cost: ~40 CoinGecko calls (snapshot + 720 days of hourly history) and ~30 Helius calls.
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { PGlite } from "@electric-sql/pglite";
import bs58 from "bs58";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createApp } from "../src/app";
import type { Db } from "../src/db/client";
import * as schema from "../src/db/schema";
import { loadEnv } from "../src/env";
import { createSnapshotJob } from "../src/jobs/marketSnapshot";
import { createWeatherJob } from "../src/jobs/marketWeather";
import { createRecordJob } from "../src/jobs/record";
import { createAccount } from "../src/services/account";
import { coinGeckoFromEnv } from "../src/services/coingecko";
import { createDayStart } from "../src/services/dayStart";
import { heliusFromEnv } from "../src/services/helius";
import { createPositions } from "../src/services/positions";
import { createPricePoints } from "../src/services/pricePoints";
import { createToday } from "../src/services/today";
import { createWalletHistory } from "../src/services/walletHistory";

loadEnv();
const PORT = 8788;
const BASE = `http://localhost:${PORT}`;

const db = drizzle(new PGlite(), { schema }) as unknown as Db;
await migrate(db as never, { migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
const cg = coinGeckoFromEnv();
const rpc = heliusFromEnv();
const weather = createWeatherJob({ db, cg });
const job = createSnapshotJob({ db, cg, afterRefresh: weather.refresh });
const record = createRecordJob({ db, history: createWalletHistory(db, rpc), weather, prices: createPricePoints(db, cg) });
const live = { job, positions: createPositions(rpc), today: createToday(rpc), account: createAccount(db, cg), weather, record, dayStart: createDayStart(db) };
const app = createApp(db, { domain: `localhost:${PORT}`, uri: BASE, now: Date.now }, live);
const server = serve({ fetch: app.fetch, port: PORT, hostname: "127.0.0.1" });

// A throwaway wallet: signs in like a real one, has no trades.
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const address = bs58.encode(Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url"));
const redact = (s: string) => s.split(address).join("<wallet>");
const post = (path: string, body: unknown) => fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);

console.log("GET /health ->", JSON.stringify(await (await fetch(`${BASE}/health`)).json()));
const { nonce, message } = await post("/auth/nonce", { address });
const { token } = await post("/auth/verify", { nonce, signature: bs58.encode(sign(null, Buffer.from(message, "utf8"), privateKey as KeyObject)) });
const ctx = async () => (await fetch(`${BASE}/v1/context?tz=Asia/Kolkata`, { headers: { authorization: `Bearer ${token}` } })).json() as Promise<any>;

const t0 = Date.now();
const first = await ctx();
console.log(`first /v1/context: ${Date.now() - t0} ms; notes.engine =`, redact(JSON.stringify(first.notes.engine)));
// Wait for the background work the first call started: weather (720 days) and the record.
for (let i = 0; i < 120 && !Object.keys(weather.rows()).length; i++) await new Promise((r) => setTimeout(r, 1000));
for (let i = 0; i < 120 && !(await db.select().from(schema.recordFindings)).length; i++) await new Promise((r) => setTimeout(r, 1000));
const t1 = Date.now();
const second = await ctx();
console.log(`second /v1/context: ${Date.now() - t1} ms`);
const show = {
  "context.engine": second.context.engine,
  "context.today": second.context.today,
  findings: second.findings && { engineVersion: second.findings.engineVersion, computedAt: new Date(second.findings.computedAt).toISOString(), seed: second.findings.seed, history: second.findings.json.history, record: second.findings.json.record, tests: second.findings.json.tests.map((t: any) => `${t.id} ${t.label}${t.descriptiveOnly ? " (descriptive only)" : ""}`) },
  "notes.engine": second.notes.engine,
  attribution: second.attribution,
  "old fields still present": ["now", "positions", "accountValueUsd", "prices", "today", "market"].filter((k) => k in second.context),
};
console.log(redact(JSON.stringify(show, null, 2)));
job.stop();
server.close();
process.exit(0);
