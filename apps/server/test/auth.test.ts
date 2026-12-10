// Sign-In With Solana: good signature, bad signature, expired and reused nonces, and /v1 guarded.
import { describe, expect, it } from "vitest";
import { NONCE_TTL_MS, SESSION_TTL_MS } from "../src/auth";
import { post, signIn, testApp, testWallet } from "./helpers";

async function getNonce(app: Awaited<ReturnType<typeof testApp>>["app"], address: string) {
  return (await (await post(app, "/auth/nonce", { address })).json()) as { nonce: string; message: string };
}

describe("sign-in", () => {
  it("the message names the domain, the wallet and the nonce", async () => {
    const { app } = await testApp();
    const w = testWallet();
    const { nonce, message } = await getNonce(app, w.address);
    expect(message).toContain("localhost:8787 wants you to sign in with your Solana account:");
    expect(message).toContain(w.address);
    expect(message).toContain(`Nonce: ${nonce}`);
  });

  it("a good signature returns a session token", async () => {
    const { app } = await testApp();
    const w = testWallet();
    const { nonce, message } = await getNonce(app, w.address);
    const res = await post(app, "/auth/verify", { nonce, signature: w.sign(message) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string; wallet: string };
    expect(body.wallet).toBe(w.address);
    expect(body.token.length).toBeGreaterThan(40);
  });

  it("only a hash of the token is stored", async () => {
    const { app, db } = await testApp();
    const token = await signIn(app);
    const rows = await db.query.sessions.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).not.toBe(token);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("a signature from a different wallet is refused", async () => {
    const { app } = await testApp();
    const w = testWallet();
    const other = testWallet();
    const { nonce, message } = await getNonce(app, w.address);
    const res = await post(app, "/auth/verify", { nonce, signature: other.sign(message) });
    expect(res.status).toBe(401);
  });

  it("a signature over a changed message is refused", async () => {
    const { app } = await testApp();
    const w = testWallet();
    const { nonce, message } = await getNonce(app, w.address);
    const res = await post(app, "/auth/verify", { nonce, signature: w.sign(message + " ") });
    expect(res.status).toBe(401);
  });

  it("an expired nonce is refused", async () => {
    const { app, clock } = await testApp();
    const w = testWallet();
    const { nonce, message } = await getNonce(app, w.address);
    clock.t += NONCE_TTL_MS + 1;
    const res = await post(app, "/auth/verify", { nonce, signature: w.sign(message) });
    expect(res.status).toBe(401);
  });

  it("a nonce works once, even after a failed try", async () => {
    const { app } = await testApp();
    const w = testWallet();
    const { nonce, message } = await getNonce(app, w.address);
    expect((await post(app, "/auth/verify", { nonce, signature: testWallet().sign(message) })).status).toBe(401);
    expect((await post(app, "/auth/verify", { nonce, signature: w.sign(message) })).status).toBe(401);
  });

  it("a non-Solana address gets no nonce", async () => {
    const { app } = await testApp();
    expect((await post(app, "/auth/nonce", { address: "not-a-wallet" })).status).toBe(400);
  });

  it("signing in twice keeps one user", async () => {
    const { app, db } = await testApp();
    const w = testWallet();
    await signIn(app, w);
    await signIn(app, w);
    expect(await db.query.users.findMany()).toHaveLength(1);
  });
});

describe("/v1 needs a session", () => {
  it("no token, a wrong token, or an expired one -> 401", async () => {
    const { app, clock } = await testApp();
    expect((await app.request("/v1/rules")).status).toBe(401);
    expect((await app.request("/v1/rules", { headers: { authorization: "Bearer nope" } })).status).toBe(401);
    const token = await signIn(app);
    expect((await app.request("/v1/rules", { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    clock.t += SESSION_TTL_MS + 1;
    expect((await app.request("/v1/rules", { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
  });

  it("/health is open", async () => {
    const { app } = await testApp();
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, db: true });
  });

  it("/health stays 200 with db: false when the database is down", async () => {
    const { app, db } = await testApp();
    await (db as unknown as { $client: { close: () => Promise<void> } }).$client.close(); // PGlite: shut the database
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, db: false });
  });
});
