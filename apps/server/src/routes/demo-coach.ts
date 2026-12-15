// POST /demo-api/coach {text, history?}: PUBLIC. The coach on the made-up demo trader (the synthetic
// wallet with one planted cooldown pattern), no sign-in, nothing stored: the client keeps the chat
// and its cards; Confirm on the page only says "Demo: would save this rule".
//
// Budget guards (owner, 15 Dec 2026): 15 calls per IP per day, and 300 calls per UTC day in total.
// Past either, or on any coach trouble: 200 with COACH_RESTING.
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { COACH_RESTING, type CoachTurn, type Findings, type PastTrade, type ReplayChart } from "@tilt/core";
import DEMO_FINDINGS from "@tilt/core/demo/findings.json";
import DEMO_SNAPSHOT from "@tilt/core/demo/snapshot.json";
import DEMO_PAST from "@tilt/core/demo/history.json";
import { DEMO_PAGE_RULES } from "@tilt/core/demo-rules";
import { runTurn } from "../coach/coach";
import { withBacktests } from "../coach/backtest";
import { finishBlocks } from "../coach/blocks";
import { starterCards } from "../coach/starter-pack";
import { buildContext, type ReplayableGroup, type WeatherSummary } from "../coach/context";
import { weatherSummary, type CoachDeps } from "./coach";
import { DEMO_BODY_MAX_MESSAGES, DEMO_BODY_MESSAGE_CHARS, DEMO_HISTORY, DEMO_PER_IP_PER_DAY, MAX_MESSAGE_CHARS, coachLimits } from "../config";
import { ipOf, rateLimiter } from "./weather";

export const DEMO_COACH_PATH = "/demo-api/coach";
export { DEMO_PER_IP_PER_DAY };
const DAY_MS = 86_400_000;

const Body = z.object({
  text: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
  history: z
    .array(z.object({ role: z.enum(["user", "coach"]), text: z.string().max(DEMO_BODY_MESSAGE_CHARS) }))
    .max(DEMO_BODY_MAX_MESSAGES)
    .default([]),
});

/**
 * What the demo coach may show with show_replay: only the bundled demo charts, each already checked
 * self-consistent (replayProblems) and drawn on the demo's own synthetic prices.
 */
const DEMO_CHARTS = new Map((DEMO_PAST.replays as ReplayChart[]).map((c) => [c.tradeId, c]));
const DEMO_SEVERE = new Map((DEMO_PAST.trades as PastTrade[]).map((t) => [t.id, t.severeLoss]));
export const DEMO_REPLAYABLE: ReplayableGroup[] = Object.entries(DEMO_PAST.examples as Record<string, string[]>).map(([test, ids]) => ({
  test,
  trades: ids.flatMap((id) => {
    const c = DEMO_CHARTS.get(id);
    return c ? [{ episodeId: id, market: c.asset, side: c.side, opened: c.openAt, severeLoss: DEMO_SEVERE.get(id) ?? null }] : [];
  }),
}));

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
  // Read here, not at import: index.ts loads .env after the imports run.
  const limits = coachLimits();
  const perIp = rateLimiter(limits.demoPerIpPerDay, DAY_MS);
  const global = dailyCounter(limits.demoGlobalPerDay);
  const resting = (): CoachTurn => ({ reply: COACH_RESTING, cards: [], resting: true });

  // The new-trader starter pack, on the demo page's "New trader" view. Pure: the same cards a
  // signed-in trader with no rules gets; "Add these rules" on the demo page saves nothing.
  app.get("/starter-pack", (c) => c.json({ cards: starterCards() }));

  app.post("/", async (c) => {
    const parsed = Body.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: `text: 1 to ${MAX_MESSAGE_CHARS} characters` }, 400);
    const t = now();
    if (!perIp(ipOf((n) => c.req.header(n)), t)) return c.json(resting());
    if (!global(t)) return c.json(resting());

    const findings = DEMO_FINDINGS.findings as unknown as Findings;
    const context = buildContext({
      now: t,
      findings,
      rules: DEMO_PAGE_RULES,
      weather: (await weatherSummary(deps.weather)) ?? snapshotWeather(),
      declarations: DEMO_DECLARATIONS,
      replayable: DEMO_REPLAYABLE,
    });
    const history = parsed.data.history
      .slice(-DEMO_HISTORY)
      .filter((m) => m.text !== COACH_RESTING)
      .map((m) => ({ role: m.role === "user" ? ("user" as const) : ("assistant" as const), text: m.text }));
    const r = await runTurn({ model: deps.model, route: "demo", context, history, userText: parsed.data.text, activeRules: DEMO_PAGE_RULES, newId: randomUUID, replayable: new Set(DEMO_REPLAYABLE.flatMap((g) => g.trades.map((t) => t.episodeId))),
      // Blocks are filled from the same bundled demo record the context was built from.
      sources: { findings, replayable: DEMO_REPLAYABLE },
    });
    if (r.resting) return c.json(resting());
    // Demo: logs only, no database. Never the visitor's text.
    if (r.guard.removed.length) console.log(JSON.stringify({ coach_guard: { route: "demo", removed: r.guard.removed.length } }));
    if (r.cantTrack.length) console.log(JSON.stringify({ coach_cant_track: { route: "demo", count: r.cantTrack.length } }));
    // The backtest line, by code, on the demo trader's own (synthetic) past trades.
    const cards = withBacktests(r.cards, DEMO_PAST.trades as PastTrade[], { marketSource: "synthetic" });
    const replay = r.replayId ? DEMO_CHARTS.get(r.replayId) : undefined;
    const blocks = await finishBlocks(r.blocks, (cs) => withBacktests(cs, DEMO_PAST.trades as PastTrade[], { marketSource: "synthetic" }), (id) => DEMO_CHARTS.get(id));
    return c.json({ reply: r.reply, cards, ...(replay ? { replay } : {}), ...(blocks.length ? { blocks } : {}) } satisfies CoachTurn);
  });
  return app;
}
