// Dev only: sign in with a THROWAWAY test keypair (not your wallet) through the real API,
// then lock the 3 demo rules. Lets you try every /v1 route without the extension.
//
//   pnpm --filter @tilt/server dev        (in one terminal)
//   pnpm --filter @tilt/server seed:dev   (in another)
//
// The session token is written to apps/server/.dev-session (git-ignored), never printed.
import { generateKeyPairSync, sign } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import bs58 from "bs58";
import { DEMO_RULES } from "@tilt/core";

const BASE = process.env.SERVER_URL ?? "http://localhost:8787";
const SESSION_FILE = fileURLToPath(new URL("../.dev-session", import.meta.url));

async function call<T>(path: string, body: unknown, token?: string): Promise<T> {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(`${path} -> ${res.status}: ${json.error ?? "?"}`);
  return json;
}

// 1. A fresh ed25519 keypair = a fresh Solana wallet that has never been on-chain.
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const address = bs58.encode(Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url"));

// 2. Sign in exactly as a wallet would: get the message, sign it, send the signature back.
const { nonce, message } = await call<{ nonce: string; message: string }>("/auth/nonce", { address });
const signature = bs58.encode(sign(null, Buffer.from(message, "utf8"), privateKey));
const { token } = await call<{ token: string }>("/auth/verify", { nonce, signature });
writeFileSync(SESSION_FILE, token, { mode: 0o600 });
console.log(`signed in as test wallet ${address}`);

// 3. Lock the demo rules (the server assigns ids and timestamps).
for (const { id: _id, createdAt: _c, updatedAt: _u, ...rule } of DEMO_RULES) {
  const { rule: saved } = await call<{ rule: { id: string; readback: string } }>("/v1/rules", rule, token);
  console.log(`locked ${saved.id}: ${saved.readback}`);
}
console.log(`\nSession token saved to apps/server/.dev-session. Try:\n  curl -s ${BASE}/v1/rules -H "Authorization: Bearer $(cat apps/server/.dev-session)"`);
