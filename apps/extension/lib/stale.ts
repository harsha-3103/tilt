// After the extension is reloaded or updated, the copy of the bridge already running in an open
// jup.ag tab is orphaned: chrome.runtime.id turns undefined and every chrome call throws
// "Extension context invalidated". The doorway (page world) still works from cached rules, so
// instead of failing silently, the bridge notices and tells the doorway to show a refresh toast.
import { SEC } from "./config";

/** How often an idle tab checks. A sign request also asks (the doorway's "ping"), so a trade never waits for this. */
export const STALE_CHECK_MS = 5 * SEC;

/** True while chrome.runtime still belongs to a live extension. Reading it can itself throw. */
export function extensionAlive(runtime: { id?: string } | undefined): boolean {
  try {
    return Boolean(runtime?.id);
  } catch {
    return false;
  }
}

/** A chrome.* call failed: is it because the extension was reloaded under us? */
export const isInvalidated = (err: unknown) => /context invalidated/i.test(String((err as { message?: string })?.message ?? err));

/**
 * Calls `onStale` once, the first time the extension is found dead, then stops checking.
 * Returns `check` (run it now, e.g. on a ping) and `stop`.
 */
export function watchExtension(alive: () => boolean, onStale: () => void, everyMs = STALE_CHECK_MS) {
  let done = false;
  const check = () => {
    if (done || alive()) return;
    done = true;
    clearInterval(timer);
    onStale();
  };
  const timer = setInterval(check, everyMs);
  return { check, stop: () => ((done = true), clearInterval(timer)) };
}
