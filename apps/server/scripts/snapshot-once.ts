// Run ONE market snapshot refresh against CoinGecko and store it in market_snapshots, then print it.
//   pnpm --filter @tilt/server snapshot:once
// (In the running server the job does this by itself every minute while someone uses the app.)
import { connect } from "../src/db/client";
import { loadEnv, required } from "../src/env";
import { createSnapshotJob } from "../src/jobs/marketSnapshot";
import { ATTRIBUTION, coinGeckoFromEnv } from "../src/services/coingecko";

loadEnv();
const job = createSnapshotJob({ db: connect(required("DATABASE_URL_POOLED")), cg: coinGeckoFromEnv() });
await job.refresh();
const row = await job.latest();
console.log(JSON.stringify({ takenAt: row?.takenAt, prices: row?.prices, market: row?.market }, null, 2));
console.log(ATTRIBUTION);
process.exit(0);
