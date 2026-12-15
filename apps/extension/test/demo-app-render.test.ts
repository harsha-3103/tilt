// @vitest-environment happy-dom
// The demo page a judge sees first: the one-line hero, the 3-step strip, outcome badges on every scenario BEFORE any click, the market
// strip with the CoinGecko credit, and the slim banner. The weather fetch fails here: snapshot used.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCENARIO_CATEGORIES, SCENARIOS } from "../lib/demo-page/scenarios";
import { OUTCOME } from "../ui/cards";

const { DemoApp, DEMO_BANNER, DEMO_HERO, DEMO_STEPS } = await import("../ui/demo/DemoApp");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
beforeEach(async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
  Element.prototype.scrollIntoView = () => {};
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(DemoApp, { weatherUrl: "/v1/weather", coachUrl: "/demo-api/coach" })));
  await act(async () => new Promise((r) => setTimeout(r, 20)));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text));

describe("demo page", () => {
  it("says what it does in one line, and a slim banner (no big button)", () => {
    expect(host.querySelector("h1")?.textContent).toBe(DEMO_HERO);
    expect(DEMO_HERO).toMatch(/stops the risky trade before your wallet signs$/);
    expect(button("Try a revenge trade")).toBeUndefined();
    expect(host.textContent).toContain(DEMO_BANNER);
  });

  it("the guided strip has the 3 steps, each pointing at its section", () => {
    for (const s of DEMO_STEPS) {
      expect(button(s.label)).toBeTruthy();
      expect(host.querySelector(`section#${s.id}`)).toBeTruthy();
    }
  });

  it("every scenario shows its outcome badge before any click", () => {
    // One shelf at a time: open each category, then every scenario on it shows its badge.
    for (const c of SCENARIO_CATEGORIES) {
      act(() => button(c)!.click());
      for (const s of SCENARIOS.filter((x) => x.category === c)) expect(button(s.title)!.textContent).toContain(OUTCOME[s.expected].label);
    }
  });

  it("market weather strip: SOL, ETH, BTC and the CoinGecko credit", () => {
    const strip = host.querySelector("[data-testid=market-strip]")!.textContent!;
    for (const a of ["SOL", "ETH", "BTC"]) expect(strip).toContain(a);
    expect(strip).toContain("Powered by CoinGecko API");
  });

  it("clicking each scenario opens the card its badge promises", async () => {
    const want = { remind: "Reminder", pause: "Paused", block: "Blocked" } as const;
    for (const s of SCENARIOS) {
      act(() => button(s.category)!.click());
      await act(async () => button(s.title)!.click());
      const modal = host.querySelector("[role=alertdialog]");
      const label = (modal ?? host.querySelector("[aria-label$=Reminder]"))?.getAttribute("aria-label") ?? "";
      if (s.expected in want) expect(label).toContain(want[s.expected as keyof typeof want]);
    }
  });

  it("no 'pass' jargon or raw checker words on the page", () => {
    // ("hasn't passed every check" in a finding is plain English and stays.)
    expect(host.textContent).not.toMatch(/\bpass\b|one-time|Checker:|pass ready/i);
  });
});
