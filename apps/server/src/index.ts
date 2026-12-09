// Starts the API: `pnpm --filter @tilt/server dev` (reloads on save) or `start`.
import { serve } from "@hono/node-server";
import { APP_NAME } from "@tilt/core";
import { createApp } from "./app";
import { connect } from "./db/client";
import { loadEnv, required } from "./env";

loadEnv();
const port = Number(process.env.PORT ?? 8787);
const publicUrl = process.env.PUBLIC_URL ?? `http://localhost:${port}`;

const db = connect(required("DATABASE_URL_POOLED"));
const app = createApp(db, { domain: new URL(publicUrl).host, uri: publicUrl, now: Date.now });

serve({ fetch: app.fetch, port }, () => console.log(`${APP_NAME} server on ${publicUrl}`));
