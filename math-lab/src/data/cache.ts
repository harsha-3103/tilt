// Every API response is kept in math-lab/.cache (git-ignored), so reruns cost no calls.
// The file name is a hash of the request, never the request itself (keys never reach the disk:
// callers pass the request WITHOUT the key).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const CACHE_DIR = fileURLToPath(new URL("../../.cache/", import.meta.url));

export function cachePath(namespace: string, request: string): string {
  const h = createHash("sha1").update(request).digest("hex").slice(0, 20);
  return join(CACHE_DIR, namespace, `${h}.json`);
}

export function readCache<T>(namespace: string, request: string): T | undefined {
  const p = cachePath(namespace, request);
  if (!existsSync(p)) return undefined;
  return (JSON.parse(readFileSync(p, "utf8")) as { response: T }).response;
}

export function writeCache(namespace: string, request: string, response: unknown): void {
  const p = cachePath(namespace, request);
  mkdirSync(dirname(p), { recursive: true });
  // The request (path + query, no key) is stored too, so a human can see what each file is.
  writeFileSync(p, JSON.stringify({ request, fetchedAt: new Date().toISOString(), response }));
}

export function writeJson(rel: string, value: unknown): void {
  const p = join(CACHE_DIR, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(value));
}

export function readJson<T>(rel: string): T | undefined {
  const p = join(CACHE_DIR, rel);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as T) : undefined;
}
