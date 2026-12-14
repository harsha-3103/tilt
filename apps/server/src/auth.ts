// Sign-In With Solana.
//   1. POST /auth/nonce  {address}             -> a one-time message for the wallet to sign
//   2. POST /auth/verify {nonce, signature}    -> checks the ed25519 signature, returns a session token
// We store only sha256(token). Every /v1 route needs "Authorization: Bearer <token>".
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import bs58 from "bs58";
import { and, eq, gt, isNull } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { APP_NAME } from "@tilt/core";
import type { Db } from "./db/client";
import { authNonces, sessions, users } from "./db/schema";
import { NONCE_TTL_MS, SESSION_TTL_MS } from "./config";
export { NONCE_TTL_MS, SESSION_TTL_MS };


export interface AuthConfig {
  /** Shown in the message and checked by careful wallets: "<domain> wants you to sign in". */
  domain: string;
  uri: string;
  /** Injectable clock, so tests can expire a nonce without waiting. */
  now: () => number;
}

export type AuthVars = { Variables: { userId: string; wallet: string } };

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** A Solana address is 32 bytes of base58. Anything else is refused up front. */
function publicKeyBytes(address: string): Uint8Array | undefined {
  try {
    const b = bs58.decode(address);
    return b.length === 32 ? b : undefined;
  } catch {
    return undefined;
  }
}

/** The plain-text message, in the Sign-In With Solana / EIP-4361 layout wallets know. */
export function signInMessage(cfg: AuthConfig, address: string, nonce: string, issuedAt: number): string {
  return [
    `${cfg.domain} wants you to sign in with your Solana account:`,
    address,
    "",
    `Sign in to ${APP_NAME}. This does not send a transaction or cost anything.`,
    "",
    `URI: ${cfg.uri}`,
    "Version: 1",
    `Nonce: ${nonce}`,
    `Issued At: ${new Date(issuedAt).toISOString()}`,
    `Expiration Time: ${new Date(issuedAt + NONCE_TTL_MS).toISOString()}`,
  ].join("\n");
}

/** ed25519 check with Node's own crypto: wrap the raw 32-byte key in the standard DER header. */
export function signatureValid(address: string, message: string, signature: Uint8Array): boolean {
  const pub = publicKeyBytes(address);
  if (!pub || signature.length !== 64) return false;
  const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pub]);
  try {
    return verify(null, Buffer.from(message, "utf8"), createPublicKey({ key: der, format: "der", type: "spki" }), signature);
  } catch {
    return false;
  }
}

const NonceBody = z.object({ address: z.string() });
const VerifyBody = z.object({
  nonce: z.string().min(1),
  /** base58, as wallets' signMessage bytes are usually sent. */
  signature: z.string().min(1),
});

export function authRoutes(db: Db, cfg: AuthConfig) {
  const app = new Hono();

  app.post("/nonce", async (c) => {
    const body = NonceBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success || !publicKeyBytes(body.data.address)) return c.json({ error: "a Solana wallet address is required" }, 400);
    const now = cfg.now();
    const nonce = randomBytes(16).toString("hex");
    const message = signInMessage(cfg, body.data.address, nonce, now);
    await db.insert(authNonces).values({
      nonce,
      wallet: body.data.address,
      message,
      expiresAt: new Date(now + NONCE_TTL_MS),
    });
    return c.json({ nonce, message, expiresAt: new Date(now + NONCE_TTL_MS).toISOString() });
  });

  app.post("/verify", async (c) => {
    const body = VerifyBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "nonce and signature are required" }, 400);
    const now = new Date(cfg.now());

    // Use the nonce up FIRST, whatever happens next: one attempt per message, so a captured
    // message can't be retried. The WHERE makes it atomic: two racing requests can't both win.
    const [row] = await db
      .update(authNonces)
      .set({ usedAt: now })
      .where(and(eq(authNonces.nonce, body.data.nonce), isNull(authNonces.usedAt), gt(authNonces.expiresAt, now)))
      .returning();
    if (!row) return c.json({ error: "sign-in message expired or already used: ask for a new one" }, 401);

    let signature: Uint8Array;
    try {
      signature = bs58.decode(body.data.signature);
    } catch {
      return c.json({ error: "signature must be base58" }, 400);
    }
    if (!signatureValid(row.wallet, row.message, signature)) return c.json({ error: "signature doesn't match this wallet" }, 401);

    const [user] = await db
      .insert(users)
      .values({ wallet: row.wallet })
      .onConflictDoUpdate({ target: users.wallet, set: { wallet: row.wallet } }) // no-op update so RETURNING gives the row
      .returning();
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    await db.insert(sessions).values({ userId: user!.id, tokenHash: sha256(token), expiresAt });
    return c.json({ token, wallet: row.wallet, expiresAt: expiresAt.toISOString() });
  });

  return app;
}

/** POST /v1/sign-out: ends this session on the server too, so a copied token stops working. */
export function signOut(db: Db): MiddlewareHandler<AuthVars> {
  return async (c) => {
    const token = c.req.header("authorization")!.match(/^Bearer (\S+)$/)![1]!; // requireSession already checked it
    await db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
    return c.json({ ok: true });
  };
}

/** Guards /v1: a valid, unexpired session or 401. */
export function requireSession(db: Db, cfg: AuthConfig): MiddlewareHandler<AuthVars> {
  return async (c, next) => {
    const m = c.req.header("authorization")?.match(/^Bearer (\S+)$/);
    if (!m) return c.json({ error: "sign in first (Authorization: Bearer <token>)" }, 401);
    const [s] = await db
      .select({ userId: sessions.userId, wallet: users.wallet })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, sha256(m[1]!)), gt(sessions.expiresAt, new Date(cfg.now()))))
      .limit(1);
    if (!s) return c.json({ error: "session expired or unknown: sign in again" }, 401);
    c.set("userId", s.userId);
    c.set("wallet", s.wallet);
    await next();
  };
}
