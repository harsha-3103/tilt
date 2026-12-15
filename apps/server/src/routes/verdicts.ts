// POST /v1/verdicts: what the doorway decided, and what the trader did next.
// This is the raw record the coach and Loss Autopsy read later.
import { Hono } from "hono";
import { z } from "zod";
import { OUTCOMES, VERDICT_LIMITS } from "@tilt/core";
import type { AuthVars } from "../auth";
import type { Db } from "../db/client";
import { verdicts } from "../db/schema";

const VerdictBody = z
  .object({
    verdict: z.enum(["pass", ...OUTCOMES, "unreadable"]),
    /** The Actions the doorway judged (raw instructions may be left out). */
    actions: z.array(z.record(z.string(), z.unknown())).max(VERDICT_LIMITS.actions),
    fired: z
      .array(z.object({ ruleId: z.string(), then: z.enum(OUTCOMES), reason: z.string(), traderWords: z.string() }))
      .max(VERDICT_LIMITS.fired),
    /** Rules that applied but were skipped for missing data (the doorway told the trader). Older extensions leave it out. */
    skipped: z.array(z.object({ ruleId: z.string().max(200), reason: z.string().max(300) })).max(VERDICT_LIMITS.fired).optional(),
    /** released = went to the wallet; cancelled = trader closed the card; proceeded = Proceed with a reason. */
    choice: z.enum(["released", "cancelled", "proceeded"]),
    reason: z.string().trim().max(VERDICT_LIMITS.reasonChars).optional(),
    txSignature: z.string().max(VERDICT_LIMITS.txSignatureChars).optional(),
    decidedAt: z.iso.datetime(),
  })
  .refine((v) => v.choice !== "proceeded" || (v.reason?.length ?? 0) > 0, {
    message: "proceeded needs the trader's reason",
    path: ["reason"],
  });

export function verdictRoutes(db: Db) {
  const app = new Hono<AuthVars>();
  app.post("/", async (c) => {
    const parsed = VerdictBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const i = parsed.error.issues[0];
      return c.json({ error: i ? `${i.path.join(".") || "body"}: ${i.message}` : "invalid body" }, 400);
    }
    const v = parsed.data;
    const [row] = await db
      .insert(verdicts)
      .values({
        userId: c.get("userId"),
        verdict: v.verdict,
        actions: v.actions,
        fired: v.fired,
        skipped: v.skipped?.length ? v.skipped : null,
        choice: v.choice,
        reason: v.reason,
        txSignature: v.txSignature,
        decidedAt: new Date(v.decidedAt),
      })
      .returning({ id: verdicts.id });
    return c.json({ id: row!.id }, 201);
  });
  return app;
}
