// @vitest-environment happy-dom
// The replay chart as it renders (popup, demo page and coach all use this one component), with
// requestAnimationFrame driven by hand: auto-play once, no loop, speed buttons restart, a click on the
// chart switches to 2x from where it is, and the after-exit numbers are for the trader's side.
// Plus: the popup's Status tab in Demo mode.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterExit, afterExitSummary, signedPct, type ReplayChart as Chart } from "@tilt/core";
import HISTORY from "@tilt/core/demo/history.json";
import { BASE_MS } from "../ui/record/playback";

const sendMessage = vi.fn();
vi.mock("wxt/browser", () => ({ browser: { runtime: { sendMessage: (m: unknown) => sendMessage(m) }, tabs: { create: () => {} } } }));
const { ReplayChart } = await import("../ui/record/ReplayChart");
const { Popup, DEMO_STATUS } = await import("../entrypoints/popup/Popup");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const charts = HISTORY.replays as Chart[];
const LONG = charts.find((c) => c.tradeId === HISTORY.panel[0])!;
const SHORT = charts.find((c) => c.side === "short" && afterExit(c)?.at72h)!;

// ---- requestAnimationFrame by hand: each frame is 16 ms ----
let queue: FrameRequestCallback[] = [];
let now = 0;
async function frames(n: number) {
  for (let i = 0; i < n; i++) {
    now += 16;
    const q = queue;
    queue = [];
    await act(async () => q.forEach((cb) => cb(now)));
  }
}

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  queue = [];
  now = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => queue.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("IntersectionObserver", undefined); // no observer: the chart auto-plays at once
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const fig = () => host.querySelector("figure")!;
const progress = () => Number(fig().dataset.progress);
const playing = () => fig().dataset.playing === "true";
const speedOn = () => [...host.querySelectorAll('[role="radio"]')].find((b) => b.getAttribute("aria-checked") === "true")?.textContent;
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
const FRAMES_1X = Math.ceil(BASE_MS / 16) + 2;

async function mount(chart: Chart) {
  await act(async () => root.render(createElement(ReplayChart, { chart })));
}

describe("replay chart playback", () => {
  it("auto-plays once at 1x, ends on the final frame and does NOT loop", async () => {
    await mount(LONG);
    expect(playing()).toBe(true);
    expect(speedOn()).toBe("1x");
    await frames(FRAMES_1X);
    expect(progress()).toBe(1);
    expect(playing()).toBe(false);
    await frames(60); // nothing restarts it
    expect(progress()).toBe(1);
    expect(playing()).toBe(false);
    // Only the two speed buttons: no play/pause, no scrubber, no restart.
    expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["1x", "2x"]);
    expect(host.querySelector('input[type="range"]')).toBeNull();
  });

  it("a speed button restarts the replay at that speed", async () => {
    await mount(LONG);
    await frames(FRAMES_1X);
    expect(progress()).toBe(1);
    await act(async () => button("2x").click());
    expect(progress()).toBe(0);
    expect(playing()).toBe(true);
    expect(speedOn()).toBe("2x");
    await frames(Math.ceil(FRAMES_1X / 2) + 2); // 2x: done in half the frames
    expect(progress()).toBe(1);
    // ...and 1x mid-play restarts too
    await act(async () => button("1x").click());
    await frames(20);
    const mid = progress();
    await act(async () => button("1x").click());
    expect(progress()).toBe(0);
    expect(mid).toBeGreaterThan(0);
  });

  it("clicking the chart while it plays switches to 2x from the current point", async () => {
    await mount(LONG);
    await frames(40);
    const before = progress();
    expect(before).toBeGreaterThan(0.1);
    await act(async () => (host.querySelector('[data-testid="replay-plot"]') as SVGElement).dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(speedOn()).toBe("2x");
    expect(progress()).toBe(before); // not restarted
    await frames(10);
    expect(progress() - before).toBeCloseTo((10 * 16 * 2) / BASE_MS, 2);
  });
});

describe("after the exit (side-adjusted)", () => {
  it("long: 'since you left' and the summary follow the price", async () => {
    await mount(LONG);
    await frames(FRAMES_1X);
    const a = afterExit(LONG)!;
    // At the end the tag shows the move at 72 h; for a long that's the price change itself.
    expect(a.last!.forYou).toBeCloseTo(a.last!.change, 9);
    expect(host.querySelector('[data-testid="since-you-left"]')!.textContent).toBe(`${signedPct(a.last!.forYou)} since you left`);
    expect(host.querySelector('[data-testid="after-exit-summary"]')!.textContent).toBe(afterExitSummary("long", a));
    expect(host.textContent).toContain("Hindsight, not a verdict.");
  });

  it("short: the tag is the move FOR THE SHORT (opposite sign to the price change)", async () => {
    await mount(SHORT);
    await frames(FRAMES_1X);
    const a = afterExit(SHORT)!;
    // The same price move, the other way round for a short.
    expect(a.last!.forYou).toBeCloseTo(-a.last!.change, 9);
    expect(host.querySelector('[data-testid="since-you-left"]')!.textContent).toBe(`${signedPct(a.last!.forYou)} since you left`);
    const summary = host.querySelector('[data-testid="after-exit-summary"]')!.textContent!;
    expect(summary).toContain("For a short, a fall is in your favour.");
    expect(summary).toContain("for your short at 72h");
  });

  it("marks the peak after the exit", async () => {
    await mount(LONG);
    await frames(FRAMES_1X);
    const a = afterExit(LONG)!;
    if (a.peak) expect(host.querySelector('[data-testid="mark-peak"]')!.textContent).toMatch(/^Peak \+\d+\.\d% · \d+h after exit$/);
  });
});

describe("popup Status tab", () => {
  it("in Demo mode: the demo line instead of '…' for Active rules and Synced", async () => {
    sendMessage.mockResolvedValue({ wallet: "So11111111111111111111111111111111111111112", demo: true });
    await act(async () => root.render(createElement(Popup)));
    await act(async () => new Promise((r) => setTimeout(r, 10)));
    expect(host.textContent).toContain(DEMO_STATUS);
    expect(DEMO_STATUS).toBe("Demo mode: using made-up data, not synced");
    expect(host.textContent).not.toContain("Active rules");
    expect(host.textContent).not.toContain("Synced");
  });

  it("in Demo mode: the market rows show the live prices and freshness from /v1/weather, not 'never'", async () => {
    const at = Date.now() - 20 * 60_000;
    const f = { updatedAt: at, source: "CoinGecko", status: "usable", parts: { price: { at, limitMs: 10_800_000, ok: true }, weather: { at, limitMs: 10_800_000, ok: true } } };
    sendMessage.mockResolvedValue({ wallet: "So11111111111111111111111111111111111111112", demo: true, freshness: { SOL: f, ETH: f, BTC: f }, prices: { SOL: 151.25, ETH: 3010.5, BTC: 97000 } });
    await act(async () => root.render(createElement(Popup)));
    await act(async () => new Promise((r) => setTimeout(r, 10)));
    const text = host.textContent!;
    expect(text).toContain("$151.25");
    expect(text).toMatch(/\$3,010\.5/);
    expect(text).toMatch(/\$97,000/);
    expect(text).toContain("20 min ago");
    expect(text).not.toContain("never");
    expect(text).toContain(DEMO_STATUS);
  });

  it("not in Demo mode: the rows as before", async () => {
    sendMessage.mockResolvedValue({ wallet: "So11111111111111111111111111111111111111112", demo: false, activeRules: 3, lastSyncAt: Date.now() });
    await act(async () => root.render(createElement(Popup)));
    await act(async () => new Promise((r) => setTimeout(r, 10)));
    expect(host.textContent).toContain("Active rules");
    expect(host.textContent).toContain("3");
    expect(host.textContent).not.toContain(DEMO_STATUS);
  });
});
