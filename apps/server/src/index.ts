// Starts the API: `pnpm --filter @tilt/server dev` (reloads on save) or `start`.
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { SERVER_URL } from "@tilt/core/config";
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
// On Railway, PUBLIC_URL is set to the same URL as SERVER_URL in core/config.ts.
const publicUrl = process.env.PUBLIC_URL ?? SERVER_URL;
// The built Connect page (`pnpm --filter @tilt/web build`).
const WEB_DIR = fileURLToPath(new URL("../../web/dist", import.meta.url));

const db = connect(required("DATABASE_URL_POOLED"));
const cg = coinGeckoFromEnv();
const rpc = heliusFromEnv();
const job = createSnapshotJob({ db, cg });
const live = { job, positions: createPositions(rpc), today: createToday(rpc), account: createAccount(db, cg) };
const app = createApp(db, { domain: new URL(publicUrl).host, uri: publicUrl, now: Date.now }, live, { webDir: WEB_DIR });

// The job ticks every minute but sleeps until a /v1/context call says someone is using the app.
job.start();

serve({ fetch: app.fetch, port }, () => console.log(`${APP_NAME} server on ${publicUrl}`));
