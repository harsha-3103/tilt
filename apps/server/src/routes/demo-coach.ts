// POST /demo-api/coach {text, history?}: PUBLIC. The coach on the made-up demo trader (the synthetic
// wallet with one planted cooldown pattern), no sign-in, nothing stored: the client keeps the chat
// and its cards; Confirm on the page only says "Demo: would save this rule".
//
// Budget guards (owner, 15 Dec 2026): 15 calls per IP per day, and 300 calls per UTC day in total.
// Past either, or on any coach trouble: 200 with COACH_RESTING.
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { COACH_RESTING, type CoachTurn, type Findings } from "@tilt/core";
import DEMO_FINDINGS from "@tilt/core/demo/findings.json";
import DEMO_SNAPSHOT from "@tilt/core/demo/snapshot.json";
import { DEMO_PAGE_RULES } from "@tilt/core/demo-rules";
import { runTurn } from "../coach/coach";
import { buildContext, type WeatherSummary } from "../coach/context";
import { MAX_MESSAGE_CHARS, weatherSummary, type CoachDeps } from "./coach";
import { ipOf, rateLimiter } from "./weather";

export const DEMO_COACH_PATH = "/demo-api/coach";
export const DEMO_PER_IP_PER_DAY = 15;
export const DEMO_GLOBAL_PER_DAY = 300;
/** The client sends back the chat so far; only the last few turns are used. */
export const DEMO_HISTORY = 10;
const DAY_MS = 86_400_000;

const Body = z.object({
  text: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
  history: z
    .array(z.object({ role: z.enum(["user", "coach"]), text: z.string().max(4_000) }))
    .max(50)
    .default([]),
});

/** The demo trader's starter answers: none (they have a long history). */
const DEMO_DECLARATIONS: Record<string, string> = {};

/** Bundled snapshot, for when the server has no live weather (dev, tests). */
function snapshotWeather(): Record<string, WeatherSummary> {
  return Object.fromEntries(
    Object.entries(DEMO_SNAPSHOT.assets).map(([sym, a]) => [sym, { price: a.price, hourAt: a.hourAt, volatility: a.volatility, trend: a.trend, mood: a.mood }]),
  );
}

/** Counts calls per UTC day across everyone. In memory: one server process. */
export function dailyCounter(max: number) {
  let day = -1;
  let n = 0;
  return (now: number): boolean => {
    const d = Math.floor(now / DAY_MS);
    if (d !== day) {
      day = d;
      n = 0;
    }
    n++;
    return n <= max;
  };
}

export function demoCoachRoutes(deps: CoachDeps, now: () => number) {
  const app = new Hono();
  const perIp = rateLimiter(DEMO_PER_IP_PER_DAY, DAY_MS);
  const global = dailyCounter(DEMO_GLOBAL_PER_DAY);
  const resting = (): CoachTurn => ({ reply: COACH_RESTING, cards: [], resting: true });

  app.post("/", async (c) => {
    const parsed = Body.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: `text: 1 to ${MAX_MESSAGE_CHARS} characters` }, 400);
    const t = now();
    if (!perIp(ipOf((n) => c.req.header(n)), t)) return c.json(resting());
    if (!global(t)) return c.json(resting());

    const context = buildContext({
      findings: DEMO_FINDINGS.findings as unknown as Findings,
      rules: DEMO_PAGE_RULES,
      weather: (await weatherSummary(deps.weather)) ?? snapshotWeather(),
      declarations: DEMO_DECLARATIONS,
    });
    const history = parsed.data.history
      .slice(-DEMO_HISTORY)
      .filter((m) => m.text !== COACH_RESTING)
      .map((m) => ({ role: m.role === "user" ? ("user" as const) : ("assistant" as const), text: m.text }));
    const r = await runTurn({ model: deps.model, route: "demo", context, history, userText: parsed.data.text, activeRules: DEMO_PAGE_RULES, newId: randomUUID });
    if (r.resting) return c.json(resting());
    // Demo: logs only, no database. Never the visitor's text.
    if (r.guard.removed.length) console.log(JSON.stringify({ coach_guard: { route: "demo", removed: r.guard.removed.length } }));
    if (r.cantTrack.length) console.log(JSON.stringify({ coach_cant_track: { route: "demo", count: r.cantTrack.length } }));
    return c.json({ reply: r.reply, cards: r.cards } satisfies CoachTurn);
  });
  return app;
}
