// The trader's rulebook.
//   GET  /v1/rules               list (with the plain-English readback)
//   POST /v1/rules               lock a new rule
//   POST /v1/rules/:id/tighten   instant, but only if the change is PROVEN tighter (compareRules)
//   POST /v1/rules/:id/loosen    instant, needs a reason (10+ chars), logged
//   POST /v1/rules/:id/disable   instant, needs a reason (10+ chars), logged; reversible
//   POST /v1/rules/:id/enable    turn a disabled rule back on (stricter, so no reason), logged
//   DELETE /v1/rules/:id {reason} gone for good, needs a reason (10+ chars); the log keeps the old rule
// Every rule goes through RuleSchema before it touches the database.
import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { compareRules, OUTCOMES, readback, RuleSchema, type Outcome, type Rule, type RuleDraft } from "@tilt/core";
import type { AuthVars } from "../auth";
import type { Db } from "../db/client";
import { ruleChanges, rules } from "../db/schema";

/** Characters of reason needed to loosen or disable a rule. */
export const LOOSEN_REASON_CHARS = 10;

/** What a client sends: a rule without the server-owned id and timestamps. */
const RuleInput = RuleSchema.omit({ id: true, createdAt: true, updatedAt: true });
const ChangeBody = z.object({ rule: RuleInput });
const ReasonText = z
  .string()
  .trim()
  .min(LOOSEN_REASON_CHARS, `a reason of at least ${LOOSEN_REASON_CHARS} characters is required to loosen or disable a rule`);
const LoosenBody = z.object({ rule: RuleInput, reason: ReasonText });
const DisableBody = z.object({ reason: ReasonText });

/** Zod's first message, for a short error the UI can show. */
const firstIssue = (e: z.ZodError) => {
  const i = e.issues[0];
  return i ? `${i.path.join(".") || "body"}: ${i.message}` : "invalid body";
};

const view = (r: typeof rules.$inferSelect) => ({ ...r.rule, status: r.status, readback: readback(r.rule) });

/** The user's ACTIVE rule, or undefined. Other users' rules look exactly like missing ones. */
export async function findActiveRule(db: Db, userId: string, id: string) {
  const [r] = await db.select().from(rules).where(and(eq(rules.id, id), eq(rules.userId, userId))).limit(1);
  return r && r.status === "active" ? r : undefined;
}

/** Lock a new rule. Shared by POST /v1/rules and the coach's Confirm, so both save exactly the same way. */
export async function createRule(db: Db, now: () => number, userId: string, input: RuleDraft) {
  const at = new Date(now()).toISOString();
  const rule: Rule = RuleSchema.parse({ ...input, id: randomUUID(), createdAt: at, updatedAt: at });
  const [row] = await db.insert(rules).values({ id: rule.id, userId, rule }).returning();
  await db.insert(ruleChanges).values({ ruleId: rule.id, userId, kind: "create", newRule: rule });
  return view(row!);
}

/** Shared by tighten and loosen (and the coach's Confirm, tighten only): validate, compare, save, log. */
export async function changeRule(db: Db, now: () => number, userId: string, id: string, input: RuleDraft, kind: "tighten" | "loosen", reason?: string) {
  const current = await findActiveRule(db, userId, id);
  if (!current) return { status: 404 as const, error: "no active rule with that id" };
  const next: Rule = RuleSchema.parse({
    ...input,
    id,
    createdAt: current.rule.createdAt,
    updatedAt: new Date(now()).toISOString(),
  });
  const direction = compareRules(current.rule, next);
  if (direction === "same") return { status: 400 as const, error: "nothing changed" };
  if (kind === "tighten" && direction !== "tighter")
    return {
      status: 409 as const,
      error: `this change isn't clearly tighter (${direction}): use loosen, with a reason`,
    };
  const [row] = await db
    .update(rules)
    .set({ rule: next, updatedAt: new Date(now()) })
    .where(eq(rules.id, id))
    .returning();
  await db.insert(ruleChanges).values({ ruleId: id, userId, kind, oldRule: current.rule, newRule: next, reason });
  return { status: 200 as const, rule: view(row!), direction };
}

/**
 * Delete a rule for good (active or disabled). The change log keeps the old rule and the reason
 * (rule_changes has no foreign key, so the history outlives the rule). Shared with the coach's Confirm.
 */
export async function deleteRule(db: Db, userId: string, id: string, reason: string) {
  const [current] = await db.select().from(rules).where(and(eq(rules.id, id), eq(rules.userId, userId))).limit(1);
  if (!current) return { status: 404 as const, error: "no rule with that id" };
  await db.insert(ruleChanges).values({ ruleId: id, userId, kind: "delete", oldRule: current.rule, reason });
  await db.delete(rules).where(and(eq(rules.id, id), eq(rules.userId, userId)));
  return { status: 200 as const, deleted: view(current) };
}

/**
 * The coach's "make it stricter in place": ONLY a stronger level is accepted, judged against the rule as it is
 * in the database right now (never the client's or the card's idea of it). Logged as a tighten with the old and new level.
 */
export async function tightenStrength(db: Db, now: () => number, userId: string, id: string, to: Outcome) {
  const current = await findActiveRule(db, userId, id);
  if (!current) return { status: 404 as const, error: "no active rule with that id" };
  const from = current.rule.then;
  if (OUTCOMES.indexOf(to) <= OUTCOMES.indexOf(from))
    return { status: 409 as const, error: `the coach can only make a rule stronger: it is already ${from}` };
  const next: Rule = RuleSchema.parse({ ...current.rule, then: to, updatedAt: new Date(now()).toISOString() });
  const [row] = await db.update(rules).set({ rule: next, updatedAt: new Date(now()) }).where(eq(rules.id, id)).returning();
  await db.insert(ruleChanges).values({ ruleId: id, userId, kind: "tighten", oldRule: current.rule, newRule: next, reason: `Tightened by coach: ${from} → ${to}` });
  return { status: 200 as const, rule: view(row!) };
}

export function ruleRoutes(db: Db, now: () => number) {
  const app = new Hono<AuthVars>();
  const body = async (c: { req: { json(): Promise<unknown> } }) => c.req.json().catch(() => null);

  const activeRule = (userId: string, id: string) => findActiveRule(db, userId, id);

  app.get("/", async (c) => {
    const rows = await db.select().from(rules).where(eq(rules.userId, c.get("userId"))).orderBy(asc(rules.createdAt));
    return c.json({ rules: rows.map(view) });
  });

  app.post("/", async (c) => {
    const parsed = RuleInput.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: firstIssue(parsed.error) }, 400);
    return c.json({ rule: await createRule(db, now, c.get("userId"), parsed.data) }, 201);
  });

  const change = (userId: string, id: string, input: z.infer<typeof RuleInput>, kind: "tighten" | "loosen", reason?: string) =>
    changeRule(db, now, userId, id, input, kind, reason);

  app.post("/:id/tighten", async (c) => {
    const parsed = ChangeBody.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: firstIssue(parsed.error) }, 400);
    const r = await change(c.get("userId"), c.req.param("id"), parsed.data.rule, "tighten");
    return "error" in r ? c.json({ error: r.error }, r.status) : c.json({ rule: r.rule });
  });

  app.post("/:id/loosen", async (c) => {
    const parsed = LoosenBody.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: firstIssue(parsed.error) }, 400);
    const r = await change(c.get("userId"), c.req.param("id"), parsed.data.rule, "loosen", parsed.data.reason);
    return "error" in r ? c.json({ error: r.error }, r.status) : c.json({ rule: r.rule, direction: r.direction });
  });

  app.post("/:id/disable", async (c) => {
    const parsed = DisableBody.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: firstIssue(parsed.error) }, 400);
    const userId = c.get("userId");
    const id = c.req.param("id");
    const current = await activeRule(userId, id);
    if (!current) return c.json({ error: "no active rule with that id" }, 404);
    const [row] = await db
      .update(rules)
      .set({ status: "disabled", updatedAt: new Date(now()) })
      .where(eq(rules.id, id))
      .returning();
    await db
      .insert(ruleChanges)
      .values({ ruleId: id, userId, kind: "disable", oldRule: current.rule, reason: parsed.data.reason });
    return c.json({ rule: view(row!) });
  });

  app.post("/:id/enable", async (c) => {
    const userId = c.get("userId");
    const id = c.req.param("id");
    const [current] = await db.select().from(rules).where(and(eq(rules.id, id), eq(rules.userId, userId))).limit(1);
    if (!current || current.status !== "disabled") return c.json({ error: "no disabled rule with that id" }, 404);
    const [row] = await db.update(rules).set({ status: "active", updatedAt: new Date(now()) }).where(eq(rules.id, id)).returning();
    await db.insert(ruleChanges).values({ ruleId: id, userId, kind: "enable", newRule: current.rule });
    return c.json({ rule: view(row!) });
  });

  // Deletes ONLY rules saved from the starter pack (tagged `starter`), each logged like any delete.
  app.delete("/starter", async (c) => {
    const userId = c.get("userId");
    const rows = await db.select().from(rules).where(eq(rules.userId, userId));
    const removed = [];
    for (const row of rows.filter((r) => r.rule.starter === true)) {
      const r = await deleteRule(db, userId, row.id, "Removed all starter rules");
      if ("deleted" in r) removed.push(r.deleted);
    }
    return c.json({ removed: removed.length });
  });

  app.delete("/:id", async (c) => {
    const parsed = DisableBody.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: firstIssue(parsed.error).replace("loosen or disable", "delete") }, 400);
    const r = await deleteRule(db, c.get("userId"), c.req.param("id"), parsed.data.reason);
    return "error" in r ? c.json({ error: r.error }, r.status) : c.json({ deleted: r.deleted });
  });

  return app;
}
