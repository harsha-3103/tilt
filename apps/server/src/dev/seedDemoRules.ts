// Dev only: lock the 3 demo rules for a wallet that has already signed in, straight in the
// database (no session token needed). Used by `pnpm --filter @tilt/server seed:wallet <address>`.
//
// Same writes as POST /v1/rules: every rule through RuleSchema, a fresh id, a "create" row in
// rule_changes. A demo rule the trader already has (same WHEN / IF / THEN, per compareRules) is
// skipped, so running it twice changes nothing.
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { compareRules, DEMO_RULES, readback, RuleSchema, type Rule } from "@tilt/core";
import type { Db } from "../db/client";
import { ruleChanges, rules, users } from "../db/schema";

export interface SeedResult {
  added: string[];
  skipped: string[];
}

export async function seedDemoRules(db: Db, wallet: string, now = Date.now()): Promise<SeedResult> {
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.wallet, wallet)).limit(1);
  // Never create the user here: the wallet must have proven itself by signing in once.
  if (!user) throw new Error(`no user with wallet ${wallet}: sign in once on /connect first`);

  const active = await db
    .select({ rule: rules.rule })
    .from(rules)
    .where(and(eq(rules.userId, user.id), eq(rules.status, "active")));

  const result: SeedResult = { added: [], skipped: [] };
  for (const demo of DEMO_RULES) {
    const sentence = readback(demo);
    if (active.some((r) => compareRules(r.rule as Rule, demo) === "same")) {
      result.skipped.push(sentence);
      continue;
    }
    const at = new Date(now).toISOString();
    const rule: Rule = RuleSchema.parse({ ...demo, id: randomUUID(), createdAt: at, updatedAt: at });
    await db.insert(rules).values({ id: rule.id, userId: user.id, rule });
    await db.insert(ruleChanges).values({ ruleId: rule.id, userId: user.id, kind: "create", newRule: rule });
    result.added.push(sentence);
  }
  return result;
}
