// Starts the API: `pnpm --filter @tilt/server dev` (reloads on save) or `start`.
import { serve } from "@hono/node-server";
import { APP_NAME } from "@tilt/core";
import { createApp } from "./app";
import { connect } from "./db/client";
import { loadEnv, required } from "./env";
import { createSnapshotJob } from "./jobs/marketSnapshot";
import { createAccount } from "./services/account";
import { coinGeckoFromEnv } from "./services/coingecko";
import { heliusFromEnv } from "./services/helius";
import { createPositions } from "./services/positions";
import { createToday } from "./services/today";

loadEnv();
const port = Number(process.env.PORT ?? 8787);
const publicUrl = process.env.PUBLIC_URL ?? `http://localhost:${port}`;

const db = connect(required("DATABASE_URL_POOLED"));
const cg = coinGeckoFromEnv();
const rpc = heliusFromEnv();
const job = createSnapshotJob({ db, cg });
const live = { job, positions: createPositions(rpc), today: createToday(rpc), account: createAccount(db, cg) };
const app = createApp(db, { domain: new URL(publicUrl).host, uri: publicUrl, now: Date.now }, live);

// The job ticks every minute but sleeps until a /v1/context call says someone is using the app.
job.start();

serve({ fetch: app.fetch, port }, () => console.log(`${APP_NAME} server on ${publicUrl}`));
