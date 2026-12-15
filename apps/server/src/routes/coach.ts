// The coach, for a signed-in trader (mounted under /v1, so a session is required):
//   GET  /v1/coach/history                 last 50 messages, with their cards and what happened to them
//   POST /v1/coach/message {text, tz?}     one turn -> {reply, cards, left, resting?}
//   POST /v1/coach/starter {answers, tz?}  store the starter answers, then ask for starter rules
//   POST /v1/coach/proposals/:id/confirm {outcome}   save the STORED card (never the client's copy)
//   POST /v1/coach/proposals/:id/dismiss
//   GET  /v1/coach/starter-pack            the 5 safe rules for a trader with no active rules ([] otherwise)
//   POST /v1/coach/starter-pack {items: [{key, outcome}]}   save the chosen ones (rebuilt here, then confirmed like any card)
// Limits: 30 messages per user per day ("today" in their time zone if sent, else UTC).
// Coach trouble of any kind answers 200 with COACH_RESTING: never an error page, never a block.
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { COACH_RESTING, coveringRule, FIRST_RULES_QUESTION, TRACK_RECORD_IDEAS, STARTER_LIMITS, STARTER_QUESTIONS, type CoachBlock, type CoachCard, type CoachMessage, type CoachTurn, type Findings, type Outcome, type RecordTrade, type ReplayChart, type Rule } from "@tilt/core";
import type { AuthVars } from "../auth";
import type { Db } from "../db/client";
import { coachGuardLog, coachMessages, coachProposals, missingFactRequests, recordFindings, ruleChanges, rules, userDeclarations, verdicts } from "../db/schema";
import type { WeatherJob } from "../jobs/marketWeather";
import { weatherInput } from "../jobs/marketWeather";
import { startOfDay } from "../services/today";
import { runTurn, type TurnResult } from "../coach/coach";
import { withBacktests } from "../coach/backtest";
import { blocksForModel, finishBlocks, storableBlocks, suggestionCards } from "../coach/blocks";
import { ACTIVITY_DAYS, ACTIVITY_MAX, buildContext, type ActivityInput, type ReplayableGroup, type WeatherSummary } from "../coach/context";
import type { PriceHours } from "../services/priceHours";
import { chartFor } from "../services/replay";
import type { CoachModel } from "../coach/model";
import { changeRule, createRule, deleteRule, tightenStrength } from "./rules";
import { STARTER_PACK, starterCard, starterCards } from "../coach/starter-pack";

import { COACH_DAILY_LIMIT, MAX_MESSAGE_CHARS, PROPOSAL_TTL_MS, coachLimits } from "../config";
export { COACH_DAILY_LIMIT, MAX_MESSAGE_CHARS };

export interface CoachDeps {
  model?: CoachModel;
  weather?: WeatherJob;
  /** Hourly prices for show_replay charts. Missing = the chart says "No price data for this period". */
  priceHours?: PriceHours;
}

/** The trader's trades the coach may show: each record test's example trades (severe-loss first), if still in the record. */
export function replayableFrom(findings: Findings | null | undefined, trades: readonly RecordTrade[] | null | undefined): ReplayableGroup[] {
  if (!findings?.tests || !trades) return [];
  const byId = new Map(trades.map((t) => [t.id, t]));
  return findings.tests.map((t) => ({
    test: t.id,
    trades: (t.example_episode_ids ?? []).flatMap((id) => {
      const x = byId.get(id);
      return x ? [{ episodeId: x.id, market: x.asset, side: x.side, opened: x.openAt, severeLoss: x.severeLoss }] : [];
    }),
  }));
}

/** Said when there is no trade history to base ideas on. */
export const NO_HISTORY_REPLY = `I have no trade history for you yet, so I can't suggest ideas from it. Ask me "${FIRST_RULES_QUESTION}" and I'll show you a few safe starter rules.`;

const MessageBody = z.object({ text: z.string().trim().min(1).max(MAX_MESSAGE_CHARS), tz: z.string().optional() });
const ConfirmBody = z.object({ outcome: z.enum(["remind", "pause", "block"]) });
const StarterPackBody = z.object({
  items: z
    .array(z.object({ key: z.string(), outcome: z.enum(["remind", "pause", "block"]) }))
    .min(1)
    .max(STARTER_PACK.length)
    .refine((xs) => new Set(xs.map((x) => x.key)).size === xs.length, "each rule once"),
});

/** The starter answers, checked against STARTER_QUESTIONS' own limits. */
const StarterBody = z.object({
  tz: z.string().optional(),
  answers: z
    .object({
      style: z.enum(["scalp", "day", "swing"]).optional(),
      max_risk_pct: z.number().min(STARTER_LIMITS.maxRiskPct.min).max(STARTER_LIMITS.maxRiskPct.max).optional(),
      pause_after_loss_min: z.number().int().min(STARTER_LIMITS.pauseAfterLossMin.min).max(STARTER_LIMITS.pauseAfterLossMin.max).optional(),
      hours: z.string().trim().max(STARTER_LIMITS.hoursChars).optional(),
    })
    .refine((a) => Object.values(a).some((v) => v !== undefined && v !== ""), "answer at least one question"),
});

/** A time zone Intl knows, else UTC. */
export function safeTz(tz: string | undefined): string {
  if (!tz) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

/** The latest market weather per asset, in the small shape the coach sees. */
export async function weatherSummary(weather: WeatherJob | undefined): Promise<Record<string, WeatherSummary> | null> {
  if (!weather) return null;
  try {
    const rows = await weather.latest();
    const out: Record<string, WeatherSummary> = {};
    for (const [sym, row] of Object.entries(rows)) {
      const w = weatherInput(row);
      out[sym] = { price: row.p, hourAt: row.t, volatility: w.volatility, trend: w.trend, mood: w.mood };
    }
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}

/** History line for the model: the coach's text plus what its cards and blocks showed, and what became of the cards. */
const forModel = (m: CoachMessage) =>
  m.role === "user"
    ? m.text
    : [m.text, ...m.cards.map((c) => `(Card: ${c.oldReadback ? `${c.oldReadback} -> ` : ""}${c.readbacks[c.selected]} [${c.status ?? "pending"}])`), ...blocksForModel(m.blocks)].join("\n");

export function coachRoutes(db: Db, deps: CoachDeps, now: () => number) {
  const app = new Hono<AuthVars>();
  const body = async (c: { req: { json(): Promise<unknown> } }) => c.req.json().catch(() => null);
  // Read here, not at import: index.ts loads .env after the imports run.
  const { dailyLimit, history: historySize } = coachLimits();

  async function usedToday(userId: string, tz: string) {
    const from = new Date(startOfDay(now(), tz));
    const [r] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(coachMessages)
      .where(and(eq(coachMessages.userId, userId), eq(coachMessages.role, "user"), eq(coachMessages.resting, 0), gte(coachMessages.createdAt, from)));
    return r?.n ?? 0;
  }

  /** The last `historySize` messages (default 50), oldest first, each with its cards (status filled in). */
  async function history(userId: string): Promise<CoachMessage[]> {
    const rows = (await db.select().from(coachMessages).where(eq(coachMessages.userId, userId)).orderBy(desc(coachMessages.createdAt)).limit(historySize)).reverse();
    const ids = rows.flatMap((r) => [...r.cardIds, ...suggestionCards(r.blocks).map((c) => c.id)]);
    const props = ids.length ? await db.select().from(coachProposals).where(and(eq(coachProposals.userId, userId), inArray(coachProposals.id, ids))) : [];
    const byId = new Map(props.map((p) => [p.id, p]));
    const exampleIds = rows.flatMap((r) => r.blocks.flatMap((b) => (b.type === "suggestions" ? b.items.flatMap((i) => (i.exampleId ? [i.exampleId] : [])) : [])));
    const charts = await replayCharts(userId, [...rows.flatMap((r) => (r.replayId ? [r.replayId] : [])), ...exampleIds]);
    const t = now();
    const statusOf = (id: string): CoachCard["status"] => {
      const p = byId.get(id);
      if (!p) return undefined;
      return p.status === "pending" && p.expiresAt.getTime() < t ? "expired" : p.status;
    };
    /** Stored blocks, with each suggestion card's status now and its example chart rebuilt. */
    const liveBlocks = (blocks: CoachBlock[]): CoachBlock[] =>
      blocks.map((b) =>
        b.type !== "suggestions"
          ? b
          : {
              ...b,
              items: b.items.map((i) => {
                const status = i.card ? statusOf(i.card.id) : undefined;
                const example = i.exampleId ? charts.get(i.exampleId) : undefined;
                return { ...i, ...(i.card && status ? { card: { ...i.card, status } } : {}), ...(example ? { example } : {}) };
              }),
            },
      );
    return rows.map((r) => ({
      role: r.role,
      text: r.text,
      at: r.createdAt.getTime(),
      ...(r.replayId && charts.has(r.replayId) ? { replay: charts.get(r.replayId)! } : {}),
      ...(r.blocks.length ? { blocks: liveBlocks(r.blocks) } : {}),
      cards: r.cardIds.flatMap((id) => {
        const p = byId.get(id);
        if (!p) return [];
        const status = p.status === "pending" && p.expiresAt.getTime() < t ? "expired" : p.status;
        return [{ ...p.card, status } satisfies CoachCard];
      }),
    }));
  }

  /** Charts for the trades the coach showed, rebuilt from the latest record (a trade no longer in it is left out). */
  async function replayCharts(userId: string, ids: string[]): Promise<Map<string, ReplayChart>> {
    const out = new Map<string, ReplayChart>();
    if (!ids.length) return out;
    const [rec] = await db.select({ trades: recordFindings.trades }).from(recordFindings).where(eq(recordFindings.userId, userId)).orderBy(desc(recordFindings.computedAt)).limit(1);
    for (const id of new Set(ids)) {
      const trade = rec?.trades?.find((x) => x.id === id);
      if (trade) out.set(id, await chartFor(trade, deps.priceHours));
    }
    return out;
  }

  /** One turn for this user: limit, context, model, then save everything it produced. */
  async function turn(userId: string, text: string, tz: string): Promise<CoachTurn> {
    const used = await usedToday(userId, tz);
    if (used >= dailyLimit)
      return { reply: `That's today's ${dailyLimit} coach messages. ${COACH_RESTING}`, cards: [], left: 0, resting: true };

    const since = new Date(now() - ACTIVITY_DAYS * 86_400_000);
    const [past, active, latest, decl, weather, flagged, changes] = await Promise.all([
      history(userId),
      db.select().from(rules).where(and(eq(rules.userId, userId), eq(rules.status, "active"))).orderBy(asc(rules.createdAt)), // oldest first, as My rules numbers them
      db
        .select({ json: recordFindings.json, inputs: recordFindings.inputs, computedAt: recordFindings.computedAt, trades: recordFindings.trades })
        .from(recordFindings)
        .where(eq(recordFindings.userId, userId))
        .orderBy(desc(recordFindings.computedAt))
        .limit(1),
      db.select().from(userDeclarations).where(eq(userDeclarations.userId, userId)),
      weatherSummary(deps.weather),
      // Every check that wasn't a plain pass (remind, pause, block), newest first.
      db
        .select()
        .from(verdicts)
        .where(and(eq(verdicts.userId, userId), gte(verdicts.decidedAt, since), ne(verdicts.verdict, "pass"), ne(verdicts.verdict, "unreadable")))
        .orderBy(desc(verdicts.decidedAt))
        .limit(ACTIVITY_MAX * 4),
      db.select().from(ruleChanges).where(and(eq(ruleChanges.userId, userId), gte(ruleChanges.createdAt, since))).orderBy(desc(ruleChanges.createdAt)).limit(ACTIVITY_MAX),
    ]);
    const rec = latest[0];
    const activity: ActivityInput = {
      now: now(),
      verdicts: flagged.map((v) => ({ decidedAt: v.decidedAt.getTime(), verdict: v.verdict, choice: v.choice, reason: v.reason, fired: v.fired, actions: v.actions })),
      ruleChanges: changes.map((c) => ({ at: c.createdAt.getTime(), kind: c.kind, ruleId: c.ruleId, oldRule: c.oldRule, newRule: c.newRule, reason: c.reason })),
      lastLosingCloseAt: rec?.inputs.lastLosingCloseAt ?? null,
      recordComputedAt: rec ? rec.computedAt.getTime() : null,
    };
    const activeRules: Rule[] = active.map((r) => r.rule);
    const findings = (rec?.json as Findings | undefined) ?? null;
    const replayable = replayableFrom(findings, rec?.trades);
    const context = buildContext({
      now: activity.now,
      findings,
      rules: activeRules,
      weather,
      declarations: Object.fromEntries(decl.map((d) => [d.key, d.value])),
      activity,
      replayable,
    });

    // "Suggest ideas based on my track record" with no trades to read: say so plainly (no AI call, no invented ideas)
    // and point to the starter rules.
    if (text === TRACK_RECORD_IDEAS && !(findings?.record.closedWithOutcome)) {
      const at = now();
      await db.insert(coachMessages).values({ userId, role: "user", text, resting: 0, createdAt: new Date(at) });
      await db.insert(coachMessages).values({ userId, role: "coach", text: NO_HISTORY_REPLY, resting: 0, createdAt: new Date(at + 1) });
      return { reply: NO_HISTORY_REPLY, cards: [], left: dailyLimit - used - 1 };
    }

    const result: TurnResult = await runTurn({
      model: deps.model,
      route: "user",
      context,
      // Resting replies were never the model's words: leave them out of what it reads back.
      history: past.filter((m) => !(m.role === "coach" && m.text === COACH_RESTING)).map((m) => ({ role: m.role === "user" ? "user" : "assistant", text: forModel(m) })),
      userText: text,
      activeRules,
      newId: randomUUID,
      // show_replay may only name this trader's own trades.
      replayable: new Set((rec?.trades ?? []).map((x) => x.id)),
      sources: { findings, activity, replayable },
    });

    const at = now();
    await db.insert(coachMessages).values({ userId, role: "user", text, resting: result.resting ? 1 : 0, createdAt: new Date(at) });
    if (result.resting) {
      await db.insert(coachMessages).values({ userId, role: "coach", text: COACH_RESTING, resting: 1, createdAt: new Date(at + 1) });
      return { reply: COACH_RESTING, cards: [], left: dailyLimit - used, resting: true };
    }
    // The backtest line is code's, added after the AI is done and stored with the card.
    const cards = withBacktests(result.cards, rec?.trades);
    // Suggestion cards: backtested the same way, example charts built from stored data.
    const chartOf = async (id: string) => {
      const x = rec?.trades?.find((tr) => tr.id === id);
      return x ? chartFor(x, deps.priceHours) : undefined;
    };
    const blocks = await finishBlocks(result.blocks, (cs) => withBacktests(cs, rec?.trades), chartOf);
    // Every card the trader can confirm is stored, so confirm works on the STORED copy (never the client's).
    const confirmable = [...cards, ...suggestionCards(blocks)];
    if (confirmable.length)
      await db.insert(coachProposals).values(confirmable.map((card) => ({ id: card.id, userId, card, expiresAt: new Date(at + PROPOSAL_TTL_MS) })));
    // The chart is code's: stored events + stored hourly prices. The AI only named the trade.
    const trade = result.replayId ? rec?.trades?.find((x) => x.id === result.replayId) : undefined;
    const replay = trade ? await chartFor(trade, deps.priceHours) : undefined;
    await db.insert(coachMessages).values({ userId, role: "coach", text: result.reply, cardIds: cards.map((c) => c.id), replayId: trade?.id ?? null, blocks: storableBlocks(blocks), createdAt: new Date(at + 1) });
    if (result.cantTrack.length) await db.insert(missingFactRequests).values(result.cantTrack.map((m) => ({ userId, wish: m.wish, closestFact: m.closestFact })));
    if (result.guard.removed.length) await db.insert(coachGuardLog).values(result.guard.removed.map((r) => ({ userId, numbers: r.numbers, removed: r.sentence })));
    return { reply: result.reply, cards, ...(replay ? { replay } : {}), ...(blocks.length ? { blocks } : {}), left: dailyLimit - used - 1 };
  }

  app.get("/history", async (c) => c.json({ messages: await history(c.get("userId")), starter: STARTER_QUESTIONS }));

  app.post("/message", async (c) => {
    const parsed = MessageBody.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: `text: 1 to ${MAX_MESSAGE_CHARS} characters` }, 400);
    return c.json(await turn(c.get("userId"), parsed.data.text, safeTz(parsed.data.tz)));
  });

  app.post("/starter", async (c) => {
    const parsed = StarterBody.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "invalid answers" }, 400);
    const userId = c.get("userId");
    const entries = Object.entries(parsed.data.answers).filter(([, v]) => v !== undefined && v !== "");
    for (const [key, v] of entries)
      await db
        .insert(userDeclarations)
        .values({ userId, key, value: String(v) })
        .onConflictDoUpdate({ target: [userDeclarations.userId, userDeclarations.key], set: { value: String(v), updatedAt: new Date(now()) } });
    return c.json(await turn(userId, "I just answered the starter plan. Suggest my starter rules from my answers.", safeTz(parsed.data.tz)));
  });

  type Confirmed = { ok: true; rule: { id: string; readback: string } } | { ok: false; status: 400 | 404 | 409 | 410; error: string };

  /**
   * Save a STORED card with the trader's chosen outcome. The one path every rule from the coach takes
   * (a chat card, a suggestion, the starter pack): the card must be pending, unexpired, the outcome
   * one it allows, and the rule passes the rules API's own checks.
   */
  /** The trader's latest chat message: the reason logged when a coach card deletes a rule. */
  async function lastUserWords(userId: string): Promise<string> {
    const [m] = await db
      .select({ text: coachMessages.text })
      .from(coachMessages)
      .where(and(eq(coachMessages.userId, userId), eq(coachMessages.role, "user")))
      .orderBy(desc(coachMessages.createdAt))
      .limit(1);
    return m?.text ?? "asked the coach";
  }

  async function confirmStored(userId: string, id: string, outcome: Outcome): Promise<Confirmed> {
    const [p] = await db.select().from(coachProposals).where(and(eq(coachProposals.id, id), eq(coachProposals.userId, userId))).limit(1);
    if (!p) return { ok: false, status: 404, error: "no such card" };
    if (p.status !== "pending") return { ok: false, status: 409, error: `this card was already ${p.status}` };
    if (p.expiresAt.getTime() < now()) return { ok: false, status: 410, error: "this card expired: ask the coach again" };
    if (!p.card.options.includes(outcome)) return { ok: false, status: 400, error: `this card allows: ${p.card.options.join(", ")}` };

    // Claim the card first, so a double tap can't save twice.
    const claimed = await db
      .update(coachProposals)
      .set({ status: "confirmed", decidedAt: new Date(now()) })
      .where(and(eq(coachProposals.id, id), eq(coachProposals.status, "pending")))
      .returning({ id: coachProposals.id });
    if (!claimed.length) return { ok: false, status: 409, error: "this card was already decided" };

    const draft = { ...p.card.rule, then: outcome };
    let saved: { id: string; readback: string } | undefined;
    let error: { status: 400 | 404 | 409; error: string } | undefined;
    try {
      if (p.card.kind === "new") saved = await createRule(db, now, userId, draft);
      else if (p.card.kind === "strength") {
        // Server guard: stronger than the rule is NOW, or 409. The client and the card are not trusted.
        const r = await tightenStrength(db, now, userId, p.card.replacesRuleId!, outcome);
        if (r.status === 200) saved = r.rule;
        else error = { status: r.status, error: r.error };
      } else if (p.card.kind === "delete") {
        // Logged with the trader's own words from the chat (deleting is the strongest loosening).
        const words = await lastUserWords(userId);
        const r = await deleteRule(db, userId, p.card.replacesRuleId!, `Deleted through the coach: "${words}"`.slice(0, 500));
        if (r.status === 200) saved = { id: r.deleted.id, readback: r.deleted.readback };
        else error = { status: r.status, error: r.error };
      } else {
        // changeRule re-proves "tighter" against the rule as it is NOW.
        const r = await changeRule(db, now, userId, p.card.replacesRuleId!, draft, "tighten");
        if (r.status === 200) saved = r.rule;
        else error = { status: r.status, error: r.error };
      }
    } catch {
      error = { status: 400, error: "the rule didn't pass validation" };
    }
    if (!saved) {
      await db.update(coachProposals).set({ status: "pending", decidedAt: null }).where(eq(coachProposals.id, id));
      return { ok: false, status: error?.status ?? 400, error: error?.error ?? "not saved" };
    }
    await db.update(coachProposals).set({ savedRuleId: saved.id }).where(eq(coachProposals.id, id));
    return { ok: true, rule: saved };
  }

  app.post("/proposals/:id/confirm", async (c) => {
    const parsed = ConfirmBody.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: "outcome must be remind, pause or block" }, 400);
    const id = c.req.param("id");
    if (!z.uuid().safeParse(id).success) return c.json({ error: "no such card" }, 404);
    const r = await confirmStored(c.get("userId"), id, parsed.data.outcome);
    return r.ok ? c.json({ rule: r.rule }) : c.json({ error: r.error }, r.status);
  });

  /** Starter entries the trader doesn't already have: one an active rule covers (same or stronger) is left out. */
  async function freshStarterEntries(userId: string) {
    const active = await db.select({ id: rules.id, rule: rules.rule }).from(rules).where(and(eq(rules.userId, userId), eq(rules.status, "active")));
    return STARTER_PACK.filter((e) => !coveringRule({ when: e.rule.when, if: e.rule.if, then: starterCard(e).selected }, active.map((r) => r.rule)));
  }

  // "What should my first rules be?": the starter rules not already covered, for anyone (empty = they have them all).
  app.get("/starter-pack", async (c) => c.json({ cards: (await freshStarterEntries(c.get("userId"))).map(starterCard) }));

  app.post("/starter-pack", async (c) => {
    const parsed = StarterPackBody.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "invalid choice" }, 400);
    const userId = c.get("userId");
    const fresh = new Set((await freshStarterEntries(userId)).map((e) => e.key));
    if (parsed.data.items.some((it) => !fresh.has(it.key) && STARTER_PACK.some((e) => e.key === it.key)))
      return c.json({ error: "you already have a rule that covers one of these" }, 409);
    // Rebuilt from the server's own list: the client only says WHICH entries and HOW strong.
    const chosen = [];
    for (const it of parsed.data.items) {
      const entry = STARTER_PACK.find((e) => e.key === it.key);
      if (!entry) return c.json({ error: `no starter rule "${it.key}"` }, 400);
      const card = starterCard(entry);
      if (!card.options.includes(it.outcome)) return c.json({ error: `${it.key} allows: ${card.options.join(", ")}` }, 400);
      chosen.push({ card, outcome: it.outcome });
    }
    const at = now();
    const saved: { key: string; rule: { id: string; readback: string } }[] = [];
    const failed: { key: string; error: string }[] = [];
    for (const { card, outcome } of chosen) {
      const id = randomUUID();
      await db.insert(coachProposals).values({ id, userId, card: { ...card, id }, expiresAt: new Date(at + PROPOSAL_TTL_MS) });
      const r = await confirmStored(userId, id, outcome);
      if (r.ok) saved.push({ key: card.id.replace(/^starter-/, ""), rule: r.rule });
      else failed.push({ key: card.id.replace(/^starter-/, ""), error: r.error });
    }
    return c.json({ saved, failed });
  });

  app.post("/proposals/:id/dismiss", async (c) => {
    const id = c.req.param("id");
    if (!z.uuid().safeParse(id).success) return c.json({ error: "no such card" }, 404);
    const r = await db
      .update(coachProposals)
      .set({ status: "dismissed", decidedAt: new Date(now()) })
      .where(and(eq(coachProposals.id, id), eq(coachProposals.userId, c.get("userId")), eq(coachProposals.status, "pending")))
      .returning({ id: coachProposals.id });
    return r.length ? c.json({ ok: true }) : c.json({ error: "no pending card with that id" }, 404);
  });

  return app;
}
