// The whole HTTP API in one place. Built from a database + config so tests can run it in memory.
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { authRoutes, requireSession, type AuthConfig, type AuthVars } from "./auth";
import type { Db } from "./db/client";
import { accountRoutes, contextRoutes, type LiveServices } from "./routes/context";
import { ruleRoutes } from "./routes/rules";
import { verdictRoutes } from "./routes/verdicts";

/** `live` = the chain + CoinGecko services. Left out (as in the auth/rules tests), /v1/context answers 503. */
export function createApp(db: Db, cfg: AuthConfig, live?: LiveServices) {
  const app = new Hono();

  app.get("/health", async (c) => {
    try {
      await db.execute(sql`select 1`);
      return c.json({ ok: true, db: "ok", time: new Date(cfg.now()).toISOString() });
    } catch {
      return c.json({ ok: false, db: "down", time: new Date(cfg.now()).toISOString() }, 503);
    }
  });

  app.route("/auth", authRoutes(db, cfg));

  const v1 = new Hono<AuthVars>();
  v1.use("*", requireSession(db, cfg));
  v1.route("/rules", ruleRoutes(db, cfg.now));
  v1.route("/verdicts", verdictRoutes(db));
  if (live) {
    v1.route("/context", contextRoutes(db, live, cfg.now));
    v1.route("/account", accountRoutes(live));
  } else {
    v1.all("/context", (c) => c.json({ error: "live data not configured" }, 503));
  }
  app.route("/v1", v1);

  // Never leak a stack trace (or anything in it) to the client.
  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: "server error" }, 500);
  });
  app.notFound((c) => c.json({ error: "not found" }, 404));
  return app;
}
