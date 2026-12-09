// Solana RPC through Helius. The ONLY file that reads HELIUS_API_KEY.
// The key sits in the URL (Helius's way), so every error message is scrubbed before it can reach a log.
import { required } from "../env";

export type Rpc = <T = unknown>(method: string, params: unknown[]) => Promise<T>;

export interface HeliusOptions {
  apiKey: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  attempts?: number;
}

export function createHelius(opts: HeliusOptions): Rpc {
  const url = `https://mainnet.helius-rpc.com/?api-key=${opts.apiKey}`;
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const attempts = opts.attempts ?? 3;
  const scrub = (s: string) => s.split(opts.apiKey).join("***");

  return async function rpc<T>(method: string, params: unknown[]): Promise<T> {
    let last = "";
    for (let i = 0; i < attempts; i++) {
      if (i > 0) await sleep(400 * 2 ** (i - 1));
      try {
        const res = await doFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
        if (res.status === 429 || res.status >= 500) {
          last = `HTTP ${res.status}`;
          continue; // busy: try again
        }
        const j = (await res.json()) as { result?: T; error?: { message?: string } };
        if (j.error) throw new Error(scrub(`${method}: ${j.error.message ?? "rpc error"}`)); // a real answer: don't retry
        return j.result as T;
      } catch (e) {
        if (e instanceof Error && e.message.startsWith(`${method}:`)) throw e;
        last = scrub(String(e));
      }
    }
    throw new Error(`${method}: ${last}`);
  };
}

export const heliusFromEnv = () => createHelius({ apiKey: required("HELIUS_API_KEY") });
