// seed:wallet: demo rules for an existing user only, logged like a normal create, and idempotent.
import { describe, expect, it } from "vitest";
import { DEMO_RULES } from "@tilt/core";
import { seedDemoRules } from "../src/dev/seedDemoRules";
import { post, signIn, testApp, testWallet } from "./helpers";

describe("seedDemoRules", () => {
  it("locks the 3 demo rules for a signed-in wallet; they show up in /v1/rules", async () => {
    const { app, db, clock } = await testApp();
    const w = testWallet();
    const token = await signIn(app, w);
    const r = await seedDemoRules(db, w.address, clock.t);
    expect(r.added).toHaveLength(DEMO_RULES.length);
    expect(r.skipped).toHaveLength(0);
    const list = (await (await app.request("/v1/rules", { headers: { authorization: `Bearer ${token}` } })).json()) as { rules: unknown[] };
    expect(list.rules).toHaveLength(3);
    expect(await db.query.ruleChanges.findMany()).toHaveLength(3); // each logged as "create"
  });

  it("running it again skips every rule: nothing doubles", async () => {
    const { app, db } = await testApp();
    const w = testWallet();
    await signIn(app, w);
    await seedDemoRules(db, w.address);
    const again = await seedDemoRules(db, w.address);
    expect(again.added).toHaveLength(0);
    expect(again.skipped).toHaveLength(3);
    expect(await db.query.rules.findMany()).toHaveLength(3);
  });

  it("a rule the trader locked themselves with the same WHEN/IF/THEN counts as existing", async () => {
    const { app, db } = await testApp();
    const w = testWallet();
    const token = await signIn(app, w);
    const { id: _i, createdAt: _c, updatedAt: _u, ...first } = DEMO_RULES[0]!;
    expect((await post(app, "/v1/rules", first, token)).status).toBe(201);
    const r = await seedDemoRules(db, w.address);
    expect(r.added).toHaveLength(2);
    expect(r.skipped).toHaveLength(1);
  });

  it("a wallet that never signed in is refused, and no user is created", async () => {
    const { db } = await testApp();
    await expect(seedDemoRules(db, testWallet().address)).rejects.toThrow(/sign in once/);
    expect(await db.query.users.findMany()).toHaveLength(0);
  });
});
