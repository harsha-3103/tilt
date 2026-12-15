// Starts the API: `pnpm --filter @tilt/server dev` (reloads on save) or `start` (also on Railway).
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { APP_NAME } from "@tilt/core";
import { createApp } from "./app";
import { coachModelFromEnv } from "./coach/model";
import { connect } from "./db/client";
import { checkEnv, loadEnv, required } from "./env";
import { createSnapshotJob } from "./jobs/marketSnapshot";
import { createWeatherJob } from "./jobs/marketWeather";
import { createRecordJob } from "./jobs/record";
import { createDayStart } from "./services/dayStart";
import { createPricePoints } from "./services/pricePoints";
import { createPriceHours } from "./services/priceHours";
import { createWalletHistory } from "./services/walletHistory";
import { createAccount } from "./services/account";
import { coinGeckoFromEnv } from "./services/coingecko";
import { heliusFromEnv } from "./services/helius";
import { createPositions } from "./services/positions";
import { createToday } from "./services/today";

loadEnv();
checkEnv(); // exits with the missing variable NAMES if anything required is unset

// Railway injects PORT. 0.0.0.0 = accept connections from outside the container, not just localhost.
const port = Number(process.env.PORT) || 8787;
const hostname = "0.0.0.0";
// The public URL of this server: the sign-in message's domain, and the one web origin CORS allows.
// Must match LIVE_SERVER_URL in core/config.ts on Railway (what the extension calls).
const publicUrl = process.env.PUBLIC_URL!;

// The built Connect page (`pnpm --filter web build`). In production a missing build is a broken
// deploy: fail now rather than answer 404 at /connect.
const WEB_DIR = fileURLToPath(new URL("../../web/dist", import.meta.url));
if (!existsSync(WEB_DIR)) {
  if (process.env.NODE_ENV === "production") {
    console.error("apps/web/dist is missing: run the root `pnpm build` before `pnpm start`.");
    process.exit(1);
  }
  console.warn("apps/web/dist not built yet: /connect will 404 (run `pnpm --filter web build`).");
}

const db = connect(required("DATABASE_URL_POOLED"));
const cg = coinGeckoFromEnv();
const rpc = heliusFromEnv();
// The hourly weather (Layer 1) rides the snapshot job's cycle, so it sleeps when the app does.
const weather = createWeatherJob({ db, cg });
const job = createSnapshotJob({ db, cg, afterRefresh: weather.refresh });
const record = createRecordJob({ db, history: createWalletHistory(db, rpc), weather, prices: createPricePoints(db, cg) });
const live = {
  job,
  positions: createPositions(rpc),
  today: createToday(rpc),
  account: createAccount(db, cg),
  weather,
  record,
  dayStart: createDayStart(db),
  priceHours: createPriceHours(db, cg),
  tokenPrices: async (mints: string[]) => {
    const r = await cg.tokenPrices(mints, 60_000);
    const out: Record<string, number> = {};
    for (const [mint, v] of Object.entries(r.data?.attributes?.token_prices ?? {})) {
      const n = Number(v);
      if (v != null && Number.isFinite(n) && n > 0) out[mint] = n;
    }
    return out;
  },
};
const DEMO_DIR = fileURLToPath(new URL("../../web/dist-demo", import.meta.url));
const app = createApp(db, { domain: new URL(publicUrl).host, uri: publicUrl, now: Date.now }, live, {
  webDir: existsSync(WEB_DIR) ? WEB_DIR : undefined,
  demoDir: existsSync(DEMO_DIR) ? DEMO_DIR : undefined,
  // Optional: without ANTHROPIC_API_KEY the coach answers "Coach is resting" and everything else works.
  coach: { model: coachModelFromEnv() },
});
if (!process.env.ANTHROPIC_API_KEY?.trim()) console.warn("ANTHROPIC_API_KEY not set: the coach will answer 'Coach is resting'.");

// The job ticks every minute but sleeps until a /v1/context call says someone is using the app.
job.start();

serve({ fetch: app.fetch, port, hostname }, () => console.log(`${APP_NAME} server listening on ${hostname}:${port}, public URL ${publicUrl}`));
