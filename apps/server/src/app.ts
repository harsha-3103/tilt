// The whole HTTP API in one place. Built from a database + config so tests can run it in memory.
import { serveStatic } from "@hono/node-server/serve-static";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { CONNECT_PATH, EXTENSION_ORIGIN } from "@tilt/core/config";
import { authRoutes, requireSession, signOut, type AuthConfig, type AuthVars } from "./auth";
import type { Db } from "./db/client";
import { accountRoutes, contextRoutes, type LiveServices } from "./routes/context";
import { coachRoutes, type CoachDeps } from "./routes/coach";
import { DEMO_COACH_PATH, demoCoachRoutes } from "./routes/demo-coach";
import { recordRoutes } from "./routes/record";
import { ruleRoutes } from "./routes/rules";
import { verdictRoutes } from "./routes/verdicts";
import { weatherRoutes } from "./routes/weather";
import { HEALTH_DB_TIMEOUT_MS } from "./config";


/** `select 1`, but give up after HEALTH_DB_TIMEOUT_MS so a hung connection can't stall /health. */
async function dbAnswers(db: Db): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((r) => (timer = setTimeout(() => r(false), HEALTH_DB_TIMEOUT_MS)));
  try {
    return await Promise.race([db.execute(sql`select 1`).then(() => true), timeout]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export interface AppOptions {
  /** Built Connect page (apps/web/dist). Left out in tests: /connect then answers 404. */
  webDir?: string;
  /** Built hosted demo (apps/web/dist-demo). Left out: /demo answers 404. */
  demoDir?: string;
  /** The AI coach's model. Left out (no ANTHROPIC_API_KEY): every coach answer is "Coach is resting". */
  coach?: Pick<CoachDeps, "model">;
}

/** The hosted demo page: the extension's demo, no install needed. */
export const DEMO_PATH = "/demo";

/**
 * The only origins a browser may call us from: our extension (pinned ID) and our own
 * Connect page (cfg.uri). jup.ag and every other site get no CORS headers, so the browser blocks them.
 */
export const allowedOrigins = (cfg: AuthConfig) => [EXTENSION_ORIGIN, new URL(cfg.uri).origin];

/** `live` = the chain + CoinGecko services. Left out (as in the auth/rules tests), /v1/context answers 503. */
export function createApp(db: Db, cfg: AuthConfig, live?: LiveServices, opts: AppOptions = {}) {
  const app = new Hono();
  const origins = allowedOrigins(cfg);

  // Tokens travel in the Authorization header, not cookies, so no credentials mode is needed.
  app.use(
    "*",
    cors({
      origin: (origin) => (origins.includes(origin) ? origin : null),
      allowMethods: ["GET", "POST", "PUT", "DELETE"],
      allowHeaders: ["content-type", "authorization"],
      maxAge: 600,
    }),
  );

  // Railway's healthcheck. Always 200 while the process is up: a Neon blip shouldn't get a
  // healthy server restarted. `db` says whether the database answered within HEALTH_DB_TIMEOUT_MS.
  app.get("/health", async (c) => c.json({ ok: true, db: await dbAnswers(db) }));

  app.route("/auth", authRoutes(db, cfg));

  // Public and read-only (the demo page's market weather). Mounted before the session check below.
  app.route("/v1/weather", weatherRoutes(live?.weather, cfg.now));
  // Public: the demo coach on the made-up trader (rate-limited per IP and per day, nothing stored).
  const coachDeps: CoachDeps = { model: opts.coach?.model, weather: live?.weather, priceHours: live?.priceHours };
  app.route(DEMO_COACH_PATH, demoCoachRoutes(coachDeps, cfg.now));

  const v1 = new Hono<AuthVars>();
  v1.use("*", requireSession(db, cfg));
  // Who this token belongs to: the extension checks a token from the Connect page with it.
  v1.get("/me", (c) => c.json({ wallet: c.get("wallet") }));
  v1.post("/sign-out", signOut(db));
  v1.route("/rules", ruleRoutes(db, cfg.now));
  v1.route("/verdicts", verdictRoutes(db));
  v1.route("/coach", coachRoutes(db, coachDeps, cfg.now));
  v1.route("/record", recordRoutes(db, live?.priceHours, undefined, cfg.now));
  if (live) {
    v1.route("/context", contextRoutes(db, live, cfg.now));
    v1.route("/account", accountRoutes(live));
  } else {
    v1.all("/context", (c) => c.json({ error: "live data not configured" }, 503));
  }
  app.route("/v1", v1);

  // The Connect page: a static Vite build. Every path under /connect without a file gets index.html.
  if (opts.webDir) {
    const root = opts.webDir;
    app.get(CONNECT_PATH, (c) => c.redirect(`${CONNECT_PATH}/`));
    app.use(`${CONNECT_PATH}/*`, serveStatic({ root, rewriteRequestPath: (p) => p.slice(CONNECT_PATH.length) }));
    app.get(`${CONNECT_PATH}/*`, serveStatic({ root, path: "index.html" }));
  }

  if (opts.demoDir) {
    const root = opts.demoDir;
    app.get(DEMO_PATH, (c) => c.redirect(`${DEMO_PATH}/`));
    app.use(`${DEMO_PATH}/*`, serveStatic({ root, rewriteRequestPath: (p) => p.slice(DEMO_PATH.length) }));
    app.get(`${DEMO_PATH}/*`, serveStatic({ root, path: "index.html" }));
  }

  // Never leak a stack trace (or anything in it) to the client.
  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: "server error" }, 500);
  });
  app.notFound((c) => c.json({ error: "not found" }, 404));
  return app;
}
