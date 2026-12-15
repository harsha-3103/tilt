// The "Extension context invalidated" case: a reloaded extension leaves an orphaned bridge in an open tab.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extensionAlive, isInvalidated, STALE_CHECK_MS, watchExtension } from "../lib/stale";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("extensionAlive / isInvalidated", () => {
  it("alive while runtime.id exists; dead when it's gone or reading it throws", () => {
    expect(extensionAlive({ id: "abc" })).toBe(true);
    expect(extensionAlive({ id: undefined })).toBe(false);
    expect(extensionAlive(undefined)).toBe(false);
    expect(extensionAlive({ get id(): string { throw new Error("Extension context invalidated.") } })).toBe(false);
  });
  it("recognises the chrome error", () => {
    expect(isInvalidated(new Error("Extension context invalidated."))).toBe(true);
    expect(isInvalidated(new Error("Could not establish connection"))).toBe(false);
  });
});

describe("watchExtension", () => {
  it("says nothing while alive, tells once when it dies, then stops checking", () => {
    let alive = true;
    const onStale = vi.fn();
    watchExtension(() => alive, onStale);
    vi.advanceTimersByTime(STALE_CHECK_MS * 3);
    expect(onStale).not.toHaveBeenCalled();
    alive = false;
    vi.advanceTimersByTime(STALE_CHECK_MS * 3);
    expect(onStale).toHaveBeenCalledTimes(1);
  });
  it("a sign request's ping (check) finds it at once, without waiting for the timer", () => {
    let alive = true;
    const onStale = vi.fn();
    const w = watchExtension(() => alive, onStale);
    alive = false;
    w.check();
    w.check();
    expect(onStale).toHaveBeenCalledTimes(1);
  });
});
