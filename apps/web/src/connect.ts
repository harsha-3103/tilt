// The sign-in, step by step, without any UI. App.tsx just shows which step we're on.
//   1. POST /auth/nonce {address}         -> a one-time message
//   2. the wallet signs the message bytes (no transaction, no fee)
//   3. POST /auth/verify {nonce, signature} -> a session token
//   4. hand the token to the extension (chrome.runtime.sendMessage to our pinned extension ID)
import bs58 from "bs58";
import { EXTENSION_ID } from "@tilt/core/config";

export type SignMessage = (message: Uint8Array) => Promise<Uint8Array>;

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `server answered ${res.status}`);
  return json;
}

export async function signIn(address: string, signMessage: SignMessage): Promise<{ token: string; wallet: string }> {
  const { nonce, message } = await postJson<{ nonce: string; message: string }>("/auth/nonce", { address });
  const signature = await signMessage(new TextEncoder().encode(message));
  return postJson("/auth/verify", { nonce, signature: bs58.encode(signature) });
}

// Chrome only exposes chrome.runtime to a web page when some installed extension lists this
// page's origin under "externally_connectable". So no chrome.runtime here = extension not installed.
interface ChromeRuntime {
  sendMessage(extensionId: string, message: unknown, callback: (reply: unknown) => void): void;
  lastError?: { message?: string };
}
const runtime = (): ChromeRuntime | undefined =>
  (globalThis as { chrome?: { runtime?: ChromeRuntime } }).chrome?.runtime;

export const extensionReachable = () => typeof runtime()?.sendMessage === "function";

/** The extension checks the token with the server before keeping it, then answers with the wallet. */
export function handToExtension(token: string): Promise<{ wallet: string }> {
  return new Promise((resolve, reject) => {
    const rt = runtime();
    if (!rt) return reject(new Error("The extension isn't installed in this browser."));
    rt.sendMessage(EXTENSION_ID, { type: "session", token }, (reply) => {
      const r = reply as { ok?: boolean; wallet?: string; error?: string } | undefined;
      if (rt.lastError || !r) return reject(new Error("The extension didn't answer. Is it installed and enabled?"));
      if (!r.ok || !r.wallet) return reject(new Error(r.error ?? "The extension refused the session."));
      resolve({ wallet: r.wallet });
    });
  });
}

export const shortAddress = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
