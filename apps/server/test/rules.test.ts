// Rules API: validation, tighten must be really tighter, loosen/disable need a reason, all logged.
import { describe, expect, it } from "vitest";
import { maxLeverage, post, signIn, testApp } from "./helpers";

type RuleView = { id: string; status: string; readback: string; if: { value: number }[]; then: string };

async function setup() {
  const t = await testApp();
  const token = await signIn(t.app);
  const res = await post(t.app, "/v1/rules", maxLeverage(), token);
  const { rule } = (await res.json()) as { rule: RuleView };
  return { ...t, token, rule, created: res.status };
}

describe("POST /v1/rules", () => {
  it("locks a valid rule: server sets id and timestamps, returns the readback", async () => {
    const { rule, created } = await setup();
    expect(created).toBe(201);
    expect(rule.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rule.status).toBe("active");
    expect(rule.readback).toContain("5x");
  });

  it("refuses rules that don't fit the schema", async () => {
    const { app, token } = await setup();
    const bad = [
      { ...maxLeverage(), if: [{ fact: "leverage", op: ">", value: "high" }] }, // not a number
      { ...maxLeverage(), if: [{ fact: "vibes", op: ">", value: 1 }] }, // unknown fact
      { ...maxLeverage(), then: "explode" }, // unknown outcome
      { ...maxLeverage(), when: [] }, // watches nothing
      { ...maxLeverage(), if: [{ fact: "has_stop", op: ">", value: true }] }, // > on a yes/no fact
    ];
    for (const rule of bad) expect((await post(app, "/v1/rules", rule, token)).status).toBe(400);
  });

  it("each trader sees only their own rules", async () => {
    const { app, token } = await setup();
    const other = await signIn(app);
    const mine = (await (await app.request("/v1/rules", { headers: { authorization: `Bearer ${token}` } })).json()) as { rules: unknown[] };
    const theirs = (await (await app.request("/v1/rules", { headers: { authorization: `Bearer ${other}` } })).json()) as { rules: unknown[] };
    expect(mine.rules).toHaveLength(1);
    expect(theirs.rules).toHaveLength(0);
  });
});

describe("tighten", () => {
  it("5x -> 4x is tighter: saved instantly, logged without a reason", async () => {
    const { app, db, token, rule } = await setup();
    const res = await post(app, `/v1/rules/${rule.id}/tighten`, { rule: maxLeverage(4) }, token);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { rule: RuleView }).rule.if[0]!.value).toBe(4);
    const changes = await db.query.ruleChanges.findMany();
    expect(changes.map((c) => c.kind)).toEqual(["create", "tighten"]);
  });

  it("a loosening sent to /tighten is refused (no back door around the reason)", async () => {
    const { app, token, rule } = await setup();
    expect((await post(app, `/v1/rules/${rule.id}/tighten`, { rule: maxLeverage(8) }, token)).status).toBe(409);
    expect((await post(app, `/v1/rules/${rule.id}/tighten`, { rule: maxLeverage(5, "remind") }, token)).status).toBe(409);
  });

  it("someone else's rule looks like it doesn't exist", async () => {
    const { app, rule } = await setup();
    const other = await signIn(app);
    expect((await post(app, `/v1/rules/${rule.id}/tighten`, { rule: maxLeverage(4) }, other)).status).toBe(404);
  });
});

describe("loosen and disable need a reason", () => {
  it("loosen without a reason, or with a short one, is refused and nothing changes", async () => {
    const { app, db, token, rule } = await setup();
    expect((await post(app, `/v1/rules/${rule.id}/loosen`, { rule: maxLeverage(8) }, token)).status).toBe(400);
    expect((await post(app, `/v1/rules/${rule.id}/loosen`, { rule: maxLeverage(8), reason: "   because   " }, token)).status).toBe(400);
    const [row] = await db.query.rules.findMany();
    expect(row!.rule.if[0]!.value).toBe(5);
  });

  it("loosen with a reason: saved, and rule_changes keeps old, new, reason and time", async () => {
    const { app, db, token, rule } = await setup();
    const reason = "Testing a bigger size on a quiet market today.";
    const res = await post(app, `/v1/rules/${rule.id}/loosen`, { rule: maxLeverage(8), reason }, token);
    expect(res.status).toBe(200);
    const change = (await db.query.ruleChanges.findMany()).find((c) => c.kind === "loosen")!;
    expect(change.oldRule!.if[0]!.value).toBe(5);
    expect(change.newRule!.if[0]!.value).toBe(8);
    expect(change.reason).toBe(reason);
    expect(change.createdAt).toBeInstanceOf(Date);
  });

  it("disable without a reason is refused; with one it's disabled and logged", async () => {
    const { app, db, token, rule } = await setup();
    expect((await post(app, `/v1/rules/${rule.id}/disable`, {}, token)).status).toBe(400);
    const res = await post(app, `/v1/rules/${rule.id}/disable`, { reason: "I keep hitting it on purpose." }, token);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { rule: RuleView }).rule.status).toBe("disabled");
    const change = (await db.query.ruleChanges.findMany()).find((c) => c.kind === "disable")!;
    expect(change.oldRule).not.toBeNull();
    // A disabled rule can't be edited any more.
    expect((await post(app, `/v1/rules/${rule.id}/tighten`, { rule: maxLeverage(4) }, token)).status).toBe(404);
  });
});

describe("turn back on, and delete", () => {
  const del = (app: Awaited<ReturnType<typeof setup>>["app"], id: string, body: unknown, token: string) =>
    app.request(`/v1/rules/${id}`, { method: "DELETE", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });

  it("a disabled rule can be turned back on (logged, no reason needed)", async () => {
    const { app, db, token, rule } = await setup();
    await post(app, `/v1/rules/${rule.id}/disable`, { reason: "Trying a week without it." }, token);
    const res = await post(app, `/v1/rules/${rule.id}/enable`, {}, token);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { rule: RuleView }).rule.status).toBe("active");
    expect((await db.query.ruleChanges.findMany()).map((c) => c.kind)).toEqual(["create", "disable", "enable"]);
    // Only a disabled rule can be turned on.
    expect((await post(app, `/v1/rules/${rule.id}/enable`, {}, token)).status).toBe(404);
  });

  it("delete needs a reason; then the rule is gone but its history (old rule + reason) stays", async () => {
    const { app, db, token, rule } = await setup();
    expect((await del(app, rule.id, {}, token)).status).toBe(400);
    expect((await del(app, rule.id, { reason: "short" }, token)).status).toBe(400);
    const res = await del(app, rule.id, { reason: "Replacing it with a stricter 2x cap." }, token);
    expect(res.status).toBe(200);
    expect(await db.query.rules.findMany()).toHaveLength(0);
    const log = await db.query.ruleChanges.findMany();
    expect(log.map((c) => c.kind)).toEqual(["create", "delete"]);
    const d = log.find((c) => c.kind === "delete")!;
    expect(d).toMatchObject({ ruleId: rule.id, reason: "Replacing it with a stricter 2x cap." });
    expect(d.oldRule?.if[0]).toMatchObject({ fact: "leverage" });
  });

  it("another trader's rule can't be deleted", async () => {
    const { app, token, rule } = await setup();
    const other = await signIn(app);
    expect((await del(app, rule.id, { reason: "not mine to delete" }, other)).status).toBe(404);
    expect((await del(app, rule.id, { reason: "my own rule, gone" }, token)).status).toBe(200);
  });
});

describe("POST /v1/verdicts", () => {
  const verdict = {
    verdict: "pause",
    actions: [{ type: "open", asset: "SOL", side: "long", sizeUsd: 300, leverage: 7 }],
    fired: [{ ruleId: "r1", then: "pause", reason: "leverage after this trade is 7x", traderWords: "" }],
    decidedAt: "2026-12-09T15:00:00.000Z",
  };

  it("stores a released / proceeded verdict", async () => {
    const { app, db, token } = await setup();
    expect((await post(app, "/v1/verdicts", { ...verdict, verdict: "pass", fired: [], choice: "released" }, token)).status).toBe(201);
    const reason = "I planned this entry yesterday and the size is a third of normal.";
    expect((await post(app, "/v1/verdicts", { ...verdict, choice: "proceeded", reason }, token)).status).toBe(201);
    const rows = await db.query.verdicts.findMany();
    expect(rows.map((r) => r.choice)).toEqual(["released", "proceeded"]);
    expect(rows[1]!.reason).toBe(reason);
  });

  it("proceeded without a reason is refused", async () => {
    const { app, token } = await setup();
    expect((await post(app, "/v1/verdicts", { ...verdict, choice: "proceeded" }, token)).status).toBe(400);
  });
});
